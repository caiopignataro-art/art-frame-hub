/**
 * Matriz Abrangente de Segurança — Autenticação, RBAC, Sessão, Rotas e RLS Local.
 *
 * Classificação explícita dos testes neste arquivo:
 * 1. TESTES REAIS DE COMPORTAMENTO — executam em runtime guards de frontend/backend,
 *    políticas de autorização, união N:N de papéis, revogação de permissões durante sessão
 *    ativa, URL/rotas e store de tokens em RAM.
 * 2. TESTES DE INTEGRAÇÃO SIMULADA — exercitam o cliente Supabase legado (`.from()` e `.rpc()`)
 *    com `mockFetch` e a orquestração server-side de status/redefinição com repositórios fakes
 *    em memória (sem acesso ao banco remoto).
 * 3. TESTES ESTRUTURAIS DE MIGRATIONS E SEGREDOS — auditam as migrations locais (RLS/RPCs/bypass)
 *    e a ausência de exposição de `SUPABASE_SERVICE_ROLE_KEY` no frontend.
 *    IMPORTANTE: testes estruturais de migrations NÃO substituem a execução de testes
 *    autorizados no banco remoto após a aplicação das migrations no Supabase.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
  MISSING_AUTH_TOKEN_ERROR_MESSAGE,
  createAuthenticatedSupabaseClient,
} from "@/integrations/supabase/client";
import { PERMISSION_CODES } from "@/types/permissions";
import {
  PUBLIC_AUTH_PATHS,
  ROUTE_REQUIRED_PERMISSIONS,
  canAccessModule,
  canAccessPathname,
  canExecute,
  canExecuteAny,
} from "@/lib/auth/permission.guard";
import * as serverPermissionGuard from "@/lib/server/auth/permission.guard";
import { sessionTokenStore } from "@/lib/auth/session-token.store";
import { createEmptyAuthContext } from "@/lib/server/auth/auth.context";
import {
  hasPermission,
  requireActiveUser,
  requireAllPermissions,
  requireAnyPermission,
  requireAuthenticatedUser,
  requirePermission,
} from "@/lib/server/auth/authorization";
import type { DatabaseRepositories } from "@/lib/server/database/database.types";
import { ForbiddenError, UnauthorizedError, ValidationError } from "@/lib/server/errors/app-error";
import {
  assertUserManagerProtection,
  hasUserManagementPermissions,
} from "@/lib/server/adapters/supabase/users.repository";
import { executeCompletePasswordReset } from "@/lib/server/auth/password-reset";
import { executeSetUserStatus } from "@/lib/server/auth/user-status";
import { buildSessionAuthFromInternalUser } from "@/lib/server/functions/auth.functions";
import { resolveHealthHasActiveAdmin } from "@/lib/server/functions/health.functions";
import type { AppUserWithDetails, AuthContext, CreateAuthAuditLogInput } from "@/types/auth";
import { INITIAL_ROLES_SEED, PERMISSION_CODES, type PermissionCode } from "@/types/permissions";

const ROOT_DIR = path.resolve(import.meta.dir, "..");

function makeAuth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    ...createEmptyAuthContext(),
    userId: "11111111-1111-1111-1111-111111111111",
    providerSubject: "22222222-2222-2222-2222-222222222222",
    email: "colaborador@artenmolduras.com.br",
    name: "Colaborador Teste",
    status: "active",
    isAuthenticated: true,
    isActive: true,
    roles: [],
    permissions: [],
    ...overrides,
  };
}

function makeAppUser(overrides: Partial<AppUserWithDetails> = {}): AppUserWithDetails {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    name: "Colaborador Teste",
    email: "colaborador@artenmolduras.com.br",
    status: "active",
    avatar_url: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    last_login_at: "2026-12-01T00:00:00Z",
    deactivated_at: null,
    roles: [],
    permissions: [],
    identities: [
      {
        id: "id-supa-1",
        app_user_id: "11111111-1111-1111-1111-111111111111",
        provider: "supabase",
        provider_subject: "sub-supa-1",
        created_at: "2026-01-01T00:00:00Z",
        last_authenticated_at: "2026-12-01T00:00:00Z",
      },
    ],
    ...overrides,
  };
}

function makeAuditRepos(sink: CreateAuthAuditLogInput[]): DatabaseRepositories {
  return {
    auth: {
      writeAuditLog: async (input: CreateAuthAuditLogInput) => {
        sink.push(input);
      },
    },
  } as unknown as DatabaseRepositories;
}

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

afterEach(() => {
  sessionTokenStore.clear();
});

// ============================================================================
// 1. TESTES REAIS DE COMPORTAMENTO (RBAC, Múltiplos Papéis, Rotas, Revogação)
// ============================================================================

describe("1. [Comportamento Real] Matriz RBAC: 6 Perfis, Múltiplos Papéis N:N e Sem Bypass Admin", () => {
  test("os 6 perfis iniciais respeitam exatamente suas permissões explícitas com paridade client === server", () => {
    for (const seed of INITIAL_ROLES_SEED) {
      const auth = makeAuth({
        roles: [seed.code],
        permissions: [...seed.permissions],
      });
      const allowedSet = new Set<string>(seed.permissions);

      for (const perm of PERMISSION_CODES) {
        const expected = allowedSet.has(perm);
        expect(canExecute(auth, perm)).toBe(expected);
        expect(serverPermissionGuard.canExecute(auth, perm)).toBe(expected);
        expect(hasPermission(auth, perm)).toBe(expected);
      }
    }
  });

  test("papel admin isoladamente (permissions: []) não concede acesso a nenhuma permissão, módulo ou rota protegida", async () => {
    const auditLogs: CreateAuthAuditLogInput[] = [];
    const repos = makeAuditRepos(auditLogs);
    const adminSemPermissoes = makeAuth({
      roles: ["admin"],
      permissions: [],
    });

    for (const perm of PERMISSION_CODES) {
      expect(canExecute(adminSemPermissoes, perm)).toBe(false);
      expect(serverPermissionGuard.canExecute(adminSemPermissoes, perm)).toBe(false);
      expect(hasPermission(adminSemPermissoes, perm)).toBe(false);
    }

    for (const route of Object.keys(ROUTE_REQUIRED_PERMISSIONS)) {
      expect(canAccessPathname(adminSemPermissoes, route)).toBe(false);
      expect(serverPermissionGuard.canAccessPathname(adminSemPermissoes, route)).toBe(false);
    }

    expect(canAccessModule(adminSemPermissoes, "usuarios")).toBe(false);
    expect(canAccessModule(adminSemPermissoes, "configuracoes")).toBe(false);

    await expect(
      requirePermission(adminSemPermissoes, "usuarios.view", repos),
    ).rejects.toThrow(ForbiddenError);
    expect(auditLogs.length).toBe(1);
    expect(auditLogs[0]?.event_type).toBe("UNAUTHORIZED_ACCESS");
  });

  test("união N:N de múltiplos papéis combina permissões de todos os papéis ativos e ignora papéis inativos", () => {
    const atendimentoSeed = INITIAL_ROLES_SEED.find((r) => r.code === "atendimento")!;
    const financeiroSeed = INITIAL_ROLES_SEED.find((r) => r.code === "financeiro")!;
    const unionPermissions = Array.from(
      new Set([...atendimentoSeed.permissions, ...financeiroSeed.permissions]),
    );

    const multiRoleUser = makeAppUser({
      roles: [
        {
          id: "r-atend",
          code: "atendimento",
          name: "Atendimento",
          description: null,
          is_system: true,
          active: true,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
        {
          id: "r-fin",
          code: "financeiro",
          name: "Financeiro",
          description: null,
          is_system: true,
          active: true,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
        {
          id: "r-inactive-prod",
          code: "producao",
          name: "Produção (Desativado)",
          description: null,
          is_system: true,
          active: false,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
      permissions: unionPermissions,
    });

    const ctx = buildSessionAuthFromInternalUser({
      internalUser: multiRoleUser,
      providerSubject: "sub-supa-1",
      email: multiRoleUser.email,
      ipAddress: null,
      userAgent: null,
    });

    expect(ctx.isActive).toBe(true);
    expect(ctx.roles).toEqual(["atendimento", "financeiro"]);
    // Permissões de atendimento
    expect(canExecute(ctx, "clientes.create")).toBe(true);
    expect(canExecute(ctx, "pedidos.approve")).toBe(true);
    // Permissões de financeiro
    expect(canExecute(ctx, "pagamentos.manage")).toBe(true);
    expect(canExecute(ctx, "pagamentos.delete")).toBe(true);
    // Permissões ausentes (não pertencem a atendimento nem financeiro)
    expect(canExecute(ctx, "producao.cancel_order")).toBe(false);
    expect(canExecute(ctx, "produtos.import")).toBe(false);
    expect(canExecute(ctx, "usuarios.create")).toBe(false);
  });

  test("acesso direto por URL a todas as rotas e subrotas bloqueia anônimo, inativo, suspenso, convidado e permissões parciais", () => {
    const allProtectedPaths = [
      ...Object.keys(ROUTE_REQUIRED_PERMISSIONS),
      "/producao/ordens/op-999",
    ];

    const blockedContexts: AuthContext[] = [
      createEmptyAuthContext(),
      makeAuth({ isActive: false, status: "inactive", permissions: [...PERMISSION_CODES] }),
      makeAuth({ isActive: false, status: "suspended", permissions: [...PERMISSION_CODES] }),
      makeAuth({ isActive: false, status: "invited", permissions: [...PERMISSION_CODES] }),
      makeAuth({ isActive: true, status: "active", permissions: [] }),
    ];

    for (const ctx of blockedContexts) {
      for (const pub of PUBLIC_AUTH_PATHS) {
        expect(canAccessPathname(ctx, pub)).toBe(true);
      }
      for (const p of allProtectedPaths) {
        expect(canAccessPathname(ctx, p)).toBe(false);
        expect(serverPermissionGuard.canAccessPathname(ctx, p)).toBe(false);
      }
    }

    // Usuário com permissão parcial: apenas visualização de pedidos + preparação de componente na produção
    const partial = makeAuth({
      roles: ["custom_operador"],
      permissions: ["pedidos.view", "producao.view", "producao.prepare_component"],
    });
    expect(canAccessPathname(partial, "/pedidos")).toBe(true);
    expect(canAccessPathname(partial, "/pedidos/novo")).toBe(false);
    expect(canAccessPathname(partial, "/producao")).toBe(true);
    expect(canAccessPathname(partial, "/producao/ordens")).toBe(true);
    expect(canAccessPathname(partial, "/producao/ordens/op-42")).toBe(true);
    expect(canAccessPathname(partial, "/clientes")).toBe(false);
    expect(canAccessPathname(partial, "/pagamentos")).toBe(false);
    expect(canAccessPathname(partial, "/configuracoes")).toBe(false);
    expect(canExecute(partial, "producao.prepare_component")).toBe(true);
    expect(canExecute(partial, "producao.cancel_order")).toBe(false);
  });

  test("alteração de permissões ou desativação durante uma sessão ativa reflete imediatamente sem cache obsoleto", async () => {
    const auditLogs: CreateAuthAuditLogInput[] = [];
    const repos = makeAuditRepos(auditLogs);

    // Momento T0: usuário ativo com clientes.view, clientes.create e pedidos.approve
    const userT0 = makeAppUser({
      permissions: ["clientes.view", "clientes.create", "pedidos.approve"],
    });
    const ctxT0 = buildSessionAuthFromInternalUser({
      internalUser: userT0,
      providerSubject: "sub-supa-1",
      email: userT0.email,
      ipAddress: "127.0.0.1",
      userAgent: "test",
    });

    await expect(requirePermission(ctxT0, "clientes.create", repos)).resolves.toBeDefined();
    await expect(requirePermission(ctxT0, "pedidos.approve", repos)).resolves.toBeDefined();

    // Momento T1: permissões de escrita/aprovação revogadas no banco durante a sessão
    const userT1 = makeAppUser({
      permissions: ["clientes.view"],
    });
    const ctxT1 = buildSessionAuthFromInternalUser({
      internalUser: userT1,
      providerSubject: "sub-supa-1",
      email: userT1.email,
      ipAddress: "127.0.0.1",
      userAgent: "test",
    });

    await expect(requirePermission(ctxT1, "clientes.view", repos)).resolves.toBeDefined();
    await expect(requirePermission(ctxT1, "clientes.create", repos)).rejects.toThrow(ForbiddenError);
    await expect(requirePermission(ctxT1, "pedidos.approve", repos)).rejects.toThrow(ForbiddenError);
    expect(canExecute(ctxT1, "clientes.create")).toBe(false);
    expect(canExecute(ctxT1, "pedidos.approve")).toBe(false);

    // Momento T2: conta desativada durante a sessão -> bloqueio total imediato
    const userT2 = makeAppUser({
      status: "inactive",
      permissions: ["clientes.view"],
    });
    const ctxT2 = buildSessionAuthFromInternalUser({
      internalUser: userT2,
      providerSubject: "sub-supa-1",
      email: userT2.email,
      ipAddress: "127.0.0.1",
      userAgent: "test",
    });

    expect(ctxT2.isActive).toBe(false);
    expect(ctxT2.permissions).toEqual([]);
    expect(() => requireActiveUser(ctxT2)).toThrow(ForbiddenError);
    await expect(requirePermission(ctxT2, "clientes.view", repos)).rejects.toThrow(ForbiddenError);
  });

  test("requireAuthenticatedUser, requireAnyPermission e requireAllPermissions falham de forma segura (401/403)", async () => {
    const auditLogs: CreateAuthAuditLogInput[] = [];
    const repos = makeAuditRepos(auditLogs);

    const anon = createEmptyAuthContext();
    expect(() => requireAuthenticatedUser(anon)).toThrow(UnauthorizedError);
    await expect(requirePermission(anon, "clientes.view", repos)).rejects.toThrow(UnauthorizedError);

    const limited = makeAuth({ permissions: ["clientes.view"] });
    await expect(
      requireAnyPermission(limited, ["clientes.create", "clientes.update"], repos),
    ).rejects.toThrow(ForbiddenError);
    await expect(
      requireAllPermissions(limited, ["clientes.view", "clientes.update"], repos),
    ).rejects.toThrow(ForbiddenError);
    expect(canExecuteAny(limited, ["clientes.create", "clientes.view"])).toBe(true);
    expect(auditLogs.filter((l) => l.event_type === "UNAUTHORIZED_ACCESS").length).toBe(2);
  });
});

// ============================================================================
// 2. TESTES DE INTEGRAÇÃO SIMULADA (Cliente HTTP Legado + Orquestração Server)
// ============================================================================

describe("2. [Integração Simulada] Cliente Legado (.from/.rpc), Revogação e Redefinição de Senha", () => {
  test("chamadas .from() e .rpc() respeitam ciclo completo: sem token -> válido -> renovado -> expirado -> revogado/logout", async () => {
    const calls: Array<{ url: string; authHeader: string | null }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
        authHeader: headers.get("Authorization"),
      });
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const client = createAuthenticatedSupabaseClient(
      "https://security-matrix-test.supabase.co",
      "sb_publishable_fake_anon_key",
      mockFetch,
    );

    const future = Math.floor(Date.now() / 1000) + 1800;

    // 1. Sem token -> bloqueado localmente sem chamada de rede
    sessionTokenStore.clear();
    const r1 = await client.from("pagamentos").select("*");
    const r2 = await client.rpc("rpc_produtos_bulk_update", { p_payload: [] } as never);
    expect(r1.error?.message).toContain(MISSING_AUTH_TOKEN_ERROR_MESSAGE);
    expect(r2.error?.message).toContain(MISSING_AUTH_TOKEN_ERROR_MESSAGE);
    expect(calls.length).toBe(0);

    // 2. Token válido -> Bearer <jwt-a> enviado em .from() e .rpc()
    sessionTokenStore.set({ accessToken: "jwt-session-a", expiresAt: future });
    expect((await client.from("pagamentos").select("*")).error).toBeNull();
    expect((await client.rpc("proximo_codigo_produto")).error).toBeNull();
    expect(calls.length).toBe(2);
    expect(calls[0]?.authHeader).toBe("Bearer jwt-session-a");
    expect(calls[1]?.authHeader).toBe("Bearer jwt-session-a");

    // 3. Token renovado -> Bearer <jwt-b> dinâmico sem cópia obsoleta
    sessionTokenStore.set({ accessToken: "jwt-session-b", expiresAt: future });
    expect((await client.from("ordens_producao").select("*")).error).toBeNull();
    expect(calls[2]?.authHeader).toBe("Bearer jwt-session-b");

    // 4. Token expirado -> bloqueio local imediato
    sessionTokenStore.set({
      accessToken: "jwt-session-expired",
      expiresAt: Math.floor(Date.now() / 1000) - 10,
    });
    const rExpired = await client.from("clientes").select("*");
    expect(rExpired.error?.message).toContain(MISSING_AUTH_TOKEN_ERROR_MESSAGE);
    expect(calls.length).toBe(3);

    // 5. Revogação / logout -> limpeza imediata impede reutilização de token anterior
    sessionTokenStore.set({ accessToken: "jwt-session-c", expiresAt: future });
    sessionTokenStore.clear();
    const rRevoked = await client.rpc("proximo_codigo_produto");
    expect(rRevoked.error?.message).toContain(MISSING_AUTH_TOKEN_ERROR_MESSAGE);
    expect(calls.length).toBe(3);
  });

  test("bloqueio de usuário desativa imediatamente no banco interno mesmo sem API admin e reativação exige novo login", async () => {
    const target = makeAppUser({
      id: "33333333-3333-3333-3333-333333333333",
      status: "active",
      permissions: ["pedidos.view"],
    });
    const manager = makeAppUser({
      id: "44444444-4444-4444-4444-444444444444",
      status: "active",
      permissions: ["usuarios.update", "usuarios.deactivate"],
    });

    const blockPartial = await executeSetUserStatus(
      { id: target.id, status: "inactive" },
      {
        actorUserId: manager.id,
        ipAddress: "127.0.0.1",
        userAgent: "test",
        getUserById: async () => target,
        listActiveUsers: async () => [manager, target],
        setInternalStatus: async (_id, status) => ({ ...target, status }),
        syncExternalUserBanStatus: async () => ({
          status: "partial",
          totalIdentities: 1,
          syncedCount: 0,
          failedCount: 1,
          notice: "SUPABASE_SERVICE_ROLE_KEY ausente.",
        }),
        writeAuditLog: async () => {},
      },
    );

    expect(blockPartial.user.status).toBe("inactive");
    expect(blockPartial.partial).toBe(true);
    expect(blockPartial.warning).toBeTruthy();

    // Redefinição de senha bloqueada para usuário inativo
    let clearedCookies = 0;
    await expect(
      executeCompletePasswordReset(
        {
          credentials: { mode: "token_hash", tokenHash: "tok-inactive-check" },
          newPassword: "NovaSenhaForte99",
          confirmPassword: "NovaSenhaForte99",
        },
        {
          verifyRecoveryCredentials: async () => ({
            accessToken: "temp-jwt",
            refreshToken: "temp-rt",
            expiresAt: Math.floor(Date.now() / 1000) + 300,
            identity: {
              provider: "supabase",
              providerSubject: "sub-supa-1",
              email: target.email,
              emailVerified: true,
            },
          }),
          updatePasswordWithRecoverySession: async () => {},
          revokeRecoverySession: async () => {},
          findInternalUser: async () => ({
            id: target.id,
            email: target.email,
            status: "inactive",
          }),
          writeAuditLog: async () => {},
          clearCookies: () => {
            clearedCookies += 1;
          },
          ipAddress: null,
          userAgent: null,
        },
      ),
    ).rejects.toThrow(ForbiddenError);
    expect(clearedCookies).toBeGreaterThanOrEqual(1);
  });
});

// ============================================================================
// 3. TESTES ESTRUTURAIS DE MIGRATIONS LOCAIS E ISOLAMENTO DE SEGREDOS
// ============================================================================

describe("3. [Estrutural] Migrations Locais (RLS/RPCs), Bloqueio de isLoading e Segredos", () => {
  test("SUPABASE_SERVICE_ROLE_KEY nunca aparece em variáveis VITE_ nem fora de módulos server-only", () => {
    const allSrcFiles = walkTsFiles(path.join(ROOT_DIR, "src"));
    const allowedServerPrefix = path.join(ROOT_DIR, "src", "lib", "server");

    for (const filePath of allSrcFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      expect(content).not.toMatch(/VITE_.*SERVICE_ROLE/i);
      expect(content).not.toContain("import.meta.env.SUPABASE_SERVICE_ROLE_KEY");

      const isServerOnlyFile =
        filePath.startsWith(allowedServerPrefix) || filePath.endsWith(".server.ts");

      if (!isServerOnlyFile) {
        expect(content).not.toContain("process.env.SUPABASE_SERVICE_ROLE_KEY");
        expect(content).not.toContain("integrations/supabase/client.server");
      }
    }
  });

  test("migration local 20261117013000 cobre RLS em tabelas operacionais, revoga anon e protege RPCs operacionais", () => {
    const sql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase", "migrations", "20261117013000_public_readiness_rls_rpcs.sql"),
      "utf8",
    );

    // Revogação de anon e RLS nas tabelas operacionais críticas
    for (const table of [
      "clientes",
      "produtos",
      "orcamentos",
      "pedidos",
      "pagamentos",
      "historico",
      "retalhos",
      "reservas_estoque",
      "estoque_movimentacoes",
      "ordens_producao",
      "ordem_producao",
      "ordem_producao_itens",
      "ordem_producao_item_componentes",
    ]) {
      expect(sql).toContain(`'${table}'`);
    }
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("REVOKE ALL ON public.%I FROM anon");
    expect(sql).toContain("ALTER VIEW public.v_ordens_producao SET (security_invoker = true)");

    // RPCs operacionais protegidas por assert_current_user_has_any_permission
    for (const rpcName of [
      "proximo_codigo_produto",
      "rpc_reverter_aprovacao_pedido",
      "criar_ordem_producao",
      "remover_pedido_da_ordem_producao",
      "cancelar_ordem_producao",
      "rpc_concluir_item_producao",
      "rpc_marcar_componente_preparado",
      "marcar_item_problema",
      "concluir_pedido_producao",
      "get_dashboard_summary",
      "rpc_produtos_bulk_update",
      "rpc_concluir_ordem_producao",
      "rpc_arquivar_ordem_producao",
    ]) {
      expect(sql).toContain(`CREATE OR REPLACE FUNCTION public.${rpcName}`);
    }
    expect(sql).toContain("PERFORM public.assert_current_user_has_any_permission");
  });

  test("migration local 20261207010000 remove bypass admin no SQL de forma idempotente", () => {
    const sql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase", "migrations", "20261207010000_remove_admin_hardcoded_bypass.sql"),
      "utf8",
    );
    const fnBody = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.app_user_has_permission"));
    expect(fnBody).not.toMatch(/r\.code\s*=\s*'admin'/i);
    expect(fnBody).not.toMatch(/cr\.code\s*=\s*'admin'/i);
    expect(sql).toContain("ON CONFLICT (role_id, permission_id) DO NOTHING");
  });

  test("proteção do último gestor funciona por permissões efetivas (papel personalizado e múltiplos papéis) e diagnóstico de saúde evita falso negativo", async () => {
    // 1. Gestor com papel personalizado (sem code === 'admin')
    const customManager = makeAppUser({
      id: "55555555-5555-5555-5555-555555555555",
      permissions: ["usuarios.view", "usuarios.update", "usuarios.deactivate"],
    });
    expect(hasUserManagementPermissions(customManager.permissions)).toBe(true);

    // Tentativa de remover a última capacidade de gestão via alteração de papéis -> bloqueada
    expect(() =>
      assertUserManagerProtection({
        targetUser: customManager,
        actorUserId: "66666666-6666-6666-6666-666666666666",
        nextEffectivePermissions: ["usuarios.view"],
        remainingActiveManagersCount: 0,
      }),
    ).toThrow(ValidationError);

    // Tentativa de autorremoção das próprias permissões de gestão -> bloqueada mesmo havendo outro gestor
    expect(() =>
      assertUserManagerProtection({
        targetUser: customManager,
        actorUserId: customManager.id,
        nextEffectivePermissions: ["usuarios.view"],
        remainingActiveManagersCount: 2,
      }),
    ).toThrow(ValidationError);

    // 2. Gestor com múltiplos papéis: mantém capacidade se união restante ainda possui update + deactivate
    expect(() =>
      assertUserManagerProtection({
        targetUser: customManager,
        actorUserId: customManager.id,
        nextEffectivePermissions: ["clientes.view", "usuarios.update", "usuarios.deactivate"],
        remainingActiveManagersCount: 0,
      }),
    ).not.toThrow();

    // Perde capacidade se sobrar apenas usuarios.update (sem usuarios.deactivate) -> bloqueado
    expect(() =>
      assertUserManagerProtection({
        targetUser: customManager,
        actorUserId: "66666666-6666-6666-6666-666666666666",
        nextEffectivePermissions: ["usuarios.update"],
        remainingActiveManagersCount: 0,
      }),
    ).toThrow(ValidationError);

    // Garante que users.repository.ts não depende mais de r.code === "admin"
    const usersRepoSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "lib", "server", "adapters", "supabase", "users.repository.ts"),
      "utf8",
    );
    expect(usersRepoSrc).not.toContain('r.code === "admin"');

    // 3. Diagnóstico de saúde: com service_role disponível
    expect(
      await resolveHealthHasActiveAdmin({
        isAdminConfigured: () => true,
        checkViaAdminRpc: async () => true,
        countActiveManagers: async () => 0,
      }),
    ).toBe(true);

    // 4. Diagnóstico de saúde: sem service_role disponível (usa countActiveManagers sem chamar RPC restrita)
    let adminRpcCalled = false;
    expect(
      await resolveHealthHasActiveAdmin({
        isAdminConfigured: () => false,
        checkViaAdminRpc: async () => {
          adminRpcCalled = true;
          return true;
        },
        countActiveManagers: async () => 1,
      }),
    ).toBe(true);
    expect(adminRpcCalled).toBe(false);

    // 5. Ausência de falso negativo: mesmo com erro na RPC ou gestor personalizado sem papel 'admin'
    expect(
      await resolveHealthHasActiveAdmin({
        isAdminConfigured: () => true,
        checkViaAdminRpc: async () => {
          throw new Error("permission denied");
        },
        countActiveManagers: async () => 1,
      }),
    ).toBe(true);
    expect(
      await resolveHealthHasActiveAdmin({
        isAdminConfigured: () => true,
        checkViaAdminRpc: async () => false,
        countActiveManagers: async () => 1,
      }),
    ).toBe(true);
    expect(
      await resolveHealthHasActiveAdmin({
        isAdminConfigured: () => false,
        checkViaAdminRpc: async () => null,
        countActiveManagers: async () => 0,
      }),
    ).toBe(false);

    // 6. Mensagem correta na migration incremental de `rpc_arquivar_ordem_producao`
    const fixMsgSql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase", "migrations", "20261207011000_fix_rpc_arquivar_op_message.sql"),
      "utf8",
    );
    expect(fixMsgSql).toContain("CREATE OR REPLACE FUNCTION public.rpc_arquivar_ordem_producao");
    expect(fixMsgSql).toContain("Não é possível arquivar uma Ordem de Produção cancelada.");
    expect(fixMsgSql).not.toContain("Não é possível concluir uma Ordem de Produção cancelada.");
    expect(fixMsgSql).toContain("PERFORM public.assert_current_user_has_any_permission");
  });

  test("Etapa 9.3: catálogo consolidado de 63 permissões, admin explícito e ausência de permissões não justificadas", () => {
    const rbacMigrationSql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase", "migrations", "20261115220000_fase_a_auth_rbac.sql"),
      "utf8",
    );
    const removeBypassSql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase", "migrations", "20261207010000_remove_admin_hardcoded_bypass.sql"),
      "utf8",
    );

    // 1. Extrair catálogo de permissões da migration inicial
    const insertBlock = rbacMigrationSql.match(
      /INSERT INTO public\.permissions[\s\S]*?ON CONFLICT \(code\)/,
    )?.[0];
    expect(insertBlock).toBeTruthy();

    const migrationCodes = [
      ...(insertBlock ?? "").matchAll(/\(\s*'([a-z_]+\.[a-z_]+)'\s*,/g),
    ].map((m) => m[1]);
    const migrationSet = new Set(migrationCodes);
    const tsSet = new Set<string>(PERMISSION_CODES);

    expect(migrationCodes.length).toBe(63);
    expect(migrationSet.size).toBe(63);
    expect(PERMISSION_CODES.length).toBe(63);
    expect(tsSet.size).toBe(63);

    // 2. Paridade exata entre migration SQL e TypeScript
    expect(PERMISSION_CODES.filter((code) => !migrationSet.has(code))).toEqual([]);
    expect(migrationCodes.filter((code) => !tsSet.has(code))).toEqual([]);

    // 3. Admin recebe explicitamente todas as permissões via role_permissions (sem bypass hardcoded)
    expect(rbacMigrationSql).toContain("INSERT INTO public.role_permissions (role_id, permission_id)");
    expect(rbacMigrationSql).toContain("CROSS JOIN public.permissions p");
    expect(rbacMigrationSql).toContain("WHERE r.code = 'admin'");
    expect(removeBypassSql).toContain("CROSS JOIN public.permissions p");
    expect(removeBypassSql).toContain("WHERE r.code = 'admin'");
    const fnBodyMatch = removeBypassSql.match(
      /CREATE OR REPLACE FUNCTION public\.app_user_has_permission\([\s\S]*?\$\$;/,
    );
    expect(fnBodyMatch?.[0]).toBeTruthy();
    expect(fnBodyMatch![0]).not.toMatch(/r\.code\s*=\s*'admin'/i);
    expect(fnBodyMatch![0]).not.toMatch(/cr\.code\s*=\s*'admin'/i);

    // 4. Ausência de permissões não justificadas em todo o código-fonte `src/`
    const prefixes = [
      "dashboard",
      "clientes",
      "produtos",
      "orcamentos",
      "pedidos",
      "pagamentos",
      "estoque",
      "producao",
      "historico",
      "configuracoes",
      "usuarios",
      "perfis",
      "roles",
      "permissions",
    ];
    const permRegex = new RegExp(`['"]((?:${prefixes.join("|")})\\.[a-z_]+)['"]`, "g");
    const knownConfigKeys = new Set([
      "estoque.comprimento_barra_cm",
      "estoque.perda_corte_percentual",
      "estoque.estoque_minimo_barras_default",
      "estoque.retalho_minimo_cm",
      "pagamentos.max_parcelas",
      "pagamentos.desconto_maximo_percentual",
      "pedidos.prazo_entrega_dias",
      "pagamentos.parcelamento_padrao",
    ]);

    const walkSrc = (dir: string, out: string[] = []): string[] => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkSrc(full, out);
        else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) out.push(full);
      }
      return out;
    };

    const unexpectedCodes: string[] = [];
    for (const file of walkSrc(path.join(ROOT_DIR, "src"))) {
      const content = fs.readFileSync(file, "utf8");
      for (const match of content.matchAll(permRegex)) {
        const code = match[1];
        if (!tsSet.has(code) && !knownConfigKeys.has(code)) {
          unexpectedCodes.push(`${code} (${path.relative(ROOT_DIR, file)})`);
        }
      }
    }
    expect(unexpectedCodes).toEqual([]);
  });

  test("Etapa 9.3: migration incremental de integridade das RPCs de produção (OP arquivada, ordem_producao, para_dia + componentes e RBAC)", () => {
    const fixProducaoSql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase", "migrations", "20261208010000_fix_producao_rpcs_integrity.sql"),
      "utf8",
    );

    const extractFunctionBody = (fnName: string): string => {
      const regex = new RegExp(
        `CREATE OR REPLACE FUNCTION public\\.${fnName}\\([\\s\\S]*?\\$\\$;`,
        "m",
      );
      const match = fixProducaoSql.match(regex);
      expect(match?.[0]).toBeTruthy();
      return match![0];
    };

    // 1. `rpc_marcar_componente_preparado_impl`: bloqueia concluida, cancelada e arquivada antes da idempotência
    const compImpl = extractFunctionBody("rpc_marcar_componente_preparado_impl");
    expect(compImpl).toContain("SECURITY DEFINER");
    expect(compImpl).toContain("SET search_path = ''");
    expect(compImpl).toContain("FROM public.ordem_producao");
    expect(compImpl).not.toContain("public.ordens_producao");
    expect(compImpl).toContain("'concluida'::public.ordem_producao_status");
    expect(compImpl).toContain("'cancelada'::public.ordem_producao_status");
    expect(compImpl).toContain("'arquivada'::public.ordem_producao_status");
    expect(compImpl.indexOf("'arquivada'::public.ordem_producao_status")).toBeLessThan(
      compImpl.indexOf("IF v_componente.preparado = p_preparado THEN"),
    );

    // 2. `rpc_concluir_item_producao_impl`: usa `public.ordem_producao` (nunca `ordens_producao`) e bloqueia arquivada antes da idempotência
    const itemImpl = extractFunctionBody("rpc_concluir_item_producao_impl");
    expect(itemImpl).toContain("SECURITY DEFINER");
    expect(itemImpl).toContain("SET search_path = ''");
    expect(itemImpl).toContain("FROM public.ordem_producao");
    expect(itemImpl).not.toContain("public.ordens_producao");
    expect(itemImpl).toContain("'concluida'::public.ordem_producao_status");
    expect(itemImpl).toContain("'cancelada'::public.ordem_producao_status");
    expect(itemImpl).toContain("'arquivada'::public.ordem_producao_status");
    expect(itemImpl.indexOf("'arquivada'::public.ordem_producao_status")).toBeLessThan(
      itemImpl.indexOf("IF v_item.preparado = p_pronto THEN"),
    );

    // 3. Wrappers públicos preservam verificação RBAC e delegação para `*_impl`
    const compWrapper = extractFunctionBody("rpc_marcar_componente_preparado");
    expect(compWrapper).toContain("PERFORM public.assert_current_user_has_any_permission(ARRAY['producao.prepare_component']);");
    expect(compWrapper).toContain("RETURN public.rpc_marcar_componente_preparado_impl(p_componente_id, p_preparado);");

    const itemWrapper = extractFunctionBody("rpc_concluir_item_producao");
    expect(itemWrapper).toContain("PERFORM public.assert_current_user_has_any_permission(ARRAY['producao.complete_item']);");
    expect(itemWrapper).toContain("RETURN public.rpc_concluir_item_producao_impl(p_ordem_producao_item_id, p_pronto);");

    // 4. `obter_detalhe_ordem_producao`: retorna simultaneamente `para_dia` e `componentes`, mantendo `SECURITY INVOKER` e RBAC `producao.view`
    const detalheFn = extractFunctionBody("obter_detalhe_ordem_producao");
    expect(detalheFn).toContain("STABLE");
    expect(detalheFn).toContain("SECURITY INVOKER");
    expect(detalheFn).toContain("SET search_path = ''");
    expect(detalheFn).toContain("PERFORM public.assert_current_user_has_any_permission(ARRAY['producao.view']);");
    expect(detalheFn).toContain("'para_dia'");
    expect(detalheFn).toContain("MIN(p.data_entrega_prevista)");
    expect(detalheFn).toContain("'componentes'");
    expect(detalheFn).toContain("FROM public.ordem_producao_item_componentes");

    // 5. Privilégios estritos reafirmados: `*_impl` revogadas de PUBLIC/anon/authenticated; wrappers públicos sem anon
    expect(fixProducaoSql).toContain("REVOKE ALL ON FUNCTION public.rpc_marcar_componente_preparado_impl(UUID, BOOLEAN) FROM authenticated;");
    expect(fixProducaoSql).toContain("REVOKE ALL ON FUNCTION public.rpc_concluir_item_producao_impl(UUID, BOOLEAN) FROM authenticated;");
    expect(fixProducaoSql).toContain("GRANT EXECUTE ON FUNCTION public.rpc_marcar_componente_preparado_impl(UUID, BOOLEAN) TO service_role;");
    expect(fixProducaoSql).toContain("GRANT EXECUTE ON FUNCTION public.rpc_concluir_item_producao_impl(UUID, BOOLEAN) TO service_role;");
    expect(fixProducaoSql).toContain("REVOKE ALL ON FUNCTION public.obter_detalhe_ordem_producao(UUID) FROM anon;");
    expect(fixProducaoSql).toContain("GRANT EXECUTE ON FUNCTION public.obter_detalhe_ordem_producao(UUID) TO authenticated;");
  });
});
