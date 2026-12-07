import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("next/headers", () => import("@/test/mocks/next-headers"));
vi.mock("next/navigation", () => import("@/test/mocks/next-navigation"));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("@/db", async () => {
  const m = await import("@/test/db");
  return { db: await m.getTestDb() };
});

const {
  addToCart,
  quickAddToCart,
  getCart,
  getCartCount,
  updateCartQuantity,
  updateSpecialInstructions,
  removeFromCart,
  addToCartBySlug,
  removeFromCartBySlug,
  saveUserAddress,
  getUserAddress,
  placeOrder,
  placeOrderFromAI,
  getOrders,
  getOrderById,
  reorderFromOrder,
} = await import("./cart-actions");
const { RedirectError, redirectCalls, clearRedirects } = await import(
  "@/test/mocks/next-navigation"
);
const { resetTestDb, query, queryOne, exec, seedHomepageFixtures, seedMenuItemWithModifiers } =
  await import("@/test/db");
const { clearMockHeadersAndCookies } = await import("@/test/mocks/next-headers");
const { createAuthSession } = await import("@/lib/auth");

async function createUser(username: string): Promise<number> {
  const row = await queryOne<{ id: number }>(
    "INSERT INTO users (username, email, password) VALUES (?, ?, ?) RETURNING id",
    [username, `${username}@test.com`, "hash:salt"],
  );
  return row!.id;
}

async function firstCartItemId(userId: number): Promise<number> {
  const row = await queryOne<{ id: number }>(
    "SELECT id FROM cart_items WHERE user_id = ? ORDER BY id LIMIT 1",
    [userId],
  );
  return row!.id;
}

async function signIn(userId: number) {
  await createAuthSession(userId);
}

beforeEach(async () => {
  await resetTestDb();
  clearMockHeadersAndCookies();
  clearRedirects();
});

describe("addToCart — auth", () => {
  it("returns { error: 'not_authenticated' } when no session", async () => {
    await seedHomepageFixtures();
    const result = await addToCart(1, 1);
    expect(result).toEqual({ error: "not_authenticated" });
  });
});

describe("addToCart — happy paths", () => {
  it("inserts a new cart row when none matches user/item/modifiers", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("alice");
    await signIn(userId);

    const result = await addToCart(itemId, 2);
    expect(result).toEqual({ success: true });

    const rows = await query<{ id: number; quantity: number; menu_item_id: number }>(
      "SELECT * FROM cart_items WHERE user_id = ?",
      [userId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(2);
    expect(rows[0].menu_item_id).toBe(itemId);
  });

  it("increments quantity when the same item + same sorted modifiers are added", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza", [
      {
        name: "Toppings",
        maxSelect: 3,
        modifiers: [
          { name: "Cheese", priceAdjustment: 100 },
          { name: "Pepperoni", priceAdjustment: 150 },
        ],
      },
    ]);
    const userId = await createUser("bob");
    await signIn(userId);

    await addToCart(itemId, 1, [modifierIds[0], modifierIds[1]]);
    await addToCart(itemId, 3, [modifierIds[1], modifierIds[0]]); // reversed order — should still match

    const rows = await query<{ quantity: number }>(
      "SELECT * FROM cart_items WHERE user_id = ?",
      [userId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(4);
  });

  it("caps a cart line at 99 for huge or repeated quantities", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("carol");
    await signIn(userId);

    await addToCart(itemId, 1_000_000);
    await addToCart(itemId, 50);
    await updateCartQuantity(await firstCartItemId(userId), 5000);

    const rows = await query<{ quantity: number }>(
      "SELECT * FROM cart_items WHERE user_id = ?",
      [userId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(99);
  });

  it("creates a separate cart row when modifiers differ", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza", [
      {
        name: "Toppings",
        maxSelect: 3,
        modifiers: [
          { name: "Cheese", priceAdjustment: 100 },
          { name: "Pepperoni", priceAdjustment: 150 },
        ],
      },
    ]);
    const userId = await createUser("carol");
    await signIn(userId);

    await addToCart(itemId, 1, [modifierIds[0]]); // cheese only
    await addToCart(itemId, 1, [modifierIds[1]]); // pepperoni only

    const rows = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
    expect(rows).toHaveLength(2);
  });

  it("inserts cart_item_modifiers rows alongside the cart_item", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza", [
      {
        name: "Toppings",
        maxSelect: 3,
        modifiers: [
          { name: "Cheese", priceAdjustment: 100 },
          { name: "Olives", priceAdjustment: 50 },
        ],
      },
    ]);
    const userId = await createUser("dan");
    await signIn(userId);

    await addToCart(itemId, 1, [modifierIds[0], modifierIds[1]]);

    const modRows = await query<{ modifier_id: number }>(
      "SELECT modifier_id FROM cart_item_modifiers WHERE cart_item_id = ?",
      [await firstCartItemId(userId)],
    );
    expect(modRows.map((r) => r.modifier_id).sort()).toEqual(
      [modifierIds[0], modifierIds[1]].sort(),
    );
  });
});

