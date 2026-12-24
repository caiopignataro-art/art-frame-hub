/**
 * Banco PostgreSQL em memória (PGlite) com TODAS as migrations reais aplicadas em ordem.
 * Simula apenas o que o Supabase fornece pronto: roles, schema `auth` e `auth.uid()`.
 */
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const MIGRATIONS_DIR = path.resolve(import.meta.dir, "../../supabase/migrations");

const SUPABASE_BOOTSTRAP = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN BYPASSRLS;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  CREATE SCHEMA auth;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT);
  CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $$
    SELECT NULLIF(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid
  $$;
`;

/**
 * Valores novos de enum não podem ser usados na transação que os cria. `exec` agrupa o arquivo
 * em uma transação implícita, então os `ADD VALUE` (idempotentes) são confirmados antes.
 */
export async function applyMigration(db: PGlite, file: string): Promise<void> {
  const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
  try {
    for (const [stmt] of sql.matchAll(/^ALTER TYPE \S+ ADD VALUE IF NOT EXISTS [^;]+;/gm)) {
      await db.exec(stmt);
    }
    await db.exec(sql);
  } catch (error) {
    throw new Error(`Falha na migration ${file}: ${(error as Error).message}`);
  }
}

/** Aplica todas as migrations, ou somente as anteriores a `until` (nome de arquivo). */
export async function createMigratedDb(opts?: { until?: string }): Promise<PGlite> {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(SUPABASE_BOOTSTRAP);
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql") && (!opts?.until || f < opts.until))
    .sort();
  for (const file of files) await applyMigration(db, file);
  return db;
}
