import { beforeEach, describe, expect, it } from "vitest";
import { getTestSqlite, resetTestDb } from "@/test/db";
import { syncMenu, type SourceCategory, type SourceItem } from "./menu-sync";

const sqlite = () => getTestSqlite();
const one = <T>(sql: string, ...args: unknown[]) => sqlite().prepare(sql).get(...args) as T;
const count = (table: string) => one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).n;

function category(id: number, slug: string, name = slug): SourceCategory {
  return { id, name, slug, description: `${name} desc`, image_url: `/img/${slug}.jpg`, bg_color: "#fff", display_order: id };
}

function item(slug: string, categoryId: number, extra: Partial<SourceItem> = {}): SourceItem {
  return { category_id: categoryId, name: slug, slug, description: `${slug} desc`, price: 1000, image_url: `/img/${slug}.jpg`, rating: 4.5, is_available: true, ...extra };
}

// The local menu as it was before: old category names, steak items, one item with modifiers
function seedOldMenu() {
  const s = sqlite();
  const cat = s.prepare("INSERT INTO categories (name, slug, description, image_url, display_order) VALUES (?, ?, 'd', 'i', ?)");
  const burgers = Number(cat.run("Burgers", "burgers", 1).lastInsertRowid);
  const soups = Number(cat.run("Soups", "soups", 2).lastInsertRowid);
  const steaks = Number(cat.run("Steaks", "steaks-and-grills", 3).lastInsertRowid);
  const add = s.prepare("INSERT INTO menu_items (category_id, name, slug, description, price, image_url, rating) VALUES (?, ?, ?, 'old', 900, 'old.jpg', '4.5')");
  const burger = Number(add.run(burgers, "Burger", "burger").lastInsertRowid);
  const soup = Number(add.run(soups, "Soup", "soup").lastInsertRowid);
  const ribeye = Number(add.run(steaks, "Ribeye", "ribeye").lastInsertRowid);
  const filet = Number(add.run(steaks, "Filet", "filet").lastInsertRowid);

  const group = Number(s.prepare("INSERT INTO modifier_groups (menu_item_id, name) VALUES (?, 'Size')").run(burger).lastInsertRowid);
  s.prepare("INSERT INTO modifiers (modifier_group_id, name) VALUES (?, 'Large')").run(group);

  const user = Number(s.prepare("INSERT INTO users (username, email, password) VALUES ('u', 'u@x.com', 'p')").run().lastInsertRowid);
  const order = Number(s.prepare("INSERT INTO orders (user_id, total) VALUES (?, 900)").run(user).lastInsertRowid);
  s.prepare("INSERT INTO order_items (order_id, menu_item_id, quantity, unit_price, item_name) VALUES (?, ?, 1, 900, 'Ribeye')").run(order, ribeye);
  s.prepare("INSERT INTO cart_items (user_id, menu_item_id, quantity) VALUES (?, ?, 1)").run(user, filet);
  return { burger, soup, ribeye, filet };
}

const source = () => ({
  categories: [category(19, "burgers"), category(26, "beverages", "Beverages"), category(27, "asian", "Asian")],
  items: [
    item("burger", 19, { name: "Burger", price: 1200, description: "new" }),
    item("soup", 26, { name: "Soup" }),
    item("pad-thai", 27, { name: "Pad Thai", rating: "4.6" }),
  ],
});

describe("syncMenu", () => {
  beforeEach(() => resetTestDb());

  it("matches the local menu to the source", () => {
    const ids = seedOldMenu();
    const summary = syncMenu(sqlite(), source());

    expect(summary.categories).toEqual({ added: 2, updated: 1, removed: 1 });
    expect(summary.items).toEqual({ added: 1, updated: 2, removed: 1, retired: 1 });

    const burger = one<{ price: number; description: string }>("SELECT * FROM menu_items WHERE slug = 'burger'");
    expect(burger).toMatchObject({ price: 1200, description: "new" });

    // Moved from the old "soups" category to "beverages" and kept its row id
    const soup = one<{ id: number; slug: string }>("SELECT m.id, c.slug FROM menu_items m JOIN categories c ON c.id = m.category_id WHERE m.slug = 'soup'");
    expect(soup).toEqual({ id: ids.soup, slug: "beverages" });
    expect(one("SELECT 1 FROM categories WHERE slug = 'soups'")).toBeUndefined();

    const padThai = one<{ slug: string; rating: string }>("SELECT c.slug, m.rating FROM menu_items m JOIN categories c ON c.id = m.category_id WHERE m.name = 'Pad Thai'");
    expect(padThai).toEqual({ slug: "asian", rating: "4.6" });
  });

  it("keeps modifiers of items that stay on the menu", () => {
    seedOldMenu();
    syncMenu(sqlite(), source());
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM modifiers WHERE name = 'Large'").n).toBe(1);
  });

  it("deletes a missing item with its cart rows, and retires one that is in past orders", () => {
    const ids = seedOldMenu();
    const summary = syncMenu(sqlite(), source());

    expect(one("SELECT 1 FROM menu_items WHERE id = ?", ids.filet)).toBeUndefined();
    expect(count("cart_items")).toBe(0);

    expect(one<{ is_available: number }>("SELECT is_available FROM menu_items WHERE id = ?", ids.ribeye).is_available).toBe(0);
    expect(count("order_items")).toBe(1);
    // The old category stays because the retired item still points at it
    expect(summary.keptCategories).toEqual(["steaks-and-grills"]);
  });

  it("changes nothing on a second run", () => {
    seedOldMenu();
    syncMenu(sqlite(), source());
    const again = syncMenu(sqlite(), source());
    expect(again.categories).toEqual({ added: 0, updated: 0, removed: 0 });
    expect(again.items).toEqual({ added: 0, updated: 0, removed: 0, retired: 0 });
  });

  it("reports a dry run without changing the database", () => {
    seedOldMenu();
    const summary = syncMenu(sqlite(), source(), { dryRun: true });
    expect(summary.items.added).toBe(1);
    expect(count("menu_items")).toBe(4);
    expect(one("SELECT 1 FROM categories WHERE slug = 'asian'")).toBeUndefined();
  });

  it("refuses an empty source and an item with an unknown category", () => {
    seedOldMenu();
    expect(() => syncMenu(sqlite(), { categories: [], items: [] })).toThrow("empty");
    expect(() => syncMenu(sqlite(), { categories: [category(1, "burgers")], items: [item("burger", 99)] })).toThrow("unknown category");
    // A failed run leaves the old menu untouched
    expect(count("menu_items")).toBe(4);
  });
});