describe("addToCart — transaction safety", () => {
  it("rolls back the cart row when modifier insert fails", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza", [
      { name: "Toppings", maxSelect: 3, modifiers: [{ name: "Cheese", priceAdjustment: 100 }] },
    ]);
    const userId = await createUser("eve");
    await signIn(userId);

    // Every insert into cart_item_modifiers fails, after the cart row was inserted
    await exec("ALTER TABLE cart_item_modifiers ADD CONSTRAINT always_fails CHECK (false)");
    try {
      const result = await addToCart(itemId, 1, [modifierIds[0]]);
      expect(result).toEqual({ error: "Failed to add item to cart" });
    } finally {
      await exec("ALTER TABLE cart_item_modifiers DROP CONSTRAINT always_fails");
    }

    const rows = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
    expect(rows).toHaveLength(0); // transaction rolled back
  });

  it("rejects a modifier id that does not exist and saves nothing", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("eve");
    await signIn(userId);

    const result = await addToCart(itemId, 1, [99999]);
    expect(result).toEqual({ error: "Failed to add item to cart" });

    const rows = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
    expect(rows).toHaveLength(0);
  });

  it("rejects a menu item id that does not exist and saves nothing", async () => {
    const userId = await createUser("eve");
    await signIn(userId);

    expect(await addToCart(99999, 1)).toEqual({ error: "Failed to add item to cart" });

    const rows = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
    expect(rows).toHaveLength(0);
  });

  it("merges parallel adds of the same item into one line without losing quantity", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("eve");
    await signIn(userId);

    await Promise.all(Array.from({ length: 5 }, () => addToCart(itemId, 1)));

    const rows = await query<{ quantity: number }>("SELECT quantity FROM cart_items WHERE user_id = ?", [userId]);
    expect(rows).toEqual([{ quantity: 5 }]);
  });
});

describe("quickAddToCart", () => {
  it("returns { error: 'not_authenticated' } when no session", async () => {
    const result = await quickAddToCart(1);
    expect(result).toEqual({ error: "not_authenticated" });
  });

  it("creates a new cart row (qty=1) when no modifier-less variant exists", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("frank");
    await signIn(userId);

    const result = await quickAddToCart(itemId);
    expect(result).toEqual({ success: true });

    const rows = await query<{ quantity: number }>(
      "SELECT * FROM cart_items WHERE user_id = ?",
      [userId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(1);
  });

  it("returns an error and saves nothing for a menu item id that does not exist", async () => {
    const userId = await createUser("frank");
    await signIn(userId);

    expect(await quickAddToCart(99999)).toEqual({ error: "Failed to add item to cart" });

    const rows = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
    expect(rows).toHaveLength(0);
  });

  it("increments the existing modifier-less row instead of creating a new one", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("greta");
    await signIn(userId);

    await quickAddToCart(itemId);
    await quickAddToCart(itemId);
    await quickAddToCart(itemId);

    const rows = await query<{ quantity: number }>(
      "SELECT * FROM cart_items WHERE user_id = ?",
      [userId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(3);
  });

  it("does NOT increment a row that has modifiers; creates a new modifier-less row instead", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza", [
      {
        name: "Toppings",
        maxSelect: 3,
        modifiers: [{ name: "Cheese", priceAdjustment: 100 }],
      },
    ]);
    const userId = await createUser("hank");
    await signIn(userId);

    await addToCart(itemId, 1, [modifierIds[0]]); // existing row with modifiers
    await quickAddToCart(itemId); // should create new modifier-less row

    const rows = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
    expect(rows).toHaveLength(2);
  });
});

// ====================================================================
// Section 5 — cart-only functions
// ====================================================================

