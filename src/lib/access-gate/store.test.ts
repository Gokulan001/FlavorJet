import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/db", async () => {
  const m = await import("@/test/db");
  return { db: await m.getTestDb() };
});

const { getActiveCode, setActiveCode } = await import("./store");
const { resetTestDb, query } = await import("@/test/db");

beforeEach(async () => {
  await resetTestDb();
});

describe("access gate code store", () => {
  it("has no code until one is set", async () => {
    expect(await getActiveCode()).toBeNull();
  });

  it("returns the code that was set with its expiry", async () => {
    const before = Date.now();
    const set = await setActiveCode("ABCD1234", 60);

    const active = await getActiveCode();
    expect(active?.code).toBe("ABCD1234");
    expect(active?.expiresAt).toBe(set.expiresAt);
    expect(set.expiresAt).toBeGreaterThanOrEqual(before + 60_000);
  });

  it("replaces the old code when a new one is set", async () => {
    await setActiveCode("FIRST", 60);
    await setActiveCode("SECOND", 120);

    expect((await getActiveCode())?.code).toBe("SECOND");
    const rows = await query<{ n: number }>("SELECT count(*)::int AS n FROM access_gate_code");
    expect(rows[0].n).toBe(1);
  });

  it("returns null once the code has expired", async () => {
    await setActiveCode("OLDCODE", -1);
    expect(await getActiveCode()).toBeNull();
  });

  it("refuses a second row in the table", async () => {
    await setActiveCode("ONLY", 60);
    await expect(
      query("INSERT INTO access_gate_code (id, code, expires_at) VALUES (2, 'OTHER', now())"),
    ).rejects.toThrow();
  });
});
