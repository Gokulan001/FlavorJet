import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/db", async () => {
  const m = await import("@/test/db");
  return { db: await m.getTestDb() };
});

const { getCartCountForUser } = await import("./cart-utils");
const { db } = await import("@/db");
const {
  resetTestDb,
  seedHomepageFixtures,
  seedCartItems,
  queryOne,
} = await import("@/test/db");

async function createUser(username: string): Promise<number> {
  const row = await queryOne<{ id: number }>(
    "INSERT INTO users (username, email, password) VALUES (?, ?, ?) RETURNING id",
    [username, `${username}@test.com`, "hash:salt"],
  );
  return row!.id;
}

beforeEach(async () => {
  await resetTestDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("getCartCountForUser", () => {
  it("returns 0 when the user has no cart rows", async () => {
    await seedHomepageFixtures();
    const userId = await createUser("alice");
    expect(await getCartCountForUser(userId)).toBe(0);
  });

  it("returns the SUM of quantities across the user's cart rows", async () => {
    await seedHomepageFixtures();
    const userId = await createUser("bob");
    const menuItemRow = await queryOne<{ id: number }>("SELECT id FROM menu_items ORDER BY id LIMIT 1");

    await seedCartItems(userId, [
      { menuItemId: menuItemRow!.id, quantity: 2 },
      { menuItemId: menuItemRow!.id, quantity: 3 },
      { menuItemId: menuItemRow!.id, quantity: 1 },
    ]);

    expect(await getCartCountForUser(userId)).toBe(6);
  });

  it("does not count cart rows belonging to other users", async () => {
    await seedHomepageFixtures();
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    const menuItemRow = await queryOne<{ id: number }>("SELECT id FROM menu_items ORDER BY id LIMIT 1");

    await seedCartItems(alice, [{ menuItemId: menuItemRow!.id, quantity: 5 }]);
    await seedCartItems(bob, [{ menuItemId: menuItemRow!.id, quantity: 7 }]);

    expect(await getCartCountForUser(alice)).toBe(5);
    expect(await getCartCountForUser(bob)).toBe(7);
  });

  it("returns 0 when the userId has no matching user (no error thrown)", async () => {
    expect(await getCartCountForUser(9999)).toBe(0);
  });

  it("returns 0 when the DB throws (try/catch fallback)", async () => {
    vi.spyOn(db, "select").mockImplementation(() => {
      throw new Error("db down");
    });
    expect(await getCartCountForUser(1)).toBe(0);
  });
});
