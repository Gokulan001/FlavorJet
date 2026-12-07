// One-time setup: ensure a known demo account exists for MCP login.
// Run: npx tsx scripts/seed-demo-user.ts
import "../src/env.js"; // loads DATABASE_URL from .env.local
import { db } from "@/db";
import { users } from "@/db/schema";
import { eq } from "drizzle-orm";
import { hashPassword } from "@/lib/hash";

const USERNAME = "demo";
const PASSWORD = "demo1234";

const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.username, USERNAME)).limit(1);
if (existing) {
  console.log(`demo user already exists (id ${existing.id}). login: ${USERNAME} / ${PASSWORD}`);
} else {
  const [row] = await db
    .insert(users)
    .values({ username: USERNAME, email: "demo@flavorjet.local", password: hashPassword(PASSWORD) })
    .returning({ id: users.id });
  console.log(`created demo user id ${row.id}. login: ${USERNAME} / ${PASSWORD}`);
}

process.exit(0);
