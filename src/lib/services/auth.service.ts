/**
 * Serviço de Autenticação Client-Safe (implementa `AuthProviderContract`).
 * Comunica-se exclusivamente com as Server Functions de autenticação (`auth.functions.ts`).
 * Nenhuma tela ou componente conhece detalhes do Supabase Auth.
 */
import { sessionTokenStore } from "@/lib/auth/session-token.store";
import {
  completePasswordResetServerFn,
  getSessionServerFn,
  provisionFirstAdminServerFn,
  refreshSessionServerFn,
  requestPasswordResetServerFn,
  signInServerFn,
  signOutServerFn,
  type CompletePasswordResetInput,
  type SessionStatusResponse,
  type SignInResponse,
} from "@/lib/server/functions/auth.functions";
import {
  checkSystemArchitectureHealthServerFn,
  type ArchitectureHealthStatus,
} from "@/lib/server/functions/health.functions";
import type {
  AppUserWithDetails,
  AuthIdentity,
  AuthProviderContract,
  AuthSession,
  SignInInput,
} from "@/types/auth";

export class ClientAuthProvider implements AuthProviderContract {
  async signIn(input: SignInInput): Promise<AuthSession> {
    const res = await this.signInWithContext(input);
    return res.session;
  }

  async signInWithContext(input: SignInInput): Promise<SignInResponse> {
    const response = await signInServerFn({ data: input });
    sessionTokenStore.set({
      accessToken: response.session.accessToken,
      expiresAt: response.session.expiresAt,
    });
    return response;
  }

  async signOut(): Promise<void> {
    // Limpa o token em RAM imediatamente para bloquear novas requisições privadas durante o logout
    sessionTokenStore.clear();
    try {
      await signOutServerFn();
    } finally {
      sessionTokenStore.clear();
    }
  }

  async getSessionStatus(): Promise<SessionStatusResponse> {
    const status = await getSessionServerFn();
    if (status.accessToken && status.auth.isAuthenticated) {
      const existing = sessionTokenStore.get();
      sessionTokenStore.set({
        accessToken: status.accessToken,
        expiresAt: status.expiresAt ?? existing?.expiresAt ?? null,
      });
    } else if (!status.auth.isAuthenticated) {
      sessionTokenStore.clear();
    }
    return status;
  }

  async getSession(): Promise<AuthSession | null> {
    const status = await this.getSessionStatus();
    if (!status.auth.isAuthenticated || !status.accessToken || !status.auth.providerSubject) {
      return null;
    }

    return {
      accessToken: status.accessToken,
      refreshToken: null,
      expiresAt: status.expiresAt,
      identity: {
        provider: "supabase",
        providerSubject: status.auth.providerSubject,
        email: status.auth.email ?? "",
        name: status.auth.name,
      },
      user: status.user,
    };
  }

  async getCurrentUser(): Promise<AuthIdentity | null> {
    const session = await this.getSession();
    return session?.identity ?? null;
  }

  async refreshSession(): Promise<AuthSession | null> {
    try {
      const response = await refreshSessionServerFn({
        data: {},
      });
      sessionTokenStore.set({
        accessToken: response.session.accessToken,
        expiresAt: response.session.expiresAt,
      });
      return response.session;
    } catch {
      sessionTokenStore.clear();
      return null;
    }
  }

  async requestPasswordReset(email: string): Promise<void> {
    const redirectTo =
      typeof window !== "undefined" ? `${window.location.origin}/reset-password` : undefined;
    await requestPasswordResetServerFn({
      data: { email, redirectTo },
    });
  }

  async completePasswordReset(input: CompletePasswordResetInput): Promise<void> {
    sessionTokenStore.clear();
    await completePasswordResetServerFn({
      data: input,
    });
    sessionTokenStore.clear();
  }

  async provisionFirstAdmin(input: {
    name: string;
    bootstrapSecret: string;
  }): Promise<AppUserWithDetails> {
    return provisionFirstAdminServerFn({ data: input });
  }

  async checkArchitectureHealth(): Promise<ArchitectureHealthStatus> {
    return checkSystemArchitectureHealthServerFn();
  }
}

export const authService = new ClientAuthProvider();
export const authKeys = {
  session: ["auth", "session"] as const,
  health: ["auth", "architecture-health"] as const,
};
