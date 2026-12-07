import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/db", async () => {
  const m = await import("@/test/db");
  return { db: await m.getTestDb() };
});

const { getRecommendations } = await import("./recommendations");
const { resetTestDb, query, queryOne } = await import("@/test/db");

async function seedPairingCategories() {
  // Seed categories with slugs that match CATEGORY_PAIRINGS keys.
  const ids: Record<string, number> = {};
  const slugs = [
    "appetizers",
    "burgers",
    "salads",
    "pasta",
    "desserts",
    "pizza",
  ];
  for (const [i, slug] of slugs.entries()) {
    const row = await queryOne<{ id: number }>(
      "INSERT INTO categories (name, slug, description, image_url, display_order) VALUES (?, ?, ?, ?, ?) RETURNING id",
      [slug, slug, `${slug} desc`, `/img/${slug}.jpg`, i],
    );
    ids[slug] = row!.id;
  }
  return ids;
}

async function seedItem(
  categoryId: number,
  opts: { name: string; slug: string; rating?: string; available?: boolean },
): Promise<number> {
  const row = await queryOne<{ id: number }>(
    "INSERT INTO menu_items (category_id, name, slug, description, price, image_url, rating, is_available) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    [
      categoryId,
      opts.name,
      opts.slug,
      `${opts.name} desc`,
      1000,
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

describe("getRecommendations", () => {
  it("returns [] when cartCategoryIds is empty", async () => {
    expect(await getRecommendations([], [])).toEqual([]);
  });

  it("returns [] when no complementary categories exist for cart contents", async () => {
    // Seed only a category that has no pairings defined
    const r = await queryOne<{ id: number }>(
      "INSERT INTO categories (name, slug, description, image_url, display_order) VALUES (?, ?, ?, ?, ?) RETURNING id",
      ["Mystery", "mystery-cat", "no pairings", "/img/m.jpg", 1],
    );
    expect(await getRecommendations([r!.id], [])).toEqual([]);
  });

  it("returns items from paired categories when cart has burgers (pairs: appetizers, desserts, soups)", async () => {
    const ids = await seedPairingCategories();
    await seedItem(ids["burgers"], { name: "B Burger", slug: "b-burger" });
    await seedItem(ids["appetizers"], { name: "Wings", slug: "wings" });
    await seedItem(ids["desserts"], { name: "Cake", slug: "cake" });
    await seedItem(ids["salads"], { name: "Caesar", slug: "caesar" }); // not paired with burgers

    const recs = await getRecommendations([ids["burgers"]], []);
    const slugs = recs.map((r) => r.slug).sort();
    expect(slugs).toContain("wings");
    expect(slugs).toContain("cake");
    expect(slugs).not.toContain("caesar");
  });

  it("excludes items already in the cart", async () => {
    const ids = await seedPairingCategories();
    await seedItem(ids["burgers"], { name: "Burger", slug: "burger" });
    const wingsId = await seedItem(ids["appetizers"], { name: "Wings", slug: "wings" });
    const fritsId = await seedItem(ids["appetizers"], { name: "Fries", slug: "fries" });

    const recs = await getRecommendations([ids["burgers"]], [wingsId]);
    expect(recs.map((r) => r.id)).toContain(fritsId);
    expect(recs.map((r) => r.id)).not.toContain(wingsId);
  });

  it("caps results at 6", async () => {
    const ids = await seedPairingCategories();
    // Seed many appetizers (paired with burgers)
    for (let i = 1; i <= 10; i++) {
      await seedItem(ids["appetizers"], { name: `App ${i}`, slug: `app-${i}` });
    }
    const recs = await getRecommendations([ids["burgers"]], []);
    expect(recs.length).toBeLessThanOrEqual(6);
  });

  it("excludes unavailable items", async () => {
    const ids = await seedPairingCategories();
    await seedItem(ids["appetizers"], { name: "Available", slug: "avail" });
    await seedItem(ids["appetizers"], { name: "Soldout", slug: "soldout", available: false });
    const recs = await getRecommendations([ids["burgers"]], []);
    const slugs = recs.map((r) => r.slug);
    expect(slugs).toContain("avail");
    expect(slugs).not.toContain("soldout");
  });

  it("sets hasModifiers=true when the item has at least one modifier group", async () => {
    const ids = await seedPairingCategories();
    const wingsId = await seedItem(ids["appetizers"], { name: "Wings", slug: "wings" });
    await query(
      "INSERT INTO modifier_groups (menu_item_id, name, required, min_select, max_select) VALUES (?, 'Sauce', false, 0, 1)",
      [wingsId],
    );

    const recs = await getRecommendations([ids["burgers"]], []);
    const wings = recs.find((r) => r.slug === "wings");
    expect(wings?.hasModifiers).toBe(true);
  });

  it("includes the paired categorySlug and categoryName in each result", async () => {
    const ids = await seedPairingCategories();
    await seedItem(ids["appetizers"], { name: "Wings", slug: "wings" });
    const recs = await getRecommendations([ids["burgers"]], []);
    const wings = recs.find((r) => r.slug === "wings");
    expect(wings?.categorySlug).toBe("appetizers");
    expect(wings?.categoryName).toBe("appetizers"); // seed uses slug as name
  });
});
