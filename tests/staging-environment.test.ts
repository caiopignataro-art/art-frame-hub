import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_PRODUCTION_SUPABASE_PROJECT_ID,
  getAppEnvironment,
  getEnvironmentDisplayLabel,
  getSessionCookieNames,
  isExternalIntegrationsBlocked,
  isStagingEnvironment,
  validateStagingDatabaseIsolation,
} from "@/lib/config/app-environment";
import {
  assertExternalIntegrationAllowed,
  checkExternalIntegration,
} from "@/lib/server/guards/external-integrations.guard";
import { createEmptyAuthContext, extractRequestTokens } from "@/lib/server/auth/auth.context";
import {
  requireActiveUser,
  requireAnyPermission,
  requirePermission,
} from "@/lib/server/auth/authorization";
import { canAccessPathname } from "@/lib/auth/permission.guard";
import { getSupabaseEnvConfig } from "@/lib/server/adapters/supabase/supabase-client.server";
import { supabaseServerAuthAdapter } from "@/lib/server/adapters/supabase/auth.adapter";
import { getConfiguredDatabaseProvider } from "@/lib/server/database/database.provider";
import { ForbiddenError, InternalServerError } from "@/lib/server/errors/app-error";
import {
  StagingEnvironmentBadge,
  StagingEnvironmentBanner,
} from "@/components/layout/StagingEnvironmentBanner";
import { INITIAL_ROLES_SEED } from "@/types/permissions";
import type { AuthContext } from "@/types/auth";
import type { DatabaseRepositories } from "@/lib/server/database/database.types";
import { buildSafeWhatsappInsert, whatsappService } from "@/lib/services/whatsapp.service";
import { loadStagingEnv } from "../scripts/staging/staging-env";
import {
  STAGING_CLIENTES,
  STAGING_ORDENS_PRODUCAO,
  STAGING_ORDEM_PRODUCAO_ITENS,
  STAGING_PAGAMENTOS,
  STAGING_PEDIDOS,
  STAGING_PEDIDO_ITENS,
  STAGING_PRODUTOS,
  STAGING_RETALHOS,
  STAGING_USERS,
} from "../scripts/staging/staging-fixtures";

const ROOT_DIR = path.resolve(import.meta.dir, "..");

const ENV_KEYS = [
  "APP_ENV",
  "VITE_APP_ENV",
  "BLOCK_EXTERNAL_INTEGRATIONS",
  "VITE_BLOCK_EXTERNAL_INTEGRATIONS",
  "PRODUCTION_SUPABASE_PROJECT_ID",
  "PRODUCTION_SUPABASE_URL",
  "SUPABASE_URL",
  "VITE_SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "VITE_SUPABASE_PUBLISHABLE_KEY",
  "DATABASE_PROVIDER",
] as const;

const ORIGINAL_ENV: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) {
  ORIGINAL_ENV[k] = process.env[k];
}

