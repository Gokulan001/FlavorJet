import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("next/headers", () => import("@/test/mocks/next-headers"));

vi.mock("@/db", async () => {
  const m = await import("@/test/db");
  return { db: await m.getTestDb() };
});

const { createAuthSession, verifyAuth, destroySession } = await import("./auth");
const { clearMockHeadersAndCookies, getMockCookie, setMockCookie } = await import(
  "@/test/mocks/next-headers"
);
const { resetTestDb, query, queryOne } = await import("@/test/db");

const SESSION_COOKIE = "auth_session";

describe("auth.ts — session lifecycle", () => {
  let userId: number;

  beforeEach(async () => {
    await resetTestDb();
    clearMockHeadersAndCookies();
    const row = await queryOne<{ id: number }>(
      "INSERT INTO users (username, email, password) VALUES (?, ?, ?) RETURNING id",
      ["tester", "tester@test.com", "abcd:efgh"],
    );
    userId = row!.id;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("createAuthSession inserts a session row and sets a cookie", async () => {
    await createAuthSession(userId);

    const rows = await query("SELECT id, user_id, expires_at FROM sessions");
    expect(rows).toHaveLength(1);

    const cookie = getMockCookie(SESSION_COOKIE);
    expect(cookie).toBeDefined();
    expect(cookie!.value).toBeTruthy();
  });

  it("verifyAuth returns the user when cookie + session are valid", async () => {
    await createAuthSession(userId);
    const { user, session } = await verifyAuth();
    expect(user).not.toBeNull();
    expect(user!.username).toBe("tester");
    expect(user!.id).toBe(String(userId));
    expect(session).not.toBeNull();
    expect(session!.id).toBeTruthy();
  });

  it("verifyAuth returns null when no cookie is present", async () => {
    const { user, session } = await verifyAuth();
    expect(user).toBeNull();
    expect(session).toBeNull();
  });

  it("verifyAuth returns null when the session row is missing", async () => {
    setMockCookie(SESSION_COOKIE, "does-not-exist");
    const { user, session } = await verifyAuth();
    expect(user).toBeNull();
    expect(session).toBeNull();
  });

  it("verifyAuth returns null when the session has expired", async () => {
    await createAuthSession(userId);
    const past = new Date(Date.now() - 3600 * 1000).toISOString();
    await query("UPDATE sessions SET expires_at = ?", [past]);

    const { user, session } = await verifyAuth();
    expect(user).toBeNull();
    expect(session).toBeNull();
  });

  it("destroySession invalidates the session and clears the cookie", async () => {
    await createAuthSession(userId);
    await destroySession();

    const rows = await query("SELECT id FROM sessions");
    expect(rows).toHaveLength(0);

    const cookie = getMockCookie(SESSION_COOKIE);
    expect(cookie?.value ?? "").toBe("");
    expect(cookie?.attributes).toMatchObject({ maxAge: 0 });
  });

  it("destroySession returns { error: 'Unauthorized' } when no session present", async () => {
    const result = await destroySession();
    expect(result).toEqual({ error: "Unauthorized" });
  });

  it("session cookie is not secure in development (NODE_ENV !== 'production')", async () => {
    expect(process.env.NODE_ENV).not.toBe("production");
    await createAuthSession(userId);

    const cookie = getMockCookie(SESSION_COOKIE);
    expect(cookie?.attributes).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: false,
    });
  });

  it("session cookie is secure when NODE_ENV is production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await createAuthSession(userId);

    const cookie = getMockCookie(SESSION_COOKIE);
    expect(cookie?.attributes).toMatchObject({ secure: true });
  });

  it("session cookie expires when the session row expires", async () => {
    await createAuthSession(userId);

    const row = await queryOne<{ expires_at: Date }>("SELECT expires_at FROM sessions");
    const cookie = getMockCookie(SESSION_COOKIE);
    expect((cookie?.attributes?.expires as Date).getTime()).toBe(row!.expires_at.getTime());
  });
});
