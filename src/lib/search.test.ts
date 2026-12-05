import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/db", async () => {
  const m = await import("@/test/db");
  return { db: await m.getTestDb() };
});

const { searchMenuItems, getAllCategories, getPriceRange, getItemBadge } =
  await import("./search");
const { resetTestDb, query, queryOne } = await import("@/test/db");

async function insertCategory(
  name: string,
  slug: string,
  description: string,
  imageUrl: string,
  bgColor: string,
  displayOrder: number,
): Promise<number> {
  const row = await queryOne<{ id: number }>(
    "INSERT INTO categories (name, slug, description, image_url, bg_color, display_order) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
    [name, slug, description, imageUrl, bgColor, displayOrder],
  );
  return row!.id;
}

async function seedCategories() {
  const a = await insertCategory("Apps", "apps", "Appetizers", "/a.jpg", "#fff", 1);
  const b = await insertCategory("Mains", "mains", "Main dishes", "/b.jpg", "#fff", 2);
  return { apps: a, mains: b };
}

async function seedItem(
  categoryId: number,
  opts: {
    name: string;
    slug: string;
    price?: number;
    rating?: string;
    available?: boolean;
    description?: string;
  },
): Promise<number> {
  const row = await queryOne<{ id: number }>(
    "INSERT INTO menu_items (category_id, name, slug, description, price, image_url, rating, is_available) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    [
      categoryId,
      opts.name,
      opts.slug,
      opts.description ?? `${opts.name} desc`,
      opts.price ?? 1000,
      `/img/${opts.slug}.jpg`,
      opts.rating ?? "4.5",
      opts.available !== false,
    ],
  );
  return row!.id;
}

beforeEach(async () => {
  await resetTestDb();
});

describe("getItemBadge", () => {
  it("returns Bestseller badge for known slugs", () => {
    expect(getItemBadge("classic-beef-burger")?.type).toBe("bestseller");
  });
  it("returns Spicy badge for known slugs", () => {
    expect(getItemBadge("penne-arrabiata")?.type).toBe("spicy");
  });
  it("returns New badge for known slugs", () => {
    expect(getItemBadge("hawaiian-pizza")?.type).toBe("new");
  });
  it("returns null for unknown slugs", () => {
    expect(getItemBadge("totally-made-up-dish")).toBeNull();
  });
});

