import { boolean, integer, numeric, pgTable, text } from "drizzle-orm/pg-core";

// Read-only view of the menu tables that live in the Supabase `public` schema.
// The menu is managed in Supabase, so this file is not part of the migrations
// and nothing in the app writes to these tables.

export const categories = pgTable("categories", {
  id: integer("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  description: text("description").notNull(),
  imageUrl: text("image_url").notNull(),
  bgColor: text("bg_color").notNull(),
  displayOrder: integer("display_order").notNull(),
});

export const menuItems = pgTable("menu_items", {
  id: integer("id").primaryKey(),
  categoryId: integer("category_id").notNull(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  description: text("description").notNull(),
  price: integer("price").notNull(), // in cents
  imageUrl: text("image_url").notNull(),
  rating: numeric("rating").notNull(),
  isAvailable: boolean("is_available").notNull(),
  isSpicy: boolean("is_spicy").notNull(),
  isVegetarian: boolean("is_vegetarian").notNull(),
  isVegan: boolean("is_vegan").notNull(),
  isGlutenFree: boolean("is_gluten_free").notNull(),
  allergens: text("allergens").array(),
  calories: integer("calories"),
  prepTimeMinutes: integer("prep_time_minutes"),
});

export const modifierGroups = pgTable("modifier_groups", {
  id: integer("id").primaryKey(),
  menuItemId: integer("menu_item_id").notNull(),
  name: text("name").notNull(),
  required: boolean("required").notNull(),
  minSelect: integer("min_select").notNull(),
  maxSelect: integer("max_select").notNull(),
});

export const modifiers = pgTable("modifiers", {
  id: integer("id").primaryKey(),
  modifierGroupId: integer("modifier_group_id").notNull(),
  name: text("name").notNull(),
  priceAdjustment: integer("price_adjustment").notNull(), // in cents
});
