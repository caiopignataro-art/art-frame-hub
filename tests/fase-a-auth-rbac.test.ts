/**
 * Suíte Unitária e Estática/Estrutural da Fase A (Auth & RBAC).
 *
 * Classificação explícita:
 * 1. Testes Unitários — lógica pura e guardas em memória (zero simulação disfarçada de integração).
 * 2. Testes Estáticos / Estruturais — auditoria direta da migration SQL, catálogo RBAC e Server Functions.
 *
 * Para testes reais contra o Supabase remoto (somente leitura), veja:
 * `tests/fase-a-supabase-readonly.integration.test.ts`.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
  ConflictError,
  DatabaseError,
  ForbiddenError,
  InternalServerError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
  isAppError,
  sanitizeErrorMessage,
} from "@/lib/server/errors/app-error";
import { mapSupabaseError } from "@/lib/server/errors/supabase-error.mapper";
import {
  hasPermission,
  isAuthRequired,
  requireActiveUser,
  requireAllPermissions,
  requireAnyPermission,
  requireAuthenticatedUser,
  requirePermission,
} from "@/lib/server/auth/authorization";
import {
  ROUTE_REQUIRED_PERMISSIONS,
  canAccessModule,
  canAccessPathname,
  canExecute,
  canExecuteAny,
} from "@/lib/auth/permission.guard";
import * as serverPermissionGuard from "@/lib/server/auth/permission.guard";
import { sessionTokenStore } from "@/lib/auth/session-token.store";
import {
  MISSING_AUTH_TOKEN_ERROR_MESSAGE,
  createAuthenticatedSupabaseClient,
} from "@/integrations/supabase/client";
import {
  isVerifiedJwtCompatibleWithRecovery,
  parseRecoveryParamsFromUrl,
  validatePasswordStrength,
} from "@/lib/auth/password-recovery";
import { executeCompletePasswordReset } from "@/lib/server/auth/password-reset";
import { executeSetUserStatus } from "@/lib/server/auth/user-status";
import { buildSessionAuthFromInternalUser } from "@/lib/server/functions/auth.functions";
import type { AppUserWithDetails } from "@/types/auth";
import {
  ACCESS_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
  createEmptyAuthContext,
  extractRequestTokens,
  parseCookies,
} from "@/lib/server/auth/auth.context";
import {
  INITIAL_ROLES_SEED,
  PERMISSION_CODES,
  PERMISSION_MODULES,
  SYSTEM_PERMISSIONS_CATALOG,
} from "@/types/permissions";
import type { AuthContext } from "@/types/auth";
import type { DatabaseRepositories } from "@/lib/server/database/database.types";

const ROOT_DIR = path.resolve(import.meta.dir, "..");

function makeAuthContext(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    ...createEmptyAuthContext(),
    isAuthenticated: true,
    isActive: true,
    appUserId: "11111111-1111-1111-1111-111111111111",
    provider: "supabase",
    providerSubject: "22222222-2222-2222-2222-222222222222",
    email: "operador@artenmolduras.local",
    name: "Operador Teste",
    status: "active",
    roles: ["atendimento"],
    permissions: ["clientes.view", "orcamentos.create"],
    ...overrides,
  };
}

function makePermissionsRepoStub(granted: string[] = []): DatabaseRepositories {
  return {
    permissions: {
      listPermissions: async () => [],
      listRolePermissions: async () => [],
      setRolePermissions: async () => {},
      getUserPermissionCodes: async () => granted,
    },
  } as unknown as DatabaseRepositories;
}

// ============================================================================
// 1. TESTES UNITÁRIOS
// ============================================================================

describe("1. Testes Unitários (Erros, RBAC, Guardas, Cookies e RAM Token Store)", () => {
  afterEach(() => {
    sessionTokenStore.clear();
  });

  test("sanitizeErrorMessage oculta strings de conexão e JWTs preservando mensagens seguras", () => {
    const connErr = sanitizeErrorMessage(
      "Falha ao conectar em postgres://admin:supersegredo@db.internal:5432/prod",
    );
    expect(connErr).not.toContain("supersegredo");
    expect(connErr).not.toContain("postgres://");

    const jwtErr = sanitizeErrorMessage(
      "Token inválido: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.aaa.bbb",
    );
    expect(jwtErr).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");

    expect(sanitizeErrorMessage("E-mail já cadastrado.")).toBe("E-mail já cadastrado.");
    expect(sanitizeErrorMessage("")).toBe("Ocorreu um erro inesperado.");
  });

  test("hierarquia AppError e isAppError mantêm status codes esperados", () => {
    const errors = [
      new ValidationError("Inválido"),
      new UnauthorizedError("Não autenticado"),
      new ForbiddenError("Proibido"),
      new NotFoundError("Não encontrado"),
      new ConflictError("Conflito"),
      new DatabaseError("Banco"),
      new InternalServerError("Interno"),
    ];
    expect(errors.map((e) => e.statusCode)).toEqual([400, 401, 403, 404, 409, 500, 500]);
    for (const err of errors) {
      expect(isAppError(err)).toBe(true);
    }
    expect(isAppError(new Error("comum"))).toBe(false);
  });

  test("mapSupabaseError traduz códigos PostgreSQL e PostgREST sem vazar estrutura interna", () => {
    expect(mapSupabaseError({ status: 401, message: "JWT expired" })).toBeInstanceOf(
      UnauthorizedError,
    );
    expect(mapSupabaseError({ code: "PGRST301", message: "JWT error" })).toBeInstanceOf(
      UnauthorizedError,
    );
    expect(
      mapSupabaseError({ code: "42501", message: "BOOTSTRAP_ALREADY_COMPLETED" }),
    ).toBeInstanceOf(ForbiddenError);
    expect(mapSupabaseError({ code: "PGRST116", message: "0 rows" })).toBeInstanceOf(NotFoundError);
    expect(mapSupabaseError({ code: "23505", message: "duplicate key" })).toBeInstanceOf(
      ConflictError,
    );
    expect(mapSupabaseError({ code: "23503", message: "fk violation" })).toBeInstanceOf(
      ConflictError,
    );
    expect(mapSupabaseError({ code: "23514", message: "check violation" })).toBeInstanceOf(
      ValidationError,
    );
    expect(mapSupabaseError({ code: "23502", message: "not null violation" })).toBeInstanceOf(
      ValidationError,
    );
    expect(mapSupabaseError({ code: "22P02", message: "invalid uuid" })).toBeInstanceOf(
      ValidationError,
    );
    expect(mapSupabaseError({ code: "XX000", message: "unknown" })).toBeInstanceOf(DatabaseError);
  });

  test("parseCookies e extractRequestTokens leem cookies HttpOnly e Bearer header", () => {
    const parsed = parseCookies(
      `foo=bar; ${ACCESS_TOKEN_COOKIE}=tok%2B123; ${REFRESH_TOKEN_COOKIE}=ref%3D456`,
    );
    expect(parsed.foo).toBe("bar");
    expect(parsed[ACCESS_TOKEN_COOKIE]).toBe("tok+123");
    expect(parsed[REFRESH_TOKEN_COOKIE]).toBe("ref=456");

    const reqFromCookie = new Request("http://localhost/test", {
      headers: {
        cookie: `${ACCESS_TOKEN_COOKIE}=cookie-jwt; ${REFRESH_TOKEN_COOKIE}=cookie-ref`,
        "user-agent": "VitestAudit/1.0",
      },
    });
    expect(extractRequestTokens(reqFromCookie)).toEqual({
      accessToken: "cookie-jwt",
      refreshToken: "cookie-ref",
      ipAddress: null,
      userAgent: "VitestAudit/1.0",
    });

    const reqBearerFirst = new Request("http://localhost/test", {
      headers: {
        authorization: "Bearer header-jwt",
        cookie: `${ACCESS_TOKEN_COOKIE}=cookie-jwt`,
      },
    });
    expect(extractRequestTokens(reqBearerFirst).accessToken).toBe("header-jwt");
  });

  test("sessionTokenStore mantém accessToken apenas em RAM sem refreshToken e sem persistência", () => {
    expect(sessionTokenStore.get()).toBeNull();
    expect(sessionTokenStore.getAccessToken()).toBeNull();

    sessionTokenStore.set({
      accessToken: "mem-jwt-token",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });

    const stored = sessionTokenStore.get();
    expect(stored).not.toBeNull();
    expect(stored?.accessToken).toBe("mem-jwt-token");
    expect("refreshToken" in (stored as object)).toBe(false);
    expect(sessionTokenStore.getAccessToken()).toBe("mem-jwt-token");

    // Token expirado deve retornar null automaticamente
    sessionTokenStore.set({
      accessToken: "expired-jwt",
      expiresAt: Math.floor(Date.now() / 1000) - 10,
    });
    expect(sessionTokenStore.getAccessToken()).toBeNull();
  });

  test("authorization.ts aplica fail-closed para anônimos, inativos/suspensos e permissões ausentes", async () => {
    expect(() => requireAuthenticatedUser(createEmptyAuthContext())).toThrow(UnauthorizedError);
    expect(() =>
      requireActiveUser(makeAuthContext({ isActive: false, status: "inactive" })),
    ).toThrow(ForbiddenError);
    expect(() =>
      requireActiveUser(makeAuthContext({ isActive: false, status: "suspended" })),
    ).toThrow(ForbiddenError);

    const activeAtendimento = makeAuthContext({
      roles: ["atendimento"],
      permissions: ["clientes.view", "orcamentos.create"],
    });
    const repos = makePermissionsRepoStub(["clientes.view", "orcamentos.create"]);

    expect(await hasPermission(activeAtendimento, "clientes.view", repos)).toBe(true);
    expect(await hasPermission(activeAtendimento, "usuarios.delete", repos)).toBe(false);

    await expect(requirePermission(activeAtendimento, "usuarios.delete", repos)).rejects.toThrow(
      ForbiddenError,
    );
    await expect(
      requireAnyPermission(activeAtendimento, ["usuarios.delete", "orcamentos.create"], repos),
    ).resolves.toMatchObject({ appUserId: activeAtendimento.appUserId });
    await expect(
      requireAllPermissions(activeAtendimento, ["clientes.view", "usuarios.delete"], repos),
    ).rejects.toThrow(ForbiddenError);

    // Sem bypass hardcoded: roles: ["admin"] com permissions: [] deve ser NEGADO
    const adminWithoutPerms = makeAuthContext({ roles: ["admin"], permissions: [] });
    expect(hasPermission(adminWithoutPerms, "usuarios.delete")).toBe(false);
    await expect(requirePermission(adminWithoutPerms, "usuarios.delete", repos)).rejects.toThrow(
      ForbiddenError,
    );

    // Admin com permissões explícitas (como no seed de role_permissions) mantém acesso integral
    const adminSeed = INITIAL_ROLES_SEED.find((r) => r.code === "admin")!;
    const adminWithPerms = makeAuthContext({
      roles: ["admin"],
      permissions: [...adminSeed.permissions],
    });
    expect(hasPermission(adminWithPerms, "usuarios.delete")).toBe(true);
    await expect(requirePermission(adminWithPerms, "usuarios.delete", repos)).resolves.toBeDefined();
  });

  test("isAuthRequired ignora flags legadas inseguras e permanece sempre ativo (fail-closed)", () => {
    const prev = process.env.REQUIRE_AUTH;
    try {
      delete process.env.REQUIRE_AUTH;
      expect(isAuthRequired()).toBe(true);
      process.env.REQUIRE_AUTH = "false";
      expect(isAuthRequired()).toBe(true);
      process.env.REQUIRE_AUTH = "true";
      expect(isAuthRequired()).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.REQUIRE_AUTH;
      else process.env.REQUIRE_AUTH = prev;
    }
  });

  test("permission.guard.ts protege módulos, rotas e ações no frontend", () => {
    const emptyAuth = createEmptyAuthContext();
    expect(canExecute(emptyAuth, "clientes.view")).toBe(false);
    expect(canAccessPathname(emptyAuth, "/")).toBe(false);
    expect(canAccessPathname(emptyAuth, "/login")).toBe(true);

    const estoqueUser = makeAuthContext({
      roles: ["estoque"],
      permissions: ["estoque.view", "produtos.view"],
    });
    expect(canAccessModule(estoqueUser, "estoque")).toBe(true);
    expect(canAccessModule(estoqueUser, "pagamentos")).toBe(false);
    expect(canExecuteAny(estoqueUser, ["pagamentos.view", "estoque.view"])).toBe(true);
    expect(canAccessPathname(estoqueUser, "/estoque")).toBe(true);
    expect(canAccessPathname(estoqueUser, "/configuracoes")).toBe(false);

    // Sem bypass hardcoded: roles: ["admin"] com permissions: [] deve ser NEGADO
    const adminWithoutPerms = makeAuthContext({ roles: ["admin"], permissions: [] });
    expect(canAccessPathname(adminWithoutPerms, "/configuracoes")).toBe(false);
    expect(canAccessModule(adminWithoutPerms, "usuarios")).toBe(false);
    expect(canExecute(adminWithoutPerms, "usuarios.create")).toBe(false);
    expect(canExecuteAny(adminWithoutPerms, ["usuarios.create", "clientes.view"])).toBe(false);

    // Paridade exata entre guards de frontend e backend
    expect(serverPermissionGuard.canAccessPathname(adminWithoutPerms, "/configuracoes")).toBe(false);
    expect(serverPermissionGuard.canExecute(adminWithoutPerms, "usuarios.create")).toBe(false);
    expect(serverPermissionGuard.canAccessModule(adminWithoutPerms, "usuarios")).toBe(false);

    // Admin com permissões explícitas do seed mantém acesso total em ambos os guards
    const adminSeed = INITIAL_ROLES_SEED.find((r) => r.code === "admin")!;
    const adminWithPerms = makeAuthContext({
      roles: ["admin"],
      permissions: [...adminSeed.permissions],
    });
    for (const perm of PERMISSION_CODES) {
      expect(canExecute(adminWithPerms, perm)).toBe(true);
      expect(serverPermissionGuard.canExecute(adminWithPerms, perm)).toBe(true);
      expect(hasPermission(adminWithPerms, perm)).toBe(true);
    }
    for (const route of Object.keys(ROUTE_REQUIRED_PERMISSIONS)) {
      expect(canAccessPathname(adminWithPerms, route)).toBe(true);
      expect(serverPermissionGuard.canAccessPathname(adminWithPerms, route)).toBe(true);
    }
  });
});

// ============================================================================
// 2. TESTES ESTÁTICOS / ESTRUTURAIS
// ============================================================================

describe("2. Testes Estáticos / Estruturais (Migration SQL, Catálogo RBAC e Endpoints)", () => {
  const migrationSql = fs.readFileSync(
    path.join(ROOT_DIR, "supabase", "migrations", "20261115220000_fase_a_auth_rbac.sql"),
    "utf8",
  );

  test("catálogo de permissões possui exatamente 12 módulos, 6 perfis iniciais e 63 permissões únicas", () => {
    expect(PERMISSION_MODULES).toHaveLength(12);
    expect(INITIAL_ROLES_SEED).toHaveLength(6);
    expect(SYSTEM_PERMISSIONS_CATALOG).toHaveLength(63);
    expect(Object.keys(PERMISSION_CODES)).toHaveLength(63);

    const uniqueCodes = new Set(SYSTEM_PERMISSIONS_CATALOG.map((p) => p.code));
    expect(uniqueCodes.size).toBe(63);

    for (const codes of Object.values(ROUTE_REQUIRED_PERMISSIONS)) {
      for (const code of codes) {
        expect(uniqueCodes.has(code)).toBe(true);
      }
    }
  });

  test("migration SQL possui paridade exata 1:1 com os 6 perfis e 63 permissões do TypeScript", () => {
    for (const role of INITIAL_ROLES_SEED) {
      expect(migrationSql).toContain(`('${role.code}'`);
    }
    for (const perm of SYSTEM_PERMISSIONS_CATALOG) {
      expect(migrationSql).toContain(`('${perm.code}'`);
    }
  });

  test("migration SQL garante bootstrap atômico, compatibilidade PostgreSQL local e ausência de bypass aberto", () => {
    expect(migrationSql).toContain("CREATE OR REPLACE FUNCTION public.tg_set_updated_at()");
    expect(migrationSql).toContain("CREATE OR REPLACE FUNCTION public.current_app_user_id()");
    expect(migrationSql).toContain(
      "CREATE OR REPLACE FUNCTION public.is_current_app_user_active()",
    );
    expect(migrationSql).toContain(
      "CREATE OR REPLACE FUNCTION public.current_app_user_has_role(p_role_id UUID)",
    );
    expect(migrationSql).toContain("CREATE OR REPLACE FUNCTION public.app_user_has_permission(");
    expect(migrationSql).toContain("p_user_id UUID");
    expect(migrationSql).toContain(
      "CREATE OR REPLACE FUNCTION public.app_user_has_permission(p_permission_code TEXT)",
    );
    expect(migrationSql).toContain(
      "CREATE OR REPLACE FUNCTION public.link_and_touch_current_identity(p_provider TEXT DEFAULT 'supabase')",
    );
    expect(migrationSql).toContain("CREATE OR REPLACE FUNCTION public.bootstrap_first_admin(");
    expect(migrationSql).toContain("pg_advisory_xact_lock");
    expect(migrationSql).toContain("LOCK TABLE public.app_users IN EXCLUSIVE MODE");
    expect(migrationSql).toContain("BOOTSTRAP_ALREADY_COMPLETED");
    expect(migrationSql).toContain("SELECT 1 FROM pg_roles WHERE rolname = 'service_role'");

    // Não pode haver bypass em RLS quando não existe admin ativo
    expect(migrationSql).not.toContain("OR NOT public.has_any_active_admin()");

    // Revogação total de leitura/escrita anônima nas 7 tabelas RBAC e restrição do bootstrap
    expect(migrationSql).toContain(
      "REVOKE ALL ON public.app_users, public.auth_identities, public.roles, public.permissions, public.user_roles, public.role_permissions, public.auth_audit_log FROM anon;",
    );
    expect(migrationSql).toContain(
      "REVOKE ALL ON FUNCTION public.bootstrap_first_admin(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;",
    );
    expect(migrationSql).toContain(
      "GRANT EXECUTE ON FUNCTION public.bootstrap_first_admin(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;",
    );
    expect(migrationSql).not.toMatch(
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.bootstrap_first_admin[^;]*TO\s+(anon|authenticated|PUBLIC)/i,
    );
  });

  test("migration incremental 20261116234500 aplica endurecimento final sem recriar tabelas", () => {
    const incrementalSql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase", "migrations", "20261116234500_fase_a_rbac_hardening.sql"),
      "utf8",
    );

    const sqlWithoutComments = incrementalSql.replace(/--.*$/gm, "");
    expect(sqlWithoutComments).not.toMatch(/\bCREATE\s+TABLE\b/i);
    expect(sqlWithoutComments).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sqlWithoutComments).not.toContain("OR NOT public.has_any_active_admin()");
    expect(incrementalSql).toContain("ai.provider = v_provider");
    expect(incrementalSql).toContain("ai.provider_subject = v_sub");
    expect(incrementalSql).toContain("v_email_verified IS TRUE");
    expect(incrementalSql).toContain("actor_user_id = public.current_app_user_id()");
    expect(incrementalSql).toContain(
      "REVOKE ALL ON FUNCTION public.app_user_has_permission(UUID, TEXT) FROM PUBLIC;",
    );
    expect(incrementalSql).not.toMatch(
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.app_user_has_permission\(UUID,\s*TEXT\)\s+TO\s+(anon|authenticated)/i,
    );
    expect(incrementalSql).toContain(
      "REVOKE ALL ON public.app_users, public.auth_identities, public.roles, public.permissions, public.user_roles, public.role_permissions, public.auth_audit_log FROM anon;",
    );
  });

  test("Server Functions somam exatamente 22 endpoints distribuídos nos 5 arquivos da Fase A", () => {
    const fnDir = path.join(ROOT_DIR, "src", "lib", "server", "functions");
    const fnFiles = fs
      .readdirSync(fnDir)
      .filter((f) => f.endsWith(".functions.ts"))
      .sort();

    expect(fnFiles).toEqual([
      "auth.functions.ts",
      "health.functions.ts",
      "permissions.functions.ts",
      "roles.functions.ts",
      "users.functions.ts",
    ]);

    const perFileCounts: Record<string, number> = {};
    let total = 0;
    for (const file of fnFiles) {
      const src = fs.readFileSync(path.join(fnDir, file), "utf8");
      const matches = src.match(/export const \w+ServerFn\s*=\s*createServerFn\(/g) ?? [];
      perFileCounts[file] = matches.length;
      total += matches.length;
    }

    expect(perFileCounts).toEqual({
      "auth.functions.ts": 7,
      "health.functions.ts": 1,
      "permissions.functions.ts": 2,
      "roles.functions.ts": 6,
      "users.functions.ts": 6,
    });
    expect(total).toBe(22);
  });

  test("hardening de sessão, bootstrap, health e cliente legado refletido nos arquivos-fonte", () => {
    const storeSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "lib", "auth", "session-token.store.ts"),
      "utf8",
    );
    expect(storeSrc).not.toContain("sessionStorage.setItem");
    expect(storeSrc).not.toContain("localStorage.setItem");

    const attacherSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "integrations", "supabase", "auth-attacher.ts"),
      "utf8",
    );
    expect(attacherSrc).not.toContain("supabase.auth.getSession()");

    const authSvcSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "lib", "services", "auth.service.ts"),
      "utf8",
    );
    expect(authSvcSrc).not.toMatch(/\bsupabase\.auth\.setSession\s*\([^.]/);

    const healthSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "lib", "server", "functions", "health.functions.ts"),
      "utf8",
    );
    expect(healthSrc).toContain("allowAnonymous: false");
    expect(healthSrc).toContain("requireAnyPermission");

    const authFnSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "lib", "server", "functions", "auth.functions.ts"),
      "utf8",
    );
    expect(authFnSrc).toContain("FIRST_ADMIN_BOOTSTRAP_SECRET");
    expect(authFnSrc).toContain("timingSafeEqual");
    expect(authFnSrc).toContain("bootstrapFirstAdmin");
    expect(authFnSrc).toContain("refreshToken: null");

    const servicesDir = path.join(ROOT_DIR, "src", "lib", "services");
    const legacyClientUsers = fs
      .readdirSync(servicesDir)
      .filter(
        (f) => f.endsWith(".ts") && f !== "auth.service.ts" && f !== "command-search.service.ts",
      )
      .filter((f) =>
        fs
          .readFileSync(path.join(servicesDir, f), "utf8")
          .includes("@/integrations/supabase/client"),
      )
      .sort();

    expect(legacyClientUsers).toEqual([
      "clientes.service.ts",
      "configuracoes.service.ts",
      "dashboard.service.ts",
      "estoque.service.ts",
      "historico.service.ts",
      "importacoes.service.ts",
      "orcamentos.service.ts",
      "ordem-producao.service.ts",
      "pagamentos.service.ts",
      "pedidos.service.ts",
      "produtos.service.ts",
      "whatsapp.service.ts",
    ]);

    const clientSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "integrations", "supabase", "client.ts"),
      "utf8",
    );
    expect(clientSrc).toContain("accessToken: async () => sessionTokenStore.getAccessToken()");
    expect(clientSrc).not.toContain("persistSession: true");
    expect(clientSrc).not.toContain("autoRefreshToken: true");
    expect(authSvcSrc).not.toContain("mutableClient.accessToken");
  });

  test("cliente Supabase legado sincroniza token dinâmico em .from() e .rpc() e bloqueia chamadas sem token", async () => {
    const capturedRequests: Array<{ url: string; authorization: string | null; apikey: string | null }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      capturedRequests.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
        authorization: headers.get("Authorization"),
        apikey: headers.get("apikey"),
      });
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const testPublishableKey = "sb_publishable_test_anon_key";
    const client = createAuthenticatedSupabaseClient(
      "https://example-test-project.supabase.co",
      testPublishableKey,
      mockFetch,
    );

    const futureExp = Math.floor(Date.now() / 1000) + 3600;

    // 1. Token ausente: falha de forma segura sem disparar requisição anônima
    sessionTokenStore.clear();
    const anonFromRes = await client.from("clientes").select("*");
    expect(anonFromRes.error).not.toBeNull();
    expect(anonFromRes.error?.message).toContain(MISSING_AUTH_TOKEN_ERROR_MESSAGE);
    const anonRpcRes = await client.rpc("proximo_codigo_produto");
    expect(anonRpcRes.error).not.toBeNull();
    expect(anonRpcRes.error?.message).toContain(MISSING_AUTH_TOKEN_ERROR_MESSAGE);
    expect(capturedRequests.length).toBe(0);

    // 2. Token disponível: .from() e .rpc() enviam Bearer <token-1>
    sessionTokenStore.set({ accessToken: "jwt-token-v1", expiresAt: futureExp });
    const authFromRes = await client.from("clientes").select("*");
    expect(authFromRes.error).toBeNull();
    const authRpcRes = await client.rpc("proximo_codigo_produto");
    expect(authRpcRes.error).toBeNull();
    expect(capturedRequests.length).toBe(2);
    expect(capturedRequests[0]?.url).toContain("/rest/v1/clientes");
    expect(capturedRequests[0]?.authorization).toBe("Bearer jwt-token-v1");
    expect(capturedRequests[0]?.apikey).toBe(testPublishableKey);
    expect(capturedRequests[1]?.url).toContain("/rest/v1/rpc/proximo_codigo_produto");
    expect(capturedRequests[1]?.authorization).toBe("Bearer jwt-token-v1");

    // 3. Token atualizado: próximas chamadas usam dinamicamente o novo token
    sessionTokenStore.set({ accessToken: "jwt-token-v2", expiresAt: futureExp });
    const refreshedFromRes = await client.from("pedidos").select("*");
    expect(refreshedFromRes.error).toBeNull();
    const refreshedRpcRes = await client.rpc("proximo_codigo_produto");
    expect(refreshedRpcRes.error).toBeNull();
    expect(capturedRequests.length).toBe(4);
    expect(capturedRequests[2]?.authorization).toBe("Bearer jwt-token-v2");
    expect(capturedRequests[3]?.authorization).toBe("Bearer jwt-token-v2");

    // 4. Logout / limpeza imediata: bloqueia chamadas seguintes sem reutilizar token anterior
    sessionTokenStore.clear();
    const postLogoutFromRes = await client.from("clientes").select("*");
    expect(postLogoutFromRes.error).not.toBeNull();
    expect(postLogoutFromRes.error?.message).toContain(MISSING_AUTH_TOKEN_ERROR_MESSAGE);
    const postLogoutRpcRes = await client.rpc("proximo_codigo_produto");
    expect(postLogoutRpcRes.error).not.toBeNull();
    expect(postLogoutRpcRes.error?.message).toContain(MISSING_AUTH_TOKEN_ERROR_MESSAGE);
    expect(capturedRequests.length).toBe(4);

    // 5. Token expirado: getAccessToken() retorna null e bloqueia chamada
    sessionTokenStore.set({
      accessToken: "jwt-token-expired",
      expiresAt: Math.floor(Date.now() / 1000) - 5,
    });
    const expiredRes = await client.from("clientes").select("*");
    expect(expiredRes.error).not.toBeNull();
    expect(expiredRes.error?.message).toContain(MISSING_AUTH_TOKEN_ERROR_MESSAGE);
    expect(capturedRequests.length).toBe(4);
  });

  test("fluxo completo de redefinição de senha valida tokens, bloqueia inativos, limpa sessão e audita sem dados sensíveis", async () => {
    // 1. Parsing de URL: aceita apenas formatos oficiais de recovery e rejeita tipos incompatíveis
    const parsedHash = parseRecoveryParamsFromUrl(
      "",
      "#access_token=jwt.payload.sig&refresh_token=rt-123&type=recovery",
    );
    expect(parsedHash.credentials).toEqual({
      mode: "recovery_tokens",
      accessToken: "jwt.payload.sig",
      refreshToken: "rt-123",
    });

    const parsedTokenHash = parseRecoveryParamsFromUrl("?token_hash=th-abc-123&type=recovery", "");
    expect(parsedTokenHash.credentials).toEqual({
      mode: "token_hash",
      tokenHash: "th-abc-123",
    });

    // Não aceita type=signup nem type=recovery sem token
    expect(parseRecoveryParamsFromUrl("?token_hash=th-abc&type=signup", "").credentials).toBeNull();
    expect(parseRecoveryParamsFromUrl("?type=recovery", "").credentials).toBeNull();
    expect(parseRecoveryParamsFromUrl("", "#error=access_denied&error_description=expired").errorDescription).toBeTruthy();

    // 2. Validação de claim `amr` em JWT verificado: aceita recovery, rejeita login comum (password)
    const makeJwt = (payload: Record<string, unknown>) =>
      `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
    expect(isVerifiedJwtCompatibleWithRecovery(makeJwt({ amr: [{ method: "recovery" }] }))).toBe(true);
    expect(isVerifiedJwtCompatibleWithRecovery(makeJwt({ amr: [{ method: "password" }] }))).toBe(false);
    expect(isVerifiedJwtCompatibleWithRecovery(makeJwt({ sub: "user-1" }))).toBe(false);
    expect(isVerifiedJwtCompatibleWithRecovery("not-a-jwt")).toBe(false);

    // 3. Política de senha: valida comprimento, letra e número
    expect(validatePasswordStrength("Abc12345").valid).toBe(true);
    expect(validatePasswordStrength("Ab1").valid).toBe(false);
    expect(validatePasswordStrength("abcdefgh").valid).toBe(false);
    expect(validatePasswordStrength("12345678").valid).toBe(false);

    // 4. Orquestração server-side completa com fakes isolados
    const usedTokens = new Set<string>();
    const createDeps = (opts?: {
      userStatus?: "active" | "inactive" | "suspended" | "invited" | null;
      rejectTokenReason?: "invalid" | "expired";
    }) => {
      const auditLogs: Array<Record<string, unknown>> = [];
      let passwordUpdatedTo: string | null = null;
      let revokedCount = 0;
      let clearCookiesCount = 0;

      const deps = {
        verifyRecoveryCredentials: async (creds: { mode: "token_hash"; tokenHash: string } | { mode: "recovery_tokens"; accessToken: string; refreshToken: string }) => {
          const key = creds.mode === "token_hash" ? creds.tokenHash : creds.accessToken;
          if (opts?.rejectTokenReason === "invalid" || opts?.rejectTokenReason === "expired") {
            throw new UnauthorizedError("Link de recuperação inválido, expirado ou já utilizado.");
          }
          if (usedTokens.has(key)) {
            throw new UnauthorizedError("Link de recuperação já utilizado.");
          }
          usedTokens.add(key);
          return {
            accessToken: "temp-recovery-jwt",
            refreshToken: "temp-recovery-refresh",
            expiresAt: Math.floor(Date.now() / 1000) + 300,
            identity: {
              provider: "supabase",
              providerSubject: "sub-user-1",
              email: "colaborador@artenmolduras.com.br",
              name: "Colaborador",
              emailVerified: true,
            },
          };
        },
        updatePasswordWithRecoverySession: async (params: { newPassword: string }) => {
          passwordUpdatedTo = params.newPassword;
        },
        revokeRecoverySession: async () => {
          revokedCount += 1;
        },
        findInternalUser: async () => {
          if (opts?.userStatus === null) return null;
          return {
            id: "11111111-1111-1111-1111-111111111111",
            email: "colaborador@artenmolduras.com.br",
            status: opts?.userStatus ?? "active",
          };
        },
        writeAuditLog: async (_token: string, entry: Record<string, unknown>) => {
          auditLogs.push(entry);
        },
        clearCookies: () => {
          clearCookiesCount += 1;
        },
        ipAddress: "127.0.0.1",
        userAgent: "test-agent",
      };

      return {
        deps,
        getState: () => ({ auditLogs, passwordUpdatedTo, revokedCount, clearCookiesCount }),
      };
    };

    // 4a. Senhas divergentes
    const mismatch = createDeps();
    await expect(
      executeCompletePasswordReset(
        {
          credentials: { mode: "token_hash", tokenHash: "tok-mismatch" },
          newPassword: "NovaSenha123",
          confirmPassword: "OutraSenha123",
        },
        mismatch.deps,
      ),
    ).rejects.toThrow("não confere");
    expect(mismatch.getState().passwordUpdatedTo).toBeNull();

    // 4b. Senha fora dos requisitos
    const weak = createDeps();
    await expect(
      executeCompletePasswordReset(
        {
          credentials: { mode: "token_hash", tokenHash: "tok-weak" },
          newPassword: "fraca",
          confirmPassword: "fraca",
        },
        weak.deps,
      ),
    ).rejects.toThrow("mínimo 8 caracteres");
    expect(weak.getState().passwordUpdatedTo).toBeNull();

    // 4c. Token inválido / expirado
    const expired = createDeps({ rejectTokenReason: "expired" });
    await expect(
      executeCompletePasswordReset(
        {
          credentials: { mode: "token_hash", tokenHash: "tok-expired" },
          newPassword: "NovaSenha123",
          confirmPassword: "NovaSenha123",
        },
        expired.deps,
      ),
    ).rejects.toThrow(UnauthorizedError);
    expect(expired.getState().passwordUpdatedTo).toBeNull();

    // 4d. Usuário inativo ou suspenso: bloqueado, sessão temporária revogada e cookies limpos
    for (const blockedStatus of ["inactive", "suspended"] as const) {
      const blocked = createDeps({ userStatus: blockedStatus });
      await expect(
        executeCompletePasswordReset(
          {
            credentials: { mode: "token_hash", tokenHash: `tok-${blockedStatus}` },
            newPassword: "NovaSenha123",
            confirmPassword: "NovaSenha123",
          },
          blocked.deps,
        ),
      ).rejects.toThrow(ForbiddenError);
      expect(blocked.getState().passwordUpdatedTo).toBeNull();
      expect(blocked.getState().revokedCount).toBe(1);
      expect(blocked.getState().clearCookiesCount).toBeGreaterThanOrEqual(1);
    }

    // 4e. Token válido -> redefinição concluída, cookies limpos e auditoria sem dados sensíveis
    const valid = createDeps({ userStatus: "active" });
    const res = await executeCompletePasswordReset(
      {
        credentials: { mode: "token_hash", tokenHash: "tok-valid-once" },
        newPassword: "NovaSenhaForte99",
        confirmPassword: "NovaSenhaForte99",
      },
      valid.deps,
    );
    expect(res).toEqual({ success: true });
    expect(valid.getState().passwordUpdatedTo).toBe("NovaSenhaForte99");
    expect(valid.getState().clearCookiesCount).toBe(1);
    expect(valid.getState().auditLogs.length).toBe(1);
    const auditSerialized = JSON.stringify(valid.getState().auditLogs[0]);
    expect(valid.getState().auditLogs[0]?.event_type).toBe("PASSWORD_RESET_COMPLETED");
    expect(auditSerialized).not.toContain("NovaSenhaForte99");
    expect(auditSerialized).not.toContain("tok-valid-once");
    expect(auditSerialized).not.toContain("temp-recovery-jwt");
    expect(auditSerialized).not.toContain("temp-recovery-refresh");

    // 4f. Token reutilizado -> rejeitado
    const reused = createDeps({ userStatus: "active" });
    await expect(
      executeCompletePasswordReset(
        {
          credentials: { mode: "token_hash", tokenHash: "tok-valid-once" },
          newPassword: "OutraSenhaForte99",
          confirmPassword: "OutraSenhaForte99",
        },
        reused.deps,
      ),
    ).rejects.toThrow(UnauthorizedError);
    expect(reused.getState().passwordUpdatedTo).toBeNull();

    // 5. Auditoria estática da rota `/reset-password` e ausência de localStorage / cookies operacionais
    const resetRouteSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "routes", "reset-password.tsx"),
      "utf8",
    );
    expect(resetRouteSrc).toContain("window.history.replaceState");
    expect(resetRouteSrc).not.toContain("localStorage");
    expect(resetRouteSrc).not.toContain("sessionStorage");

    const authFnSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "lib", "server", "functions", "auth.functions.ts"),
      "utf8",
    );
    const resetModuleSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "lib", "server", "auth", "password-reset.ts"),
      "utf8",
    );
    const completeFnStart = authFnSrc.indexOf("export const completePasswordResetServerFn");
    expect(completeFnStart).toBeGreaterThan(-1);
    const completeFnBlock = resetModuleSrc + authFnSrc.slice(completeFnStart);
    expect(completeFnBlock).not.toContain("setAuthSessionCookies");
    expect(completeFnBlock).toContain("clearAuthSessionCookies");
  });

  test("revogação e revalidação de sessão: bloqueio imediato, múltiplas identidades, falha parcial, concorrência e invited", async () => {
    const makeUser = (overrides: Partial<AppUserWithDetails> = {}): AppUserWithDetails => ({
      id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      name: "Operador Teste",
      email: "operador@artenmolduras.com.br",
      status: "active",
      avatar_url: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      last_login_at: "2026-12-01T00:00:00Z",
      deactivated_at: null,
      roles: [
        {
          id: "role-atend",
          code: "atendimento",
          name: "Atendimento",
          description: null,
          is_system: true,
          active: true,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
      permissions: ["clientes.view", "pedidos.view"],
      identities: [
        {
          id: "id-1",
          app_user_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          provider: "supabase",
          provider_subject: "sub-supa-1",
          created_at: "2026-01-01T00:00:00Z",
          last_authenticated_at: null,
        },
        {
          id: "id-2",
          app_user_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          provider: "supabase",
          provider_subject: "sub-supa-2",
          created_at: "2026-01-01T00:00:00Z",
          last_authenticated_at: null,
        },
        {
          id: "id-3",
          app_user_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          provider: "local",
          provider_subject: "sub-local-ignored",
          created_at: "2026-01-01T00:00:00Z",
          last_authenticated_at: null,
        },
      ],
      ...overrides,
    });

    const adminUser = makeUser({
      id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      name: "Gestor Único",
      email: "gestor@artenmolduras.com.br",
      roles: [
        {
          id: "role-admin",
          code: "admin",
          name: "Administrador",
          description: null,
          is_system: true,
          active: true,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
      permissions: ["usuarios.view", "usuarios.update", "usuarios.deactivate"],
    });

    // 1. Bloqueio de usuário ativo: atualiza app_users PRIMEIRO e bane TODAS as identidades Supabase
    const callOrder: string[] = [];
    let syncedSubjects: string[] = [];
    let syncedBanned: boolean | null = null;
    const auditEntries: Array<Record<string, unknown>> = [];

    const targetActive = makeUser();
    const blockRes = await executeSetUserStatus(
      { id: targetActive.id, status: "inactive" },
      {
        actorUserId: adminUser.id,
        ipAddress: "127.0.0.1",
        userAgent: "test-agent",
        getUserById: async () => targetActive,
        listActiveUsers: async () => [adminUser, targetActive],
        setInternalStatus: async (_id, status) => {
          callOrder.push("internal_update");
          return { ...targetActive, status };
        },
        syncExternalUserBanStatus: async (params) => {
          callOrder.push("external_ban");
          syncedSubjects = params.providerSubjects;
          syncedBanned = params.banned;
          return {
            status: "synced",
            totalIdentities: params.providerSubjects.length,
            syncedCount: params.providerSubjects.length,
            failedCount: 0,
          };
        },
        writeAuditLog: async (entry) => {
          auditEntries.push(entry);
        },
      },
    );

    expect(callOrder).toEqual(["internal_update", "external_ban"]);
    expect(syncedSubjects).toEqual(["sub-supa-1", "sub-supa-2"]);
    expect(syncedBanned).toBe(true);
    expect(blockRes.user.status).toBe("inactive");
    expect(blockRes.partial).toBe(false);
    expect(blockRes.warning).toBeUndefined();
    expect(auditEntries[0]?.event_type).toBe("USER_DEACTIVATED");

    // 2. Falha na API administrativa / falha de rede: preserva bloqueio interno e sinaliza partial=true
    let internalStatusPersisted: string | null = null;
    const partialRes = await executeSetUserStatus(
      { id: targetActive.id, status: "suspended" },
      {
        actorUserId: adminUser.id,
        ipAddress: "127.0.0.1",
        userAgent: "test-agent",
        getUserById: async () => targetActive,
        listActiveUsers: async () => [adminUser, targetActive],
        setInternalStatus: async (_id, status) => {
          internalStatusPersisted = status;
          return { ...targetActive, status };
        },
        syncExternalUserBanStatus: async () => {
          throw new Error("ECONNREFUSED");
        },
        writeAuditLog: async () => {},
      },
    );
    expect(internalStatusPersisted).toBe("suspended");
    expect(partialRes.user.status).toBe("suspended");
    expect(partialRes.partial).toBe(true);
    expect(partialRes.externalSync.status).toBe("partial");
    expect(partialRes.warning).toContain("app_users");

    // 3. Reativação: remove ban externo (banned: false) e não restaura sessão anterior
    let reactivateBannedFlag: boolean | null = null;
    const inactiveTarget = makeUser({ status: "inactive" });
    const reactivateRes = await executeSetUserStatus(
      { id: inactiveTarget.id, status: "active" },
      {
        actorUserId: adminUser.id,
        ipAddress: "127.0.0.1",
        userAgent: "test-agent",
        getUserById: async () => inactiveTarget,
        listActiveUsers: async () => [adminUser],
        setInternalStatus: async (_id, status) => ({ ...inactiveTarget, status }),
        syncExternalUserBanStatus: async (params) => {
          reactivateBannedFlag = params.banned;
          return {
            status: "synced",
            totalIdentities: params.providerSubjects.length,
            syncedCount: params.providerSubjects.length,
            failedCount: 0,
          };
        },
        writeAuditLog: async () => {},
      },
    );
    expect(reactivateRes.user.status).toBe("active");
    expect(reactivateBannedFlag).toBe(false);
    expect(reactivateRes.partial).toBe(false);

    // 4. Tentativa de autodesativação -> bloqueada
    await expect(
      executeSetUserStatus(
        { id: adminUser.id, status: "inactive" },
        {
          actorUserId: adminUser.id,
          ipAddress: null,
          userAgent: null,
          getUserById: async () => adminUser,
          listActiveUsers: async () => [adminUser],
          setInternalStatus: async () => adminUser,
          syncExternalUserBanStatus: async () => ({
            status: "skipped",
            totalIdentities: 0,
            syncedCount: 0,
            failedCount: 0,
          }),
          writeAuditLog: async () => {},
        },
      ),
    ).rejects.toThrow("própria conta");

    // 5. Tentativa de desativar o último administrador de usuários -> bloqueada
    await expect(
      executeSetUserStatus(
        { id: adminUser.id, status: "inactive" },
        {
          actorUserId: "cccccccc-cccc-cccc-cccc-cccccccccccc",
          ipAddress: null,
          userAgent: null,
          getUserById: async () => adminUser,
          listActiveUsers: async () => [adminUser, targetActive],
          setInternalStatus: async () => adminUser,
          syncExternalUserBanStatus: async () => ({
            status: "skipped",
            totalIdentities: 0,
            syncedCount: 0,
            failedCount: 0,
          }),
          writeAuditLog: async () => {},
        },
      ),
    ).rejects.toThrow("último usuário ativo");

    // 6. Concorrência na atualização de status para o mesmo usuário -> rejeita corrida com ConflictError
    let releaseFirst!: () => void;
    const firstLock = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const p1 = executeSetUserStatus(
      { id: targetActive.id, status: "inactive" },
      {
        actorUserId: adminUser.id,
        ipAddress: null,
        userAgent: null,
        getUserById: async () => {
          await firstLock;
          return targetActive;
        },
        listActiveUsers: async () => [adminUser, targetActive],
        setInternalStatus: async (_id, status) => ({ ...targetActive, status }),
        syncExternalUserBanStatus: async () => ({
          status: "synced",
          totalIdentities: 2,
          syncedCount: 2,
          failedCount: 0,
        }),
        writeAuditLog: async () => {},
      },
    );
    await expect(
      executeSetUserStatus(
        { id: targetActive.id, status: "active" },
        {
          actorUserId: adminUser.id,
          ipAddress: null,
          userAgent: null,
          getUserById: async () => targetActive,
          listActiveUsers: async () => [adminUser, targetActive],
          setInternalStatus: async (_id, status) => ({ ...targetActive, status }),
          syncExternalUserBanStatus: async () => ({
            status: "skipped",
            totalIdentities: 0,
            syncedCount: 0,
            failedCount: 0,
          }),
          writeAuditLog: async () => {},
        },
      ),
    ).rejects.toThrow(ConflictError);
    releaseFirst();
    await p1;

    // 7. Usuário convidado (`invited`) sem acesso em getSessionServerFn
    const invitedAuth = buildSessionAuthFromInternalUser({
      internalUser: makeUser({ status: "invited" }),
      providerSubject: "sub-invited",
      email: "convidado@artenmolduras.com.br",
      ipAddress: null,
      userAgent: null,
    });
    expect(invitedAuth.isAuthenticated).toBe(true);
    expect(invitedAuth.isActive).toBe(false);
    expect(invitedAuth.roles).toEqual([]);
    expect(invitedAuth.permissions).toEqual([]);

    // 8. Revalidação no foco, limpeza de token/cache e redirecionamento para /login?expired=1
    const authCtxSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "components", "auth", "AuthContextProvider.tsx"),
      "utf8",
    );
    expect(authCtxSrc).toContain("refetchOnWindowFocus: true");
    expect(authCtxSrc).toContain("refreshInFlightRef");
    expect(authCtxSrc).toContain("sessionTokenStore.clear()");
    expect(authCtxSrc).toContain("qc.clear()");
    expect(authCtxSrc).toContain('expired: "1"');
  });

  test("migration incremental 20261207010000 remove bypass admin no SQL de forma idempotente e preserva todas as permissões do seed", () => {
    const removeBypassSql = fs.readFileSync(
      path.join(
        ROOT_DIR,
        "supabase",
        "migrations",
        "20261207010000_remove_admin_hardcoded_bypass.sql",
      ),
      "utf8",
    );

    // Idempotência do seed completo para o perfil admin via role_permissions
    expect(removeBypassSql).toContain("INSERT INTO public.role_permissions (role_id, permission_id)");
    expect(removeBypassSql).toContain("ON CONFLICT (role_id, permission_id) DO NOTHING");
    expect(removeBypassSql).toContain("CREATE OR REPLACE FUNCTION public.app_user_has_permission");

    // Isola o corpo da função app_user_has_permission e garante ausência de bypass por r.code = 'admin'
    const fnStart = removeBypassSql.indexOf("CREATE OR REPLACE FUNCTION public.app_user_has_permission");
    const fnBody = removeBypassSql.slice(fnStart);
    expect(fnBody).not.toMatch(/r\.code\s*=\s*'admin'/i);
    expect(fnBody).not.toMatch(/cr\.code\s*=\s*'admin'/i);
    expect(fnBody).toContain("JOIN public.role_permissions rp ON rp.role_id = r.id");
    expect(fnBody).toContain("JOIN public.permissions p ON p.id = rp.permission_id");
    expect(fnBody).toContain("AND p.code = p_permission_code");
    expect(fnBody).toContain("REVOKE ALL ON FUNCTION public.app_user_has_permission(UUID, TEXT) FROM PUBLIC");

    // Ausência de bypass hardcoded nos guards TS
    for (const guardRelPath of [
      ["src", "lib", "auth", "permission.guard.ts"],
      ["src", "lib", "server", "auth", "permission.guard.ts"],
      ["src", "lib", "server", "auth", "authorization.ts"],
    ]) {
      const src = fs.readFileSync(path.join(ROOT_DIR, ...guardRelPath), "utf8");
      expect(src).not.toContain('roles.includes("admin")');
    }
  });
});
