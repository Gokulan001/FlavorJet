import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema";
import * as menuSchema from "./menu-schema";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

// Do not switch this to postgres.js: it pipelines queries, and through the Supabase
// transaction pooler (port 6543) that makes queries hang or return another query's rows.
// node-postgres sends one query at a time per connection, which the pooler supports.

// In dev mode, Next.js HMR re-evaluates modules on every change.
// Without globalThis caching, each reload would open a NEW connection pool.
// This pattern ensures only ONE pool exists across all HMR reloads.
const globalForDb = globalThis as unknown as {
  _pgPool: Pool | undefined;
};

if (!globalForDb._pgPool) {
  const pool = new Pool({
    connectionString: url,
    ssl: { rejectUnauthorized: false },
    max: 3,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 10_000,
    query_timeout: 15_000,
    allowExitOnIdle: true,
  });
  // The pooler can drop idle connections; without a handler that would crash the process
  pool.on("error", (error) => console.error("[db] idle connection error:", error.message));
  globalForDb._pgPool = pool;
}

export const db = drizzle(globalForDb._pgPool, { schema: { ...schema, ...menuSchema } });
export type DB = typeof db;