describe("getCart", () => {
  it("returns [] when unauthenticated", async () => {
    await seedHomepageFixtures();
    const result = await getCart();
    expect(result).toEqual([]);
  });

  it("returns cart items joined with menu item + category info, including modifiers + lineTotal", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza", [
      {
        name: "Toppings",
        maxSelect: 3,
        modifiers: [{ name: "Cheese", priceAdjustment: 100 }],
      },
    ]);
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 2, [modifierIds[0]]);

    const cart = await getCart();
    expect(cart).toHaveLength(1);
    const row = cart[0];
    expect(row.itemName).toBe("Pizza");
    expect(row.quantity).toBe(2);
    expect(row.modifiers).toHaveLength(1);
    expect(row.modifiers[0].name).toBe("Cheese");
    expect(row.unitPrice).toBe(1000 + 100); // base + cheese
    expect(row.lineTotal).toBe(2 * (1000 + 100));
  });

  it("does not include other users' cart items", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    await signIn(alice);
    await addToCart(itemId, 1);
    clearMockHeadersAndCookies();
    await signIn(bob);

    const cart = await getCart();
    expect(cart).toEqual([]);
  });
});

describe("getCartCount", () => {
  it("returns 0 when unauthenticated", async () => {
    expect(await getCartCount()).toBe(0);
  });

  it("returns SUM of quantities across the user's cart rows", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const a = await seedMenuItemWithModifiers(categoryIds[0], "A");
    const b = await seedMenuItemWithModifiers(categoryIds[1], "B");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(a.itemId, 3);
    await addToCart(b.itemId, 2);
    expect(await getCartCount()).toBe(5);
  });
});

describe("updateCartQuantity", () => {
  it("does nothing when unauthenticated", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "X");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1);
    const cartItemId = await firstCartItemId(userId);
    clearMockHeadersAndCookies();
    await updateCartQuantity(cartItemId, 99);
    const row = await queryOne<{ quantity: number }>(
      "SELECT quantity FROM cart_items WHERE id = ?",
      [cartItemId],
    );
    expect(row!.quantity).toBe(1);
  });

  it("updates the quantity for the user's cart row", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "X");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1);
    const cartItemId = await firstCartItemId(userId);

    await updateCartQuantity(cartItemId, 7);
    const row = await queryOne<{ quantity: number }>(
      "SELECT quantity FROM cart_items WHERE id = ?",
      [cartItemId],
    );
    expect(row!.quantity).toBe(7);
  });

  it("deletes the row + modifiers when quantity goes to 0", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "X", [
      { name: "Sauce", maxSelect: 1, modifiers: [{ name: "Hot" }] },
    ]);
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 2, [modifierIds[0]]);
    const cartItemId = await firstCartItemId(userId);

    await updateCartQuantity(cartItemId, 0);

    const rows = await query("SELECT * FROM cart_items WHERE id = ?", [cartItemId]);
    const mods = await query("SELECT * FROM cart_item_modifiers WHERE cart_item_id = ?", [cartItemId]);
    expect(rows).toHaveLength(0);
    expect(mods).toHaveLength(0);
  });

  it("does not affect a different user's cart row even if same cartItemId", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "X");
    const alice = await createUser("alice");
    await signIn(alice);
    await addToCart(itemId, 1);
    const aliceRowId = await firstCartItemId(alice);

    clearMockHeadersAndCookies();
    const bob = await createUser("bob");
    await signIn(bob);
    await updateCartQuantity(aliceRowId, 99); // not Bob's row

    const row = await queryOne<{ quantity: number }>(
      "SELECT quantity FROM cart_items WHERE id = ?",
      [aliceRowId],
    );
    expect(row!.quantity).toBe(1);
  });
});

describe("updateSpecialInstructions", () => {
  it("sets the instructions text on the user's cart row", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "X");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1);
    const cartItemId = await firstCartItemId(userId);

    await updateSpecialInstructions(cartItemId, "no onions");
    const row = await queryOne<{ special_instructions: string | null }>(
      "SELECT special_instructions FROM cart_items WHERE id = ?",
      [cartItemId],
    );
    expect(row!.special_instructions).toBe("no onions");
  });

  it("stores NULL when given an empty string", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "X");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1);
    const cartItemId = await firstCartItemId(userId);
    await updateSpecialInstructions(cartItemId, "first");
    await updateSpecialInstructions(cartItemId, "");
    const row = await queryOne<{ special_instructions: string | null }>(
      "SELECT special_instructions FROM cart_items WHERE id = ?",
      [cartItemId],
    );
    expect(row!.special_instructions).toBeNull();
  });
});

