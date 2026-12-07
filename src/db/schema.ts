import { sql } from "drizzle-orm";
import { check, index, integer, pgSchema, text, timestamp } from "drizzle-orm/pg-core";

// App data lives in its own schema, so it is never exposed through the Supabase
// Data API. The menu tables stay in `public` and are read-only (see menu-schema.ts).
// Menu ids are plain integers without foreign keys, so re-seeding the menu in
// Supabase is never blocked by carts or orders. Orders keep name and price snapshots.
export const flavorjet = pgSchema("flavorjet");

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const users = flavorjet
  .table("users", {
    id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
    username: text("username").notNull().unique(),
    email: text("email").notNull().unique(),
    password: text("password").notNull(),
    profilePicture: text("profile_picture"),
    phone: text("phone"),
    street: text("street"),
    apartment: text("apartment"),
    city: text("city"),
    zipCode: text("zip_code"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  })
  .enableRLS();

export const sessions = flavorjet
  .table(
    "sessions",
    {
      id: text("id").primaryKey(),
      userId: integer("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      expiresAt: timestamptz("expires_at").notNull(),
    },
    (t) => [index("sessions_user_id_idx").on(t.userId)],
  )
  .enableRLS();

export const cartItems = flavorjet
  .table(
    "cart_items",
    {
      id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
      userId: integer("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      menuItemId: integer("menu_item_id").notNull(),
      quantity: integer("quantity").notNull().default(1),
      specialInstructions: text("special_instructions"),
    },
    (t) => [index("cart_items_user_id_idx").on(t.userId)],
  )
  .enableRLS();

export const cartItemModifiers = flavorjet
  .table(
    "cart_item_modifiers",
    {
      id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
      cartItemId: integer("cart_item_id")
        .notNull()
        .references(() => cartItems.id, { onDelete: "cascade" }),
      modifierId: integer("modifier_id").notNull(),
    },
    (t) => [index("cart_item_modifiers_cart_item_id_idx").on(t.cartItemId)],
  )
  .enableRLS();

export const orders = flavorjet
  .table(
    "orders",
    {
      id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
      userId: integer("user_id")
        .notNull()
        .references(() => users.id),
      status: text("status").notNull().default("confirmed"),
      total: integer("total").notNull(),
      deliveryAddress: text("delivery_address"),
      deliveryPhone: text("delivery_phone"),
      tip: integer("tip").notNull().default(0),
      estimatedMinutes: integer("estimated_minutes").notNull().default(30),
      createdAt: timestamptz("created_at").notNull().defaultNow(),
    },
    (t) => [index("orders_user_id_idx").on(t.userId)],
  )
  .enableRLS();

export const orderItems = flavorjet
  .table(
    "order_items",
    {
      id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
      orderId: integer("order_id")
        .notNull()
        .references(() => orders.id, { onDelete: "cascade" }),
      menuItemId: integer("menu_item_id").notNull(),
      quantity: integer("quantity").notNull(),
      unitPrice: integer("unit_price").notNull(),
      itemName: text("item_name").notNull(),
      specialInstructions: text("special_instructions"),
    },
    (t) => [index("order_items_order_id_idx").on(t.orderId)],
  )
  .enableRLS();

export const orderItemModifiers = flavorjet
  .table(
    "order_item_modifiers",
    {
      id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
      orderItemId: integer("order_item_id")
        .notNull()
        .references(() => orderItems.id, { onDelete: "cascade" }),
      modifierId: integer("modifier_id").notNull(),
      modifierName: text("modifier_name").notNull(), // snapshot
      priceAdjustment: integer("price_adjustment").notNull(), // snapshot in cents
    },
    (t) => [index("order_item_modifiers_order_item_id_idx").on(t.orderItemId)],
  )
  .enableRLS();

// The interview access code. One row only (id is always 1), replaced on every rotation.
export const accessGateCode = flavorjet
  .table(
    "access_gate_code",
    {
      id: integer("id").primaryKey().default(1),
      code: text("code").notNull(),
      expiresAt: timestamptz("expires_at").notNull(),
    },
    (t) => [check("access_gate_code_single_row", sql`${t.id} = 1`)],
  )
  .enableRLS();
