// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/db", async () => {
  const m = await import("@/test/db");
  return { db: await m.getTestDb() };
});
vi.mock("@/lib/security/rateLimit", () => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));

const admin = await import("./admin/route");
const verify = await import("./verify/route");
const { setActiveCode } = await import("@/lib/access-gate/store");
const { verifySessionToken, GATE_COOKIE_NAME } = await import("@/lib/access-gate/session");
const { resetTestDb } = await import("@/test/db");

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost/api/access-gate/${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
  });
}

const rotate = (body: unknown, secret = "admin-secret") => admin.POST(post("admin", body, { "x-admin-secret": secret }));
const submit = (code: string) => verify.POST(post("verify", { code }));

beforeEach(async () => {
  process.env.ACCESS_GATE_ADMIN_SECRET = "admin-secret";
  process.env.ACCESS_GATE_SECRET = "cookie-secret";
  await resetTestDb();
});

afterEach(() => {
  delete process.env.ACCESS_GATE_ADMIN_SECRET;
  delete process.env.ACCESS_GATE_SECRET;
});

describe("access gate routes with the Supabase code store", () => {
  it("rejects a rotation with the wrong admin secret and stores nothing", async () => {
    const res = await rotate({ code: "LETMEIN" }, "wrong");
    expect(res.status).toBe(401);
    expect((await submit("LETMEIN")).status).toBe(401);
  });

  it("lets the rotated code in and issues a signed cookie that expires with the code", async () => {
    const rotated = await rotate({ code: "letmein", ttlMinutes: 30 });
    expect(rotated.status).toBe(200);
    const { expiresAt } = await rotated.json();

    const res = await submit("letmein");
    expect(res.status).toBe(200);
    const cookie = res.cookies.get(GATE_COOKIE_NAME);
    expect(verifySessionToken(cookie?.value)).toBe(true);
    expect(cookie?.value.startsWith(`${expiresAt}.`)).toBe(true);
  });

  it("rejects a wrong code", async () => {
    await rotate({ code: "LETMEIN" });
    const res = await submit("NOPE1234");
    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatch(/invalid/i);
  });

  it("says the code expired when none is active or it ran out", async () => {
    const none = await submit("LETMEIN");
    expect(none.status).toBe(401);
    expect((await none.json()).error).toMatch(/expired/i);

    await setActiveCode("LETMEIN", -1);
    expect((await (await submit("LETMEIN")).json()).error).toMatch(/expired/i);
  });

  it("a new rotation stops the old code working", async () => {
    await rotate({ code: "FIRSTCODE" });
    await rotate({ code: "SECONDCODE" });
    expect((await submit("FIRSTCODE")).status).toBe(401);
    expect((await submit("SECONDCODE")).status).toBe(200);
  });
});
