import { cookies } from "next/headers";
import { createSession, validateSessionId, logoutSession } from "@/lib/core/auth";

const SESSION_COOKIE = "auth_session";

function cookieAttributes(expires: Date) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires,
  };
}

export async function createAuthSession(userId: number) {
  const { sessionId, expiresAt } = await createSession(userId);
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, sessionId, cookieAttributes(expiresAt));
}

interface SessionUser {
  id: string;
  username: string;
  profilePicture: string | null;
}

export async function verifyAuth(): Promise<{ user: SessionUser | null; session: { id: string } | null }> {
  try {
    const cookieStore = await cookies();
    const sessionId = cookieStore.get(SESSION_COOKIE)?.value;

    if (!sessionId) {
      return { user: null, session: null };
    }

    const row = await validateSessionId(sessionId);
    if (!row) {
      return { user: null, session: null };
    }

    return {
      user: {
        id: String(row.userId),
        username: row.username,
        profilePicture: row.profilePicture,
      },
      session: { id: sessionId },
    };
  } catch {
    return { user: null, session: null };
  }
}

// Alias: reading a session never sets cookies, so Server Actions use the same function
export const verifyAuthAndRefresh = verifyAuth;

export async function destroySession() {
  const { session } = await verifyAuth();
  if (!session) return { error: "Unauthorized" };

  await logoutSession(session.id);
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, "", { ...cookieAttributes(new Date(0)), maxAge: 0 });
}
