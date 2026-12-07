import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { categories } from "@/db/menu-schema";
import { pingIndex } from "@/lib/rag/pinecone";

// Called once a day by the Vercel cron in vercel.json. The free Supabase and Pinecone
// plans stop projects that see no traffic for a while, so this makes one small real
// read on each. Vercel sends the CRON_SECRET project variable as a Bearer token.
function isAuthorized(req: NextRequest, secret: string): boolean {
  const provided = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

async function check(run: () => Promise<unknown>): Promise<"ok" | "failed"> {
  try {
    await run();
    return "ok";
  } catch (error) {
    console.error("[keep-alive]", error instanceof Error ? error.message : error);
    return "failed";
  }
}

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Server misconfigured: CRON_SECRET not set." }, { status: 500 });
  }
  if (!isAuthorized(req, secret)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const [supabase, pinecone] = await Promise.all([
    check(() => db.select({ id: categories.id }).from(categories).limit(1)),
    check(pingIndex),
  ]);

  const healthy = supabase === "ok" && pinecone === "ok";
  return NextResponse.json({ supabase, pinecone }, { status: healthy ? 200 : 502 });
}
