// ── Menu domain core ─────────────────────────────────────────────────────────
// Framework-agnostic menu reads. UNCACHED on purpose: the web app wraps these
// concerns with next/cache (unstable_cache) in src/lib/supabase/queries/*; the
// MCP server manages its own freshness, so the core stays free of next/* imports.
//
// There is one menu and one id space: the Supabase menu tables. Rich metadata reads
// go through the Supabase client (first half of this file). Cart, order and modifier
// reads use SQL on the same tables (second half), since they join with cart rows.

import { supabaseServer } from "@/lib/supabase/server";
import { formatPrice } from "@/lib/utils";
import { db } from "@/db";
import { menuItems, modifierGroups, modifiers, categories } from "@/db/menu-schema";
import { eq, and, ilike, inArray } from "drizzle-orm";

// ── Types ────────────────────────────────────────────────────────────────────
export interface MenuItemResult {
  id: number;
  name: string;
  slug: string;
  description: string;
  price: string;
  priceCents: number;
  rating: string;
  imageUrl: string;
  category: string;
  categorySlug: string;
  isSpicy: boolean;
  isVegetarian: boolean;
  isVegan: boolean;
  isGlutenFree: boolean;
  allergens: string[];
  calories: number | null;
  prepTimeMinutes: number | null;
  badge: string;
  isAvailable: boolean;
}

interface RawMenuRow {
  id: number;
  name: string;
  slug: string;
  description: string;
  price: number;
  rating: number;
  image_url: string;
  is_available: boolean;
  is_spicy: boolean;
  is_vegetarian: boolean;
  is_vegan: boolean;
  is_gluten_free: boolean;
  allergens: string[] | null;
  calories: number | null;
  prep_time_minutes: number | null;
  categories: { name: string; slug: string } | null;
}

// ── Badges (mirrors src/lib/supabase/queries/menu.ts) ─────────────────────────
const BESTSELLER_SLUGS = new Set([
  "classic-beef-burger", "margherita-pizza", "spaghetti-carbonara",
  "grilled-salmon", "chocolate-lava-cake", "ribeye-steak",
  "classic-caesar-salad", "clam-chowder",
]);
const SPICY_SLUGS = new Set([
  "stuffed-jalapeno-poppers", "penne-arrabiata", "spicy-black-bean-burger",
  "spicy-pumpkin-soup", "fish-tacos",
]);
const NEW_SLUGS = new Set([
  "caprese-bruschetta", "mediterranean-chickpea-salad", "mushroom-risotto",
  "turkey-and-avocado-wrap", "hawaiian-pizza", "crab-cakes",
  "fruit-tart", "grilled-vegetable-platter",
]);

function getBadge(slug: string): string {
  if (BESTSELLER_SLUGS.has(slug)) return "Bestseller";
  if (SPICY_SLUGS.has(slug)) return "Spicy";
  if (NEW_SLUGS.has(slug)) return "New";
  return "";
}

function formatRow(row: RawMenuRow): MenuItemResult {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description?.slice(0, 150) || "",
    price: formatPrice(row.price),
    priceCents: row.price,
    rating: String(row.rating),
    imageUrl: row.image_url || "",
    category: row.categories?.name || "",
    categorySlug: row.categories?.slug || "",
    isSpicy: row.is_spicy ?? false,
    isVegetarian: row.is_vegetarian ?? false,
    isVegan: row.is_vegan ?? false,
    isGlutenFree: row.is_gluten_free ?? false,
    allergens: row.allergens || [],
    calories: row.calories,
    prepTimeMinutes: row.prep_time_minutes,
    badge: getBadge(row.slug),
    isAvailable: row.is_available,
  };
}

// ── Supabase reads (uncached) ─────────────────────────────────────────────────
export async function getItemsByName(query: string, limit: number = 4): Promise<MenuItemResult[]> {
  const cleaned = query.replace(/[^a-zA-Z\s]/g, "").trim();
  if (!cleaned) return [];
  const { data, error } = await supabaseServer
    .from("menu_items")
    .select("*, categories(name, slug)")
    .ilike("name", `%${cleaned}%`)
    .eq("is_available", true)
    .limit(limit);
  if (error || !data) return [];
  return (data as unknown as RawMenuRow[]).map(formatRow);
}

export async function getCategoryItems(categorySlug: string): Promise<MenuItemResult[]> {
  const { data: cat } = await supabaseServer
    .from("categories")
    .select("id, name, slug")
    .eq("slug", categorySlug)
    .single();
  if (!cat) return [];
  const { data, error } = await supabaseServer
    .from("menu_items")
    .select("*, categories(name, slug)")
    .eq("category_id", cat.id)
    .eq("is_available", true)
    .order("name");
  if (error || !data) return [];
  return (data as unknown as RawMenuRow[]).map(formatRow);
}

