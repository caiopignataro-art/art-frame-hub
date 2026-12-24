-- ============================================================================
-- MIGRATION INCREMENTAL: Correção da mensagem de erro em `rpc_arquivar_ordem_producao`
-- Data: 2026-12-07
-- Objetivo:
--   Corrigir a mensagem de exceção em `public.rpc_arquivar_ordem_producao(UUID)`
--   para mencionar "arquivar" em vez de "concluir" quando a OP já estiver cancelada,
--   preservando integralmente a validação RBAC e os privilégios EXECUTE.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.rpc_arquivar_ordem_producao(p_ordem_producao_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status public.ordem_producao_status;
  v_usuario TEXT;
BEGIN
  PERFORM public.assert_current_user_has_any_permission(ARRAY['producao.archive_order', 'producao.update']);

  SELECT status
    INTO v_status
  FROM public.ordem_producao
  WHERE id = p_ordem_producao_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ordem de Produção não encontrada.' USING ERRCODE = 'P0001';
  END IF;

  IF v_status = 'cancelada' THEN
    RAISE EXCEPTION 'Não é possível arquivar uma Ordem de Produção cancelada.' USING ERRCODE = 'P0001';
  END IF;

  IF v_status = 'aberta' AND EXISTS (
    SELECT 1
    FROM public.pedidos p
    WHERE p.ordem_producao_id = p_ordem_producao_id
      AND p.status = 'em_producao'
  ) THEN
    RAISE EXCEPTION 'Não é permitido arquivar uma Ordem de Produção ativa contendo pedidos em andamento.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.ordem_producao
  SET status = 'arquivada'
  WHERE id = p_ordem_producao_id;

  SELECT email INTO v_usuario
  FROM public.app_users
  WHERE id = public.current_app_user_id();

  INSERT INTO public.historico (entidade, entidade_id, usuario, acao, descricao)
  VALUES (
    'ordem_producao',
    p_ordem_producao_id,
    COALESCE(v_usuario, 'sistema'),
    'status_alterado',
    'Ordem de Produção arquivada.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_arquivar_ordem_producao(UUID) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.rpc_arquivar_ordem_producao(UUID) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.rpc_arquivar_ordem_producao(UUID) TO authenticated;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.rpc_arquivar_ordem_producao(UUID) TO service_role;
  END IF;
END
$$;
