import { describe, it, expect, vi } from "vitest";

// Only the input schemas are tested here, so the data layers are mocked out.
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/db/schema", () => ({ orderItems: {} }));
vi.mock("@/db/menu-schema", () => ({ menuItems: {}, modifierGroups: {}, modifiers: {} }));
vi.mock("@/lib/core/menu", () => ({ resolveItemBySlug: vi.fn() }));
vi.mock("@/actions/cart-actions", () => ({ addToCart: vi.fn(), removeFromCartBySlug: vi.fn(), getOrders: vi.fn() }));
vi.mock("@/lib/supabase/queries/menu", () => ({
  getCategoryItemsFromSupabase: vi.fn(),
  getPopularItemsFromSupabase: vi.fn(),
  getItemBySlug: vi.fn(),
  getItemsByName: vi.fn(),
}));
vi.mock("@/lib/supabase/queries/restaurant", () => ({
  getRestaurantInfo: vi.fn(),
  getDietaryGuide: vi.fn(),
  getActivePromotions: vi.fn(),
}));
vi.mock("./search", () => ({ semanticSearch: vi.fn() }));

const { createRAGTools } = await import("./tools");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const schemaOf = (name: string) => (createRAGTools() as Record<string, any>)[name].inputSchema;
const valid = (name: string, input: unknown) => schemaOf(name).safeParse(input).success as boolean;

describe("tool input bounds: add_to_cart", () => {
  const item = { slug: "margherita-pizza", quantity: 2 };

  it("accepts a normal call and defaults quantity to 1", () => {
    expect(valid("add_to_cart", { items: [item] })).toBe(true);
    const parsed = schemaOf("add_to_cart").parse({ items: [{ slug: "x" }] });
    expect(parsed.items[0].quantity).toBe(1);
  });

  it.each([
    ["quantity above 20", { items: [{ ...item, quantity: 1000 }] }],
    ["quantity 0", { items: [{ ...item, quantity: 0 }] }],
    ["fractional quantity", { items: [{ ...item, quantity: 1.5 }] }],
    ["empty items", { items: [] }],
    ["more than 10 items", { items: Array(11).fill(item) }],
    ["oversized slug", { items: [{ ...item, slug: "a".repeat(101) }] }],
    ["negative modifier id", { items: [{ ...item, modifierIds: [-1] }] }],
    ["too many modifier ids", { items: [{ ...item, modifierIds: Array(21).fill(1) }] }],
  ])("rejects %s", (_label, input) => {
    expect(valid("add_to_cart", input)).toBe(false);
  });
});

describe("tool input bounds: search and list tools", () => {
  it("search_menu: bounds limit, prices and query length; keeps defaults", () => {
    expect(schemaOf("search_menu").parse({ query: "spicy" }).limit).toBe(4);
    expect(valid("search_menu", { query: "spicy", limit: 10, max_price: 15 })).toBe(true);
    expect(valid("search_menu", { query: "spicy", limit: 500 })).toBe(false);
    expect(valid("search_menu", { query: "spicy", max_price: -1 })).toBe(false);
    expect(valid("search_menu", { query: "spicy", max_price: 1e9 })).toBe(false);
    expect(valid("search_menu", { query: "" })).toBe(false);
    expect(valid("search_menu", { query: "a".repeat(201) })).toBe(false);
  });

  it("get_popular_items / get_order_history: limit is 1-10 with defaults", () => {
    expect(schemaOf("get_popular_items").parse({}).limit).toBe(6);
    expect(schemaOf("get_order_history").parse({}).limit).toBe(5);
    expect(valid("get_popular_items", { limit: 11 })).toBe(false);
    expect(valid("get_order_history", { limit: 0 })).toBe(false);
  });

  it("string arguments are length-bounded", () => {
    expect(valid("get_items_by_name", { name: "a".repeat(101) })).toBe(false);
    expect(valid("get_category_items", { categorySlug: "a".repeat(61) })).toBe(false);
    expect(valid("get_modifiers", { itemSlug: "a".repeat(101) })).toBe(false);
    expect(valid("remove_from_cart", { slug: "a".repeat(101) })).toBe(false);
    expect(valid("get_restaurant_info", { topic: "a".repeat(61) })).toBe(false);
    expect(valid("get_dietary_guide", { diet: "a".repeat(41) })).toBe(false);
  });
});