export async function getPopularItems(limit: number = 8): Promise<MenuItemResult[]> {
  const { data, error } = await supabaseServer
    .from("menu_items")
    .select("*, categories(name, slug)")
    .eq("is_available", true)
    .order("rating", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return (data as unknown as RawMenuRow[]).map(formatRow);
}

export async function getItemBySlug(slug: string): Promise<MenuItemResult | null> {
  const { data, error } = await supabaseServer
    .from("menu_items")
    .select("*, categories(name, slug)")
    .eq("slug", slug)
    .single();
  if (error || !data) return null;
  return formatRow(data as unknown as RawMenuRow);
}

export interface CategorySummary {
  name: string;
  slug: string;
  description: string;
}

export async function getAllCategories(): Promise<CategorySummary[]> {
  const { data, error } = await supabaseServer
    .from("categories")
    .select("name, slug, description")
    .order("display_order");
  if (error || !data) return [];
  return data as CategorySummary[];
}

// SQL reads (cart resolution and modifiers)

interface MenuRow {
  id: number;
  name: string;
  slug: string;
  price: number;
  description: string;
  rating: string;
}

const menuRowColumns = {
  id: menuItems.id,
  name: menuItems.name,
  slug: menuItems.slug,
  price: menuItems.price,
  description: menuItems.description,
  rating: menuItems.rating,
};

/** Find a menu row by slug: exact, then normalized, then a partial match if unambiguous. */
async function findMenuRow(slug: string): Promise<MenuRow | null> {
  const bySlug = async (s: string) => {
    const [row] = await db.select(menuRowColumns).from(menuItems).where(eq(menuItems.slug, s)).limit(1);
    return row ?? null;
  };

  const exact = await bySlug(slug);
  if (exact) return exact;

  const normalized = slug.toLowerCase().replace(/\s+/g, "-");
  const exactNorm = await bySlug(normalized);
  if (exactNorm) return exactNorm;

  // Partial match, only if unambiguous
  const all = await db.select(menuRowColumns).from(menuItems);
  const matches = all.filter((item) => item.slug.includes(normalized) || normalized.includes(item.slug));
  return matches.length === 1 ? matches[0] : null;
}

/** Name search over the menu tables. Returns formatted price. */
export async function findItemsByName(query: string, limit = 6): Promise<{ name: string; slug: string; price: string }[]> {
  const cleaned = query.trim();
  if (!cleaned) return [];
  const rows = await db
    .select({ name: menuItems.name, slug: menuItems.slug, price: menuItems.price })
    .from(menuItems)
    .where(and(ilike(menuItems.name, `%${cleaned}%`), eq(menuItems.isAvailable, true)))
    .limit(limit);
  return rows.map((r) => ({ name: r.name, slug: r.slug, price: formatPrice(r.price) }));
}

/** All categories, in display order. */
export async function listCategories(): Promise<{ name: string; slug: string; description: string }[]> {
  return db
    .select({ name: categories.name, slug: categories.slug, description: categories.description })
    .from(categories)
    .orderBy(categories.displayOrder);
}

/** Available items in a category (by slug). */
export async function listCategoryItems(categorySlug: string): Promise<{ name: string; slug: string; price: string }[]> {
  const [cat] = await db.select({ id: categories.id }).from(categories).where(eq(categories.slug, categorySlug)).limit(1);
  if (!cat) return [];
  const rows = await db
    .select({ name: menuItems.name, slug: menuItems.slug, price: menuItems.price })
    .from(menuItems)
    .where(and(eq(menuItems.categoryId, cat.id), eq(menuItems.isAvailable, true)))
    .orderBy(menuItems.name);
  return rows.map((r) => ({ name: r.name, slug: r.slug, price: formatPrice(r.price) }));
}

/** Single item detail (fuzzy slug). null if not found. */
export async function getItemDetails(slug: string): Promise<{ name: string; slug: string; price: string; description: string; rating: string } | null> {
  const row = await findMenuRow(slug);
  if (!row) return null;
  return { name: row.name, slug: row.slug, price: formatPrice(row.price), description: row.description, rating: row.rating };
}

/** Resolve a slug to a menu item id (used for cart/order ops). Fuzzy. */
export async function resolveItemBySlug(slug: string): Promise<{ id: number; name: string; slug: string } | null> {
  const row = await findMenuRow(slug);
  return row ? { id: row.id, name: row.name, slug: row.slug } : null;
}

export interface ModifierOption {
  id: number;
  name: string;
  priceAdjustment: number; // cents
}
export interface ModifierGroupResult {
  id: number;
  name: string;
  required: boolean;
  minSelect: number;
  maxSelect: number;
  options: ModifierOption[];
}
export interface ItemModifiers {
  itemName: string;
  slug: string;
  basePriceCents: number;
  groups: ModifierGroupResult[];
}

/** Full modifier groups + options for an item. null if not found. */
export async function getModifiersForItem(slug: string): Promise<ItemModifiers | null> {
  const item = await findMenuRow(slug);
  if (!item) return null;

  const groups = await db.select({
    id: modifierGroups.id,
    name: modifierGroups.name,
    required: modifierGroups.required,
    minSelect: modifierGroups.minSelect,
    maxSelect: modifierGroups.maxSelect,
  }).from(modifierGroups).where(eq(modifierGroups.menuItemId, item.id)).orderBy(modifierGroups.id);

  const options = groups.length === 0
    ? []
    : await db.select({
        id: modifiers.id,
        groupId: modifiers.modifierGroupId,
        name: modifiers.name,
        priceAdjustment: modifiers.priceAdjustment,
      }).from(modifiers).where(inArray(modifiers.modifierGroupId, groups.map((g) => g.id))).orderBy(modifiers.id);

  return {
    itemName: item.name,
    slug: item.slug,
    basePriceCents: item.price,
    groups: groups.map((g) => ({
      id: g.id,
      name: g.name,
      required: Boolean(g.required),
      minSelect: g.minSelect,
      maxSelect: g.maxSelect,
      options: options
        .filter((o) => o.groupId === g.id)
        .map(({ id, name, priceAdjustment }) => ({ id, name, priceAdjustment })),
    })),
  };
}

/** Required modifier groups for an item (for elicitation gating). */
export async function getRequiredGroups(slug: string): Promise<ModifierGroupResult[]> {
  const mods = await getModifiersForItem(slug);
  if (!mods) return [];
  return mods.groups.filter((g) => g.required);
}
