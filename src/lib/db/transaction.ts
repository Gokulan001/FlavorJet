import { sql } from "drizzle-orm";
import { db } from "@/db";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Runs the callback in one database transaction.
 * If it throws, every change made through `tx` is rolled back.
 * Returns the callback's return value.
 */
export function withTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}

const USER_CART_LOCK = 1;

/**
 * Makes the rest of the transaction wait for any other cart or order change by the same user.
 * Without it, two quick requests (a double click) both read the same cart and overwrite each other.
 * The lock is released automatically when the transaction ends. Other users are not affected.
 */
export async function lockUserCart(tx: Tx, userId: number): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${USER_CART_LOCK}::int, ${userId}::int)`);
}
