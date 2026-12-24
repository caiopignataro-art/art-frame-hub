/**
 * Suíte de Verificação — Rodada de Correções e Estabilização Pós-Redesign.
 *
 * Cobre:
 * 1. Guardas RBAC por módulo e subrota (anônimo, inativo e perfis parciais).
 * 2. Renderização SSR e prevenção de hydration mismatch em `SidebarProvider`.
 * 3. Auditoria estrutural de `AppShell.tsx`, `CommandPalette.tsx`, `AuthContextProvider.tsx`
 *    e `command-search.service.ts` (sem consultas privadas durante loading/anônimo e busca limitada).
 */
import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "bun:test";
import { canAccessPathname, canExecute, ROUTE_REQUIRED_PERMISSIONS } from "@/lib/auth/permission.guard";
import { hasPermission } from "@/lib/server/auth/authorization";
import { createEmptyAuthContext } from "@/lib/server/auth/auth.context";
import { Sidebar, SidebarProvider } from "@/components/ui/sidebar";
import { INITIAL_ROLES_SEED } from "@/types/permissions";
import type { AuthContext } from "@/types/auth";

const ROOT_DIR = path.resolve(import.meta.dir, "..");

function makeAuth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    ...createEmptyAuthContext(),
    isAuthenticated: true,
    isActive: true,
    appUserId: "11111111-1111-1111-1111-111111111111",
    provider: "supabase",
    providerSubject: "22222222-2222-2222-2222-222222222222",
    email: "teste@artenmolduras.local",
    name: "Usuário Teste",
    status: "active",
    roles: ["consulta"],
    permissions: [],
    ...overrides,
  };
}

describe("1. RBAC por Módulo e Subrota (Anônimo, Inativo e Perfis Parciais)", () => {
  const protectedRoutes = Object.keys(ROUTE_REQUIRED_PERMISSIONS);

  test("usuário anônimo não acessa nenhuma rota protegida (apenas /login e /reset-password)", () => {
    const anon = createEmptyAuthContext();
    expect(canAccessPathname(anon, "/login")).toBe(true);
    expect(canAccessPathname(anon, "/reset-password")).toBe(true);
    for (const route of protectedRoutes) {
      expect(canAccessPathname(anon, route)).toBe(false);
    }
    expect(canAccessPathname(anon, "/producao/ordens/op-123")).toBe(false);
  });

  test("usuário autenticado mas inativo/suspenso/convidado não acessa rotas protegidas", () => {
    for (const status of ["inactive", "suspended", "invited"] as const) {
      const user = makeAuth({ isActive: false, status, permissions: ["pedidos.view"] });
      expect(canAccessPathname(user, "/login")).toBe(true);
      expect(canAccessPathname(user, "/reset-password")).toBe(true);
      for (const route of protectedRoutes) {
        expect(canAccessPathname(user, route)).toBe(false);
      }
    }
  });

  test("subrotas de produtos, pedidos, estoque e produção respeitam permissões individuais", () => {
    const estoqueViewer = makeAuth({
      roles: ["estoque"],
      permissions: ["produtos.view", "estoque.view"],
    });

    // Tem acesso a /produtos e /produtos/essenciais, mas NÃO a /produtos/importacao
    expect(canAccessPathname(estoqueViewer, "/produtos")).toBe(true);
    expect(canAccessPathname(estoqueViewer, "/produtos/essenciais")).toBe(true);
    expect(canAccessPathname(estoqueViewer, "/produtos/importacao")).toBe(false);

    // Subrotas de estoque permitidas; produção e configurações bloqueadas
    expect(canAccessPathname(estoqueViewer, "/estoque")).toBe(true);
    expect(canAccessPathname(estoqueViewer, "/estoque/retalhos")).toBe(true);
    expect(canAccessPathname(estoqueViewer, "/estoque/movimentacoes")).toBe(true);
    expect(canAccessPathname(estoqueViewer, "/estoque/ordens")).toBe(true);
    expect(canAccessPathname(estoqueViewer, "/producao")).toBe(false);
    expect(canAccessPathname(estoqueViewer, "/producao/ordens")).toBe(false);
    expect(canAccessPathname(estoqueViewer, "/producao/ordens/abc")).toBe(false);
    expect(canAccessPathname(estoqueViewer, "/configuracoes")).toBe(false);

    // Usuário com pedidos.view mas sem pedidos.create/update acessa /pedidos, mas não /pedidos/novo
    const consulta = makeAuth({
      roles: ["consulta"],
      permissions: ["pedidos.view"],
    });
    expect(canAccessPathname(consulta, "/pedidos")).toBe(true);
    expect(canAccessPathname(consulta, "/pedidos/novo")).toBe(false);
  });
});

