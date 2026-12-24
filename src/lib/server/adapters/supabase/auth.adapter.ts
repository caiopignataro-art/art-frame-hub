import {
  isVerifiedJwtCompatibleWithRecovery,
  type RecoveryCredentials,
} from "@/lib/auth/password-recovery";
import { UnauthorizedError, ValidationError } from "@/lib/server/errors/app-error";
import { mapSupabaseError } from "@/lib/server/errors/supabase-error.mapper";
import {
  assertExternalIntegrationAllowed,
  checkExternalIntegration,
} from "@/lib/server/guards/external-integrations.guard";
import type { AuthIdentity, SignInInput } from "@/types/auth";
import {
  createAdminSupabaseClient,
  createRequestSupabaseClient,
  isSupabaseAdminConfigured,
} from "./supabase-client.server";

export interface RawProviderSession {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  identity: AuthIdentity;
}

export interface ProvisionExternalUserResult {
  provisioned: boolean;
  providerSubject: string | null;
  notice?: string;
}

export interface ExternalAuthSyncResult {
  status: "synced" | "partial" | "skipped";
  totalIdentities: number;
  syncedCount: number;
  failedCount: number;
  notice?: string;
}

/**
 * Adapter Server-Side de Autenticação usando Supabase Auth.
 * Isolado na camada de infraestrutura para futura substituição por LocalAuthAdapter (PostgreSQL).
 */
export class SupabaseServerAuthAdapter {
  readonly providerName = "supabase" as const;

  async verifyAccessToken(accessToken: string): Promise<AuthIdentity> {
    const clean = accessToken.trim();
    if (!clean) {
      throw new UnauthorizedError("Token de autenticação não fornecido.");
    }

    const client = createRequestSupabaseClient(clean);
    const { data, error } = await client.auth.getUser(clean);

    if (error || !data?.user) {
      throw new UnauthorizedError("Sessão inválida ou expirada. Faça login novamente.");
    }

    const user = data.user;
    if (!user.id) {
      throw new UnauthorizedError("Identificador do usuário ausente no token.");
    }

    const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
    const rawName =
      (typeof meta.name === "string" && meta.name) ||
      (typeof meta.full_name === "string" && meta.full_name) ||
      null;

    return {
      provider: this.providerName,
      providerSubject: user.id,
      email: (user.email ?? "").toLowerCase(),
      name: rawName,
      emailVerified: Boolean(user.email_confirmed_at || user.confirmed_at),
    };
  }

