-- ============================================================================
-- MIGRATION INCREMENTAL: Remoção do Bypass Administrativo Hardcoded no RBAC
-- Data: 2026-12-07
-- Objetivo:
--   1. Garantir de forma idempotente que o perfil `admin` possua TODAS as
--      permissões cadastradas em `public.permissions` vinculadas via
--      `public.role_permissions`.
--   2. Atualizar `public.app_user_has_permission(UUID, TEXT)` para avaliar
--      EXCLUSIVAMENTE as permissões efetivas atribuídas em `role_permissions`
--      para papéis ativos (`r.active = true`), removendo o atalho hardcoded
--      `r.code = 'admin' OR ...` e `cr.code = 'admin' OR ...`.
--   3. Preservar os privilégios estritos de execução (`service_role` apenas para
--      a sobrecarga de 2 argumentos).
-- ============================================================================

-- 1. Garantir idempotentemente todas as permissões do catálogo no perfil `admin`
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.code = 'admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- 2. Função `app_user_has_permission(UUID, TEXT)` estritamente baseada em `role_permissions`
CREATE OR REPLACE FUNCTION public.app_user_has_permission(
  p_user_id UUID,
  p_permission_code TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_claims_raw   TEXT;
  v_caller_role  TEXT;
  v_current_uid  UUID;
BEGIN
  IF p_user_id IS NULL OR NULLIF(btrim(COALESCE(p_permission_code, '')), '') IS NULL THEN
    RETURN FALSE;
  END IF;

  v_claims_raw := NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true), '')), '');
  v_caller_role := lower(
    btrim(
      COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE WHEN v_claims_raw IS NOT NULL THEN COALESCE(v_claims_raw::jsonb ->> 'role', '') ELSE '' END,
        ''
      )
    )
  );
  v_current_uid := public.current_app_user_id();

  -- Proteção contra consulta arbitrária de permissões de terceiros (estritamente via role_permissions)
  IF v_caller_role IN ('anon', 'authenticated')
     AND (v_current_uid IS NULL OR p_user_id IS DISTINCT FROM v_current_uid) THEN
    IF v_current_uid IS NULL OR NOT EXISTS (
      SELECT 1
      FROM public.app_users cu
      JOIN public.user_roles cur ON cur.user_id = cu.id
      JOIN public.roles cr ON cr.id = cur.role_id
      JOIN public.role_permissions crp ON crp.role_id = cr.id
      JOIN public.permissions cp ON cp.id = crp.permission_id
      WHERE cu.id = v_current_uid
        AND cu.status = 'active'
        AND cr.active = true
        AND cp.code IN ('usuarios.view', 'roles.manage')
    ) THEN
      RAISE EXCEPTION 'Acesso negado: não é permitido consultar permissões de outro usuário.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.app_users u WHERE u.id = p_user_id AND u.status = 'active'
  ) THEN
    RETURN FALSE;
  END IF;

  -- Avaliação estrita por permissões efetivas via role_permissions (sem atalho por nome de papel)
  RETURN EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.roles r ON r.id = ur.role_id
    JOIN public.role_permissions rp ON rp.role_id = r.id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE ur.user_id = p_user_id
      AND r.active = true
      AND p.code = p_permission_code
  );
END;
$$;

-- 3. Reafirmar privilégios estritos de forma idempotente
REVOKE ALL ON FUNCTION public.app_user_has_permission(UUID, TEXT) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.app_user_has_permission(UUID, TEXT) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.app_user_has_permission(UUID, TEXT) FROM authenticated;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.app_user_has_permission(UUID, TEXT) TO service_role;
  END IF;
END
$$;
