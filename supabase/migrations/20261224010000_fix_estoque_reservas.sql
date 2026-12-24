-- ============================================================================
-- MIGRATION INCREMENTAL: Correção das Reservas de Estoque de Molduras
-- Data: 2026-12-24
-- Objetivo:
--   1. Baixar BARRAS INTEIRAS (antes a fração era arredondada e podia não baixar nada).
--   2. Não somar duas vezes a largura do perfil (`largura_final_cm` já a inclui).
--   3. Devolver a reserva ao reverter para Orçamento, editar itens ou excluir o pedido.
--   4. Só transformar sobras em retalho na conclusão, nunca na reserva.
--   5. Remover o `EXCEPTION WHEN OTHERS` dos gatilhos, que escondia falhas reais.
--
-- Saldos e reservas já existentes NÃO são recalculados. Recomenda-se contagem física
-- dos perfis após aplicar esta migration.
-- ============================================================================

-- 1. Dados necessários para um estorno exato
ALTER TABLE public.reservas_estoque
  ADD COLUMN IF NOT EXISTS quantidade_barras NUMERIC(12,3),
  ADD COLUMN IF NOT EXISTS sobras_cm JSONB;

COMMENT ON COLUMN public.reservas_estoque.quantidade_barras IS
  'Barras efetivamente baixadas de produtos.estoque. NULL em reservas anteriores a 2026-12-24.';
COMMENT ON COLUMN public.reservas_estoque.sobras_cm IS
  'Comprimentos (cm) que viram retalho na conclusão. NULL em reservas anteriores a 2026-12-24.';

-- 2. Leitura de configuração: rotina interna sem checagem RBAC + wrapper protegido.
--    Os gatilhos usam a rotina interna: a operação no pedido já foi autorizada pela RLS.
CREATE OR REPLACE FUNCTION public.cfg_num_impl(_chave TEXT, _default NUMERIC)
RETURNS NUMERIC
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v JSONB;
BEGIN
  SELECT c.valor INTO v FROM public.configuracoes_sistema c WHERE c.chave = _chave;
  IF v IS NULL THEN
    RETURN _default;
  END IF;
  RETURN (v #>> '{}')::numeric;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN _default;
END;
$$;

CREATE OR REPLACE FUNCTION public.cfg_num(_chave TEXT, _default NUMERIC)
RETURNS NUMERIC
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true), '')), '') IS NOT NULL THEN
    IF _chave IN (
      'estoque.comprimento_barra_cm',
      'estoque.perda_corte_percentual',
      'estoque.estoque_minimo_barras_default',
      'estoque.retalho_minimo_cm',
      'pagamentos.max_parcelas',
      'pagamentos.desconto_maximo_percentual',
      'pedidos.prazo_entrega_dias',
      'calculadora.chapa_largura_cm',
      'calculadora.chapa_altura_cm'
    ) THEN
      PERFORM public.assert_current_user_has_any_permission(
        ARRAY['configuracoes.view', 'estoque.view', 'produtos.view', 'pedidos.view', 'orcamentos.view', 'producao.view']
      );
    ELSE
      PERFORM public.assert_current_user_has_any_permission(ARRAY['configuracoes.view']);
    END IF;
  END IF;

  RETURN public.cfg_num_impl(_chave, _default);
END;
$$;

-- Comprimento da barra nunca pode ser zero ou negativo (divisor em todos os cálculos)
CREATE OR REPLACE FUNCTION public.estoque_comprimento_barra_impl()
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE WHEN c.v > 0 THEN c.v ELSE 270 END
  FROM (SELECT public.cfg_num_impl('estoque.comprimento_barra_cm', 270) AS v) c;
$$;

CREATE OR REPLACE FUNCTION public.estoque_usuario_atual_impl()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.email', true), ''),
    NULLIF(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email', ''),
    'sistema'
  );
$$;