describe("searchMenuItems", () => {
  it("returns all available items with empty params", async () => {
    const { apps } = await seedCategories();
    await seedItem(apps, { name: "Cheese Fries", slug: "cheese-fries" });
    await seedItem(apps, { name: "Onion Rings", slug: "onion-rings" });
    const { items, total } = await searchMenuItems({});
    expect(total).toBe(2);
    expect(items.map((i) => i.slug).sort()).toEqual(["cheese-fries", "onion-rings"]);
  });

  it("excludes unavailable items by default", async () => {
    const { apps } = await seedCategories();
    await seedItem(apps, { name: "Available", slug: "available", available: true });
    await seedItem(apps, { name: "Soldout", slug: "soldout", available: false });
    const { items } = await searchMenuItems({});
    expect(items.map((i) => i.slug)).toEqual(["available"]);
  });

  it("filters by case-insensitive query against name and description", async () => {
    const { apps } = await seedCategories();
    await seedItem(apps, { name: "Spicy Wings", slug: "spicy-wings" });
    await seedItem(apps, { name: "Plain Salad", slug: "plain-salad", description: "very SPICY" });
    await seedItem(apps, { name: "Bread", slug: "bread" });
    const { items } = await searchMenuItems({ query: "spicy" });
    expect(items.map((i) => i.slug).sort()).toEqual(["plain-salad", "spicy-wings"]);
  });

  it("filters by single category slug", async () => {
    const { apps, mains } = await seedCategories();
    await seedItem(apps, { name: "App1", slug: "app1" });
    await seedItem(mains, { name: "Main1", slug: "main1" });
    const { items } = await searchMenuItems({ categorySlugs: ["apps"] });
    expect(items.map((i) => i.slug)).toEqual(["app1"]);
  });

  it("filters by multiple category slugs", async () => {
    const { apps, mains } = await seedCategories();
    await seedItem(apps, { name: "App1", slug: "app1" });
    await seedItem(mains, { name: "Main1", slug: "main1" });
    const { items } = await searchMenuItems({ categorySlugs: ["apps", "mains"] });
    expect(items.length).toBe(2);
  });

  it("returns empty when categorySlug doesn't exist", async () => {
    const { apps } = await seedCategories();
    await seedItem(apps, { name: "X", slug: "x" });
    const { items, total } = await searchMenuItems({ categorySlugs: ["nonexistent"] });
    expect(total).toBe(0);
    expect(items).toEqual([]);
  });

  it("applies minPrice and maxPrice filters", async () => {
    const { apps } = await seedCategories();
    await seedItem(apps, { name: "Cheap", slug: "cheap", price: 500 });
    await seedItem(apps, { name: "Mid", slug: "mid", price: 1500 });
    await seedItem(apps, { name: "Expensive", slug: "expensive", price: 3000 });
    const { items } = await searchMenuItems({ minPrice: 1000, maxPrice: 2000 });
    expect(items.map((i) => i.slug)).toEqual(["mid"]);
  });

  it("applies minRating filter", async () => {
    const { apps } = await seedCategories();
    await seedItem(apps, { name: "Low", slug: "low", rating: "3.5" });
    await seedItem(apps, { name: "High", slug: "high", rating: "4.8" });
    const { items } = await searchMenuItems({ minRating: 4.5 });
    expect(items.map((i) => i.slug)).toEqual(["high"]);
  });

  it("filters by tag (only badged items match)", async () => {
    const { apps } = await seedCategories();
    await seedItem(apps, { name: "Burger", slug: "classic-beef-burger" }); // bestseller
    await seedItem(apps, { name: "Random", slug: "random-no-badge" });
    const { items } = await searchMenuItems({ tags: ["bestseller"] });
    expect(items.map((i) => i.slug)).toEqual(["classic-beef-burger"]);
  });

  it("sorts by rating desc by default", async () => {
    const { apps } = await seedCategories();
    await seedItem(apps, { name: "A", slug: "a", rating: "4.0" });
    await seedItem(apps, { name: "B", slug: "b", rating: "4.9" });
    await seedItem(apps, { name: "C", slug: "c", rating: "4.5" });
    const { items } = await searchMenuItems({});
    expect(items.map((i) => i.slug)).toEqual(["b", "c", "a"]);
  });

  it("sorts by price asc when requested", async () => {
    const { apps } = await seedCategories();
    await seedItem(apps, { name: "A", slug: "a", price: 3000 });
    await seedItem(apps, { name: "B", slug: "b", price: 1000 });
    await seedItem(apps, { name: "C", slug: "c", price: 2000 });
    const { items } = await searchMenuItems({ sort: "price_asc" });
    expect(items.map((i) => i.slug)).toEqual(["b", "c", "a"]);
  });

  it("sorts by name asc when requested", async () => {
    const { apps } = await seedCategories();
    await seedItem(apps, { name: "Zebra", slug: "zebra" });
    await seedItem(apps, { name: "Apple", slug: "apple" });
    const { items } = await searchMenuItems({ sort: "name_asc" });
    expect(items.map((i) => i.slug)).toEqual(["apple", "zebra"]);
  });

  it("enriches results with hasModifiers and badge", async () => {
    const { apps } = await seedCategories();
    const itemId = await seedItem(apps, { name: "Burger", slug: "classic-beef-burger" });
    // Add a modifier group for this item
    await query(
      "INSERT INTO modifier_groups (menu_item_id, name, required, min_select, max_select) VALUES (?, ?, false, 0, 1)",
      [itemId, "Toppings"],
    );
    const { items } = await searchMenuItems({});
    expect(items[0].hasModifiers).toBe(true);
    expect(items[0].badge?.type).toBe("bestseller");
  });
});

describe("getAllCategories", () => {
  it("returns categories ordered by displayOrder asc", async () => {
    await insertCategory("C", "c", "d", "/c.jpg", "#fff", 3);
    await insertCategory("A", "a", "d", "/a.jpg", "#fff", 1);
    await insertCategory("B", "b", "d", "/b.jpg", "#fff", 2);
    const cats = await getAllCategories();
    expect(cats.map((c) => c.slug)).toEqual(["a", "b", "c"]);
  });
});

describe("getPriceRange", () => {
  it("returns min/max prices across menu_items", async () => {
    const { apps } = await seedCategories();
    await seedItem(apps, { name: "A", slug: "a", price: 500 });
    await seedItem(apps, { name: "B", slug: "b", price: 3000 });
    await seedItem(apps, { name: "C", slug: "c", price: 1500 });
    const range = await getPriceRange();
    expect(range.min).toBe(500);
    expect(range.max).toBe(3000);
  });

  it("returns 0/10000 fallback when table is empty", async () => {
    await seedCategories(); // categories only, no items
    const range = await getPriceRange();
    expect(range.min ?? 0).toBe(0);
    expect(range.max ?? 10000).toBe(10000);
  });
});
