-- ============================================================================
-- MIGRATION INCREMENTAL: Correção de Integridade das RPCs de Produção
-- Data: 2026-12-08
-- Objetivo:
--   1. Corrigir `public.rpc_concluir_item_producao_impl(UUID, BOOLEAN)` para
--      consultar a tabela operacional correta `public.ordem_producao` (em vez
--      da tabela legada `public.ordens_producao`) e bloquear alterações em OPs
--      nos estados `concluida`, `cancelada` e `arquivada`.
--   2. Corrigir `public.rpc_marcar_componente_preparado_impl(UUID, BOOLEAN)`
--      para bloquear alterações em OPs nos estados `concluida`, `cancelada` e
--      `arquivada`.
--   3. Corrigir `public.obter_detalhe_ordem_producao(UUID)` para retornar
--      simultaneamente o campo derivado `para_dia` em `op` e o array ordenado
--      `componentes` em cada item de `opItens`, preservando `SECURITY INVOKER`,
--      `SET search_path = ''` e a verificação RBAC `producao.view`.
--   4. Reafirmar idempotentemente os wrappers RBAC, `SET search_path = ''` e
--      os privilégios estritos de execução (`*_impl` somente `service_role`,
--      wrappers públicos apenas `authenticated` e `service_role`, sem `anon`).
-- ============================================================================

-- 1. Corrigir `public.rpc_marcar_componente_preparado_impl`
CREATE OR REPLACE FUNCTION public.rpc_marcar_componente_preparado_impl(
  p_componente_id UUID,
  p_preparado BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_componente RECORD;
  v_item RECORD;
  v_op RECORD;
  v_pedido_estado JSONB;
  v_usuario_id UUID;
  v_usuario_email TEXT;
  v_correlation_id UUID;
  v_historico_descricao TEXT;
BEGIN
  v_usuario_id := auth.uid();
  SELECT email INTO v_usuario_email FROM auth.users WHERE id = v_usuario_id;
  IF v_usuario_email IS NULL THEN
    v_usuario_email := 'sistema';
  END IF;

  -- Validar componente e adquirir lock
  SELECT * INTO v_componente
  FROM public.ordem_producao_item_componentes
  WHERE id = p_componente_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Componente da Ordem de Produção não encontrado.';
  END IF;

  -- Buscar item, pedido e OP para validar estado ativo antes de qualquer ação
  SELECT * INTO v_item
  FROM public.ordem_producao_itens
  WHERE id = v_componente.ordem_producao_item_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item da Ordem de Produção não encontrado.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.pedidos WHERE id = v_item.pedido_id AND status = 'pronto') THEN
    RAISE EXCEPTION 'Não é permitido alterar itens de um pedido concluído na produção.';
  END IF;

  SELECT * INTO v_op
  FROM public.ordem_producao
  WHERE id = v_item.ordem_producao_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ordem de Produção não encontrada.';
  END IF;

  IF v_op.status IN (
    'concluida'::public.ordem_producao_status,
    'cancelada'::public.ordem_producao_status,
    'arquivada'::public.ordem_producao_status
  ) THEN
    RAISE EXCEPTION 'Não é permitido alterar itens de uma Ordem de Produção concluída, cancelada ou arquivada.';
  END IF;

  -- Idempotência: retornar imediatamente se o estado não mudou (em OP ativa)
  IF v_componente.preparado = p_preparado THEN
    v_pedido_estado := public.calcular_estado_pedido(v_item.pedido_id);
    RETURN jsonb_build_object(
      'item', jsonb_build_object(
        'id', v_item.id,
        'preparado', v_item.preparado,
        'possui_problema', v_item.possui_problema,
        'problema_tipo', v_item.problema_tipo,
        'problema_descricao', v_item.problema_descricao,
        'preparado_em', v_item.preparado_em,
        'preparado_por', v_item.preparado_por,
        'problema_em', v_item.problema_em,
        'problema_por', v_item.problema_por
      ),
      'pedido', v_pedido_estado
    );
  END IF;

  -- 1. Atualizar status do componente
  UPDATE public.ordem_producao_item_componentes
  SET preparado = p_preparado,
      preparado_em = CASE WHEN p_preparado THEN pg_catalog.now() ELSE NULL END,
      preparado_por = CASE WHEN p_preparado THEN v_usuario_id ELSE NULL END,
      updated_at = pg_catalog.now()
  WHERE id = p_componente_id
  RETURNING * INTO v_componente;

  -- 2. Regressão automática: se componente for desmarcado, item pai deixa de estar preparado
  IF NOT p_preparado AND v_item.preparado THEN
    UPDATE public.ordem_producao_itens
    SET preparado = false,
        preparado_em = NULL,
        preparado_por = NULL,
        atualizado_em = pg_catalog.now()
    WHERE id = v_item.id
    RETURNING * INTO v_item;
  END IF;

  -- 3. Registrar histórico semântico
  v_correlation_id := pg_catalog.gen_random_uuid();
  v_historico_descricao := CASE
    WHEN p_preparado THEN pg_catalog.initcap(pg_catalog.lower(v_componente.tipo)) || ' preparado.'
    ELSE pg_catalog.initcap(pg_catalog.lower(v_componente.tipo)) || ' desmarcado.'
  END;

  INSERT INTO public.historico (
    entidade,
    entidade_id,
    usuario,
    acao,
    descricao,
    dados_depois
  ) VALUES (
    'ordem_producao',
    v_item.ordem_producao_id,
    v_usuario_email,
    CASE WHEN p_preparado THEN 'ITEM_PREPARADO'::public.historico_acao ELSE 'ITEM_DESMARCADO'::public.historico_acao END,
    v_historico_descricao,
    jsonb_build_object(
      'schema_version', 1,
      'correlation_id', v_correlation_id,
      'componenteId', v_componente.id,
      'itemId', v_item.id,
      'pedidoId', v_item.pedido_id,
      'tipo', v_componente.tipo,
      'preparado', p_preparado
    )
  );

  -- 4. Calcular estado agregado do pedido
  v_pedido_estado := public.calcular_estado_pedido(v_item.pedido_id);

  RETURN jsonb_build_object(
    'item', jsonb_build_object(
      'id', v_item.id,
      'preparado', v_item.preparado,
      'possui_problema', v_item.possui_problema,
      'problema_tipo', v_item.problema_tipo,
      'problema_descricao', v_item.problema_descricao,
      'preparado_em', v_item.preparado_em,
      'preparado_por', v_item.preparado_por,
      'problema_em', v_item.problema_em,
      'problema_por', v_item.problema_por
    ),
    'pedido', v_pedido_estado
  );
