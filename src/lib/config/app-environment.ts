/**
 * Configuração central e isomórfica de ambiente do ART FRAME HUB.
 *
 * Responsabilidades:
 * - Identificar o ambiente ativo (`production` | `staging` | `development`).
 * - Isolar nomes de cookies de sessão entre STAGING e PRODUÇÃO.
 * - Controlar bloqueio fail-closed de integrações externas em STAGING.
 * - Fornecer rótulos visuais padronizados para identificação do ambiente de testes.
 */

export type AppEnvironment = "production" | "staging" | "development";

export const DEFAULT_PRODUCTION_SUPABASE_PROJECT_ID = "dsfsokwrybrihesazyxw";

function readEnvValue(serverKey: string, clientKey: string): string | undefined {
  const fromProcess =
    typeof process !== "undefined" && process.env
      ? process.env[serverKey] || process.env[clientKey]
      : undefined;

  if (fromProcess && fromProcess.trim().length > 0) {
    return fromProcess.trim();
  }

  try {
    const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
    const fromVite = metaEnv?.[clientKey] || metaEnv?.[serverKey];
    if (fromVite && fromVite.trim().length > 0) {
      return fromVite.trim();
    }
  } catch {
    // Contexto fora do Vite
  }

  return undefined;
}

/**
 * Resolve o ambiente operacional atual.
 * Prioridade: `APP_ENV` / `VITE_APP_ENV` -> `NODE_ENV` -> `"development"`.
 */
export function getAppEnvironment(): AppEnvironment {
  const explicit = readEnvValue("APP_ENV", "VITE_APP_ENV")?.toLowerCase();
  if (explicit === "staging" || explicit === "homolog" || explicit === "homologacao") {
    return "staging";
  }
  if (explicit === "production" || explicit === "prod") {
    return "production";
  }
  if (explicit === "development" || explicit === "dev") {
    return "development";
  }

  const nodeEnv =
    typeof process !== "undefined" && process.env?.NODE_ENV
      ? process.env.NODE_ENV.trim().toLowerCase()
      : undefined;

  if (nodeEnv === "production") {
    return "production";
  }

  return "development";
}

export function isStagingEnvironment(): boolean {
  return getAppEnvironment() === "staging";
}

export function getEnvironmentDisplayLabel(): string {
  const env = getAppEnvironment();
  if (env === "staging") return "STAGING / AMBIENTE DE TESTES";
  if (env === "development") return "DESENVOLVIMENTO";
  return "PRODUÇÃO";
}

/**
 * Nomes de cookies isolados por ambiente.
 * Em STAGING utiliza prefixo dedicado (`afh_stg_*`) para impedir colisão de sessões
 * com produção mesmo quando acessados no mesmo navegador.
 */
export function getSessionCookieNames(): {
  accessTokenCookie: string;
  refreshTokenCookie: string;
} {
  if (isStagingEnvironment()) {
    return {
      accessTokenCookie: "afh_stg_access_token",
      refreshTokenCookie: "afh_stg_refresh_token",
    };
  }
  return {
    accessTokenCookie: "afh_access_token",
    refreshTokenCookie: "afh_refresh_token",
  };
}

/**
 * Indica se integrações externas (WhatsApp real, e-mails externos, gateways de pagamento
 * e webhooks) estão bloqueadas.
 *
 * Em STAGING o bloqueio é ativo por padrão (fail-closed) e só poderia ser alterado por
 * decisão explícita, nunca acidentalmente.
 */
export function isExternalIntegrationsBlocked(): boolean {
  const explicitBlock = readEnvValue(
    "BLOCK_EXTERNAL_INTEGRATIONS",
    "VITE_BLOCK_EXTERNAL_INTEGRATIONS",
  )?.toLowerCase();

  if (explicitBlock === "true" || explicitBlock === "1") {
    return true;
  }

  if (isStagingEnvironment()) {
    return true;
  }

  return false;
}

/**
 * Validação fail-closed de isolamento do banco de dados em STAGING.
 * Impede que uma instância configurada como `APP_ENV=staging` se conecte ao projeto
 * Supabase ou banco de produção.
 */
export function validateStagingDatabaseIsolation(params: {
  environment?: AppEnvironment;
  supabaseUrl?: string;
  productionProjectId?: string;
  productionSupabaseUrl?: string;
}): { ok: true } | { ok: false; reason: string } {
  const env = params.environment ?? getAppEnvironment();
  if (env !== "staging") {
    return { ok: true };
  }

  const url = (params.supabaseUrl ?? "").trim().toLowerCase();
  if (!url) {
    return {
      ok: false,
      reason:
        "Ambiente STAGING exige SUPABASE_URL dedicado configurado (isolado do banco de produção).",
    };
  }

  const prodProjectId = (
    params.productionProjectId ||
    readEnvValue("PRODUCTION_SUPABASE_PROJECT_ID", "VITE_PRODUCTION_SUPABASE_PROJECT_ID") ||
    DEFAULT_PRODUCTION_SUPABASE_PROJECT_ID
  )
    .trim()
    .toLowerCase();

  const prodUrl = (
    params.productionSupabaseUrl ||
    readEnvValue("PRODUCTION_SUPABASE_URL", "VITE_PRODUCTION_SUPABASE_URL") ||
    ""
  )
    .trim()
    .toLowerCase();

  if (prodProjectId && url.includes(prodProjectId)) {
    return {
      ok: false,
      reason: `BLOQUEIO DE SEGURANÇA: o ambiente STAGING não pode apontar para o projeto Supabase de produção ("${prodProjectId}"). Configure um projeto Supabase/PostgreSQL exclusivo de STAGING.`,
    };
  }

  if (prodUrl && url === prodUrl) {
    return {
      ok: false,
      reason:
        "BLOQUEIO DE SEGURANÇA: SUPABASE_URL do ambiente STAGING coincide com PRODUCTION_SUPABASE_URL.",
    };
  }

  return { ok: true };
}