describe("2. Sidebar SSR e Prevenção de Hydration Mismatch", () => {
  test("SidebarProvider renderiza HTML consistente no SSR com estado inicial determinístico", () => {
    const htmlExpanded = renderToString(
      React.createElement(
        SidebarProvider,
        { defaultOpen: true },
        React.createElement(
          Sidebar,
          { collapsible: "icon" },
          React.createElement("div", null, "Nav"),
        ),
      ),
    );
    expect(htmlExpanded).toContain('data-state="expanded"');
    expect(htmlExpanded).toContain('data-collapsible=""');

    const htmlCollapsed = renderToString(
      React.createElement(
        SidebarProvider,
        { defaultOpen: false },
        React.createElement(
          Sidebar,
          { collapsible: "icon" },
          React.createElement("div", null, "Nav"),
        ),
      ),
    );
    expect(htmlCollapsed).toContain('data-state="collapsed"');
    expect(htmlCollapsed).toContain('data-collapsible="icon"');
  });

  test("sidebar.tsx lê cookie apenas em useEffect (pós-mount) e preserva Ctrl+B e sidebar_state", () => {
    const sidebarSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "components", "ui", "sidebar.tsx"),
      "utf8",
    );
    expect(sidebarSrc).toContain("React.useState(defaultOpen)");
    expect(sidebarSrc).not.toMatch(/React\.useState\(\(\)\s*=>\s*\{[\s\S]*?document\.cookie/);
    expect(sidebarSrc).toContain("SIDEBAR_COOKIE_NAME");
    expect(sidebarSrc).toContain('SIDEBAR_KEYBOARD_SHORTCUT = "b"');
    expect(sidebarSrc).toContain("SameSite=Lax");
  });
});

