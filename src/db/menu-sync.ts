import type Database from "better-sqlite3";

// Copies the menu catalog (categories and items) from Supabase into SQLite.
// Supabase is the source of truth. Modifiers, carts and orders in SQLite are kept.

export interface SourceCategory {
  id: number;
  name: string;
  slug: string;
  description: string;
  image_url: string;
  bg_color: string;
  display_order: number;
}

export interface SourceItem {
  category_id: number;
  name: string;
  slug: string;
  description: string;
  price: number; // cents
  image_url: string;
  rating: string | number;
  is_available: boolean;
}

export interface SyncSummary {
  categories: { added: number; updated: number; removed: number };
  items: { added: number; updated: number; removed: number; retired: number };
  // Categories missing from the source but still used by items that are in past orders
  keptCategories: string[];
}

interface CategoryRow {
  id: number;
  name: string;
  slug: string;
  description: string;
  image_url: string;
  bg_color: string;
  display_order: number;
}

interface ItemRow {
  id: number;
  category_id: number;
  name: string;
  slug: string;
  description: string;
  price: number;
  image_url: string;
  rating: string;
  is_available: number;
}

class DryRun extends Error {}

export function syncMenu(
  sqlite: Database.Database,
  source: { categories: SourceCategory[]; items: SourceItem[] },
  options: { dryRun?: boolean } = {}
): SyncSummary {
  // An empty answer from the source must never wipe the local menu
  if (source.categories.length === 0 || source.items.length === 0) {
    throw new Error("The source menu is empty, nothing was synced.");
  }

  const summary: SyncSummary = {
    categories: { added: 0, updated: 0, removed: 0 },
    items: { added: 0, updated: 0, removed: 0, retired: 0 },
    keptCategories: [],
  };

  const run = sqlite.transaction(() => {
    const categoryBySlug = sqlite.prepare("SELECT * FROM categories WHERE slug = ?");
    const insertCategory = sqlite.prepare(
      "INSERT INTO categories (name, slug, description, image_url, bg_color, display_order) VALUES (?, ?, ?, ?, ?, ?)"
    );
    const updateCategory = sqlite.prepare(
      "UPDATE categories SET name = ?, description = ?, image_url = ?, bg_color = ?, display_order = ? WHERE id = ?"
    );

    // Source category id to local category id
    const localCategoryId = new Map<number, number>();
    for (const c of source.categories) {
      const row = categoryBySlug.get(c.slug) as CategoryRow | undefined;
      if (!row) {
        const result = insertCategory.run(c.name, c.slug, c.description, c.image_url, c.bg_color, c.display_order);
        localCategoryId.set(c.id, Number(result.lastInsertRowid));
        summary.categories.added++;
        continue;
      }
      localCategoryId.set(c.id, row.id);
      const same =
        row.name === c.name &&
        row.description === c.description &&
        row.image_url === c.image_url &&
        row.bg_color === c.bg_color &&
        row.display_order === c.display_order;
      if (!same) {
        updateCategory.run(c.name, c.description, c.image_url, c.bg_color, c.display_order, row.id);
        summary.categories.updated++;
      }
    }

    const itemBySlug = sqlite.prepare("SELECT * FROM menu_items WHERE slug = ?");
    const insertItem = sqlite.prepare(
      "INSERT INTO menu_items (category_id, name, slug, description, price, image_url, rating, is_available) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const updateItem = sqlite.prepare(
      "UPDATE menu_items SET category_id = ?, name = ?, description = ?, price = ?, image_url = ?, rating = ?, is_available = ? WHERE id = ?"
    );

    for (const item of source.items) {
      const categoryId = localCategoryId.get(item.category_id);
      if (categoryId === undefined) throw new Error(`Item "${item.slug}" has an unknown category ${item.category_id}`);
      const rating = String(item.rating);
      const available = item.is_available ? 1 : 0;

      const row = itemBySlug.get(item.slug) as ItemRow | undefined;
      if (!row) {
        insertItem.run(categoryId, item.name, item.slug, item.description, item.price, item.image_url, rating, available);
        summary.items.added++;
        continue;
      }
      const same =
        row.category_id === categoryId &&
        row.name === item.name &&
        row.description === item.description &&
        row.price === item.price &&
        row.image_url === item.image_url &&
        row.rating === rating &&
        row.is_available === available;
      if (!same) {
        updateItem.run(categoryId, item.name, item.description, item.price, item.image_url, rating, available, row.id);
        summary.items.updated++;
      }
    }

    // Items that no longer exist in the source
    const sourceSlugs = new Set(source.items.map((i) => i.slug));
    const inOrders = sqlite.prepare("SELECT 1 FROM order_items WHERE menu_item_id = ? LIMIT 1");
    const retire = sqlite.prepare("UPDATE menu_items SET is_available = 0 WHERE id = ?");
    const removeCartModifiers = sqlite.prepare(
      "DELETE FROM cart_item_modifiers WHERE cart_item_id IN (SELECT id FROM cart_items WHERE menu_item_id = ?)"
    );
    const removeCartItems = sqlite.prepare("DELETE FROM cart_items WHERE menu_item_id = ?");
    const removeModifiers = sqlite.prepare(
      "DELETE FROM modifiers WHERE modifier_group_id IN (SELECT id FROM modifier_groups WHERE menu_item_id = ?)"
    );
    const removeGroups = sqlite.prepare("DELETE FROM modifier_groups WHERE menu_item_id = ?");
    const removeItem = sqlite.prepare("DELETE FROM menu_items WHERE id = ?");

    const allItems = sqlite.prepare("SELECT id, slug, is_available FROM menu_items").all() as Pick<ItemRow, "id" | "slug" | "is_available">[];
    for (const row of allItems) {
      if (sourceSlugs.has(row.slug)) continue;
      if (inOrders.get(row.id)) {
        // Past orders point at this row, so keep it but take it off the menu
        if (row.is_available === 1) {
          retire.run(row.id);
          summary.items.retired++;
        }
        continue;
      }
      removeCartModifiers.run(row.id);
      removeCartItems.run(row.id);
      removeModifiers.run(row.id);
      removeGroups.run(row.id);
      removeItem.run(row.id);
      summary.items.removed++;
    }

    // Categories that no longer exist in the source
    const sourceCategorySlugs = new Set(source.categories.map((c) => c.slug));
    const itemCount = sqlite.prepare("SELECT COUNT(*) AS n FROM menu_items WHERE category_id = ?");
    const removeCategory = sqlite.prepare("DELETE FROM categories WHERE id = ?");
    const allCategories = sqlite.prepare("SELECT id, slug FROM categories").all() as Pick<CategoryRow, "id" | "slug">[];
    for (const row of allCategories) {
      if (sourceCategorySlugs.has(row.slug)) continue;
      if ((itemCount.get(row.id) as { n: number }).n > 0) {
        summary.keptCategories.push(row.slug);
        continue;
      }
      removeCategory.run(row.id);
      summary.categories.removed++;
    }

    if (options.dryRun) throw new DryRun();
  });

  try {
    run();
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
  }
  return summary;
}
