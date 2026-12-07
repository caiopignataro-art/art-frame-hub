import fs from "node:fs";
import path from "node:path";

const SENSITIVE_CONNECTION_KEYS = [
  "SUPABASE_URL",
  "VITE_SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "VITE_SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_PROJECT_ID",
  "VITE_SUPABASE_PROJECT_ID",
] as const;

export function parseEnvContent(content: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!key) continue;
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

/**
 * Carrega `.env.staging` com precedência absoluta sobre `.env`, eliminando qualquer
 * fallback silencioso para credenciais de produção carregadas automaticamente pelo Bun.
 *
 * Regras:
 * 1. Chaves presentes em `.env.staging` SEMPRE sobrescrevem valores vindos de `.env`.
 * 2. Chaves sensíveis de conexão ausentes em `.env.staging` que coincidam com o valor
 *    de `.env` são removidas de `targetEnv`, impedindo fallback para produção.
 * 3. Overrides explícitos passados no shell (diferentes de `.env`) continuam funcionando
 *    quando `.env.staging` não define a chave.
 */
export function loadStagingEnv(options?: {
  cwd?: string;
  targetEnv?: Record<string, string | undefined>;
}): { stagingFileFound: boolean; loadedKeys: string[]; strippedDotEnvKeys: string[] } {
  const cwd = options?.cwd ?? process.cwd();
  const targetEnv = options?.targetEnv ?? process.env;

  const dotEnvPath = path.resolve(cwd, ".env");
  const stagingEnvPath = path.resolve(cwd, ".env.staging");

  const dotEnvVars = fs.existsSync(dotEnvPath)
    ? parseEnvContent(fs.readFileSync(dotEnvPath, "utf8"))
    : {};

  const stagingFileFound = fs.existsSync(stagingEnvPath);
  const stagingVars = stagingFileFound
    ? parseEnvContent(fs.readFileSync(stagingEnvPath, "utf8"))
    : {};

  const strippedDotEnvKeys: string[] = [];

  // Remove credenciais sensíveis vazadas do `.env` raiz quando não definidas em `.env.staging`
  for (const key of SENSITIVE_CONNECTION_KEYS) {
    if (!(key in stagingVars) && key in dotEnvVars && targetEnv[key] === dotEnvVars[key]) {
      delete targetEnv[key];
      strippedDotEnvKeys.push(key);
    }
  }

  // Aplica `.env.staging` com precedência sobre `.env`
  const loadedKeys: string[] = [];
  for (const [key, val] of Object.entries(stagingVars)) {
    targetEnv[key] = val;
    loadedKeys.push(key);
  }

  return { stagingFileFound, loadedKeys, strippedDotEnvKeys };
}