CREATE OR REPLACE FUNCTION public.estoque_saldo_cm_impl(_produto_id UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    COALESCE((SELECT p.estoque FROM public.produtos p WHERE p.id = _produto_id), 0)
      * public.estoque_comprimento_barra_impl()
    + COALESCE((
        SELECT SUM(r.comprimento_cm) FROM public.retalhos r
        WHERE r.produto_id = _produto_id AND r.status = 'disponivel'
      ), 0);
$$;

-- 3. Reserva: idempotente POR ITEM
CREATE OR REPLACE FUNCTION public.processar_reserva_pedido_impl(_pedido_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item RECORD;
  v_mold RECORD;
  v_produto RECORD;
  v_retalho RECORD;
  v_det JSONB;
  v_qtd NUMERIC;
  v_largext NUMERIC;
  v_altext NUMERIC;
  v_bruto NUMERIC;
  v_consumo NUMERIC;
  v_perda NUMERIC := GREATEST(0, public.cfg_num_impl('estoque.perda_corte_percentual', 15));
  v_comp NUMERIC := public.estoque_comprimento_barra_impl();
  v_barras INTEGER;
  v_barras_calc INTEGER;
  v_baixadas NUMERIC;
  v_sobras JSONB;
  v_excesso NUMERIC;
  v_saldo_antes NUMERIC;
  v_reserva_id UUID;
  v_usuario TEXT := public.estoque_usuario_atual_impl();
  v_perfil_id UUID;
  v_consumo_item NUMERIC;
BEGIN
  FOR v_item IN
    SELECT * FROM public.pedido_itens pi WHERE pi.pedido_id = _pedido_id ORDER BY pi.created_at, pi.id
  LOOP
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.reservas_estoque r
      WHERE r.pedido_item_id = v_item.id AND r.status IN ('ativa', 'consumida')
    );

    v_qtd := GREATEST(1, COALESCE(v_item.quantidade, 1));
    -- Medidas externas: já incluem a largura do perfil
    v_largext := COALESCE((v_item.metadados -> 'calculo' ->> 'largura_final_cm')::numeric, v_item.largura_cm, 0);
    v_altext  := COALESCE((v_item.metadados -> 'calculo' ->> 'altura_final_cm')::numeric, v_item.altura_cm, 0);

    FOR v_mold IN
      SELECT m.elem, m.ord
      FROM jsonb_array_elements(COALESCE(v_item.metadados -> 'entrada' -> 'molduras', '[]'::jsonb))
        WITH ORDINALITY AS m(elem, ord)
    LOOP
      SELECT * INTO v_produto FROM public.produtos p
      WHERE p.id = (v_mold.elem ->> 'produto_id')::uuid
      FOR UPDATE;
      CONTINUE WHEN NOT FOUND;

      -- Snapshot de corte desta moldura, gravado pela calculadora na mesma ordem
      v_det := v_item.metadados -> 'calculo' -> 'molduras' -> (v_mold.ord - 1)::int;
      IF v_det ->> 'produto_id' IS DISTINCT FROM v_produto.id::text THEN
        v_det := NULL;
      END IF;

      v_bruto := COALESCE(
        ((v_det ->> 'peca_horizontal_cm')::numeric + (v_det ->> 'peca_vertical_cm')::numeric) * 2,
        (v_largext + v_altext) * 2
      ) * v_qtd;
      v_consumo := ROUND(v_bruto * (1 + v_perda / 100.0), 2);
      CONTINUE WHEN v_consumo <= 0;

      v_saldo_antes := public.estoque_saldo_cm_impl(v_produto.id);

      -- 3.1. Menor retalho que atenda sozinho
      SELECT * INTO v_retalho FROM public.retalhos r
      WHERE r.produto_id = v_produto.id AND r.status = 'disponivel' AND r.comprimento_cm >= v_consumo
      ORDER BY r.comprimento_cm, r.created_at
      LIMIT 1
      FOR UPDATE;

      IF FOUND THEN
        UPDATE public.retalhos
        SET status = 'usado', pedido_uso_id = _pedido_id, data_uso = now()
        WHERE id = v_retalho.id;

        INSERT INTO public.reservas_estoque (
          pedido_id, pedido_item_id, produto_id, comprimento_cm, retalho_id, status,
          quantidade_barras, sobras_cm, observacao
        ) VALUES (
          _pedido_id, v_item.id, v_produto.id, v_consumo, v_retalho.id, 'ativa',
          0, jsonb_build_array(v_retalho.comprimento_cm - v_consumo), 'Reserva via retalho'
        ) RETURNING id INTO v_reserva_id;

        INSERT INTO public.estoque_movimentacoes (
          produto_id, pedido_id, reserva_id, retalho_id, tipo, quantidade_cm, quantidade_barras,
          saldo_anterior_cm, saldo_posterior_cm, usuario, observacao
        ) VALUES (
          v_produto.id, _pedido_id, v_reserva_id, v_retalho.id, 'uso_retalho', v_consumo, 0,
          v_saldo_antes, public.estoque_saldo_cm_impl(v_produto.id), v_usuario, 'Retalho reservado para pedido'
        );
        CONTINUE;
      END IF;

      -- 3.2. Barras inteiras. O plano de corte só vale se foi feito com a mesma barra e quantidade.
      v_barras := CEIL(v_consumo / v_comp)::int;
      v_sobras := '[]'::jsonb;
      v_barras_calc := 0;
      IF v_det IS NOT NULL
         AND jsonb_typeof(v_det -> 'barras') = 'array'
         AND (v_item.metadados -> 'entrada' ->> 'barra_cm')::numeric = v_comp
         AND (v_item.metadados -> 'calculo' ->> 'quantidade')::numeric = v_qtd
      THEN
        v_barras_calc := jsonb_array_length(v_det -> 'barras');
        SELECT COALESCE(jsonb_agg((b ->> 'retalho_cm')::numeric), '[]'::jsonb) INTO v_sobras
        FROM jsonb_array_elements(v_det -> 'barras') b;
      END IF;
      v_barras := GREATEST(v_barras, v_barras_calc);

      IF v_barras_calc = 0 THEN
        v_sobras := jsonb_build_array(v_barras * v_comp - v_consumo);
      ELSE
        SELECT v_sobras || COALESCE(jsonb_agg(v_comp), '[]'::jsonb) INTO v_sobras
        FROM generate_series(1, v_barras - v_barras_calc);

        -- Desconta a perda de corte das menores sobras primeiro, para o total fechar com o consumo
        SELECT COALESCE(SUM(s::numeric), 0) - GREATEST(0, v_barras * v_comp - v_consumo) INTO v_excesso
        FROM jsonb_array_elements_text(v_sobras) s;

        SELECT COALESCE(jsonb_agg(q.resto) FILTER (WHERE q.resto > 0), '[]'::jsonb) INTO v_sobras
        FROM (
          SELECT o.cm - GREATEST(0, LEAST(o.cm, GREATEST(0, v_excesso) - (o.acumulado - o.cm))) AS resto
          FROM (
            SELECT s.v::numeric AS cm, SUM(s.v::numeric) OVER (ORDER BY s.v::numeric, s.i) AS acumulado
            FROM jsonb_array_elements_text(v_sobras) WITH ORDINALITY AS s(v, i)
          ) o
        ) q;
      END IF;

      v_baixadas := LEAST(v_barras, GREATEST(0, COALESCE(v_produto.estoque, 0)));
      IF v_baixadas < v_barras THEN
        -- Sem lastro no estoque: não gera retalho de barra que o sistema não possuía
        v_sobras := '[]'::jsonb;
      END IF;

      UPDATE public.produtos SET estoque = COALESCE(estoque, 0) - v_baixadas WHERE id = v_produto.id;

      INSERT INTO public.reservas_estoque (
        pedido_id, pedido_item_id, produto_id, comprimento_cm, status,
        quantidade_barras, sobras_cm, observacao
      ) VALUES (
        _pedido_id, v_item.id, v_produto.id, v_consumo, 'ativa',
        v_baixadas, v_sobras, 'Reserva via barras'
      ) RETURNING id INTO v_reserva_id;

      INSERT INTO public.estoque_movimentacoes (
        produto_id, pedido_id, reserva_id, tipo, quantidade_cm, quantidade_barras,
        saldo_anterior_cm, saldo_posterior_cm, usuario, observacao
      ) VALUES (
        v_produto.id, _pedido_id, v_reserva_id, 'reserva', v_consumo, v_baixadas,
        v_saldo_antes, public.estoque_saldo_cm_impl(v_produto.id), v_usuario,
        CASE WHEN v_baixadas < v_barras
          THEN format('ESTOQUE INSUFICIENTE: necessárias %s barra(s), baixadas %s', v_barras, trim_scale(v_baixadas))
          ELSE 'Reserva de barras para pedido'
        END
      );
    END LOOP;

    -- 3.3. Ficha de consumo por item (tela "Consumo por OP")
    v_perfil_id := (v_item.metadados -> 'entrada' -> 'molduras' -> 0 ->> 'produto_id')::uuid;
    SELECT COALESCE(SUM(r.comprimento_cm), 0) INTO v_consumo_item
    FROM public.reservas_estoque r WHERE r.pedido_item_id = v_item.id AND r.status = 'ativa';

    IF EXISTS (SELECT 1 FROM public.ordens_producao o WHERE o.pedido_item_id = v_item.id) THEN
      UPDATE public.ordens_producao
      SET status = 'aberta', consumo_moldura_cm = v_consumo_item
      WHERE pedido_item_id = v_item.id AND status = 'cancelada';
    ELSE
      INSERT INTO public.ordens_producao (
        pedido_id, pedido_item_id, perfil_produto_id,
        passe_partout_produto_id, protecao_produto_id, fundo_produto_id,
        largura_arte_cm, altura_arte_cm, largura_final_cm, altura_final_cm,
        largura_externa_cm, altura_externa_cm,
        consumo_moldura_cm, consumo_vidro_m2, consumo_fundo_m2, metadados
      )
      SELECT
        _pedido_id, v_item.id,
        (SELECT p.id FROM public.produtos p WHERE p.id = v_perfil_id),
        (SELECT p.id FROM public.produtos p
          WHERE p.id = (v_item.metadados -> 'entrada' -> 'passe_partouts' -> 0 ->> 'produto_id')::uuid),
        (SELECT p.id FROM public.produtos p WHERE p.id = (v_item.metadados -> 'entrada' ->> 'protecao_id')::uuid),
        (SELECT p.id FROM public.produtos p WHERE p.id = (v_item.metadados -> 'entrada' ->> 'fundo_id')::uuid),
        COALESCE(v_item.metadados -> 'entrada' ->> 'largura_arte_cm', v_item.metadados -> 'entrada' ->> 'largura_interna_cm')::numeric,
        COALESCE(v_item.metadados -> 'entrada' ->> 'altura_arte_cm', v_item.metadados -> 'entrada' ->> 'altura_interna_cm')::numeric,
        a.larg, a.alt, v_largext, v_altext,
        v_consumo_item,
        CASE WHEN v_item.metadados -> 'entrada' ->> 'protecao_id' IS NULL THEN 0 ELSE a.larg * a.alt / 10000.0 * v_qtd END,
        CASE WHEN v_item.metadados -> 'entrada' ->> 'fundo_id' IS NULL THEN 0 ELSE a.larg * a.alt / 10000.0 * v_qtd END,
        COALESCE(v_item.metadados, '{}'::jsonb)
      FROM (
        SELECT
          COALESCE((v_item.metadados -> 'calculo' ->> 'largura_abertura_cm')::numeric, v_largext) AS larg,
          COALESCE((v_item.metadados -> 'calculo' ->> 'altura_abertura_cm')::numeric, v_altext) AS alt
      ) a;
    END IF;
  END LOOP;
END;
$$;

-- 4. Estorno exato, por pedido inteiro ou por item
CREATE OR REPLACE FUNCTION public.estornar_reservas_impl(_pedido_id UUID, _pedido_item_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res RECORD;
  v_comp NUMERIC := public.estoque_comprimento_barra_impl();
  v_devolver NUMERIC;
  v_saldo_antes NUMERIC;
  v_usuario TEXT := public.estoque_usuario_atual_impl();
BEGIN
  FOR v_res IN
    SELECT * FROM public.reservas_estoque r
    WHERE r.pedido_id = _pedido_id
      AND r.status = 'ativa'
      AND (_pedido_item_id IS NULL OR r.pedido_item_id = _pedido_item_id)
    FOR UPDATE
  LOOP
    v_saldo_antes := public.estoque_saldo_cm_impl(v_res.produto_id);
    v_devolver := 0;

    IF v_res.retalho_id IS NOT NULL THEN
      UPDATE public.retalhos
      SET status = 'disponivel', pedido_uso_id = NULL, data_uso = NULL
      WHERE id = v_res.retalho_id;
    ELSIF v_res.quantidade_barras IS NOT NULL THEN
      v_devolver := v_res.quantidade_barras;
      UPDATE public.produtos SET estoque = COALESCE(estoque, 0) + v_devolver WHERE id = v_res.produto_id;
    ELSE
      -- Reserva antiga: mantém a regra com que ela foi baixada (saldo arredondado)
      v_devolver := v_res.comprimento_cm / v_comp;
      UPDATE public.produtos SET estoque = ROUND(COALESCE(estoque, 0) + v_devolver) WHERE id = v_res.produto_id;
    END IF;

    UPDATE public.reservas_estoque SET status = 'estornada' WHERE id = v_res.id;

    INSERT INTO public.estoque_movimentacoes (
      produto_id, pedido_id, reserva_id, retalho_id, tipo, quantidade_cm, quantidade_barras,
      saldo_anterior_cm, saldo_posterior_cm, usuario, observacao
    ) VALUES (
      v_res.produto_id, _pedido_id, v_res.id, v_res.retalho_id, 'estorno_reserva', v_res.comprimento_cm, v_devolver,
      v_saldo_antes, public.estoque_saldo_cm_impl(v_res.produto_id), v_usuario, 'Estorno de reserva'
    );
  END LOOP;

  UPDATE public.ordens_producao
  SET status = 'cancelada'
  WHERE pedido_id = _pedido_id
    AND (_pedido_item_id IS NULL OR pedido_item_id = _pedido_item_id)
    AND status NOT IN ('concluida', 'cancelada');
END;
$$;

CREATE OR REPLACE FUNCTION public.estornar_reservas_pedido_impl(_pedido_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.estornar_reservas_impl(_pedido_id, NULL);
END;
$$;

-- 5. Consumo: é aqui, e só aqui, que as sobras viram retalho
CREATE OR REPLACE FUNCTION public.consumir_reservas_pedido_impl(_pedido_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res RECORD;
  v_sobra NUMERIC;
  v_sobras JSONB;
  v_retalho_id UUID;
  v_comp NUMERIC := public.estoque_comprimento_barra_impl();
  v_minimo NUMERIC := GREATEST(0, public.cfg_num_impl('estoque.retalho_minimo_cm', 1));
  v_saldo_antes NUMERIC;
  v_usuario TEXT := public.estoque_usuario_atual_impl();
BEGIN
  FOR v_res IN
    SELECT * FROM public.reservas_estoque r
    WHERE r.pedido_id = _pedido_id AND r.status = 'ativa'
    FOR UPDATE
  LOOP
    UPDATE public.reservas_estoque SET status = 'consumida' WHERE id = v_res.id;

    v_saldo_antes := public.estoque_saldo_cm_impl(v_res.produto_id);
    INSERT INTO public.estoque_movimentacoes (
      produto_id, pedido_id, reserva_id, retalho_id, tipo, quantidade_cm, quantidade_barras,
      saldo_anterior_cm, saldo_posterior_cm, usuario, observacao
    ) VALUES (
      v_res.produto_id, _pedido_id, v_res.id, v_res.retalho_id, 'consumo', v_res.comprimento_cm,
      COALESCE(v_res.quantidade_barras, v_res.comprimento_cm / v_comp),
      v_saldo_antes, v_saldo_antes, v_usuario, 'Consumo efetivo'
    );

    v_sobras := v_res.sobras_cm;
    IF v_sobras IS NULL THEN
      -- Reserva antiga: por barra, usa a sobra da última; por retalho, ela já foi gerada na reserva
      v_sobras := CASE WHEN v_res.retalho_id IS NULL AND v_res.comprimento_cm % v_comp > 0
        THEN jsonb_build_array(v_comp - (v_res.comprimento_cm % v_comp))
        ELSE '[]'::jsonb
      END;
    END IF;

    FOR v_sobra IN SELECT s::numeric FROM jsonb_array_elements_text(v_sobras) s LOOP
      CONTINUE WHEN v_sobra <= 0 OR v_sobra < v_minimo;
      v_saldo_antes := public.estoque_saldo_cm_impl(v_res.produto_id);

      INSERT INTO public.retalhos (produto_id, comprimento_cm, origem_pedido_id, observacao)
      VALUES (v_res.produto_id, v_sobra, _pedido_id, 'Sobra de corte')
      RETURNING id INTO v_retalho_id;

      INSERT INTO public.estoque_movimentacoes (
        produto_id, pedido_id, reserva_id, retalho_id, tipo, quantidade_cm, quantidade_barras,
        saldo_anterior_cm, saldo_posterior_cm, usuario, observacao
      ) VALUES (
        v_res.produto_id, _pedido_id, v_res.id, v_retalho_id, 'geracao_retalho', v_sobra, 0,
        v_saldo_antes, public.estoque_saldo_cm_impl(v_res.produto_id), v_usuario, 'Retalho gerado pelo corte'
      );
    END LOOP;
  END LOOP;

  UPDATE public.ordens_producao
  SET status = 'concluida'
  WHERE pedido_id = _pedido_id AND status NOT IN ('concluida', 'cancelada');
END;
$$;

-- 6. Gatilhos: falhas reais agora cancelam a operação em vez de sumirem
CREATE OR REPLACE FUNCTION public.tg_pedidos_estoque()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.estornar_reservas_pedido_impl(OLD.id);
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'orcamento' THEN
    IF TG_OP = 'UPDATE' THEN
      PERFORM public.estornar_reservas_pedido_impl(NEW.id);
    END IF;
  ELSE
    IF TG_OP = 'INSERT' OR OLD.status = 'orcamento' THEN
      PERFORM public.processar_reserva_pedido_impl(NEW.id);
    END IF;
    IF NEW.status IN ('pronto', 'entregue') THEN
      PERFORM public.consumir_reservas_pedido_impl(NEW.id);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tg_pedidos_estoque_delete ON public.pedidos;
CREATE TRIGGER tg_pedidos_estoque_delete
  BEFORE DELETE ON public.pedidos
  FOR EACH ROW EXECUTE FUNCTION public.tg_pedidos_estoque();

CREATE OR REPLACE FUNCTION public.tg_pedido_itens_estoque()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.estornar_reservas_impl(OLD.pedido_id, OLD.id);
    RETURN OLD;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pedidos p
    WHERE p.id = NEW.pedido_id AND p.status IN ('aprovado', 'em_producao')
  ) THEN
    PERFORM public.processar_reserva_pedido_impl(NEW.pedido_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tg_pedido_itens_estoque_delete ON public.pedido_itens;
CREATE TRIGGER tg_pedido_itens_estoque_delete
  BEFORE DELETE ON public.pedido_itens
  FOR EACH ROW EXECUTE FUNCTION public.tg_pedido_itens_estoque();

-- 7. Privilégios: rotinas internas e gatilhos somente `service_role`; wrapper `cfg_num` como antes
DO $$
DECLARE
  v_sig TEXT;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.cfg_num_impl(text,numeric)',
    'public.estoque_comprimento_barra_impl()',
    'public.estoque_usuario_atual_impl()',
    'public.estoque_saldo_cm_impl(uuid)',
    'public.processar_reserva_pedido_impl(uuid)',
    'public.estornar_reservas_impl(uuid,uuid)',
    'public.estornar_reservas_pedido_impl(uuid)',
    'public.consumir_reservas_pedido_impl(uuid)',
    'public.tg_pedidos_estoque()',
    'public.tg_pedido_itens_estoque()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
  END LOOP;

  REVOKE ALL ON FUNCTION public.cfg_num(TEXT, NUMERIC) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.cfg_num(TEXT, NUMERIC) TO authenticated, service_role;
END
$$;
