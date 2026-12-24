/**
 * Módulo somente de servidor. Fica fora de `functions/` porque o bundle do cliente mantém o que
 * os arquivos `*.functions.ts` exportam, e a proteção de imports do build rejeita `server/**`.
 */
import type { ExternalAuthSyncResult } from "@/lib/server/adapters/supabase/auth.adapter";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/server/errors/app-error";
import type { AppUserStatus, AppUserWithDetails } from "@/types/auth";

export interface SetUserStatusServerResponse {
  user: AppUserWithDetails;
  externalSync: ExternalAuthSyncResult;
  partial: boolean;
  warning?: string;
}

const inFlightUserStatusUpdates = new Set<string>();

function hasUserManagementCapability(user: AppUserWithDetails): boolean {
  return (
    user.permissions.includes("usuarios.deactivate") && user.permissions.includes("usuarios.update")
  );
}

export interface ExecuteSetUserStatusDeps {
  actorUserId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  getUserById: (id: string) => Promise<AppUserWithDetails | null>;
  listActiveUsers: () => Promise<AppUserWithDetails[]>;
  setInternalStatus: (
    id: string,
    status: AppUserStatus,
    actorUserId?: string | null,
  ) => Promise<AppUserWithDetails>;
  syncExternalUserBanStatus: (params: {
    providerSubjects: string[];
    banned: boolean;
  }) => Promise<ExternalAuthSyncResult>;
  writeAuditLog: (input: {
    user_id: string | null;
    actor_user_id: string | null;
    event_type: string;
    description: string;
    ip_address: string | null;
    user_agent: string | null;
    metadata?: Record<string, unknown>;
  }) => Promise<void>;
}

/**
 * Orquestração server-side de alteração de status de usuário com:
 * 1) Trava de concorrência por usuário;
 * 2) Proteção contra autodesativação e contra desativação do último gestor ativo de usuários;
 * 3) Atualização primária em `app_users` (bloqueio imediato no backend e na RLS);
 * 4) Sincronização de ban/unban em TODAS as identidades Supabase vinculadas;
 * 5) Sinalização explícita de conclusão parcial se a API administrativa do Auth falhar.
 */
export async function executeSetUserStatus(
  input: { id: string; status: AppUserStatus },
  deps: ExecuteSetUserStatusDeps,
): Promise<SetUserStatusServerResponse> {
  if (inFlightUserStatusUpdates.has(input.id)) {
    throw new ConflictError(
      "Já existe uma atualização de status em andamento para este usuário. Aguarde a conclusão.",
    );
  }

  inFlightUserStatusUpdates.add(input.id);
  try {
    const target = await deps.getUserById(input.id);
    if (!target) {
      throw new NotFoundError("Usuário não encontrado.");
    }

    const willDeactivate = input.status !== "active";

    if (deps.actorUserId && deps.actorUserId === input.id && willDeactivate) {
      throw new ValidationError("Você não pode desativar ou suspender sua própria conta.");
    }

    if (target.status === "active" && willDeactivate && hasUserManagementCapability(target)) {
      const activeUsers = await deps.listActiveUsers();
      const remainingManagers = activeUsers.filter(
        (u) => u.id !== target.id && u.status === "active" && hasUserManagementCapability(u),
      );
      if (remainingManagers.length === 0) {
        throw new ValidationError(
          "Operação bloqueada: não é permitido desativar o último usuário ativo com permissões administrativas de gestão de usuários.",
        );
      }
    }

    // 1. Atualiza primeiro em `app_users` (bloqueio imediato no backend e na RLS)
    const updated = await deps.setInternalStatus(input.id, input.status, deps.actorUserId);

    // 2. Sincroniza banimento/desbloqueio para todas as identidades Supabase vinculadas
    const supabaseSubjects = updated.identities
      .filter((identity) => identity.provider === "supabase")
      .map((identity) => identity.provider_subject);

    const shouldSyncExternal =
      input.status === "inactive" || input.status === "suspended" || input.status === "active";
    const shouldBan = input.status === "inactive" || input.status === "suspended";

    let externalSync: ExternalAuthSyncResult = {
      status: "skipped",
      totalIdentities: supabaseSubjects.length,
      syncedCount: 0,
      failedCount: 0,
    };

    if (shouldSyncExternal && supabaseSubjects.length > 0) {
      try {
        externalSync = await deps.syncExternalUserBanStatus({
          providerSubjects: supabaseSubjects,
          banned: shouldBan,
        });
      } catch (err) {
        externalSync = {
          status: "partial",
          totalIdentities: supabaseSubjects.length,
          syncedCount: 0,
          failedCount: supabaseSubjects.length,
          notice: shouldBan
            ? "Usuário bloqueado internamente em app_users (backend e RLS), mas ocorreu falha de rede ao sincronizar o banimento no Supabase Auth."
            : "Usuário reativado internamente em app_users, mas ocorreu falha de rede ao remover o banimento no Supabase Auth.",
        };
        console.error(
          "[UsersFunctions] Erro inesperado ao sincronizar status externo:",
          (err as Error)?.message ?? "erro desconhecido",
        );
      }
    }

    const partial = externalSync.status === "partial";
    const isActivating = input.status === "active";

    await deps.writeAuditLog({
      user_id: updated.id,
      actor_user_id: deps.actorUserId,
      event_type: isActivating ? "USER_ACTIVATED" : "USER_DEACTIVATED",
      description: partial
        ? `Status do usuário "${updated.name}" (${updated.email}) alterado para "${updated.status}" com sincronização externa parcial.`
        : `Status do usuário "${updated.name}" (${updated.email}) alterado para "${updated.status}".`,
      ip_address: deps.ipAddress,
      user_agent: deps.userAgent,
      metadata: {
        status: updated.status,
        external_sync_status: externalSync.status,
        external_identities_total: externalSync.totalIdentities,
        external_identities_synced: externalSync.syncedCount,
        external_identities_failed: externalSync.failedCount,
        partial,
      },
    });

    return {
      user: updated,
      externalSync,
      partial,
      warning: partial ? externalSync.notice : undefined,
    };
  } finally {
    inFlightUserStatusUpdates.delete(input.id);
  }
}
