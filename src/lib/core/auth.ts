// ── Auth domain core ─────────────────────────────────────────────────────────
// Framework-agnostic auth: no next/headers, no cookies. Sessions live in the
// `flavorjet.sessions` table (id = random token). The web app (src/lib/auth.ts) and
// the MCP server both use this module, so a session created in one is valid in the other.
//
// The MCP server uses this to log in (username + password) and to resolve a
// session id back to a userId on every authenticated tool call.

import crypto from "node:crypto";
import { and, eq, gt, lt } from "drizzle-orm";
import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import { verifyPassword } from "@/lib/hash";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export type LoginResult =
  | { userId: number; sessionId: string; username: string }
  | { error: "invalid_credentials" };

/** Create a session row for a user. Also clears that user's expired sessions. */
export async function createSession(userId: number): Promise<{ sessionId: string; expiresAt: Date }> {
  const sessionId = crypto.randomBytes(20).toString("hex"); // 40-char token
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await db.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, new Date())));
  await db.insert(sessions).values({ id: sessionId, userId, expiresAt });

  return { sessionId, expiresAt };
}

/** Verify username + password and create a session row. */
export async function loginWithPassword(username: string, password: string): Promise<LoginResult> {
  const [user] = await db.select().from(users).where(eq(users.username, username)).limit(1);
  if (!user) return { error: "invalid_credentials" };

  if (!verifyPassword(user.password, password)) return { error: "invalid_credentials" };

  const { sessionId } = await createSession(user.id);
  return { userId: user.id, sessionId, username: user.username };
}

/** Resolve a session id to its user, honouring expiry. Returns null if invalid. */
export async function validateSessionId(
  sessionId: string,
): Promise<{ userId: number; username: string; profilePicture: string | null } | null> {
  const [row] = await db
    .select({ userId: users.id, username: users.username, profilePicture: users.profilePicture })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, new Date())))
    .limit(1);

  return row ?? null;
}

/** Invalidate a session (logout). */
export async function logoutSession(sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}