END;
$$;

-- 2. Corrigir `public.rpc_concluir_item_producao_impl` (tabela operacional `public.ordem_producao` + bloqueio em `arquivada`)
CREATE OR REPLACE FUNCTION public.rpc_concluir_item_producao_impl(
  p_ordem_producao_item_id UUID,
  p_pronto BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item RECORD;
  v_op RECORD;
  v_pedido RECORD;
  v_usuario_id UUID;
  v_usuario_email TEXT;
  v_correlation_id UUID;
  v_pedido_estado JSONB;
  v_comp_pendentes INT;
BEGIN
  v_usuario_id := auth.uid();
  SELECT email INTO v_usuario_email FROM auth.users WHERE id = v_usuario_id;
  IF v_usuario_email IS NULL THEN
    v_usuario_email := 'sistema';
  END IF;

  -- Validar item e adquirir lock
  SELECT * INTO v_item
  FROM public.ordem_producao_itens
  WHERE id = p_ordem_producao_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item da Ordem de Produção não encontrado.';
  END IF;

  -- Validar status do pedido
  SELECT * INTO v_pedido
  FROM public.pedidos
  WHERE id = v_item.pedido_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido vinculado ao item da Ordem de Produção não encontrado.';
  END IF;

  IF v_pedido.status = 'pronto' THEN
    RAISE EXCEPTION 'Não é permitido alterar itens de um pedido concluído na produção.';
  END IF;

  -- Validar status da OP na tabela operacional correta `public.ordem_producao`
  SELECT * INTO v_op
  FROM public.ordem_producao
  WHERE id = v_item.ordem_producao_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ordem de Produção não encontrada.';
  END IF;

  IF v_op.status IN (
    'concluida'::public.ordem_producao_status,
    'cancelada'::public.ordem_producao_status,
    'arquivada'::public.ordem_producao_status
  ) THEN
    RAISE EXCEPTION 'Não é permitido alterar itens de uma Ordem de Produção concluída, cancelada ou arquivada.';
  END IF;

  -- Idempotência: retornar imediatamente se o estado não mudou (em OP ativa)
  IF v_item.preparado = p_pronto THEN
    v_pedido_estado := public.calcular_estado_pedido(v_item.pedido_id);
    RETURN jsonb_build_object(
      'item', jsonb_build_object(
        'id', v_item.id,
        'preparado', v_item.preparado,
        'possui_problema', v_item.possui_problema,
        'problema_tipo', v_item.problema_tipo,
        'problema_descricao', v_item.problema_descricao,
        'preparado_em', v_item.preparado_em,
        'preparado_por', v_item.preparado_por,
        'problema_em', v_item.problema_em,
        'problema_por', v_item.problema_por
      ),
      'pedido', v_pedido_estado
    );
  END IF;

  -- Se marcando como pronto, validar que todos os componentes estão preparados
  IF p_pronto THEN
    SELECT COUNT(1) INTO v_comp_pendentes
    FROM public.ordem_producao_item_componentes
    WHERE ordem_producao_item_id = p_ordem_producao_item_id AND preparado = false;

    IF v_comp_pendentes > 0 THEN
      RAISE EXCEPTION 'Não é permitido marcar o produto como pronto enquanto houver componentes pendentes.';
    END IF;

    UPDATE public.ordem_producao_itens
    SET preparado = true,
        preparado_em = pg_catalog.now(),
        preparado_por = v_usuario_id,
        possui_problema = false,
        problema_tipo = NULL,
        problema_descricao = NULL,
        problema_em = NULL,
        problema_por = NULL,
        atualizado_em = pg_catalog.now()
    WHERE id = p_ordem_producao_item_id
    RETURNING * INTO v_item;
  ELSE
    UPDATE public.ordem_producao_itens
    SET preparado = false,
        preparado_em = NULL,
        preparado_por = NULL,
        atualizado_em = pg_catalog.now()
    WHERE id = p_ordem_producao_item_id
    RETURNING * INTO v_item;
  END IF;

  -- Registrar histórico semântico
  v_correlation_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.historico (
    entidade,
    entidade_id,
    usuario,
    acao,
    descricao,
    dados_depois
  ) VALUES (
    'ordem_producao',
    v_item.ordem_producao_id,
    v_usuario_email,
    CASE WHEN p_pronto THEN 'ITEM_PREPARADO'::public.historico_acao ELSE 'ITEM_DESMARCADO'::public.historico_acao END,
    CASE WHEN p_pronto THEN 'Produto marcado como pronto.' ELSE 'Produto voltou para pendente.' END,
    jsonb_build_object(
      'schema_version', 1,
      'correlation_id', v_correlation_id,
      'itemId', v_item.id,
      'pedidoId', v_item.pedido_id,
      'preparado', p_pronto
    )
  );

  -- Calcular estado agregado do pedido
  v_pedido_estado := public.calcular_estado_pedido(v_item.pedido_id);

  RETURN jsonb_build_object(
    'item', jsonb_build_object(
      'id', v_item.id,
      'preparado', v_item.preparado,
      'possui_problema', v_item.possui_problema,
      'problema_tipo', v_item.problema_tipo,
      'problema_descricao', v_item.problema_descricao,
      'preparado_em', v_item.preparado_em,
      'preparado_por', v_item.preparado_por,
      'problema_em', v_item.problema_em,
      'problema_por', v_item.problema_por
    ),
    'pedido', v_pedido_estado
  );
END;
$$;

-- 3. Reafirmar wrappers públicos RBAC (preservando assinaturas e permissões)
CREATE OR REPLACE FUNCTION public.rpc_marcar_componente_preparado(
  p_componente_id UUID,
  p_preparado BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.assert_current_user_has_any_permission(ARRAY['producao.prepare_component']);
  RETURN public.rpc_marcar_componente_preparado_impl(p_componente_id, p_preparado);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_concluir_item_producao(
  p_ordem_producao_item_id UUID,
  p_pronto BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.assert_current_user_has_any_permission(ARRAY['producao.complete_item']);
  RETURN public.rpc_concluir_item_producao_impl(p_ordem_producao_item_id, p_pronto);
END;
$$;

-- 4. Corrigir `public.obter_detalhe_ordem_producao` (preservar `para_dia` + `componentes` + RBAC + `SECURITY INVOKER`)
CREATE OR REPLACE FUNCTION public.obter_detalhe_ordem_producao(p_ordem_producao_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_op JSONB;
  v_pedidos JSONB;
  v_op_itens JSONB;
  v_historico JSONB;
  v_total_itens INT;
  v_total_qtd INT;
BEGIN
  PERFORM public.assert_current_user_has_any_permission(ARRAY['producao.view']);

  -- Fetch OP details, preserving derived `para_dia`
  SELECT to_jsonb(o) || jsonb_build_object(
    'para_dia', (
      SELECT MIN(p.data_entrega_prevista)
      FROM public.pedidos p
      WHERE p.ordem_producao_id = o.id
    )
  )
  INTO v_op
  FROM public.ordem_producao o
  WHERE o.id = p_ordem_producao_id;

  IF v_op IS NULL THEN
    RETURN NULL;
  END IF;

  -- Fetch associated Pedidos (decorating each with derived flags)
  SELECT jsonb_agg(
    to_jsonb(p) || jsonb_build_object(
      'cliente', to_jsonb(c),
      'itens', (
        SELECT jsonb_agg(to_jsonb(it))
        FROM public.pedido_itens it
        WHERE it.pedido_id = p.id
      ),
      'pagamentos', COALESCE((
        SELECT jsonb_agg(to_jsonb(pag))
        FROM public.pagamentos pag
        WHERE pag.pedido_id = p.id
      ), '[]'::jsonb),
      -- Derived state (all items prepared, none have problems, total > 0)
      'pedido_pronto', (SELECT (public.calcular_estado_pedido(p.id) ->> 'pedido_pronto')::BOOLEAN),
      -- Persisted state (status is 'pronto')
      'pedido_concluido', (p.status = 'pronto')
    )
  ) INTO v_pedidos
  FROM public.pedidos p
  LEFT JOIN public.clientes c ON p.cliente_id = c.id
  WHERE p.ordem_producao_id = p_ordem_producao_id;

  -- Fetch item tracking statuses decorated with ordered components
  SELECT jsonb_agg(
    to_jsonb(oi) || jsonb_build_object(
      'componentes', COALESCE((
        SELECT jsonb_agg(to_jsonb(comp))
        FROM (
          SELECT *
          FROM public.ordem_producao_item_componentes
          WHERE ordem_producao_item_id = oi.id
          ORDER BY ordem ASC
        ) comp
      ), '[]'::jsonb)
    )
  ) INTO v_op_itens
  FROM public.ordem_producao_itens oi
  WHERE oi.ordem_producao_id = p_ordem_producao_id;

  -- Fetch chronological history
  SELECT jsonb_agg(to_jsonb(h)) INTO v_historico
  FROM (
    SELECT *
    FROM public.historico
    WHERE entidade = 'ordem_producao' AND entidade_id = p_ordem_producao_id
    ORDER BY created_at ASC
  ) h;

  -- Calculate global aggregates
  SELECT COALESCE(COUNT(1), 0), COALESCE(SUM((it.metadados->>'quantidade')::INT), 0)
  INTO v_total_itens, v_total_qtd
  FROM public.ordem_producao_itens oi
  JOIN public.pedido_itens it ON oi.item_pedido_id = it.id
  WHERE oi.ordem_producao_id = p_ordem_producao_id;

  RETURN jsonb_build_object(
    'op', v_op,
    'pedidos', COALESCE(v_pedidos, '[]'::jsonb),
    'opItens', COALESCE(v_op_itens, '[]'::jsonb),
    'itensCount', v_total_itens,
    'quantidadesCount', v_total_qtd,
    'historico', COALESCE(v_historico, '[]'::jsonb)
  );
END;
$$;

-- 5. Reafirmar privilégios estritos de execução de forma idempotente
REVOKE ALL ON FUNCTION public.rpc_marcar_componente_preparado_impl(UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_concluir_item_producao_impl(UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_marcar_componente_preparado(UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rpc_concluir_item_producao(UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.obter_detalhe_ordem_producao(UUID) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.rpc_marcar_componente_preparado_impl(UUID, BOOLEAN) FROM anon;
    REVOKE ALL ON FUNCTION public.rpc_concluir_item_producao_impl(UUID, BOOLEAN) FROM anon;
    REVOKE ALL ON FUNCTION public.rpc_marcar_componente_preparado(UUID, BOOLEAN) FROM anon;
    REVOKE ALL ON FUNCTION public.rpc_concluir_item_producao(UUID, BOOLEAN) FROM anon;
    REVOKE ALL ON FUNCTION public.obter_detalhe_ordem_producao(UUID) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.rpc_marcar_componente_preparado_impl(UUID, BOOLEAN) FROM authenticated;
    REVOKE ALL ON FUNCTION public.rpc_concluir_item_producao_impl(UUID, BOOLEAN) FROM authenticated;
    GRANT EXECUTE ON FUNCTION public.rpc_marcar_componente_preparado(UUID, BOOLEAN) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.rpc_concluir_item_producao(UUID, BOOLEAN) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.obter_detalhe_ordem_producao(UUID) TO authenticated;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.rpc_marcar_componente_preparado_impl(UUID, BOOLEAN) TO service_role;
    GRANT EXECUTE ON FUNCTION public.rpc_concluir_item_producao_impl(UUID, BOOLEAN) TO service_role;
    GRANT EXECUTE ON FUNCTION public.rpc_marcar_componente_preparado(UUID, BOOLEAN) TO service_role;
    GRANT EXECUTE ON FUNCTION public.rpc_concluir_item_producao(UUID, BOOLEAN) TO service_role;
    GRANT EXECUTE ON FUNCTION public.obter_detalhe_ordem_producao(UUID) TO service_role;
  END IF;
END
$$;
