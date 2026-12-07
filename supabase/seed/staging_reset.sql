-- ============================================================================
-- ART FRAME HUB — Reset SQL do Ambiente STAGING (Supabase & PostgreSQL Local)
-- ============================================================================
-- ATENÇÃO: Execute EXCLUSIVAMENTE no banco de dados de STAGING/HOMOLOGAÇÃO.
-- NUNCA execute este script em produção.
-- Preserva schema, migrations, configuracoes_sistema, roles, permissions e role_permissions.
-- ============================================================================

BEGIN;

DELETE FROM public.ordem_producao_itens;
DELETE FROM public.ordens_producao;
DELETE FROM public.notificacoes_whatsapp;
DELETE FROM public.pagamentos;
DELETE FROM public.reservas_estoque;
DELETE FROM public.estoque_movimentacoes;
DELETE FROM public.retalhos;
DELETE FROM public.pedido_itens;
DELETE FROM public.pedidos;
DELETE FROM public.ordem_producao;
DELETE FROM public.orcamento_itens;
DELETE FROM public.orcamentos;
DELETE FROM public.historico;
DELETE FROM public.importacoes;
DELETE FROM public.produtos;
DELETE FROM public.clientes;
DELETE FROM public.auth_audit_log;

COMMIT;