describe("3. Auditoria Estrutural de Consultas Protegidas, Navegação e Command Palette", () => {
  test("AppShell.tsx não libera navegação nem alertas para !auth.isAuthenticated e filtra subitems via canPath", () => {
    const appShellSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "components", "layout", "AppShell.tsx"),
      "utf8",
    );
    expect(appShellSrc).not.toContain("!auth.isAuthenticated ||");
    expect(appShellSrc).not.toContain("if (!auth.isAuthenticated) return true");
    expect(appShellSrc).toContain("canPath(sub.to)");
    expect(appShellSrc).toContain('can("produtos.view")');
    expect(appShellSrc).toContain(
      "!isLoading && (!authRequired || (auth.isAuthenticated && auth.isActive))",
    );
  });

  test("CommandPalette.tsx usa debounce, busca paginada/limitada e respeita RBAC e isLoading", () => {
    const cpSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "components", "layout", "CommandPalette.tsx"),
      "utf8",
    );
    expect(cpSrc).not.toContain("!auth.isAuthenticated ||");
    expect(cpSrc).not.toContain("if (!auth.isAuthenticated) return true");
    expect(cpSrc).toContain("SEARCH_DEBOUNCE_MS");
    expect(cpSrc).toContain("SEARCH_LIMIT");
    expect(cpSrc).toContain("commandSearchService");
    expect(cpSrc).toContain('can("pedidos.view")');
    expect(cpSrc).toContain('can("clientes.view")');
    expect(cpSrc).toContain('can("produtos.view")');
    expect(cpSrc).toContain('can("producao.view")');
    expect(cpSrc).toContain(
      "!isLoading && (!authRequired || (auth.isAuthenticated && auth.isActive))",
    );

    const searchSvcSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "lib", "services", "command-search.service.ts"),
      "utf8",
    );
    expect(searchSvcSrc).toContain(".range(from, to)");
    expect(searchSvcSrc).toContain("parseNumericToken");
  });

  test("AuthContextProvider.tsx bloqueia can/canAny/canModule/canPath durante sessionQuery.isLoading e expõe estados explícitos", () => {
    const authCtxSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "components", "auth", "AuthContextProvider.tsx"),
      "utf8",
    );
    expect(authCtxSrc).toContain("if (sessionQuery.isLoading) return false;");
    expect(authCtxSrc).toContain("isAuthenticated: auth.isAuthenticated");
    expect(authCtxSrc).toContain("isActive: auth.isActive");
    expect(authCtxSrc).toContain("Acesso Desativado");
  });

  test("__root.tsx protege <Outlet /> com <RouteAccessGuard> antes da montagem de qualquer rota privada", () => {
    const rootSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "routes", "__root.tsx"),
      "utf8",
    );
    expect(rootSrc).toContain("RouteAccessGuard");
    expect(rootSrc).toMatch(/<AuthProvider>[\s\S]*?<RouteAccessGuard>[\s\S]*?<Outlet\s*\/>[\s\S]*?<\/RouteAccessGuard>[\s\S]*?<\/AuthProvider>/);

    const appShellSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src", "components", "layout", "AppShell.tsx"),
      "utf8",
    );
    expect(appShellSrc).not.toContain("<RouteAccessGuard>");
  });

  test("proteção granular das ações operacionais cobre todos os módulos e mantém paridade com o backend", () => {
    const roleAuth = (roleCode: string) => {
      const role = INITIAL_ROLES_SEED.find((r) => r.code === roleCode)!;
      return makeAuth({ roles: [role.code], permissions: [...role.permissions] });
    };

    const admin = roleAuth("admin");
    const consulta = roleAuth("consulta");
    const atendimento = roleAuth("atendimento");
    const financeiro = roleAuth("financeiro");
    const estoque = roleAuth("estoque");
    const producao = roleAuth("producao");

    // 1. Consulta: leitura permitida, todas as mutações bloqueadas (paridade UI == backend)
    for (const viewPerm of [
      "dashboard.view",
      "clientes.view",
      "produtos.view",
      "pedidos.view",
      "pagamentos.view",
      "estoque.view",
      "producao.view",
    ] as const) {
      expect(canExecute(consulta, viewPerm)).toBe(true);
      expect(hasPermission(consulta, viewPerm)).toBe(true);
    }
    for (const writePerm of [
      "clientes.create",
      "clientes.update",
      "pedidos.create",
      "pedidos.approve",
      "produtos.update",
      "produtos.bulk_update",
      "produtos.import",
      "estoque.discard",
      "producao.create_order",
      "producao.prepare_component",
      "producao.mark_problem",
      "producao.complete_item",
      "producao.complete_order",
      "producao.cancel_order",
      "producao.archive_order",
      "pagamentos.create",
    ] as const) {
      expect(canExecute(consulta, writePerm)).toBe(false);
      expect(hasPermission(consulta, writePerm)).toBe(false);
      expect(canExecute(admin, writePerm)).toBe(true);
      expect(hasPermission(admin, writePerm)).toBe(true);
    }

    // 2. Perfis especializados: ações permitidas vs bloqueadas
    expect(canExecute(atendimento, "clientes.create")).toBe(true);
    expect(canExecute(atendimento, "pedidos.approve")).toBe(true);
    expect(canExecute(atendimento, "produtos.import")).toBe(false);
    expect(canExecute(atendimento, "producao.cancel_order")).toBe(false);

    expect(canExecute(financeiro, "pagamentos.create")).toBe(true);
    expect(canExecute(financeiro, "pagamentos.manage")).toBe(true);
    expect(canExecute(financeiro, "clientes.create")).toBe(false);
    expect(canExecute(financeiro, "estoque.discard")).toBe(false);

    expect(canExecute(estoque, "produtos.import")).toBe(true);
    expect(canExecute(estoque, "produtos.bulk_update")).toBe(true);
    expect(canExecute(estoque, "estoque.discard")).toBe(true);
    expect(canExecute(estoque, "pagamentos.create")).toBe(false);

    expect(canExecute(producao, "producao.create_order")).toBe(true);
    expect(canExecute(producao, "producao.prepare_component")).toBe(true);
    expect(canExecute(producao, "producao.mark_problem")).toBe(true);
    expect(canExecute(producao, "producao.complete_item")).toBe(true);
    expect(canExecute(producao, "producao.complete_order")).toBe(true);
    expect(canExecute(producao, "producao.cancel_order")).toBe(true);
    expect(canExecute(producao, "producao.archive_order")).toBe(true);
    expect(canExecute(producao, "clientes.create")).toBe(false);
    expect(canExecute(producao, "pagamentos.create")).toBe(false);

    // 3. Auditoria estrutural: todas as telas e componentes operacionais usam useAuth e códigos reais
    const auditedFiles: Array<{ relPath: string[]; expectedPerms: string[] }> = [
      { relPath: ["src", "routes", "clientes.tsx"], expectedPerms: ["clientes.create", "clientes.update"] },
      { relPath: ["src", "components", "erp", "ClienteFormDialog.tsx"], expectedPerms: ["clientes.create", "clientes.update"] },
      { relPath: ["src", "routes", "dashboard.tsx"], expectedPerms: ["produtos.view", "pedidos.create"] },
      { relPath: ["src", "routes", "pedidos.index.tsx"], expectedPerms: ["pedidos.create", "pedidos.update"] },
      { relPath: ["src", "routes", "pedidos.novo.tsx"], expectedPerms: ["pedidos.create", "pedidos.update", "pedidos.approve"] },
      { relPath: ["src", "components", "erp", "PedidoDetailDialog.tsx"], expectedPerms: ["pedidos.update", "pedidos.approve", "pedidos.reopen", "pedidos.whatsapp"] },
      { relPath: ["src", "components", "calculadora", "Calculadora.tsx"], expectedPerms: ["pedidos.create", "orcamentos.create"] },
      { relPath: ["src", "routes", "produtos.index.tsx"], expectedPerms: ["produtos.update", "produtos.bulk_update"] },
      { relPath: ["src", "routes", "produtos.essenciais.tsx"], expectedPerms: ["produtos.create", "produtos.update"] },
      { relPath: ["src", "routes", "produtos.importacao.tsx"], expectedPerms: ["produtos.import"] },
      { relPath: ["src", "routes", "estoque.retalhos.tsx"], expectedPerms: ["estoque.discard"] },
      { relPath: ["src", "routes", "producao.index.tsx"], expectedPerms: ["pedidos.archive", "producao.complete_order", "pedidos.reopen", "producao.create_order", "pedidos.cancel"] },
      { relPath: ["src", "routes", "producao.ordens.index.tsx"], expectedPerms: ["producao.archive_order", "producao.cancel_order"] },
      { relPath: ["src", "routes", "producao.ordens.$id.tsx"], expectedPerms: ["producao.complete_order", "producao.archive_order", "producao.cancel_order"] },
      { relPath: ["src", "components", "erp", "ProductionTable.tsx"], expectedPerms: ["producao.complete_order", "producao.complete_item", "producao.prepare_component", "producao.mark_problem"] },
      { relPath: ["src", "routes", "pagamentos.tsx"], expectedPerms: ["pagamentos.create", "pagamentos.manage"] },
    ];

    for (const item of auditedFiles) {
      const content = fs.readFileSync(path.join(ROOT_DIR, ...item.relPath), "utf8");
      expect(content).toContain("useAuth");
      for (const perm of item.expectedPerms) {
        expect(content).toContain(`"${perm}"`);
      }
    }
  });
});
