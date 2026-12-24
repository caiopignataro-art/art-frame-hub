import { createClient } from "@supabase/supabase-js";
import { sessionTokenStore } from "@/lib/auth/session-token.store";
import { validateStagingDatabaseIsolation } from "@/lib/config/app-environment";
import type { FixedDatabase } from "./fixed-database";

export const MISSING_AUTH_TOKEN_ERROR_MESSAGE =
  "Sessão autenticada ausente ou expirada. Faça login novamente.";

/**
 * Wrapper fail-closed de `fetch` para o cliente Supabase legado do navegador.
 * Impede qualquer fallback anônimo (Bearer publishableKey) quando `sessionTokenStore`
 * não possui um `accessToken` válido em RAM.
 */
export function createAuthenticatedSupabaseFetch(
  publishableKey: string,
  baseFetch: typeof fetch = globalThis.fetch,
): typeof fetch {
  return async (input, init) => {
    const currentToken = sessionTokenStore.getAccessToken();
    if (!currentToken) {
      return new Response(
        JSON.stringify({
          code: "42501",
          message: MISSING_AUTH_TOKEN_ERROR_MESSAGE,
          details: "Nenhum token de acesso ativo disponível em memória.",
          hint: "Autentique-se novamente para continuar.",
        }),
        {
          status: 401,
          statusText: "Unauthorized",
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    const headers = new Headers(init?.headers);
    if (
      !headers.has("Authorization") ||
      headers.get("Authorization") === `Bearer ${publishableKey}`
    ) {
      headers.set("Authorization", `Bearer ${currentToken}`);
    }

    return baseFetch(input, { ...init, headers });
  };
}

export function createAuthenticatedSupabaseClient(
  supabaseUrl: string,
  publishableKey: string,
  baseFetch?: typeof fetch,
) {
  return createClient<FixedDatabase, "public">(supabaseUrl, publishableKey, {
    accessToken: async () => sessionTokenStore.getAccessToken(),
    global: {
      fetch: createAuthenticatedSupabaseFetch(publishableKey, baseFetch),
    },
  });
}

function createSupabaseClient() {
  // Use import.meta.env for client-side (Vite build-time replacement)
  // Fall back to process.env for SSR (server-side rendering)
  const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const SUPABASE_PUBLISHABLE_KEY =
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;

  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    const missing = [
      ...(!SUPABASE_URL ? ["SUPABASE_URL"] : []),
      ...(!SUPABASE_PUBLISHABLE_KEY ? ["SUPABASE_PUBLISHABLE_KEY"] : []),
    ];
    const message = `Missing Supabase environment variable(s): ${missing.join(", ")}. Connect Supabase in Lovable Cloud.`;
    console.error(`[Supabase] ${message}`);
    throw new Error(message);
  }

  const isolation = validateStagingDatabaseIsolation({ supabaseUrl: SUPABASE_URL });
  if (!isolation.ok) {
    console.error(`[Supabase][STAGING] ${isolation.reason}`);
    throw new Error(isolation.reason);
  }

  return createAuthenticatedSupabaseClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
}

let _supabase: ReturnType<typeof createSupabaseClient> | undefined;

// Import the supabase client like this:
// import { supabase } from "@/integrations/supabase/client";
export const supabase = new Proxy({} as ReturnType<typeof createSupabaseClient>, {
  get(_, prop, receiver) {
    if (!_supabase) _supabase = createSupabaseClient();
    return Reflect.get(_supabase, prop, receiver);
  },
});

