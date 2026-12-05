// ── Cart domain core ─────────────────────────────────────────────────────────
// Framework-agnostic cart logic. Identity is INJECTED as `userId` — no cookies(),
// no "use server", no revalidatePath()/redirect() (those are Next concerns handled
// by the thin server-action wrappers in src/actions/cart-actions.ts).
//
// Two callers share this module:
//   • the Next.js app — wrappers resolve userId from the session cookie
//   • the MCP server  — resolves userId from its login tool / env session
//
// Behaviour is identical to the original server actions; only identity resolution
// and Next cache invalidation are lifted out to the edges.

import { db } from "@/db";
import { cartItems, cartItemModifiers } from "@/db/schema";
import { menuItems, modifiers, modifierGroups, categories } from "@/db/menu-schema";
import { eq, and, inArray, sql } from "drizzle-orm";
import { withTransaction, lockUserCart } from "@/lib/db/transaction";

// Cart rows keep plain menu ids (no foreign keys to the Supabase menu), so check that
// the menu item and its modifiers still exist before saving them.
async function modifiersExist(modifierIds: number[]): Promise<boolean> {
  const unique = [...new Set(modifierIds)];
  if (unique.length === 0) return true;
  const found = await db.select({ id: modifiers.id }).from(modifiers).where(inArray(modifiers.id, unique));
  return found.length === unique.length;
}

async function menuRefsExist(menuItemId: number, modifierIds: number[]): Promise<boolean> {
  const [item] = await db.select({ id: menuItems.id }).from(menuItems).where(eq(menuItems.id, menuItemId)).limit(1);
  if (!item) return false;
  return modifiersExist(modifierIds);
}

// ── Get Cart ───────────────────────────────────────────────────────────────
// Reads the cart with the given connection, so a transaction can read it too. Throws on errors.
export async function readCart(client: Pick<typeof db, "select">, userId: number) {
  const items = await client
    .select({
      id: cartItems.id,
      quantity: cartItems.quantity,
      specialInstructions: cartItems.specialInstructions,
      menuItemId: cartItems.menuItemId,
      itemName: menuItems.name,
      itemSlug: menuItems.slug,
      itemPrice: menuItems.price,
      itemImage: menuItems.imageUrl,
      categoryId: menuItems.categoryId,
      categorySlug: categories.slug,
    })
    .from(cartItems)
    .innerJoin(menuItems, eq(cartItems.menuItemId, menuItems.id))
    .innerJoin(categories, eq(menuItems.categoryId, categories.id))
    .where(eq(cartItems.userId, userId))
    .orderBy(cartItems.id);

  if (items.length === 0) return [];

  const modifierRows = await client
    .select({
      cartItemId: cartItemModifiers.cartItemId,
      id: modifiers.id,
      name: modifiers.name,
      priceAdjustment: modifiers.priceAdjustment,
      groupName: modifierGroups.name,
    })
    .from(cartItemModifiers)
    .innerJoin(modifiers, eq(cartItemModifiers.modifierId, modifiers.id))
    .innerJoin(modifierGroups, eq(modifiers.modifierGroupId, modifierGroups.id))
    .where(inArray(cartItemModifiers.cartItemId, items.map((item) => item.id)))
    .orderBy(cartItemModifiers.id);

  return items.map((item) => {
    const itemModifiers = modifierRows
      .filter((m) => m.cartItemId === item.id)
      .map((m) => ({ id: m.id, name: m.name, priceAdjustment: m.priceAdjustment, groupName: m.groupName }));

    const modifierTotal = itemModifiers.reduce((sum, m) => sum + m.priceAdjustment, 0);

    return {
      ...item,
      modifiers: itemModifiers,
      unitPrice: item.itemPrice + modifierTotal,
      lineTotal: (item.itemPrice + modifierTotal) * item.quantity,
    };
  });
}

export async function getCart(userId: number) {
  try {
    return await readCart(db, userId);
  } catch {
    return [];
  }
}

