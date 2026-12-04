import { UI_MESSAGE_STREAM_HEADERS } from "ai";
import type { IntentType } from "@/lib/ai/intent-router";

// Answers to these intents only depend on the menu, not on the cart or the conversation
const CACHEABLE_INTENTS = new Set<IntentType>([
  "food_search",
  "category_browse",
  "popular_browse",
  "dietary_search",
  "info",
]);

// A reply that changed someone's cart must never be replayed to another user
const CART_WRITE_TOOLS = new Set(["add_to_cart", "remove_from_cart"]);

const TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 50;

export function isCartWriteTool(toolName: string): boolean {
  return CART_WRITE_TOOLS.has(toolName);
}

// Only the first message of a text chat is cached. Later messages depend on the
// conversation, voice replies are written differently, and image answers are one-off.
export function isCacheable(req: {
  intent: IntentType;
  hasImage: boolean;
  isVoiceMode?: boolean;
  messageCount: number;
  hasPendingItems: boolean;
}): boolean {
  return (
    CACHEABLE_INTENTS.has(req.intent) &&
    !req.hasImage &&
    !req.isVoiceMode &&
    req.messageCount === 1 &&
    !req.hasPendingItems
  );
}

// Everything that changes the answer is part of the key
export function buildCacheKey(parts: {
  message: string;
  intent: IntentType;
  language: string;
  weatherKey: string;
}): string {
  const message = parts.message.toLowerCase().trim().replace(/\s+/g, " ");
  return [parts.intent, parts.language, parts.weatherKey, message].join("|");
}

// Turns a finished response stream into the events to replay later.
// Returns null when the response should not be reused: it had an error or no text.
export function toCacheableEvents(stream: string): string[] | null {
  const events = stream.split("\n\n").filter((event) => event.trim() !== "");

  if (events.some((event) => event.includes('"type":"error"'))) return null;
  if (!events.some((event) => event.includes('"type":"text-delta"'))) return null;

  // Token usage belongs to the original request. A replay costs nothing, so leave it out.
  return events
    .filter((event) => !event.includes('"type":"data-token-usage"'))
    .map((event) => `${event}\n\n`);
}

const entries = new Map<string, { events: string[]; storedAt: number }>();
const encoder = new TextEncoder();

export function getCachedResponse(key: string): Response | null {
  const entry = entries.get(key);
  if (!entry) return null;

  if (Date.now() - entry.storedAt > TTL_MS) {
    entries.delete(key);
    return null;
  }

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of entry.events) controller.enqueue(encoder.encode(event));
      controller.close();
    },
  });

  return new Response(body, {
    headers: { ...UI_MESSAGE_STREAM_HEADERS, "X-Cache-Status": "HIT" },
  });
}

// Reads a copy of the response while it streams to the user and stores it if it is safe to reuse
export async function storeResponse(
  key: string,
  body: ReadableStream<Uint8Array>,
  // Checked after the stream has finished, so it can look at how the request went
  shouldSkip: () => boolean,
): Promise<void> {
  try {
    const stream = await new Response(body).text();
    if (shouldSkip()) return;

    const events = toCacheableEvents(stream);
    if (!events) return;

    if (entries.size >= MAX_ENTRIES) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    entries.set(key, { events, storedAt: Date.now() });
  } catch {
    // A missed cache write only means the next request calls the model again
  }
}

export function clearResponseCache(): void {
  entries.clear();
}
