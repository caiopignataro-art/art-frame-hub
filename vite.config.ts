// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, nitro (build-only using cloudflare as a default target),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { loadEnv, type Plugin } from "vite";
import { validateStagingDatabaseIsolation } from "./src/lib/config/app-environment";

/**
 * Plugin de isolamento do ambiente STAGING:
 * 1. Sincroniza `APP_ENV` e `VITE_APP_ENV` (e `BLOCK_EXTERNAL_INTEGRATIONS`) entre SSR e navegador,
 *    eliminando qualquer divergência de hidratação (hydration mismatch).
 * 2. Bloqueia `dev:staging` e `build:staging` caso a URL do Supabase aponte para produção.
 */
function stagingIsolationPlugin(): Plugin {
  return {
    name: "art-frame-hub:staging-isolation",
    config(_userConfig, { mode }) {
      const env = loadEnv(mode, process.cwd(), "");
      const isStaging =
        mode === "staging" ||
        (process.env.APP_ENV || env.APP_ENV || "").trim().toLowerCase() === "staging" ||
        (process.env.VITE_APP_ENV || env.VITE_APP_ENV || "").trim().toLowerCase() === "staging";

      if (!isStaging) {
        return;
      }

      const effectiveSupabaseUrl =
        process.env.VITE_SUPABASE_URL ||
        process.env.SUPABASE_URL ||
        env.VITE_SUPABASE_URL ||
        env.SUPABASE_URL ||
        "";

      const isolation = validateStagingDatabaseIsolation({
        environment: "staging",
        supabaseUrl: effectiveSupabaseUrl,
        productionProjectId:
          process.env.PRODUCTION_SUPABASE_PROJECT_ID || env.PRODUCTION_SUPABASE_PROJECT_ID,
        productionSupabaseUrl: process.env.PRODUCTION_SUPABASE_URL || env.PRODUCTION_SUPABASE_URL,
      });

      if (!isolation.ok) {
        throw new Error(isolation.reason);
      }

      // Garante sincronia absoluta entre SSR (`process.env`) e cliente (`import.meta.env`)
      process.env.APP_ENV = "staging";
      process.env.VITE_APP_ENV = "staging";
      process.env.BLOCK_EXTERNAL_INTEGRATIONS = "true";
      process.env.VITE_BLOCK_EXTERNAL_INTEGRATIONS = "true";

      return {
        define: {
          "import.meta.env.VITE_APP_ENV": JSON.stringify("staging"),
          "import.meta.env.VITE_BLOCK_EXTERNAL_INTEGRATIONS": JSON.stringify("true"),
        },
      };
    },
  };
}

export default defineConfig({
  plugins: [stagingIsolationPlugin()],
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
    importProtection: {
      client: {
        excludeFiles: ["**/server/functions/**/*.functions.ts"],
      },
    },
  },
});
