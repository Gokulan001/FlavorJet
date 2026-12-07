// ── Orders domain core ───────────────────────────────────────────────────────
// Framework-agnostic order logic. Identity injected as `userId`; no cookies(),
// no redirect()/revalidatePath() (the web wrappers in cart-actions.ts add those).
// Shared by the Next.js app and the MCP server.

import { db } from "@/db";
import {
  cartItems, cartItemModifiers, orders, orderItems, orderItemModifiers, users,
} from "@/db/schema";
import { menuItems, modifiers } from "@/db/menu-schema";
import { eq, and, desc, inArray } from "drizzle-orm";
import { withTransaction, lockUserCart } from "@/lib/db/transaction";
import { getCart, readCart } from "./cart";

function estimateMinutes() {
  return 25 + Math.floor(Math.random() * 20);
}

// The tip comes from the client, so keep it to a whole number of cents between 0 and $100
// (the same cap the MCP server uses). Anything else, like a negative or NaN, counts as no tip.
export const MAX_TIP_CENTS = 10_000;
function sanitizeTip(tip: number | undefined): number {
  if (typeof tip !== "number" || !Number.isFinite(tip)) return 0;
  return Math.min(Math.max(Math.round(tip), 0), MAX_TIP_CENTS);
}

// Dates are returned as ISO strings (with timezone) so every caller parses them the same way
function withIsoDate<T extends { createdAt: Date }>(row: T) {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

// ── Place Order (explicit address) ────────────────────────────────────────────
export async function placeOrder(
  userId: number,
  deliveryAddress?: string,
  deliveryPhone?: string,
  tip?: number,
) {
  try {
    const tipAmount = sanitizeTip(tip);
    const estimatedMinutes = estimateMinutes();

    const placed = await withTransaction(async (tx) => {
      // The cart is read inside the user lock, so a second submit waits and then finds the
      // cart already emptied by the first one, instead of creating a duplicate order.
      await lockUserCart(tx, userId);
      const cart = await readCart(tx, userId);
      if (cart.length === 0) return null;

      const subtotal = cart.reduce((sum, item) => sum + item.lineTotal, 0);
      const total = subtotal + tipAmount;

      const [order] = await tx.insert(orders).values({
        userId,
        status: "confirmed",
        total,
        deliveryAddress: deliveryAddress || null,
        deliveryPhone: deliveryPhone || null,
        tip: tipAmount,
        estimatedMinutes,
      }).returning({ id: orders.id });

      for (const item of cart) {
        const [orderItem] = await tx.insert(orderItems).values({
          orderId: order.id,
          menuItemId: item.menuItemId,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          itemName: item.itemName,
          specialInstructions: item.specialInstructions || null,
        }).returning({ id: orderItems.id });

        if (item.modifiers.length > 0) {
          await tx.insert(orderItemModifiers).values(
            item.modifiers.map((mod) => ({
              orderItemId: orderItem.id,
              modifierId: mod.id,
              modifierName: mod.name,
              priceAdjustment: mod.priceAdjustment,
            })),
          );
        }
      }

      // Clear the cart inside the transaction (rolls back with the order if anything fails).
      // The modifiers of each cart line are removed with it (ON DELETE CASCADE).
      await tx.delete(cartItems).where(eq(cartItems.userId, userId));

      return { orderId: order.id, total };
    });

    if (!placed) return { error: "Cart is empty" };
    return { orderId: placed.orderId, estimatedMinutes, total: placed.total };
  } catch {
    return { error: "Failed to place order" };
  }
}

// ── Place Order from saved address ────────────────────────────────────────────
// Check order matches the original action: cart-empty takes precedence over
// missing-address.
export async function placeOrderFromAI(userId: number, tip?: number) {
  const cart = await getCart(userId);
  if (cart.length === 0) return { error: "Cart is empty" };

  const [userData] = await db.select({
    street: users.street,
    apartment: users.apartment,
    city: users.city,
    zipCode: users.zipCode,
    phone: users.phone,
  }).from(users).where(eq(users.id, userId)).limit(1);

  if (!userData?.street) return { error: "No saved delivery address" };

  const deliveryAddress = `${userData.street}${userData.apartment ? `, ${userData.apartment}` : ""}, ${userData.city} ${userData.zipCode}`;
  const deliveryPhone = userData.phone || undefined;

  return placeOrder(userId, deliveryAddress, deliveryPhone, tip);
}

// ── Get Orders ─────────────────────────────────────────────────────────────────
export async function getOrders(userId: number) {
  try {
    const rows = await db
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.createdAt), desc(orders.id));
    return rows.map(withIsoDate);
  } catch {
    return [];
  }
}

// ── Get Order by ID ──────────────────────────────────────────────────────────
export async function getOrderById(userId: number, orderId: number) {
  try {
    const [order] = await db.select().from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId))).limit(1);
    if (!order) return null;

    const items = await db.select().from(orderItems)
      .where(eq(orderItems.orderId, orderId)).orderBy(orderItems.id);

    const mods = items.length === 0
      ? []
      : await db.select().from(orderItemModifiers)
          .where(inArray(orderItemModifiers.orderItemId, items.map((item) => item.id)))
          .orderBy(orderItemModifiers.id);

    const itemsWithModifiers = items.map((item) => ({
      ...item,
      modifiers: mods.filter((m) => m.orderItemId === item.id),
    }));

    return { ...withIsoDate(order), items: itemsWithModifiers };
  } catch {
    return null;
  }
}

// ── Reorder ──────────────────────────────────────────────────────────────────
// Items that are no longer on the menu are skipped, and so are options that no longer exist.
export async function reorderFromOrder(userId: number, orderId: number) {
  try {
    const [order] = await db.select().from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId))).limit(1);
    if (!order) return { error: "Order not found" };

    const items = await db.select().from(orderItems)
      .where(eq(orderItems.orderId, orderId)).orderBy(orderItems.id);
    if (items.length === 0) return { success: true };

    const itemMods = await db.select().from(orderItemModifiers)
      .where(inArray(orderItemModifiers.orderItemId, items.map((item) => item.id)));

    const menuRows = await db
      .select({ id: menuItems.id, isAvailable: menuItems.isAvailable })
      .from(menuItems)
      .where(inArray(menuItems.id, items.map((item) => item.menuItemId)));
    const availableIds = new Set(menuRows.filter((row) => row.isAvailable).map((row) => row.id));

    const modifierRows = itemMods.length === 0
      ? []
      : await db.select({ id: modifiers.id }).from(modifiers)
          .where(inArray(modifiers.id, itemMods.map((m) => m.modifierId)));
    const existingModifierIds = new Set(modifierRows.map((row) => row.id));

    await withTransaction(async (tx) => {
      await lockUserCart(tx, userId);
      for (const item of items) {
        if (!availableIds.has(item.menuItemId)) continue;

        const [cartItem] = await tx.insert(cartItems).values({
          userId,
          menuItemId: item.menuItemId,
          quantity: item.quantity,
          specialInstructions: item.specialInstructions || null,
        }).returning({ id: cartItems.id });

        const mods = itemMods.filter((m) => m.orderItemId === item.id && existingModifierIds.has(m.modifierId));
        if (mods.length > 0) {
          await tx.insert(cartItemModifiers).values(
            mods.map((m) => ({ cartItemId: cartItem.id, modifierId: m.modifierId })),
          );
        }
      }
    });

    return { success: true };
  } catch {
    return { error: "Failed to reorder" };
  }
}
