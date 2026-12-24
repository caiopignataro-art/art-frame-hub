/**
 * ART FRAME HUB — Script de Seed do Ambiente STAGING
 *
 * Execução:
 *   APP_ENV=staging bun run staging:seed
 *
 * Garantias de segurança (fail-closed):
 * 1. Recusa execução fora de `APP_ENV=staging`.
 * 2. Recusa conexão se `SUPABASE_URL` coincidir com o projeto de produção.
 * 3. Provisiona usuários de teste no Supabase Auth com `email_confirm: true`
 *    (sem disparar e-mails reais) e vincula aos perfis RBAC oficiais.
 * 4. Popula dados fictícios idempotentes para todos os módulos do ERP.
 */
import { createClient } from "@supabase/supabase-js";
import {
  getAppEnvironment,
  validateStagingDatabaseIsolation,
} from "../../src/lib/config/app-environment";
import { loadStagingEnv } from "./staging-env";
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
} from "./staging-fixtures";

export async function runStagingSeed(): Promise<void> {
  loadStagingEnv();

  const env = getAppEnvironment();
  if (env !== "staging") {
    throw new Error(`BLOQUEIO DE SEGURANÇA: staging:seed exige APP_ENV=staging (atual: "${env}").`);
  }

  const provider = (process.env.DATABASE_PROVIDER || "supabase").trim().toLowerCase();
  if (provider === "postgresql") {
    console.log(
      "[STAGING] DATABASE_PROVIDER=postgresql detectado. Execute `supabase/seed/staging_seed.sql` diretamente no banco PostgreSQL de STAGING via psql.",
    );
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const defaultPassword =
    (process.env.STAGING_SEED_DEFAULT_PASSWORD || "").trim() || "Staging@ArtFrame2026!";

  const isolation = validateStagingDatabaseIsolation({
    environment: "staging",
    supabaseUrl,
  });
  if (!isolation.ok) {
    throw new Error(isolation.reason);
  }

  if (!serviceRoleKey) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY do projeto STAGING é obrigatória para executar staging:seed.",
    );
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  console.log(`[STAGING] Iniciando seed no banco isolado: ${supabaseUrl}`);

  // 1. Carrega perfis RBAC existentes
  const { data: roles, error: rolesError } = await admin.from("roles").select("id, code");
  if (rolesError || !roles || roles.length === 0) {
    throw new Error(
      `Perfis RBAC não encontrados em public.roles. Aplique as migrations no banco de STAGING antes do seed. Detalhe: ${rolesError?.message ?? "tabela vazia"}`,
    );
  }
  const roleIdByCode = new Map(roles.map((r) => [r.code as string, r.id as string]));

  // 2. Provisiona usuários no Supabase Auth (email_confirm: true -> zero e-mail externo) + app_users + user_roles
  const { data: existingAuthUsers } = await admin.auth.admin.listUsers({ perPage: 200 });
  const authByEmail = new Map(
    (existingAuthUsers?.users ?? []).map((u) => [(u.email ?? "").toLowerCase(), u]),
  );

  for (const u of STAGING_USERS) {
    const roleId = roleIdByCode.get(u.roleCode);
    if (!roleId) {
      throw new Error(`Perfil RBAC "${u.roleCode}" não encontrado em public.roles.`);
    }

    let providerSubject = authByEmail.get(u.email.toLowerCase())?.id ?? null;
    if (!providerSubject) {
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: u.email,
        password: defaultPassword,
        email_confirm: true,
        user_metadata: { name: u.name, staging: true },
      });
      if (createErr || !created.user) {
        throw new Error(`Falha ao criar usuário de teste ${u.email}: ${createErr?.message}`);
      }
      providerSubject = created.user.id;
    }

    const { error: upsertUserErr } = await admin.from("app_users").upsert(
      {
        id: u.id,
        name: u.name,
        email: u.email,
        status: u.status,
      },
      { onConflict: "id" },
    );
    if (upsertUserErr) throw upsertUserErr;

    const { error: upsertIdErr } = await admin.from("auth_identities").upsert(
      {
        app_user_id: u.id,
        provider: "supabase",
        provider_subject: providerSubject,
      },
      { onConflict: "provider,provider_subject" },
    );
    if (upsertIdErr) throw upsertIdErr;

    const { error: upsertRoleErr } = await admin.from("user_roles").upsert(
      {
        user_id: u.id,
        role_id: roleId,
      },
      { onConflict: "user_id,role_id" },
    );
    if (upsertRoleErr) throw upsertRoleErr;
  }
  console.log(`[STAGING] ${STAGING_USERS.length} usuários de teste RBAC sincronizados.`);

  // 3. Clientes, Produtos e Retalhos
  const { error: cliErr } = await admin
    .from("clientes")
    .upsert([...STAGING_CLIENTES], { onConflict: "id" });
  if (cliErr) throw cliErr;

  const { error: prodErr } = await admin
    .from("produtos")
    .upsert([...STAGING_PRODUTOS], { onConflict: "id" });
  if (prodErr) throw prodErr;

  const { error: retErr } = await admin
    .from("retalhos")
    .upsert([...STAGING_RETALHOS], { onConflict: "id" });
  if (retErr) throw retErr;

  // 4. Ordens de Produção, Pedidos, Itens, Itens de OP e Pagamentos
  const { error: opErr } = await admin
    .from("ordem_producao")
    .upsert([...STAGING_ORDENS_PRODUCAO], { onConflict: "id" });
  if (opErr) throw opErr;

  // O banco só aceita pedido aprovado que já tenha pagamento: os novos entram como orçamento e
  // recebem o status final depois dos pagamentos.
  const { error: pedErr } = await admin.from("pedidos").upsert(
    STAGING_PEDIDOS.map((p) => (p.status === "aprovado" ? { ...p, status: "orcamento" } : p)),
    { onConflict: "id", ignoreDuplicates: true },
  );
  if (pedErr) throw pedErr;

  const { error: itemErr } = await admin
    .from("pedido_itens")
    .upsert([...STAGING_PEDIDO_ITENS], { onConflict: "id" });
  if (itemErr) throw itemErr;

  const { error: opItemErr } = await admin
    .from("ordem_producao_itens")
    .upsert([...STAGING_ORDEM_PRODUCAO_ITENS], { onConflict: "id" });
  if (opItemErr) throw opItemErr;

  const { error: pagErr } = await admin
    .from("pagamentos")
    .upsert([...STAGING_PAGAMENTOS], { onConflict: "id" });
  if (pagErr) throw pagErr;

  const { error: statusErr } = await admin
    .from("pedidos")
    .upsert([...STAGING_PEDIDOS], { onConflict: "id" });
  if (statusErr) throw statusErr;

  console.log(
    "[STAGING] Seed concluído com sucesso! Todos os módulos populados com dados fictícios.",
  );
}

if (import.meta.main) {
  runStagingSeed().catch((err) => {
    console.error("[STAGING] Erro no seed:", (err as Error)?.message ?? err);
    process.exit(1);
  });
}