  async signInWithPassword(input: SignInInput): Promise<RawProviderSession> {
    const email = input.email.trim().toLowerCase();
    const password = input.password;

    if (!email || !password) {
      throw new ValidationError("Informe seu e-mail e sua senha.");
    }

    const client = createRequestSupabaseClient();
    const { data, error } = await client.auth.signInWithPassword({
      email,
      password,
    });

    if (error || !data.session || !data.user) {
      throw mapSupabaseError(error, "E-mail ou senha inválidos.");
    }

    const meta = (data.user.user_metadata ?? {}) as Record<string, unknown>;
    const rawName =
      (typeof meta.name === "string" && meta.name) ||
      (typeof meta.full_name === "string" && meta.full_name) ||
      null;

    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token ?? null,
      expiresAt: data.session.expires_at ?? null,
      identity: {
        provider: this.providerName,
        providerSubject: data.user.id,
        email: (data.user.email ?? email).toLowerCase(),
        name: rawName,
        emailVerified: Boolean(data.user.email_confirmed_at || data.user.confirmed_at),
      },
    };
  }

  async refreshSession(refreshToken: string): Promise<RawProviderSession> {
    const clean = refreshToken.trim();
    if (!clean) {
      throw new UnauthorizedError("Refresh token não informado.");
    }

    const client = createRequestSupabaseClient();
    const { data, error } = await client.auth.refreshSession({
      refresh_token: clean,
    });

    if (error || !data.session || !data.user) {
      throw new UnauthorizedError("Não foi possível renovar a sessão. Faça login novamente.");
    }

    const meta = (data.user.user_metadata ?? {}) as Record<string, unknown>;
    const rawName =
      (typeof meta.name === "string" && meta.name) ||
      (typeof meta.full_name === "string" && meta.full_name) ||
      null;

    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token ?? null,
      expiresAt: data.session.expires_at ?? null,
      identity: {
        provider: this.providerName,
        providerSubject: data.user.id,
        email: (data.user.email ?? "").toLowerCase(),
        name: rawName,
        emailVerified: Boolean(data.user.email_confirmed_at || data.user.confirmed_at),
      },
    };
  }

  async signOut(accessToken?: string | null): Promise<void> {
    if (!accessToken) return;
    const client = createRequestSupabaseClient(accessToken);
    await client.auth.signOut();
  }

  async requestPasswordReset(email: string, redirectTo?: string): Promise<void> {
    assertExternalIntegrationAllowed("email");

    const normalized = email.trim().toLowerCase();
    if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      throw new ValidationError("Informe um endereço de e-mail válido para recuperação de senha.");
    }

    const client = createRequestSupabaseClient();
    const { error } = await client.auth.resetPasswordForEmail(
      normalized,
      redirectTo ? { redirectTo } : undefined,
    );

    if (error) {
      throw mapSupabaseError(error, "Não foi possível enviar o e-mail de recuperação de senha.");
    }
  }

  /**
   * Valida credenciais de recuperação no servidor contra o Supabase Auth.
   * Rejeita tokens inválidos, expirados, reutilizados ou que não pertençam ao fluxo de recovery.
   */
  async verifyRecoveryCredentials(credentials: RecoveryCredentials): Promise<RawProviderSession> {
    const client = createRequestSupabaseClient();

    if (credentials.mode === "token_hash") {
      const cleanHash = credentials.tokenHash.trim();
      if (!cleanHash) {
        throw new UnauthorizedError("Token de recuperação ausente ou inválido.");
      }

      const { data, error } = await client.auth.verifyOtp({
        token_hash: cleanHash,
        type: "recovery",
      });

      if (error || !data.session || !data.user) {
        throw new UnauthorizedError(
          "Link de recuperação inválido, expirado ou já utilizado. Solicite um novo link.",
        );
      }

      const meta = (data.user.user_metadata ?? {}) as Record<string, unknown>;
      const rawName =
        (typeof meta.name === "string" && meta.name) ||
        (typeof meta.full_name === "string" && meta.full_name) ||
        null;

      return {
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token ?? null,
        expiresAt: data.session.expires_at ?? null,
        identity: {
          provider: this.providerName,
          providerSubject: data.user.id,
          email: (data.user.email ?? "").toLowerCase(),
          name: rawName,
          emailVerified: Boolean(data.user.email_confirmed_at || data.user.confirmed_at),
        },
      };
    }

    const cleanAccess = credentials.accessToken.trim();
    const cleanRefresh = credentials.refreshToken.trim();
    if (!cleanAccess || !cleanRefresh) {
      throw new UnauthorizedError("Credenciais de recuperação ausentes ou inválidas.");
    }

    const { data: sessionData, error: sessionErr } = await client.auth.setSession({
      access_token: cleanAccess,
      refresh_token: cleanRefresh,
    });

    if (sessionErr || !sessionData.session || !sessionData.user) {
      throw new UnauthorizedError(
        "Link de recuperação inválido, expirado ou já utilizado. Solicite um novo link.",
      );
    }

    const verifiedAccessToken = sessionData.session.access_token;
    const { data: userData, error: userErr } = await client.auth.getUser(verifiedAccessToken);
    if (userErr || !userData.user) {
      throw new UnauthorizedError(
        "Link de recuperação inválido, expirado ou já utilizado. Solicite um novo link.",
      );
    }

    if (!isVerifiedJwtCompatibleWithRecovery(verifiedAccessToken)) {
      await this.revokeRecoverySession(verifiedAccessToken);
      throw new UnauthorizedError(
        "O token informado não é compatível com o fluxo de recuperação de senha.",
      );
    }

    const meta = (userData.user.user_metadata ?? {}) as Record<string, unknown>;
    const rawName =
      (typeof meta.name === "string" && meta.name) ||
      (typeof meta.full_name === "string" && meta.full_name) ||
      null;

    return {
      accessToken: verifiedAccessToken,
      refreshToken: sessionData.session.refresh_token ?? null,
      expiresAt: sessionData.session.expires_at ?? null,
      identity: {
        provider: this.providerName,
        providerSubject: userData.user.id,
        email: (userData.user.email ?? "").toLowerCase(),
        name: rawName,
        emailVerified: Boolean(userData.user.email_confirmed_at || userData.user.confirmed_at),
      },
    };
  }

  /**
   * Atualiza a senha usando a sessão temporária de recuperação e encerra imediatamente essa sessão.
   */
  async updatePasswordWithRecoverySession(params: {
    accessToken: string;
    refreshToken?: string | null;
    newPassword: string;
  }): Promise<void> {
    const client = createRequestSupabaseClient(params.accessToken);

    if (params.refreshToken) {
      const { error: setErr } = await client.auth.setSession({
        access_token: params.accessToken,
        refresh_token: params.refreshToken,
      });
      if (setErr) {
        throw new UnauthorizedError(
          "Sessão de recuperação expirada ou já utilizada. Solicite um novo link.",
        );
      }
    }

    const { error: updateErr } = await client.auth.updateUser({
      password: params.newPassword,
    });

    if (updateErr) {
      throw mapSupabaseError(updateErr, "Não foi possível atualizar a senha.");
    }

    await this.revokeRecoverySession(params.accessToken, params.refreshToken);
  }

  /**
   * Encerra a sessão temporária de recuperação no Supabase Auth (melhor esforço).
   */
  async revokeRecoverySession(
    accessToken?: string | null,
    refreshToken?: string | null,
  ): Promise<void> {
    if (!accessToken) return;
    try {
      const client = createRequestSupabaseClient(accessToken);
      if (refreshToken) {
        await client.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken,
        });
      }
      await client.auth.signOut({ scope: "global" });
    } catch {
      try {
        const fallbackClient = createRequestSupabaseClient(accessToken);
        await fallbackClient.auth.signOut();
      } catch {
        // Ignora falha secundária de encerramento de sessão temporária
      }
    }
  }

  /**
   * Provisiona ou convida o usuário no Supabase Auth via Admin API, exclusivamente no servidor.
   * Nunca expõe `SUPABASE_SERVICE_ROLE_KEY` ao cliente nem faz fallback para cadastro público.
   */
  async provisionExternalIdentity(params: {
    email: string;
    name: string;
    password?: string;
    sendInvite?: boolean;
  }): Promise<ProvisionExternalUserResult> {
    if (!isSupabaseAdminConfigured()) {
      return {
        provisioned: false,
        providerSubject: null,
        notice:
          "Cadastro interno concluído em app_users. O provisionamento/convite automático no Supabase Auth requer a variável SUPABASE_SERVICE_ROLE_KEY configurada no servidor (caso o usuário já possua credencial no Supabase Auth, o vínculo ocorrerá automaticamente no primeiro login).",
      };
    }

    const adminClient = createAdminSupabaseClient();
    const email = params.email.trim().toLowerCase();

    if (params.password && params.password.trim().length >= 6) {
      const { data, error } = await adminClient.auth.admin.createUser({
        email,
        password: params.password,
        email_confirm: true,
        user_metadata: { name: params.name.trim() },
      });

      if (error) {
        throw mapSupabaseError(
          error,
          "Falha ao provisionar credencial do usuário no provedor de autenticação.",
        );
      }

      return {
        provisioned: true,
        providerSubject: data.user?.id ?? null,
      };
    }

    const emailCheck = checkExternalIntegration("email");
    if (emailCheck.blocked) {
      return {
        provisioned: false,
        providerSubject: null,
        notice:
          "Modo STAGING: envio de convite por e-mail externo bloqueado. Para provisionar credenciais em STAGING sem disparar e-mails, defina uma senha explícita (mínimo 6 caracteres) ou execute o seed de STAGING.",
      };
    }

    const { data, error } = await adminClient.auth.admin.inviteUserByEmail(email, {
      data: { name: params.name.trim() },
    });

    if (error) {
      throw mapSupabaseError(
        error,
        "Falha ao enviar convite de acesso pelo provedor de autenticação.",
      );
    }

    return {
      provisioned: true,
      providerSubject: data.user?.id ?? null,
    };
  }

  /**
   * Sincroniza bloqueio (`ban_duration: "876000h"`) ou desbloqueio (`ban_duration: "none"`)
   * no Supabase Auth via `auth.admin.updateUserById` para todas as identidades vinculadas.
   * Nunca lança exceção para não reverter o bloqueio interno já aplicado em `app_users`;
   * falhas são sinalizadas explicitamente com `status: "partial"`.
   */
  async syncExternalUserBanStatus(params: {
    providerSubjects: string[];
    banned: boolean;
  }): Promise<ExternalAuthSyncResult> {
    const uniqueSubjects = Array.from(
      new Set(params.providerSubjects.map((s) => s.trim()).filter((s) => s.length > 0)),
    );

    if (uniqueSubjects.length === 0) {
      return {
        status: "skipped",
        totalIdentities: 0,
        syncedCount: 0,
        failedCount: 0,
      };
    }

    if (!isSupabaseAdminConfigured()) {
      return {
        status: "partial",
        totalIdentities: uniqueSubjects.length,
        syncedCount: 0,
        failedCount: uniqueSubjects.length,
        notice: params.banned
          ? "Usuário bloqueado internamente em app_users (backend e RLS), mas SUPABASE_SERVICE_ROLE_KEY não está configurada para aplicar o banimento externo no Supabase Auth."
          : "Usuário reativado internamente em app_users, mas SUPABASE_SERVICE_ROLE_KEY não está configurada para remover eventual banimento externo no Supabase Auth.",
      };
    }

    const adminClient = createAdminSupabaseClient();
    const banDuration = params.banned ? "876000h" : "none";
    let syncedCount = 0;
    let failedCount = 0;

    for (const subject of uniqueSubjects) {
      try {
        const { error } = await adminClient.auth.admin.updateUserById(subject, {
          ban_duration: banDuration,
        });
        if (error) {
          failedCount += 1;
          console.error(
            `[AuthAdapter] Falha ao sincronizar ban_duration="${banDuration}" para identidade externa:`,
            error.message,
          );
        } else {
          syncedCount += 1;
        }
      } catch (err) {
        failedCount += 1;
        console.error(
          `[AuthAdapter] Erro de rede ao sincronizar ban_duration="${banDuration}" no Supabase Auth:`,
          (err as Error)?.message ?? "erro desconhecido",
        );
      }
    }

    if (failedCount > 0) {
      return {
        status: "partial",
        totalIdentities: uniqueSubjects.length,
        syncedCount,
        failedCount,
        notice: params.banned
          ? `Usuário bloqueado internamente em app_users (acesso bloqueado no backend e RLS), porém ${failedCount} de ${uniqueSubjects.length} identidade(s) externa(s) não pôde(puderam) ser banida(s) no Supabase Auth.`
          : `Usuário reativado internamente em app_users, porém ${failedCount} de ${uniqueSubjects.length} identidade(s) externa(s) não pôde(puderam) ter o banimento removido no Supabase Auth.`,
      };
    }

    return {
      status: "synced",
      totalIdentities: uniqueSubjects.length,
      syncedCount,
      failedCount: 0,
    };
  }
}

export const supabaseServerAuthAdapter = new SupabaseServerAuthAdapter();
