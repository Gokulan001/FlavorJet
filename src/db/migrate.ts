import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 1 });

try {
  await migrate(drizzle(pool), {
    migrationsFolder: "./src/db/migrations",
    // Keep the tracking table in our own schema, away from the old `drizzle` schema
    migrationsSchema: "flavorjet",
  });
  console.log("Migrations applied");
} finally {
  await pool.end();
}
