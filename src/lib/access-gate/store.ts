import { eq } from "drizzle-orm";
import { db } from "@/db";
import { accessGateCode } from "@/db/schema";

export interface ActiveCode {
  code: string;
  expiresAt: number; // epoch ms
}

export async function setActiveCode(code: string, ttlSeconds: number): Promise<ActiveCode> {
  const expiresAt = Date.now() + ttlSeconds * 1000;

  await db
    .insert(accessGateCode)
    .values({ id: 1, code, expiresAt: new Date(expiresAt) })
    .onConflictDoUpdate({
      target: accessGateCode.id,
      set: { code, expiresAt: new Date(expiresAt) },
    });

  return { code, expiresAt };
}

// The expiry is checked with the app clock, the same clock that sets the cookie expiry.
export async function getActiveCode(): Promise<ActiveCode | null> {
  const [row] = await db.select().from(accessGateCode).where(eq(accessGateCode.id, 1)).limit(1);
  if (!row || row.expiresAt.getTime() <= Date.now()) return null;
  return { code: row.code, expiresAt: row.expiresAt.getTime() };
}
