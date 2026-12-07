/**
 * ART FRAME HUB — Script de Reset Seguro do Ambiente STAGING
 *
 * Execução:
 *   APP_ENV=staging bun run staging:reset -- --confirm-staging-reset
 *
 * Limpa exclusivamente dados operacionais/fictícios do banco de STAGING
 * (preservando schema, migrations, perfis RBAC e permissões) e reaplica o seed limpo.
 */
import { createClient } from "@supabase/supabase-js";
import {
  getAppEnvironment,
  validateStagingDatabaseIsolation,
} from "../../src/lib/config/app-environment";
import { runStagingSeed } from "./seed-staging";
import { loadStagingEnv } from "./staging-env";

async function runStagingReset(): Promise<void> {
  loadStagingEnv();

  const env = getAppEnvironment();
  if (env !== "staging") {
    throw new Error(
      `BLOQUEIO DE SEGURANÇA: staging:reset exige APP_ENV=staging (atual: "${env}").`,
    );
  }

  const confirmed =
    process.argv.includes("--confirm-staging-reset") || process.env.STAGING_RESET_CONFIRM === "YES";
  if (!confirmed) {
    throw new Error(
      "Confirmação obrigatória ausente. Execute com `-- --confirm-staging-reset` ou `STAGING_RESET_CONFIRM=YES`.",
    );
  }

  const provider = (process.env.DATABASE_PROVIDER || "supabase").trim().toLowerCase();
  if (provider === "postgresql") {
    console.log(
      "[STAGING] DATABASE_PROVIDER=postgresql detectado. Execute `supabase/seed/staging_reset.sql` seguido de `supabase/seed/staging_seed.sql` no PostgreSQL de STAGING.",
    );
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

  const isolation = validateStagingDatabaseIsolation({
    environment: "staging",
    supabaseUrl,
  });
  if (!isolation.ok) {
    throw new Error(isolation.reason);
  }

  if (!serviceRoleKey) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY do projeto STAGING é obrigatória para executar staging:reset.",
    );
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  console.log(`[STAGING] Limpando dados transacionais/fictícios em: ${supabaseUrl}`);

  // Ordem respeitando chaves estrangeiras (sem tocar em roles, permissions ou role_permissions)
  const tablesInDeleteOrder = [
    "ordem_producao_itens",
    "ordens_producao",
    "notificacoes_whatsapp",
    "pagamentos",
    "reservas_estoque",
    "estoque_movimentacoes",
    "retalhos",
    "pedido_itens",
    "pedidos",
    "ordem_producao",
    "orcamento_itens",
    "orcamentos",
    "historico",
    "importacoes",
    "produtos",
    "clientes",
    "auth_audit_log",
  ];

  for (const table of tablesInDeleteOrder) {
    const { error } = await admin
      .from(table)
      .delete()
      .neq("id", "00000000-0000-0000-0000-000000000000");
    if (error) {
      console.warn(`[STAGING] Aviso ao limpar "${table}": ${error.message}`);
    }
  }

  console.log("[STAGING] Dados limpos. Reaplicando seed de homologação...");
  await runStagingSeed();
}

if (import.meta.main) {
  runStagingReset().catch((err) => {
    console.error("[STAGING] Erro no reset:", (err as Error)?.message ?? err);
    process.exit(1);
  });
}
