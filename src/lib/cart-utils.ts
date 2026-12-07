import { db } from "@/db";
import { cartItems } from "@/db/schema";
import { eq, sql } from "drizzle-orm";

/**
 * Get cart count by userId directly (no auth check).
 * Used in root layout where auth is already verified.
 */
export async function getCartCountForUser(userId: number): Promise<number> {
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