// ── Get Cart Count ───────────────────────────────────────────────────────────
export async function getCartCount(userId: number) {
  try {
    const [result] = await db
      .select({ total: sql<number>`coalesce(sum(${cartItems.quantity}), 0)::int` })
      .from(cartItems)
      .where(eq(cartItems.userId, userId));
    return result?.total ?? 0;
  } catch {
    return 0;
  }
}

// ── Add to Cart ──────────────────────────────────────────────────────────────
// If an item with the exact same modifiers already exists, increase quantity.
// If modifiers differ, add as a new cart item.
// A cart line is capped so repeated adds or a bad tool call can't create huge orders.
export const MAX_LINE_QUANTITY = 99;
const clampQuantity = (q: number) => Math.min(Math.max(Math.floor(q) || 1, 1), MAX_LINE_QUANTITY);

export async function addToCart(
  userId: number,
  menuItemId: number,
  quantity: number = 1,
  modifierIds: number[] = [],
) {
  try {
    quantity = clampQuantity(quantity);
    if (!(await menuRefsExist(menuItemId, modifierIds))) return { error: "Failed to add item to cart" };
    const sortedMods = [...modifierIds].sort((a, b) => a - b);

    // Atomic: read the cart, then insert or bump the line, in one transaction. The user lock
    // makes a second request for the same user wait, so it sees this one's result.
    await withTransaction(async (tx) => {
      await lockUserCart(tx, userId);

      // Check existing cart items for this menu item
      const existing = await tx
        .select()
        .from(cartItems)
        .where(and(eq(cartItems.userId, userId), eq(cartItems.menuItemId, menuItemId)));

      const existingMods = existing.length === 0
        ? []
        : await tx
            .select({ cartItemId: cartItemModifiers.cartItemId, modifierId: cartItemModifiers.modifierId })
            .from(cartItemModifiers)
            .where(inArray(cartItemModifiers.cartItemId, existing.map((item) => item.id)));

      // Find one with exact same modifiers
      const match = existing.find((item) => {
        const itemMods = existingMods
          .filter((m) => m.cartItemId === item.id)
          .map((m) => m.modifierId)
          .sort((a, b) => a - b);

        if (itemMods.length !== sortedMods.length) return false;
        return itemMods.every((id, i) => id === sortedMods[i]);
      });

      if (match) {
        // Same item + same modifiers → just bump quantity
        await tx.update(cartItems)
          .set({ quantity: Math.min(match.quantity + quantity, MAX_LINE_QUANTITY) })
          .where(eq(cartItems.id, match.id));
      } else {
        // Different modifiers → new cart item
        const [cartItem] = await tx.insert(cartItems).values({
          userId,
          menuItemId,
          quantity,
        }).returning({ id: cartItems.id });

        if (modifierIds.length > 0) {
          await tx.insert(cartItemModifiers).values(
            modifierIds.map((modifierId) => ({ cartItemId: cartItem.id, modifierId })),
          );
        }
      }
    });

    return { success: true };
  } catch {
    return { error: "Failed to add item to cart" };
  }
}

// ── Add to Cart by Slug ───────────────────────────────────────────────────────
export async function addToCartBySlug(
  userId: number,
  slug: string,
  quantity: number = 1,
  modifierIds: number[] = [],
) {
  const [item] = await db
    .select({ id: menuItems.id })
    .from(menuItems)
    .where(eq(menuItems.slug, slug))
    .limit(1);
  if (!item) return { error: "item_not_found" };
  return addToCart(userId, item.id, quantity, modifierIds);
}

// ── Quick Add (no modifiers) ─────────────────────────────────────────────────
export async function quickAddToCart(userId: number, menuItemId: number) {
  try {
    if (!(await menuRefsExist(menuItemId, []))) return { error: "Failed to add item to cart" };

    await withTransaction(async (tx) => {
      await lockUserCart(tx, userId);

      const existing = await tx
        .select()
        .from(cartItems)
        .where(and(eq(cartItems.userId, userId), eq(cartItems.menuItemId, menuItemId)));

      const linesWithModifiers = existing.length === 0
        ? []
        : await tx
            .select({ cartItemId: cartItemModifiers.cartItemId })
            .from(cartItemModifiers)
            .where(inArray(cartItemModifiers.cartItemId, existing.map((item) => item.id)));
      const withMods = new Set(linesWithModifiers.map((m) => m.cartItemId));

      const noModItem = existing.find((item) => !withMods.has(item.id));

      if (noModItem) {
        await tx.update(cartItems).set({ quantity: noModItem.quantity + 1 }).where(eq(cartItems.id, noModItem.id));
      } else {
        await tx.insert(cartItems).values({ userId, menuItemId, quantity: 1 });
      }
    });

    return { success: true };
  } catch {
    return { error: "Failed to add item to cart" };
  }
}