describe("removeFromCart", () => {
  it("deletes the cart row and its modifiers", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "X", [
      { name: "Sauce", maxSelect: 1, modifiers: [{ name: "Hot" }] },
    ]);
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1, [modifierIds[0]]);
    const cartItemId = await firstCartItemId(userId);

    await removeFromCart(cartItemId);

    const rows = await query("SELECT * FROM cart_items WHERE id = ?", [cartItemId]);
    const mods = await query("SELECT * FROM cart_item_modifiers WHERE cart_item_id = ?", [cartItemId]);
    expect(rows).toHaveLength(0);
    expect(mods).toHaveLength(0);
  });

  it("is scoped to the current user — won't delete another user's row", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "X");
    const alice = await createUser("alice");
    await signIn(alice);
    await addToCart(itemId, 1);
    const aliceRowId = await firstCartItemId(alice);

    clearMockHeadersAndCookies();
    const bob = await createUser("bob");
    await signIn(bob);
    await removeFromCart(aliceRowId);

    const row = await query("SELECT * FROM cart_items WHERE id = ?", [aliceRowId]);
    expect(row).toHaveLength(1);
  });
});

describe("addToCartBySlug", () => {
  it("returns { error: 'item_not_found' } when slug doesn't exist", async () => {
    const result = await addToCartBySlug("does-not-exist", 1);
    expect(result).toEqual({ error: "item_not_found" });
  });

  it("delegates to addToCart when slug exists", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("alice");
    await signIn(userId);

    const result = await addToCartBySlug("pizza", 2);
    expect(result).toEqual({ success: true });
    const row = await queryOne<{ quantity: number }>(
      "SELECT * FROM cart_items WHERE menu_item_id = ?",
      [itemId],
    );
    expect(row!.quantity).toBe(2);
  });
});

describe("removeFromCartBySlug", () => {
  it("returns { error: 'not_authenticated' } when unauthenticated", async () => {
    expect(await removeFromCartBySlug("anything")).toEqual({ error: "not_authenticated" });
  });

  it("returns { error: 'item_not_found' } when slug doesn't exist", async () => {
    const userId = await createUser("alice");
    await signIn(userId);
    expect(await removeFromCartBySlug("ghost")).toEqual({ error: "item_not_found" });
  });

  it("returns { error: 'item_not_in_cart' } when slug exists but user has no rows", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("alice");
    await signIn(userId);
    expect(await removeFromCartBySlug("pizza")).toEqual({ error: "item_not_in_cart" });
  });

  it("removes all cart rows of that item for the user (and their modifiers)", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza", [
      {
        name: "Toppings",
        maxSelect: 3,
        modifiers: [
          { name: "Cheese", priceAdjustment: 100 },
          { name: "Pep", priceAdjustment: 200 },
        ],
      },
    ]);
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1, [modifierIds[0]]);
    await addToCart(itemId, 2, [modifierIds[1]]); // creates a second row (different mods)

    const before = await query("SELECT id FROM cart_items WHERE user_id = ?", [userId]);
    expect(before.length).toBe(2);

    const result = await removeFromCartBySlug("pizza");
    expect(result).toEqual({ success: true });

    const after = await query("SELECT id FROM cart_items WHERE user_id = ?", [userId]);
    const mods = await query("SELECT * FROM cart_item_modifiers");
    expect(after).toEqual([]);
    expect(mods).toEqual([]);
  });
});

describe("saveUserAddress + getUserAddress", () => {
  it("getUserAddress returns null when unauthenticated", async () => {
    expect(await getUserAddress()).toBeNull();
  });

  it("writes all five fields and returns them via getUserAddress", async () => {
    const userId = await createUser("alice");
    await signIn(userId);
    await saveUserAddress({
      street: "1 Main St",
      apartment: "Apt 4B",
      city: "Townsville",
      zipCode: "12345",
      phone: "555-1234",
    });

    const address = await getUserAddress();
    expect(address).toEqual({
      street: "1 Main St",
      apartment: "Apt 4B",
      city: "Townsville",
      zipCode: "12345",
      phone: "555-1234",
    });
  });

  it("saveUserAddress is silent no-op when unauthenticated (no user row mutated)", async () => {
    const userId = await createUser("alice");
    // do not sign in
    await saveUserAddress({
      street: "x",
      apartment: "",
      city: "",
      zipCode: "",
      phone: "",
    });
    const row = await queryOne<{ street: string | null }>(
      "SELECT street FROM users WHERE id = ?",
      [userId],
    );
    expect(row!.street).toBeNull();
  });
});

// ====================================================================
// Section 6 — placeOrder
// ====================================================================

