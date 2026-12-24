-- ============================================================================
-- MIGRATION INCREMENTAL: Predefinições do Sistema
-- Data: 2026-12-24
-- Objetivo:
--   1. Cadastrar as predefinições que estavam fixas no código (sem sobrescrever valores salvos).
--   2. Permitir que os perfis operacionais LEIAM as chaves usadas em suas telas
--      (o Atendimento não conseguia ler `pagamentos.max_parcelas`).
--   3. Unificar o estoque mínimo dos perfis de moldura em `estoque_minimo_barras`.
--   4. Ajustar o rótulo de `pedidos.cancel` e remover a tabela de diagnóstico `inspect_func_result`.
-- Os padrões abaixo espelham `src/lib/config/system-settings.ts`.
-- ============================================================================

INSERT INTO public.configuracoes_sistema (chave, valor, descricao) VALUES
  ('empresa.nome', '"Molduraria"'::jsonb, 'Nome da empresa em PDFs e mensagens'),
  ('empresa.telefone', '""'::jsonb, 'Telefone da empresa no PDF'),
  ('empresa.endereco', '""'::jsonb, 'Endereço da empresa no PDF'),
  ('empresa.cnpj', '""'::jsonb, 'CNPJ da empresa no PDF'),
  ('pedidos.prazo_entrega_dias', '15'::jsonb, 'Prazo de entrega sugerido em novos pedidos (dias)'),
  ('pagamentos.max_parcelas', '6'::jsonb, 'Quantidade máxima de parcelas no crédito parcelado (1 a 12)'),
  ('pagamentos.desconto_maximo_percentual', '100'::jsonb, 'Desconto máximo permitido no pedido (%)'),
  ('calculadora.chapa_largura_cm', '100'::jsonb, 'Largura da chapa de passe-partout (cm)'),
  ('calculadora.chapa_altura_cm', '80'::jsonb, 'Altura da chapa de passe-partout (cm)'),
  ('estoque.retalho_minimo_cm', '1'::jsonb, 'Menor sobra (cm) que vira retalho')
ON CONFLICT (chave) DO NOTHING;

DROP POLICY IF EXISTS "configuracoes_sistema_select_policy" ON public.configuracoes_sistema;
CREATE POLICY "configuracoes_sistema_select_policy" ON public.configuracoes_sistema FOR SELECT
  USING (
    public.app_user_has_permission('configuracoes.view')
    OR (
      chave IN (
        'estoque.comprimento_barra_cm',
        'estoque.perda_corte_percentual',
        'estoque.estoque_minimo_barras_default',
        'estoque.retalho_minimo_cm',
        'pagamentos.max_parcelas',
        'pagamentos.desconto_maximo_percentual',
        'pedidos.prazo_entrega_dias',
        'calculadora.chapa_largura_cm',
        'calculadora.chapa_altura_cm',
        'empresa.nome',
        'empresa.telefone',
        'empresa.endereco',
        'empresa.cnpj'
      )
      AND (
        public.app_user_has_permission('estoque.view')
        OR public.app_user_has_permission('produtos.view')
        OR public.app_user_has_permission('pedidos.view')
        OR public.app_user_has_permission('orcamentos.view')
        OR public.app_user_has_permission('producao.view')
      )
    )
  );

UPDATE public.produtos
SET estoque_minimo_barras = estoque_minimo
WHERE tipo = 'perfil_moldura' AND COALESCE(estoque_minimo_barras, 0) = 0 AND estoque_minimo > 0;

UPDATE public.permissions
SET name = 'Reverter Aprovação',
    description = 'Permite reverter a aprovação e retornar o pedido para Orçamento.'
WHERE code = 'pedidos.cancel';

DROP TABLE IF EXISTS public.inspect_func_result;
