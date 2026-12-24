import { createServerFn } from "@tanstack/react-start";
import {
  createAdminSupabaseClient,
  createRequestSupabaseClient,
  isSupabaseAdminConfigured,
} from "@/lib/server/adapters/supabase/supabase-client.server";
import { isAuthRequired } from "@/lib/server/auth/auth.context";
import { resolveServerExecutionContext } from "@/lib/server/auth/auth.middleware";
import { requireAnyPermission } from "@/lib/server/auth/authorization";
import { getConfiguredDatabaseProvider } from "@/lib/server/database/database.provider";

/**
 * Resolve `hasActiveAdmin` para diagnóstico sem gerar falso negativo quando `authenticated`
 * não tem privilégio `EXECUTE` em `public.has_any_active_admin()`:
 * 1) Quando `SUPABASE_SERVICE_ROLE_KEY` está configurada, consulta via cliente administrativo;
 * 2) Caso o resultado seja falso/indisponível ou sem `service_role`, avalia via permissões
 *    efetivas (`countActiveAdmins() > 0`), contemplando também gestores com papéis personalizados.
 */
export async function resolveHealthHasActiveAdmin(deps: {
  isAdminConfigured: () => boolean;
  checkViaAdminRpc: () => Promise<boolean | null>;
  countActiveManagers: () => Promise<number>;
}): Promise<boolean> {
  if (deps.isAdminConfigured()) {
    try {
      const rpcResult = await deps.checkViaAdminRpc();
      if (rpcResult === true) {
        return true;
      }
    } catch {
      // Fallback para contagem por permissões efetivas
    }
  }

  return (await deps.countActiveManagers()) > 0;
}

export interface ArchitectureHealthStatus {
  timestamp: string;
  databaseProvider: string;
  authRequired: boolean;
  adminApiConfigured: boolean;
  supabaseReachable: boolean;
  rbacTablesMigrated: boolean;
  rolesCount: number;
  permissionsCount: number;
  hasActiveAdmin: boolean;
  authenticatedUserEmail: string | null;
}

/**
 * Teste controlado e somente leitura (Read-Only) da cadeia completa:
 * Frontend → Service → Server Function → Auth Middleware → Database Provider → Repository → Supabase.
 * Não modifica nenhum dado de produção.
 */
export const checkSystemArchitectureHealthServerFn = createServerFn({
  method: "GET",
  strict: false,
}).handler(async (): Promise<ArchitectureHealthStatus> => {
  const ctx = await resolveServerExecutionContext({ allowAnonymous: false });
  await requireAnyPermission(
    ctx.auth,
    ["usuarios.view", "configuracoes.view", "perfis.view"],
    ctx.repos,
  );
  const provider = getConfiguredDatabaseProvider();

  let supabaseReachable = false;
  try {
    const client = createRequestSupabaseClient(ctx.accessToken);
    const { error } = await client.from("configuracoes_sistema").select("chave").limit(1);
    supabaseReachable = !error;
  } catch {
    supabaseReachable = false;
  }

  const [roles, permissions, hasActiveAdmin] = await Promise.all([
    ctx.repos.roles.list(),
    ctx.repos.permissions.list(),
    resolveHealthHasActiveAdmin({
      isAdminConfigured: isSupabaseAdminConfigured,
      checkViaAdminRpc: async () => {
        const { data, error } = await createAdminSupabaseClient().rpc("has_any_active_admin");
        if (error || typeof data !== "boolean") return null;
        return data;
      },
      countActiveManagers: () => ctx.repos.users.countActiveAdmins(),
    }),
  ]);

  const rbacTablesMigrated = roles.length > 0 && !roles[0]!.id.startsWith("seed-role-");

  return {
    timestamp: new Date().toISOString(),
    databaseProvider: provider,
    authRequired: isAuthRequired(),
    adminApiConfigured: isSupabaseAdminConfigured(),
    supabaseReachable,
    rbacTablesMigrated,
    rolesCount: roles.length,
    permissionsCount: permissions.length,
    hasActiveAdmin,
    authenticatedUserEmail: ctx.auth.email,
  };
});