describe("placeOrder — auth", () => {
  it("redirects to /login when unauthenticated", async () => {
    await expect(placeOrder("addr", "555", 0)).rejects.toBeInstanceOf(RedirectError);
    expect(redirectCalls).toContain("/login");
  });
});

describe("placeOrder — empty cart", () => {
  it("returns { error: 'Cart is empty' } for an authenticated user with no cart items", async () => {
    const userId = await createUser("alice");
    await signIn(userId);
    const result = await placeOrder("1 Main St", "555", 0);
    expect(result).toEqual({ error: "Cart is empty" });
  });
});

describe("placeOrder, tip limits", () => {
  it.each([
    [-500, 0],
    [Number.NaN, 0],
    [1_000_000, 10_000],
    [250, 250],
  ])("a tip of %s is stored as %s cents and the total follows", async (sent, stored) => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1);

    await expect(placeOrder("1 Main St", "555", sent)).rejects.toBeInstanceOf(RedirectError);

    const order = await queryOne<{ tip: number; total: number }>(
      "SELECT tip, total FROM orders WHERE user_id = ?",
      [userId],
    );
    expect(order).toEqual({ tip: stored, total: 1000 + stored });
  });
});

describe("placeOrder, parallel submits", () => {
  it("creates one order when the same cart is submitted several times at once", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 2);

    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => placeOrder("1 Main St", "555", 0)),
    );

    const placed = results.filter((r) => r.status === "rejected" && r.reason instanceof RedirectError);
    const refused = results.filter(
      (r) => r.status === "fulfilled" && (r.value as { error?: string }).error === "Cart is empty",
    );
    expect(placed).toHaveLength(1);
    expect(refused).toHaveLength(3);

    const orders = await query("SELECT id FROM orders WHERE user_id = ?", [userId]);
    expect(orders).toHaveLength(1);
  });
});

describe("placeOrder — success path", () => {
  it("creates an order row, snapshots items + modifiers, clears the cart, and redirects to /orders/{id}", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza", [
      {
        name: "Toppings",
        maxSelect: 3,
        modifiers: [{ name: "Cheese", priceAdjustment: 200 }],
      },
    ]);
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 2, [modifierIds[0]]);

    await expect(placeOrder("1 Main St", "555", 300)).rejects.toBeInstanceOf(
      RedirectError,
    );

    // Order row
    const orders = await query<{
      id: number;
      total: number;
      delivery_address: string;
      delivery_phone: string;
      tip: number;
      estimated_minutes: number;
    }>("SELECT * FROM orders WHERE user_id = ?", [userId]);
    expect(orders).toHaveLength(1);
    const order = orders[0];
    // subtotal = 2 * (1000 base + 200 cheese) = 2400; total = 2400 + 300 tip = 2700
    expect(order.total).toBe(2700);
    expect(order.delivery_address).toBe("1 Main St");
    expect(order.delivery_phone).toBe("555");
    expect(order.tip).toBe(300);
    expect(order.estimated_minutes).toBeGreaterThanOrEqual(25);

    // Order items snapshot
    const orderItems = await query<{ item_name: string; quantity: number; unit_price: number }>(
      "SELECT * FROM order_items WHERE order_id = ?",
      [order.id],
    );
    expect(orderItems).toHaveLength(1);
    expect(orderItems[0].item_name).toBe("Pizza");
    expect(orderItems[0].quantity).toBe(2);
    expect(orderItems[0].unit_price).toBe(1200); // base + cheese

    // Modifier snapshot
    const orderMods = await query<{ modifier_name: string; price_adjustment: number }>(
      "SELECT * FROM order_item_modifiers",
    );
    expect(orderMods).toHaveLength(1);
    expect(orderMods[0].modifier_name).toBe("Cheese");
    expect(orderMods[0].price_adjustment).toBe(200);

    // Cart cleared
    const cartRows = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
    const cartMods = await query("SELECT * FROM cart_item_modifiers");
    expect(cartRows).toHaveLength(0);
    expect(cartMods).toHaveLength(0);

    // Redirect target
    expect(redirectCalls.some((r) => r.startsWith("/orders/"))).toBe(true);
  });

  it("places an order with no tip and stores tip = 0", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Burger");
    const userId = await createUser("bob");
    await signIn(userId);
    await addToCart(itemId, 1);

    await expect(placeOrder("addr", "phone")).rejects.toBeInstanceOf(RedirectError);

    const order = await queryOne<{ total: number; tip: number }>(
      "SELECT total, tip FROM orders WHERE user_id = ?",
      [userId],
    );
    expect(order!.total).toBe(1000);
    expect(order!.tip).toBe(0);
  });
});