// ── Update Quantity ──────────────────────────────────────────────────────────
// Deleting a cart line also deletes its modifiers (ON DELETE CASCADE).
export async function updateCartQuantity(userId: number, cartItemId: number, quantity: number) {
  try {
    if (quantity <= 0) {
      await db.delete(cartItems).where(and(eq(cartItems.id, cartItemId), eq(cartItems.userId, userId)));
    } else {
      await db.update(cartItems).set({ quantity: Math.min(Math.floor(quantity), MAX_LINE_QUANTITY) }).where(and(eq(cartItems.id, cartItemId), eq(cartItems.userId, userId)));
    }
  } catch {
    // prevent hang
  }
}

// ── Update Special Instructions ──────────────────────────────────────────────
export async function updateSpecialInstructions(userId: number, cartItemId: number, instructions: string) {
  try {
    await db.update(cartItems)
      .set({ specialInstructions: instructions || null })
      .where(and(eq(cartItems.id, cartItemId), eq(cartItems.userId, userId)));
  } catch {
    // prevent hang
  }
}

// ── Remove from Cart by Slug ──────────────────────────────────────────────────
export async function removeFromCartBySlug(userId: number, slug: string) {
  try {
    const [item] = await db
      .select({ id: menuItems.id })
      .from(menuItems)
      .where(eq(menuItems.slug, slug))
      .limit(1);
    if (!item) return { error: "item_not_found" };

    const removed = await db
      .delete(cartItems)
      .where(and(eq(cartItems.userId, userId), eq(cartItems.menuItemId, item.id)))
      .returning({ id: cartItems.id });

    if (removed.length === 0) return { error: "item_not_in_cart" };

    return { success: true };
  } catch {
    return { error: "Failed to remove item from cart" };
  }
}

// ── Remove from Cart ─────────────────────────────────────────────────────────
export async function removeFromCart(userId: number, cartItemId: number) {
  try {
    await db.delete(cartItems).where(and(eq(cartItems.id, cartItemId), eq(cartItems.userId, userId)));
  } catch {
    // prevent hang
  }
}

// ── Update an item's modifiers in place ──────────────────────────────────────
// Replaces the full modifier set on a single cart line, keeping the item in the
// cart. Targets the line by its id (modifier sets make slugs ambiguous).
// Phase 1 note: does NOT merge with a different line that happens to end up
// with the same modifiers — it just sets this line's modifiers.
export async function updateCartItemModifiers(
  userId: number,
  cartItemId: number,
  modifierIds: number[],
) {
  try {
    // Ownership check — the line must belong to this user.
    const [owned] = await db
      .select({ id: cartItems.id })
      .from(cartItems)
      .where(and(eq(cartItems.id, cartItemId), eq(cartItems.userId, userId)))
      .limit(1);
    if (!owned) return { error: "item_not_in_cart" };

    if (!(await modifiersExist(modifierIds))) return { error: "Failed to update item modifiers" };

    // Atomic: clear existing modifiers for this line, then set the new ones.
    await withTransaction(async (tx) => {
      await tx.delete(cartItemModifiers).where(eq(cartItemModifiers.cartItemId, cartItemId));
      if (modifierIds.length > 0) {
        await tx.insert(cartItemModifiers).values(
          modifierIds.map((modifierId) => ({ cartItemId, modifierId })),
        );
      }
    });

    return { success: true };
  } catch {
    return { error: "Failed to update item modifiers" };
  }
}
