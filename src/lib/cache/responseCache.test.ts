// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  isCacheable,
  isCartWriteTool,
  buildCacheKey,
  toCacheableEvents,
  getCachedResponse,
  storeResponse,
  clearResponseCache,
} from "./responseCache";

const sse = (...events: object[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
const encoder = new TextEncoder();
const streamOf = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(encoder.encode(text));
      c.close();
    },
  });

const goodStream = sse(
  { type: "start", messageId: "m1" },
  { type: "text-start", id: "t1" },
  { type: "text-delta", id: "t1", delta: "Here are our burgers" },
  { type: "text-end", id: "t1" },
  { type: "data-token-usage", id: "token-usage", data: { inputTokens: 900, outputTokens: 50 } },
  { type: "finish" },
);

const base = { intent: "category_browse" as const, hasImage: false, isVoiceMode: false, messageCount: 1, hasPendingItems: false };

describe("isCacheable", () => {
  it("allows the first message of a text chat for menu-only intents", () => {
    for (const intent of ["food_search", "category_browse", "popular_browse", "dietary_search", "info"] as const) {
      expect(isCacheable({ ...base, intent })).toBe(true);
    }
  });

  it("rejects intents that depend on the user", () => {
    for (const intent of ["cart_action", "reorder", "direct_order", "image", "chitchat"] as const) {
      expect(isCacheable({ ...base, intent })).toBe(false);
    }
  });

  it("rejects images, voice mode, later messages and pending items", () => {
    expect(isCacheable({ ...base, hasImage: true })).toBe(false);
    expect(isCacheable({ ...base, isVoiceMode: true })).toBe(false);
    expect(isCacheable({ ...base, messageCount: 2 })).toBe(false);
    expect(isCacheable({ ...base, hasPendingItems: true })).toBe(false);
  });
});

describe("buildCacheKey", () => {
  const parts = { message: "Show me burgers", intent: "category_browse" as const, language: "en", weatherKey: "none" };

  it("ignores case and extra whitespace in the message", () => {
    expect(buildCacheKey({ ...parts, message: "  SHOW   me burgers " })).toBe(buildCacheKey(parts));
  });

  it("differs by language, weather, intent and message", () => {
    const key = buildCacheKey(parts);
    expect(buildCacheKey({ ...parts, language: "es" })).not.toBe(key);
    expect(buildCacheKey({ ...parts, weatherKey: "hot" })).not.toBe(key);
    expect(buildCacheKey({ ...parts, intent: "food_search" })).not.toBe(key);
    expect(buildCacheKey({ ...parts, message: "show me pizza" })).not.toBe(key);
  });

  it("cannot be confused by a message that contains the separator", () => {
    expect(buildCacheKey({ ...parts, message: "x|none|show me burgers" })).not.toBe(
      buildCacheKey({ ...parts, language: "x", weatherKey: "none", message: "show me burgers" }),
    );
  });
});

describe("toCacheableEvents", () => {
  it("keeps the answer and drops the token usage event", () => {
    const events = toCacheableEvents(goodStream)!;
    expect(events.join("")).toContain("Here are our burgers");
    expect(events.join("")).not.toContain("data-token-usage");
    expect(events[events.length - 1]).toBe("data: [DONE]\n\n");
    expect(events.every((e) => e.endsWith("\n\n"))).toBe(true);
  });

  it("rejects a stream that contains an error", () => {
    const failed = sse({ type: "start" }, { type: "error", errorText: "Bad Request" });
    expect(toCacheableEvents(failed)).toBeNull();
  });

  it("rejects a stream with no text", () => {
    expect(toCacheableEvents(sse({ type: "start" }, { type: "finish" }))).toBeNull();
    expect(toCacheableEvents("")).toBeNull();
  });

  it("does not mistake model text that mentions an error for an error event", () => {
    const text = sse({ type: "text-delta", id: "t", delta: 'say "type":"error" to me' });
    expect(toCacheableEvents(text)).not.toBeNull();
  });
});

describe("isCartWriteTool", () => {
  it("flags the tools that change the cart only", () => {
    expect(isCartWriteTool("add_to_cart")).toBe(true);
    expect(isCartWriteTool("remove_from_cart")).toBe(true);
    expect(isCartWriteTool("search_menu")).toBe(false);
  });
});

describe("response cache storage and replay", () => {
  beforeEach(() => {
    clearResponseCache();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("returns null for an unknown key", () => {
    expect(getCachedResponse("missing")).toBeNull();
  });

  it("stores a clean response and replays it with the current stream headers", async () => {
    await storeResponse("k", streamOf(goodStream), () => false);
    const res = getCachedResponse("k")!;

    expect(res.headers.get("X-Cache-Status")).toBe("HIT");
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(res.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");

    const body = await res.text();
    expect(body).toContain("Here are our burgers");
    expect(body).not.toContain("data-token-usage");
  });

  it("can replay the same entry more than once", async () => {
    await storeResponse("k", streamOf(goodStream), () => false);
    expect(await getCachedResponse("k")!.text()).toBe(await getCachedResponse("k")!.text());
  });

  it("does not store a response that used a cart tool", async () => {
    await storeResponse("k", streamOf(goodStream), () => true);
    expect(getCachedResponse("k")).toBeNull();
  });

  it("does not store a failed response", async () => {
    await storeResponse("k", streamOf(sse({ type: "error", errorText: "boom" })), () => false);
    expect(getCachedResponse("k")).toBeNull();
  });

  it("does not throw when the source stream fails", async () => {
    const broken = new ReadableStream<Uint8Array>({ start: (c) => c.error(new Error("socket closed")) });
    await expect(storeResponse("k", broken, () => false)).resolves.toBeUndefined();
    expect(getCachedResponse("k")).toBeNull();
  });

  it("expires entries after 5 minutes", async () => {
    await storeResponse("k", streamOf(goodStream), () => false);
    vi.advanceTimersByTime(5 * 60 * 1000 - 1);
    expect(getCachedResponse("k")).not.toBeNull();
    vi.advanceTimersByTime(2);
    expect(getCachedResponse("k")).toBeNull();
  });

  it("keeps at most 50 entries and drops the oldest first", async () => {
    for (let i = 0; i < 51; i++) await storeResponse(`k${i}`, streamOf(goodStream), () => false);
    expect(getCachedResponse("k0")).toBeNull();
    expect(getCachedResponse("k1")).not.toBeNull();
    expect(getCachedResponse("k50")).not.toBeNull();
  });
});
