// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/db", async () => {
  const m = await import("@/test/db");
  return { db: await m.getTestDb() };
});
vi.mock("@/lib/rag/pinecone", () => ({ pingIndex: vi.fn() }));

const { GET } = await import("./route");
const { pingIndex } = await import("@/lib/rag/pinecone");
const { resetTestDb, exec } = await import("@/test/db");

const call = (authorization?: string) =>
  GET(new NextRequest("http://localhost/api/cron/keep-alive", { headers: authorization ? { authorization } : {} }));

beforeEach(async () => {
  process.env.CRON_SECRET = "cron-secret-1234";
  vi.mocked(pingIndex).mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
  await resetTestDb();
});

afterEach(() => {
  delete process.env.CRON_SECRET;
  vi.restoreAllMocks();
});

describe("GET /api/cron/keep-alive", () => {
  it("refuses a call without the secret and touches nothing", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong-secret-xxxx")).status).toBe(401);
    expect((await call("cron-secret-1234")).status).toBe(401);
    expect(pingIndex).not.toHaveBeenCalled();
  });

  it("refuses everything when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;
    expect((await call("Bearer undefined")).status).toBe(500);
    expect(pingIndex).not.toHaveBeenCalled();
  });

  it("reads both Supabase and Pinecone with the right secret", async () => {
    const res = await call("Bearer cron-secret-1234");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ supabase: "ok", pinecone: "ok" });
    expect(pingIndex).toHaveBeenCalledOnce();
  });

  it("reports a Pinecone failure but still checks Supabase", async () => {
    vi.mocked(pingIndex).mockRejectedValue(new Error("index not found"));
    const res = await call("Bearer cron-secret-1234");
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ supabase: "ok", pinecone: "failed" });
  });

  it("reports a Supabase failure but still checks Pinecone", async () => {
    await exec("ALTER TABLE categories RENAME TO categories_gone");
    try {
      const res = await call("Bearer cron-secret-1234");
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ supabase: "failed", pinecone: "ok" });
      expect(pingIndex).toHaveBeenCalledOnce();
    } finally {
      await exec("ALTER TABLE categories_gone RENAME TO categories");
    }
  });
});
