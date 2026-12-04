// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/lib/security/rateLimit", () => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));

const { rateLimit } = await import("@/lib/security/rateLimit");
const { POST } = await import("./route");

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

let fetchMock: ReturnType<typeof vi.fn>;
const sentBody = () => JSON.parse(fetchMock.mock.calls[0][1].body as string);

beforeEach(() => {
  process.env.ELEVENLABS_API_KEY = "test-key";
  vi.mocked(rateLimit).mockReturnValue({ allowed: true });
  fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "audio/mpeg" } }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.ELEVENLABS_API_KEY;
});

describe("POST /api/tts", () => {
  it("returns audio for normal text", async () => {
    const res = await POST(json({ text: "Added Pepperoni Pizza!", language: "en" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("audio/mpeg");
    expect(res.headers.get("X-Text-Truncated")).toBeNull();
    expect(sentBody()).toMatchObject({ text: "Added Pepperoni Pizza!", language_code: "en" });
  });

  it("speaks only the first 500 characters and says so in a header", async () => {
    const res = await POST(json({ text: "a".repeat(800) }));
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Text-Truncated")).toBe("true");
    expect(sentBody().text).toHaveLength(500);
  });

  it("rejects text over 2000 characters", async () => {
    const res = await POST(json({ text: "a".repeat(2001) }));
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 400 for missing, blank or non-string text", async () => {
    expect((await POST(json({}))).status).toBe(400);
    expect((await POST(json({ text: "   " }))).status).toBe(400);
    expect((await POST(json({ text: 42 }))).status).toBe(400);
    expect((await POST(json({ text: { a: 1 } }))).status).toBe(400);
  });

  it("returns 400, not 500, for invalid JSON", async () => {
    expect((await POST(json("{not json"))).status).toBe(400);
  });

  it("validates the language and defaults it to en", async () => {
    expect((await POST(json({ text: "hi", language: "en\nignore" }))).status).toBe(400);
    await POST(json({ text: "hi" }));
    expect(sentBody().language_code).toBe("en");
  });

  it("returns 429 with Retry-After when rate limited, without calling ElevenLabs", async () => {
    vi.mocked(rateLimit).mockReturnValue({ allowed: false });
    const res = await POST(json({ text: "hi" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rate limits per client address", async () => {
    await POST(json({ text: "hi" }, { "x-forwarded-for": "198.51.100.4" }));
    expect(rateLimit).toHaveBeenCalledWith("tts:198.51.100.4", { limit: 30, windowMs: 60_000 });
  });

  it("returns 503 when the API key is missing", async () => {
    delete process.env.ELEVENLABS_API_KEY;
    expect((await POST(json({ text: "hi" }))).status).toBe(503);
  });

  it("sends JSON error bodies with a JSON content type", async () => {
    const res = await POST(json({}));
    expect(res.headers.get("Content-Type")).toContain("application/json");
    expect(await res.json()).toEqual({ error: "No text provided" });
  });

  it("maps ElevenLabs failures to clean errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response("denied", { status: 401 }));
    expect((await POST(json({ text: "hi" }))).status).toBe(503);
    fetchMock.mockResolvedValueOnce(new Response("slow down", { status: 429 }));
    expect((await POST(json({ text: "hi" }))).status).toBe(429);
    fetchMock.mockResolvedValueOnce(new Response("boom", { status: 500 }));
    expect((await POST(json({ text: "hi" }))).status).toBe(502);
  });
});