function restoreEnv() {
  for (const k of ENV_KEYS) {
    if (ORIGINAL_ENV[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = ORIGINAL_ENV[k];
    }
  }
}

function makeRepoStub(permissions: readonly string[]): DatabaseRepositories {
  return {
    permissions: {
      list: async () => [],
      getUserPermissionCodes: async () => [...permissions],
    },
    auth: {
      writeAuditLog: async () => {},
    },
  } as unknown as DatabaseRepositories;
}

describe("STAGING — Ambiente, Isolamento, Bloqueio Externo, RBAC e Fixtures", () => {
  afterEach(() => {
    restoreEnv();
  });

  test("1. Identificação do ambiente STAGING e renderização visual condicional do banner", () => {
    process.env.APP_ENV = "staging";
    expect(getAppEnvironment()).toBe("staging");
    expect(isStagingEnvironment()).toBe(true);
    expect(getEnvironmentDisplayLabel()).toBe("STAGING / AMBIENTE DE TESTES");

    const bannerHtml = renderToStaticMarkup(React.createElement(StagingEnvironmentBanner));
    expect(bannerHtml).toContain("STAGING / AMBIENTE DE TESTES");
    expect(bannerHtml).toContain("Integrações externas bloqueadas");

    const badgeHtml = renderToStaticMarkup(React.createElement(StagingEnvironmentBadge));
    expect(badgeHtml).toContain("STAGING");

    // Em produção, banner e badge não renderizam nada (layout intacto)
    process.env.APP_ENV = "production";
    delete process.env.VITE_APP_ENV;
    expect(isStagingEnvironment()).toBe(false);
    expect(renderToStaticMarkup(React.createElement(StagingEnvironmentBanner))).toBe("");
    expect(renderToStaticMarkup(React.createElement(StagingEnvironmentBadge))).toBe("");
  });

  test("2. Isolamento de sessões e cookies HttpOnly entre STAGING e PRODUÇÃO", () => {
    process.env.APP_ENV = "staging";
    const stgCookies = getSessionCookieNames();
    expect(stgCookies.accessTokenCookie).toBe("afh_stg_access_token");
    expect(stgCookies.refreshTokenCookie).toBe("afh_stg_refresh_token");

    // Cookie de produção NÃO deve ser lido pelo ambiente STAGING
    const reqWithProdCookie = new Request("http://localhost:3000/", {
      headers: {
        cookie: "afh_access_token=prod_tok; afh_refresh_token=prod_ref",
      },
    });
    const extractedFromProd = extractRequestTokens(reqWithProdCookie);
    expect(extractedFromProd.accessToken).toBeNull();
    expect(extractedFromProd.refreshToken).toBeNull();

    // Cookie de STAGING é lido corretamente em STAGING
    const reqWithStgCookie = new Request("http://localhost:3000/", {
      headers: {
        cookie: "afh_stg_access_token=stg_tok; afh_stg_refresh_token=stg_ref",
      },
    });
    const extractedFromStg = extractRequestTokens(reqWithStgCookie);
    expect(extractedFromStg.accessToken).toBe("stg_tok");
    expect(extractedFromStg.refreshToken).toBe("stg_ref");

    // Em produção, volta para os cookies padrão
    process.env.APP_ENV = "production";
    delete process.env.VITE_APP_ENV;
    expect(getSessionCookieNames()).toEqual({
      accessTokenCookie: "afh_access_token",
      refreshTokenCookie: "afh_refresh_token",
    });
  });

  test("3. Trava fail-closed impede STAGING de conectar ao banco Supabase de produção", () => {
    process.env.APP_ENV = "staging";
    process.env.SUPABASE_URL = `https://${DEFAULT_PRODUCTION_SUPABASE_PROJECT_ID}.supabase.co`;
    process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_fake";

    const blocked = validateStagingDatabaseIsolation({
      environment: "staging",
      supabaseUrl: process.env.SUPABASE_URL,
    });
    expect(blocked.ok).toBe(false);
    expect(() => getSupabaseEnvConfig()).toThrow(InternalServerError);

    // URL dedicada de STAGING é permitida
    process.env.SUPABASE_URL = "https://artframehub-staging-isolated.supabase.co";
    const allowed = validateStagingDatabaseIsolation({
      environment: "staging",
      supabaseUrl: process.env.SUPABASE_URL,
    });
    expect(allowed.ok).toBe(true);
    expect(getSupabaseEnvConfig().url).toBe("https://artframehub-staging-isolated.supabase.co");
  });

  test("4. Bloqueio de integrações externas em STAGING (WhatsApp, e-mail, gateway, webhook)", async () => {
    process.env.APP_ENV = "staging";
    expect(isExternalIntegrationsBlocked()).toBe(true);

    for (const channel of ["whatsapp", "email", "payment_gateway", "webhook"] as const) {
      const check = checkExternalIntegration(channel);
      expect(check.blocked).toBe(true);
      expect(check.allowed).toBe(false);
      expect(() => assertExternalIntegrationAllowed(channel)).toThrow(ForbiddenError);
    }

    // Recuperação de senha via e-mail externo bloqueada no auth.adapter.ts em STAGING
    await expect(
      supabaseServerAuthAdapter.requestPasswordReset("admin.staging@artframehub.local"),
    ).rejects.toThrow(ForbiddenError);

    // PedidoDetailDialog bloqueia window.open(whatsappUrl) em STAGING
    const dialogSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "components", "erp", "PedidoDetailDialog.tsx"),
      "utf8",
    );
    expect(dialogSrc).toContain("isExternalIntegrationsBlocked()");
  });

  test("5. Usuários de teste STAGING cobrem os 6 perfis RBAC + 1 inativo e respeitam rotas e Server Functions", async () => {
    const roleMap = new Map(INITIAL_ROLES_SEED.map((r) => [r.code, r]));
    const activeUsers = STAGING_USERS.filter((u) => u.status === "active");
    const inactiveUsers = STAGING_USERS.filter((u) => u.status === "inactive");

    expect(activeUsers.length).toBe(6);
    expect(inactiveUsers.length).toBe(1);
    expect(new Set(activeUsers.map((u) => u.roleCode)).size).toBe(6);

    for (const u of STAGING_USERS) {
      expect(u.email.endsWith("@artframehub.local")).toBe(true);
      const role = roleMap.get(u.roleCode);
      expect(role).toBeDefined();

      const authCtx: AuthContext = {
        ...createEmptyAuthContext(),
        userId: u.id,
        providerSubject: `stg-sub-${u.id}`,
        email: u.email,
        name: u.name,
        status: u.status,
        isAuthenticated: true,
        isActive: u.status === "active",
        roles: [u.roleCode],
        permissions: [...role!.permissions],
      };

      const repoStub = makeRepoStub(role!.permissions);

      if (u.status === "inactive") {
        expect(() => requireActiveUser(authCtx)).toThrow(ForbiddenError);
        expect(canAccessPathname(authCtx, "/dashboard")).toBe(false);
        await expect(requirePermission(authCtx, "dashboard.view", repoStub)).rejects.toThrow(
          ForbiddenError,
        );
        continue;
      }

      // Todos os perfis ativos acessam /dashboard
      expect(canAccessPathname(authCtx, "/dashboard")).toBe(true);

      // Apenas admin acessa /configuracoes e usuários/perfis nas Server Functions
      if (u.roleCode === "admin") {
        expect(canAccessPathname(authCtx, "/configuracoes")).toBe(true);
        await expect(
          requirePermission(authCtx, "usuarios.create", repoStub),
        ).resolves.toBeDefined();
        await expect(
          requireAnyPermission(authCtx, ["perfis.create", "roles.manage"], repoStub),
        ).resolves.toBeDefined();
      } else {
        expect(canAccessPathname(authCtx, "/configuracoes")).toBe(false);
        await expect(requirePermission(authCtx, "usuarios.create", repoStub)).rejects.toThrow(
          ForbiddenError,
        );
        await expect(
          requireAnyPermission(authCtx, ["perfis.create", "roles.manage"], repoStub),
        ).rejects.toThrow(ForbiddenError);
      }

      // Validação específica por perfil
      if (u.roleCode === "financeiro") {
        await expect(
          requirePermission(authCtx, "pagamentos.manage", repoStub),
        ).resolves.toBeDefined();
        await expect(requirePermission(authCtx, "producao.create_order", repoStub)).rejects.toThrow(
          ForbiddenError,
        );
      }

      if (u.roleCode === "producao") {
        await expect(
          requirePermission(authCtx, "producao.create_order", repoStub),
        ).resolves.toBeDefined();
        await expect(requirePermission(authCtx, "pagamentos.delete", repoStub)).rejects.toThrow(
          ForbiddenError,
        );
      }

      if (u.roleCode === "estoque") {
        await expect(requirePermission(authCtx, "estoque.adjust", repoStub)).resolves.toBeDefined();
        await expect(requirePermission(authCtx, "pedidos.approve", repoStub)).rejects.toThrow(
          ForbiddenError,
        );
      }

      if (u.roleCode === "consulta") {
        await expect(requirePermission(authCtx, "pedidos.view", repoStub)).resolves.toBeDefined();
        await expect(requirePermission(authCtx, "pedidos.create", repoStub)).rejects.toThrow(
          ForbiddenError,
        );
      }
    }
  });

  test("6. Integridade referencial dos dados fictícios e scripts SQL de seed/reset", () => {
    const clienteIds = new Set(STAGING_CLIENTES.map((c) => c.id));
    const produtoIds = new Set(STAGING_PRODUTOS.map((p) => p.id));
    const pedidoIds = new Set(STAGING_PEDIDOS.map((p) => p.id));
    const pedidoItemIds = new Set(STAGING_PEDIDO_ITENS.map((i) => i.id));
    const opIds = new Set(STAGING_ORDENS_PRODUCAO.map((o) => o.id));

    // Nenhum e-mail real nos clientes fictícios
    for (const c of STAGING_CLIENTES) {
      expect(c.email.endsWith("staging.local")).toBe(true);
      expect(c.whatsapp.startsWith("55119000000")).toBe(true);
    }

    // Todos os 5 status de pedido cobertos no seed
    const pedidoStatuses = new Set(STAGING_PEDIDOS.map((p) => p.status));
    expect(pedidoStatuses).toEqual(
      new Set(["orcamento", "aprovado", "em_producao", "pronto", "entregue"]),
    );

    for (const p of STAGING_PEDIDOS) {
      expect(clienteIds.has(p.cliente_id)).toBe(true);
      if (p.ordem_producao_id) expect(opIds.has(p.ordem_producao_id)).toBe(true);
    }
    for (const i of STAGING_PEDIDO_ITENS) {
      expect(pedidoIds.has(i.pedido_id)).toBe(true);
      expect(produtoIds.has(i.produto_id)).toBe(true);
    }
    for (const oi of STAGING_ORDEM_PRODUCAO_ITENS) {
      expect(opIds.has(oi.ordem_producao_id)).toBe(true);
      expect(pedidoIds.has(oi.pedido_id)).toBe(true);
      expect(pedidoItemIds.has(oi.item_pedido_id)).toBe(true);
    }
    for (const pg of STAGING_PAGAMENTOS) {
      expect(pedidoIds.has(pg.pedido_id)).toBe(true);
    }
    for (const r of STAGING_RETALHOS) {
      expect(produtoIds.has(r.produto_id)).toBe(true);
    }

    // Scripts SQL existem e reset preserva tabelas estruturais/RBAC
    const seedSql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase", "seed", "staging_seed.sql"),
      "utf8",
    );
    const resetSql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase", "seed", "staging_reset.sql"),
      "utf8",
    );

    expect(seedSql).toContain("ON CONFLICT");
    expect(seedSql).toContain("admin.staging@artframehub.local");
    expect(resetSql).toContain("DELETE FROM public.pedidos;");
    expect(resetSql).not.toContain("DELETE FROM public.roles");
    expect(resetSql).not.toContain("DELETE FROM public.permissions");
    expect(resetSql).not.toContain("DELETE FROM public.role_permissions");
    expect(resetSql).not.toContain("DELETE FROM public.configuracoes_sistema");
  });

  test("7. Compatibilidade com Database Provider (supabase e contrato postgresql)", () => {
    process.env.DATABASE_PROVIDER = "supabase";
    expect(getConfiguredDatabaseProvider()).toBe("supabase");

    process.env.DATABASE_PROVIDER = "postgresql";
    expect(getConfiguredDatabaseProvider()).toBe("postgresql");
  });

  test("8. Regressão: .env.staging sobrescreve .env e remove fallback para credenciais de produção", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "afh-stg-env-"));
    try {
      const prodUrl = `https://${DEFAULT_PRODUCTION_SUPABASE_PROJECT_ID}.supabase.co`;
      const stgUrl = "https://artframehub-homolog.supabase.co";

      // Caso A: .env.staging define SUPABASE_URL -> deve sobrescrever o valor pré-carregado de .env
      fs.writeFileSync(
        path.join(tmpDir, ".env"),
        `SUPABASE_URL="${prodUrl}"\nSUPABASE_PUBLISHABLE_KEY="prod_key"\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, ".env.staging"),
        `APP_ENV=staging\nSUPABASE_URL="${stgUrl}"\nSUPABASE_PUBLISHABLE_KEY="stg_key"\n`,
        "utf8",
      );

      const envCaseA: Record<string, string | undefined> = {
        SUPABASE_URL: prodUrl,
        SUPABASE_PUBLISHABLE_KEY: "prod_key",
      };
      const resA = loadStagingEnv({ cwd: tmpDir, targetEnv: envCaseA });
      expect(resA.stagingFileFound).toBe(true);
      expect(envCaseA.SUPABASE_URL).toBe(stgUrl);
      expect(envCaseA.SUPABASE_PUBLISHABLE_KEY).toBe("stg_key");
      expect(envCaseA.APP_ENV).toBe("staging");

      // Caso B: .env.staging omite SUPABASE_URL -> credencial vazada de .env é removida (sem fallback)
      fs.writeFileSync(path.join(tmpDir, ".env.staging"), "APP_ENV=staging\n", "utf8");
      const envCaseB: Record<string, string | undefined> = {
        SUPABASE_URL: prodUrl,
        SUPABASE_PUBLISHABLE_KEY: "prod_key",
      };
      const resB = loadStagingEnv({ cwd: tmpDir, targetEnv: envCaseB });
      expect(resB.strippedDotEnvKeys).toContain("SUPABASE_URL");
      expect(resB.strippedDotEnvKeys).toContain("SUPABASE_PUBLISHABLE_KEY");
      expect(envCaseB.SUPABASE_URL).toBeUndefined();
      expect(envCaseB.SUPABASE_PUBLISHABLE_KEY).toBeUndefined();

      const isolation = validateStagingDatabaseIsolation({
        environment: "staging",
        supabaseUrl: envCaseB.SUPABASE_URL,
      });
      expect(isolation.ok).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("9. Regressão: proteção client-side e sincronização APP_ENV / VITE_APP_ENV no Vite e client.ts", () => {
    const viteConfigSrc = fs.readFileSync(path.join(ROOT_DIR, "vite.config.ts"), "utf8");
    expect(viteConfigSrc).toContain("stagingIsolationPlugin");
    expect(viteConfigSrc).toContain("validateStagingDatabaseIsolation");
    expect(viteConfigSrc).toContain('process.env.APP_ENV = "staging"');
    expect(viteConfigSrc).toContain('process.env.VITE_APP_ENV = "staging"');
    expect(viteConfigSrc).toContain('"import.meta.env.VITE_APP_ENV"');
    expect(viteConfigSrc).toContain('"import.meta.env.VITE_BLOCK_EXTERNAL_INTEGRATIONS"');

    const clientSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "integrations", "supabase", "client.ts"),
      "utf8",
    );
    expect(clientSrc).toContain("validateStagingDatabaseIsolation");

    const seedSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts", "staging", "seed-staging.ts"),
      "utf8",
    );
    const resetSrc = fs.readFileSync(
      path.join(ROOT_DIR, "scripts", "staging", "reset-staging.ts"),
      "utf8",
    );
    expect(seedSrc).toContain("loadStagingEnv()");
    expect(resetSrc).toContain("loadStagingEnv()");
  });

  test("10. Regressão: fila WhatsApp em STAGING grava status 'cancelado' e bloqueia marcarEnviado", async () => {
    process.env.APP_ENV = "staging";

    const stagingRecord = buildSafeWhatsappInsert({
      evento: "pedido_aprovado",
      destinatario: "5511900000001",
      mensagem: "Teste staging",
      payload: { numero_pedido: 90001 },
    });

    expect(stagingRecord.status).toBe("cancelado");
    expect(stagingRecord.erro).toContain("STAGING");
    expect(stagingRecord.payload).toEqual({
      numero_pedido: 90001,
      staging_blocked: true,
      external_dispatch_blocked: true,
    });

    await expect(
      whatsappService.marcarEnviado("00000000-0000-4000-8000-000000000001"),
    ).rejects.toThrow(/STAGING/);

    // Fora de STAGING, preserva comportamento normal (não altera status nem payload)
    process.env.APP_ENV = "production";
    delete process.env.VITE_APP_ENV;
    delete process.env.BLOCK_EXTERNAL_INTEGRATIONS;
    delete process.env.VITE_BLOCK_EXTERNAL_INTEGRATIONS;

    const prodRecord = buildSafeWhatsappInsert({
      evento: "pedido_aprovado",
      destinatario: "5511999999999",
      mensagem: "Pedido aprovado",
      payload: { numero_pedido: 123 },
    });
    expect(prodRecord.status).toBeUndefined();
    expect(prodRecord.erro).toBeUndefined();
    expect(prodRecord.payload).toEqual({ numero_pedido: 123 });
  });
});
