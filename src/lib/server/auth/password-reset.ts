/**
 * Módulo somente de servidor. Fica fora de `functions/` porque o bundle do cliente mantém o que
 * os arquivos `*.functions.ts` exportam, e a proteção de imports do build rejeita `server/**`.
 */
import { z } from "zod";
import { validatePasswordStrength, type RecoveryCredentials } from "@/lib/auth/password-recovery";
import type { supabaseServerAuthAdapter } from "@/lib/server/adapters/supabase/auth.adapter";
import type { getDatabaseRepositories } from "@/lib/server/database/database.provider";
import { ForbiddenError, ValidationError } from "@/lib/server/errors/app-error";
import type { AppUserWithDetails } from "@/types/auth";

const recoveryCredentialsSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("token_hash"),
    tokenHash: z.string().trim().min(1, "Token de recuperação ausente."),
  }),
  z.object({
    mode: z.literal("recovery_tokens"),
    accessToken: z.string().trim().min(1, "Token de recuperação ausente."),
    refreshToken: z.string().trim().min(1, "Token de renovação de recuperação ausente."),
  }),
]);

export const completePasswordResetSchema = z.object({
  credentials: recoveryCredentialsSchema,
  newPassword: z.string().min(1, "Informe a nova senha."),
  confirmPassword: z.string().min(1, "Confirme a nova senha."),
});

export interface CompletePasswordResetInput {
  credentials: RecoveryCredentials;
  newPassword: string;
  confirmPassword: string;
}

export interface CompletePasswordResetDeps {
  verifyRecoveryCredentials: typeof supabaseServerAuthAdapter.verifyRecoveryCredentials;
  updatePasswordWithRecoverySession: typeof supabaseServerAuthAdapter.updatePasswordWithRecoverySession;
  revokeRecoverySession: typeof supabaseServerAuthAdapter.revokeRecoverySession;
  findInternalUser: (params: {
    accessToken: string;
    provider: string;
    providerSubject: string;
    email: string;
  }) => Promise<Pick<AppUserWithDetails, "id" | "email" | "status"> | null>;
  writeAuditLog: (
    accessToken: string,
    input: Parameters<ReturnType<typeof getDatabaseRepositories>["auth"]["writeAuditLog"]>[0],
  ) => Promise<void>;
  clearCookies: () => void;
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * Orquestração server-side isolada e testável para conclusão segura da redefinição de senha.
 * - Valida força e confirmação da senha no servidor.
 * - Valida o token de recuperação contra o Supabase Auth (rejeitando inválidos, expirados,
 *   reutilizados ou incompatíveis).
 * - Bloqueia usuários inativos, suspensos ou sem cadastro interno em `app_users`.
 * - Encerra a sessão temporária de recuperação e limpa cookies operacionais (nunca cria sessão).
 * - Registra auditoria `PASSWORD_RESET_COMPLETED` sem dados sensíveis.
 */
export async function executeCompletePasswordReset(
  input: CompletePasswordResetInput,
  deps: CompletePasswordResetDeps,
): Promise<{ success: true }> {
  const parsed = completePasswordResetSchema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues[0]?.message ?? "Dados de redefinição inválidos.");
  }

  const { credentials, newPassword, confirmPassword } = parsed.data;

  if (newPassword !== confirmPassword) {
    throw new ValidationError("A confirmação de senha não confere com a nova senha.");
  }

  const strength = validatePasswordStrength(newPassword);
  if (!strength.valid) {
    throw new ValidationError(
      strength.errors[0] ?? "A nova senha não atende aos requisitos mínimos.",
    );
  }

  const recoverySession = await deps.verifyRecoveryCredentials(credentials);

  try {
    const internalUser = await deps.findInternalUser({
      accessToken: recoverySession.accessToken,
      provider: recoverySession.identity.provider,
      providerSubject: recoverySession.identity.providerSubject,
      email: recoverySession.identity.email,
    });

    if (!internalUser) {
      await deps.revokeRecoverySession(recoverySession.accessToken, recoverySession.refreshToken);
      deps.clearCookies();
      await deps.writeAuditLog(recoverySession.accessToken, {
        user_id: null,
        actor_user_id: null,
        event_type: "UNAUTHORIZED_ACCESS",
        description: `Redefinição de senha bloqueada: conta "${recoverySession.identity.email}" não possui cadastro interno em app_users.`,
        ip_address: deps.ipAddress,
        user_agent: deps.userAgent,
        metadata: {
          email: recoverySession.identity.email,
          reason: "missing_app_user",
        },
      });
      throw new ForbiddenError(
        "Sua conta não possui cadastro interno ativo no Art Frame Hub. Entre em contato com o administrador.",
      );
    }

    if (internalUser.status === "inactive" || internalUser.status === "suspended") {
      await deps.revokeRecoverySession(recoverySession.accessToken, recoverySession.refreshToken);
      deps.clearCookies();
      await deps.writeAuditLog(recoverySession.accessToken, {
        user_id: internalUser.id,
        actor_user_id: internalUser.id,
        event_type: "UNAUTHORIZED_ACCESS",
        description: `Redefinição de senha bloqueada: usuário "${internalUser.email}" com status "${internalUser.status}".`,
        ip_address: deps.ipAddress,
        user_agent: deps.userAgent,
        metadata: {
          email: internalUser.email,
          status: internalUser.status,
          reason: "inactive_or_suspended_user",
        },
      });
      throw new ForbiddenError(
        "Sua conta de usuário está desativada ou suspensa. Não é possível redefinir a senha.",
      );
    }

    await deps.updatePasswordWithRecoverySession({
      accessToken: recoverySession.accessToken,
      refreshToken: recoverySession.refreshToken,
      newPassword,
    });

    // Garante ausência de cookies operacionais após a redefinição (exige login normal)
    deps.clearCookies();

    await deps.writeAuditLog(recoverySession.accessToken, {
      user_id: internalUser.id,
      actor_user_id: internalUser.id,
      event_type: "PASSWORD_RESET_COMPLETED",
      description: `Senha redefinida com sucesso via fluxo de recuperação para "${internalUser.email}".`,
      ip_address: deps.ipAddress,
      user_agent: deps.userAgent,
      metadata: {
        email: internalUser.email,
        provider: recoverySession.identity.provider,
        method: credentials.mode,
      },
    });

    return { success: true };
  } catch (err) {
    deps.clearCookies();
    throw err;
  }
}
