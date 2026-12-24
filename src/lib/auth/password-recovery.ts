/**
 * Política de senha e extração segura de credenciais de recuperação de senha (Supabase Auth).
 * Compatível com cliente e servidor (sem dependências de DOM obrigatórias).
 */

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export interface PasswordValidationResult {
  valid: boolean;
  errors: string[];
}

export function validatePasswordStrength(password: string): PasswordValidationResult {
  const errors: string[] = [];

  if (password.length < PASSWORD_MIN_LENGTH) {
    errors.push(`A senha deve ter no mínimo ${PASSWORD_MIN_LENGTH} caracteres.`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    errors.push(`A senha deve ter no máximo ${PASSWORD_MAX_LENGTH} caracteres.`);
  }
  if (!/[A-Za-z]/.test(password)) {
    errors.push("A senha deve conter pelo menos uma letra.");
  }
  if (!/[0-9]/.test(password)) {
    errors.push("A senha deve conter pelo menos um número.");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

export type RecoveryCredentials =
  | {
      mode: "token_hash";
      tokenHash: string;
    }
  | {
      mode: "recovery_tokens";
      accessToken: string;
      refreshToken: string;
    };

export interface ParsedRecoveryUrlResult {
  credentials: RecoveryCredentials | null;
  errorDescription: string | null;
}

/**
 * Extrai credenciais de recuperação exclusivamente nos formatos oficiais enviados
 * pelo Supabase Auth para o fluxo de redefinição de senha:
 * 1) Template SSR com `token_hash`: `?token_hash=<hash>&type=recovery`
 * 2) Template padrão (implicit): `#access_token=<jwt>&refresh_token=<rt>&type=recovery`
 *
 * Não aceita outros tipos nem confia isoladamente em `type=recovery` (o token é
 * obrigatoriamente validado no servidor contra o Supabase Auth).
 */
export function parseRecoveryParamsFromUrl(
  search: string,
  hash: string,
): ParsedRecoveryUrlResult {
  const queryParams = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const hashParams = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);

  const errorDesc =
    hashParams.get("error_description") ||
    queryParams.get("error_description") ||
    hashParams.get("error") ||
    queryParams.get("error");

  if (errorDesc) {
    return {
      credentials: null,
      errorDescription: "O link de recuperação de senha é inválido ou expirou. Solicite um novo link.",
    };
  }

  // Formato 1: query `?token_hash=...&type=recovery`
  const queryType = (queryParams.get("type") ?? "").trim().toLowerCase();
  const tokenHash = (queryParams.get("token_hash") ?? "").trim();
  if (tokenHash && queryType === "recovery") {
    return {
      credentials: {
        mode: "token_hash",
        tokenHash,
      },
      errorDescription: null,
    };
  }

  // Formato 2: fragmento `#access_token=...&refresh_token=...&type=recovery`
  const hashType = (hashParams.get("type") ?? "").trim().toLowerCase();
  const accessToken = (hashParams.get("access_token") ?? "").trim();
  const refreshToken = (hashParams.get("refresh_token") ?? "").trim();
  if (accessToken && refreshToken && hashType === "recovery") {
    return {
      credentials: {
        mode: "recovery_tokens",
        accessToken,
        refreshToken,
      },
      errorDescription: null,
    };
  }

  return {
    credentials: null,
    errorDescription: null,
  };
}

/**
 * Verifica a claim `amr` (Authentication Methods Reference) de um JWT já validado
 * criptograficamente pelo Supabase Auth.
 * Rejeita tokens cujo método de autenticação explícito não seja `recovery`
 * (ex.: token de login comum por `password`).
 */
export function isVerifiedJwtCompatibleWithRecovery(accessToken: string): boolean {
  const parts = accessToken.split(".");
  if (parts.length !== 3 || !parts[1]) {
    return false;
  }

  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const json =
      typeof Buffer !== "undefined"
        ? Buffer.from(padded, "base64").toString("utf8")
        : atob(padded);
    const payload = JSON.parse(json) as { amr?: Array<{ method?: string }> };

    if (!Array.isArray(payload.amr) || payload.amr.length === 0) {
      return false;
    }

    return payload.amr.some(
      (entry) => typeof entry?.method === "string" && entry.method.toLowerCase() === "recovery",
    );
  } catch {
    return false;
  }
}