// ====================================================================
// Section 8 — getOrders / getOrderById / reorderFromOrder
// ====================================================================

async function insertOrderRow(userId: number, total: number, createdAt?: string): Promise<number> {
  const row = await queryOne<{ id: number }>(
    "INSERT INTO orders (user_id, status, total, tip, created_at) VALUES (?, 'confirmed', ?, 0, ?) RETURNING id",
    [userId, total, createdAt ?? new Date().toISOString()],
  );
  return row!.id;
}

describe("getOrders", () => {
  it("returns [] when unauthenticated", async () => {
    expect(await getOrders()).toEqual([]);
  });

  it("returns own orders DESC by createdAt", async () => {
    const userId = await createUser("alice");
    await signIn(userId);
    await insertOrderRow(userId, 1000, "2026-01-01T00:00:00Z");
    await insertOrderRow(userId, 2000, "2026-02-01T00:00:00Z");
    await insertOrderRow(userId, 3000, "2026-01-15T00:00:00Z");

    const orders = await getOrders();
    expect(orders.map((o) => o.total)).toEqual([2000, 3000, 1000]);
  });

  it("does not include another user's orders", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    await insertOrderRow(alice, 1000);
    await insertOrderRow(bob, 9999);

    await signIn(alice);
    const orders = await getOrders();
    expect(orders.map((o) => o.total)).toEqual([1000]);
  });
});

describe("getOrderById", () => {
  it("returns null when unauthenticated", async () => {
    expect(await getOrderById(1)).toBeNull();
  });

  it("returns null when order does not exist", async () => {
    const userId = await createUser("alice");
    await signIn(userId);
    expect(await getOrderById(99999)).toBeNull();
  });

  it("returns null when order belongs to another user", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    const aliceOrderId = await insertOrderRow(alice, 1000);

    await signIn(bob);
    expect(await getOrderById(aliceOrderId)).toBeNull();
  });

  it("returns the order with nested items[].modifiers[]", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza", [
      {
        name: "Toppings",
        maxSelect: 3,
        modifiers: [{ name: "Cheese", priceAdjustment: 200 }],
      },
    ]);
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1, [modifierIds[0]]);
    // placeOrder will throw RedirectError; ignore via try
    try {
      await placeOrder("addr", "555", 0);
    } catch {
      // expected (NEXT_REDIRECT sentinel)
    }

    const orderRow = await queryOne<{ id: number }>(
      "SELECT id FROM orders WHERE user_id = ?",
      [userId],
    );
    const order = await getOrderById(orderRow!.id);
    expect(order).not.toBeNull();
    expect(order!.items).toHaveLength(1);
    expect(order!.items[0].itemName).toBe("Pizza");
    expect(order!.items[0].modifiers).toHaveLength(1);
    expect(order!.items[0].modifiers[0].modifierName).toBe("Cheese");
  });
});

describe("reorderFromOrder", () => {
  it("redirects to /login when unauthenticated", async () => {
    await expect(reorderFromOrder(1)).rejects.toBeInstanceOf(RedirectError);
    expect(redirectCalls).toContain("/login");
  });

  it("returns { error: 'Order not found' } when the order doesn't belong to the user", async () => {
    const userId = await createUser("alice");
    await signIn(userId);
    const result = await reorderFromOrder(99999);
    expect(result).toEqual({ error: "Order not found" });
  });

  it("inserts available items + modifiers back into the cart and redirects to /cart", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId: itemA, modifierIds: modsA } = await seedMenuItemWithModifiers(
      categoryIds[0],
      "Pizza",
      [
        {
          name: "Toppings",
          maxSelect: 3,
          modifiers: [{ name: "Cheese", priceAdjustment: 200 }],
        },
      ],
    );
    const { itemId: itemB } = await seedMenuItemWithModifiers(categoryIds[0], "Burger");

    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemA, 2, [modsA[0]]);
    await addToCart(itemB, 1);
    try {
      await placeOrder("addr", "555", 0);
    } catch {
      // expected redirect
    }
    clearRedirects();

    const orderRow = await queryOne<{ id: number }>(
      "SELECT id FROM orders WHERE user_id = ?",
      [userId],
    );

    // Cart was cleared by placeOrder; reorderFromOrder should refill it
    await expect(reorderFromOrder(orderRow!.id)).rejects.toBeInstanceOf(RedirectError);
    expect(redirectCalls).toContain("/cart");

    const cartRows = await query<{ quantity: number; menu_item_id: number }>(
      "SELECT * FROM cart_items WHERE user_id = ?",
      [userId],
    );
    expect(cartRows).toHaveLength(2);

    const cartMods = await query("SELECT * FROM cart_item_modifiers");
    expect(cartMods).toHaveLength(1);
  });

  it("skips items that are no longer available", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1);
    try {
      await placeOrder("addr", "555", 0);
    } catch {
      // expected
    }
    clearRedirects();

    // Mark the menu item as unavailable
    await query("UPDATE menu_items SET is_available = false WHERE id = ?", [itemId]);

    const orderRow = await queryOne<{ id: number }>(
      "SELECT id FROM orders WHERE user_id = ?",
      [userId],
    );

    await expect(reorderFromOrder(orderRow!.id)).rejects.toBeInstanceOf(RedirectError);

    const cartRows = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
    expect(cartRows).toHaveLength(0);
  });

  it("drops modifiers that no longer exist but still re-adds the item", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza", [
      {
        name: "Toppings",
        maxSelect: 3,
        modifiers: [
          { name: "Cheese", priceAdjustment: 200 },
          { name: "Olives", priceAdjustment: 100 },
        ],
      },
    ]);
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1, [modifierIds[0], modifierIds[1]]);
    try {
      await placeOrder("addr", "555", 0);
    } catch {
      // expected
    }
    clearRedirects();

    // The menu no longer offers Olives
    await query("DELETE FROM modifiers WHERE id = ?", [modifierIds[1]]);

    const orderRow = await queryOne<{ id: number }>(
      "SELECT id FROM orders WHERE user_id = ?",
      [userId],
    );
    await expect(reorderFromOrder(orderRow!.id)).rejects.toBeInstanceOf(RedirectError);

    const cartRows = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
    expect(cartRows).toHaveLength(1);
    const cartMods = await query<{ modifier_id: number }>("SELECT * FROM cart_item_modifiers");
    expect(cartMods.map((m) => m.modifier_id)).toEqual([modifierIds[0]]);
  });
});

describe("placeOrder — rollback on failure", () => {
  it("rolls back the order rows if a modifier insert fails (DB constraint)", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "X", [
      {
        name: "Sauce",
        maxSelect: 1,
        modifiers: [{ name: "Hot" }],
      },
    ]);
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1, [modifierIds[0]]);

    // Force the order_item_modifiers insert to fail with a check constraint.
    await exec("ALTER TABLE order_item_modifiers ADD CONSTRAINT always_fails CHECK (false)");
    try {
      const result = await placeOrder("addr", "phone", 0);
      expect(result).toEqual({ error: "Failed to place order" });

      // No order should remain (transaction rolled back)
      const orders = await query("SELECT * FROM orders WHERE user_id = ?", [userId]);
      expect(orders).toHaveLength(0);

      // Cart still intact
      const cart = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
      expect(cart).toHaveLength(1);
    } finally {
      await exec("ALTER TABLE order_item_modifiers DROP CONSTRAINT always_fails");
    }
  });
});

describe("placeOrderFromAI", () => {
  it("returns { error: 'Not authenticated' } when no session", async () => {
    const result = await placeOrderFromAI();
    expect(result).toEqual({ error: "Not authenticated" });
  });

  it("returns { error: 'Cart is empty' } when the user has nothing in the cart", async () => {
    const userId = await createUser("alice");
    await signIn(userId);
    const result = await placeOrderFromAI();
    expect(result).toEqual({ error: "Cart is empty" });
  });

  it("returns { error: 'No saved delivery address' } when the user has no saved address", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1);

    const result = await placeOrderFromAI();
    expect(result).toEqual({ error: "No saved delivery address" });
  });

  it("creates the order, clears the cart, and returns { orderId, estimatedMinutes }", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(
      categoryIds[0],
      "Pizza",
      [{ name: "Toppings", maxSelect: 3, modifiers: [{ name: "Cheese", priceAdjustment: 200 }] }],
    );
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 2, [modifierIds[0]]);
    await saveUserAddress({
      street: "1 Main St",
      apartment: "",
      city: "Springfield",
      zipCode: "12345",
      phone: "555-0100",
    });

    const result = await placeOrderFromAI(300);
    expect(result).toMatchObject({
      orderId: expect.any(Number),
      estimatedMinutes: expect.any(Number),
    });

    // Cart cleared
    const cartRows = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
    expect(cartRows).toHaveLength(0);

    // Order persisted with composed delivery address + tip + correct status
    const orderId = (result as { orderId: number }).orderId;
    const row = await queryOne<{ delivery_address: string; delivery_phone: string; tip: number; status: string }>(
      "SELECT * FROM orders WHERE id = ?",
      [orderId],
    );
    expect(row!.delivery_address).toBe("1 Main St, Springfield 12345");
    expect(row!.delivery_phone).toBe("555-0100");
    expect(row!.tip).toBe(300);
    expect(row!.status).toBe("confirmed");

    // Order items + modifiers copied
    const orderItemRows = await query<{ item_name: string; quantity: number }>(
      "SELECT * FROM order_items WHERE order_id = ?",
      [orderId],
    );
    expect(orderItemRows).toHaveLength(1);
    expect(orderItemRows[0].item_name).toBe("Pizza");
    expect(orderItemRows[0].quantity).toBe(2);

    const orderModRows = await query<{ modifier_name: string }>("SELECT * FROM order_item_modifiers");
    expect(orderModRows).toHaveLength(1);
    expect(orderModRows[0].modifier_name).toBe("Cheese");
  });

  it("includes the apartment in the composed delivery address when provided", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1);
    await saveUserAddress({
      street: "1 Main St",
      apartment: "Apt 5B",
      city: "Springfield",
      zipCode: "12345",
      phone: "555-0100",
    });

    const result = await placeOrderFromAI();
    const orderId = (result as { orderId: number }).orderId;
    const row = await queryOne<{ delivery_address: string }>(
      "SELECT delivery_address FROM orders WHERE id = ?",
      [orderId],
    );
    expect(row!.delivery_address).toBe("1 Main St, Apt 5B, Springfield 12345");
  });

  it("creates one order_items row per distinct cart item and atomically clears the cart", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId: pizzaId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const { itemId: burgerId } = await seedMenuItemWithModifiers(categoryIds[0], "Burger");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(pizzaId, 2);
    await addToCart(burgerId, 1);
    await saveUserAddress({
      street: "1 Main St",
      apartment: "",
      city: "Springfield",
      zipCode: "12345",
      phone: "555-0100",
    });

    const result = await placeOrderFromAI();
    expect(result).toMatchObject({ orderId: expect.any(Number) });

    const orderId = (result as { orderId: number }).orderId;
    const itemRows = await query<{ item_name: string; quantity: number }>(
      "SELECT item_name, quantity FROM order_items WHERE order_id = ? ORDER BY id",
      [orderId],
    );
    expect(itemRows).toHaveLength(2);
    expect(itemRows.map((r) => r.item_name).sort()).toEqual(["Burger", "Pizza"]);

    // Cart is fully cleared
    const remaining = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
    expect(remaining).toHaveLength(0);
  });

  it("defaults tip to 0 when called with no argument", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza");
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1);
    await saveUserAddress({
      street: "1",
      apartment: "",
      city: "a",
      zipCode: "1",
      phone: "",
    });

    const result = await placeOrderFromAI();
    const orderId = (result as { orderId: number }).orderId;
    const row = await queryOne<{ tip: number }>("SELECT tip FROM orders WHERE id = ?", [orderId]);
    expect(row!.tip).toBe(0);
  });

  it("rolls back the order if a downstream insert fails", async () => {
    const { categoryIds } = await seedHomepageFixtures();
    const { itemId, modifierIds } = await seedMenuItemWithModifiers(categoryIds[0], "Pizza", [
      { name: "S", maxSelect: 1, modifiers: [{ name: "X" }] },
    ]);
    const userId = await createUser("alice");
    await signIn(userId);
    await addToCart(itemId, 1, [modifierIds[0]]);
    await saveUserAddress({
      street: "1",
      apartment: "",
      city: "a",
      zipCode: "1",
      phone: "",
    });

    // Force the order_item_modifiers insert to fail with a check constraint.
    await exec("ALTER TABLE order_item_modifiers ADD CONSTRAINT always_fails CHECK (false)");
    try {
      const result = await placeOrderFromAI();
      expect(result).toEqual({ error: "Failed to place order" });

      // No order should remain (transaction rolled back)
      const ordersRows = await query("SELECT * FROM orders WHERE user_id = ?", [userId]);
      expect(ordersRows).toHaveLength(0);

      // Cart still intact
      const cart = await query("SELECT * FROM cart_items WHERE user_id = ?", [userId]);
      expect(cart).toHaveLength(1);
    } finally {
      await exec("ALTER TABLE order_item_modifiers DROP CONSTRAINT always_fails");
    }
  });
});
