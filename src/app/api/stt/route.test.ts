// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/lib/security/rateLimit", () => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));

const { rateLimit } = await import("@/lib/security/rateLimit");
const { POST } = await import("./route");

const audio = (type = "audio/webm", bytes = 2000) => new File([new Uint8Array(bytes)], "recording.webm", { type });

function request(fields: Record<string, string | Blob>, headers: Record<string, string> = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return new Request("http://localhost/api/stt", { method: "POST", body: form, headers });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.ELEVENLABS_API_KEY = "test-key";
  vi.mocked(rateLimit).mockReturnValue({ allowed: true });
  fetchMock = vi.fn(async () => Response.json({ text: "two margherita pizzas" }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.ELEVENLABS_API_KEY;
});

describe("POST /api/stt", () => {
  it("transcribes a normal recording and forwards only the base language", async () => {
    const res = await POST(request({ file: audio(), language: "en-US" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "two margherita pizzas" });

    const sent = fetchMock.mock.calls[0][1].body as FormData;
    expect(sent.get("language_code")).toBe("en");
    expect(sent.get("model_id")).toBe("scribe_v1");
  });

  it("defaults the language to en", async () => {
    await POST(request({ file: audio() }));
    expect((fetchMock.mock.calls[0][1].body as FormData).get("language_code")).toBe("en");
  });

  it("returns 503 when the API key is missing", async () => {
    delete process.env.ELEVENLABS_API_KEY;
    expect((await POST(request({ file: audio() }))).status).toBe(503);
  });

  it("returns 429 with Retry-After when the caller is rate limited, without calling ElevenLabs", async () => {
    vi.mocked(rateLimit).mockReturnValue({ allowed: false });
    const res = await POST(request({ file: audio() }));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rate limits per client address", async () => {
    await POST(request({ file: audio() }, { "x-forwarded-for": "203.0.113.9" }));
    expect(rateLimit).toHaveBeenCalledWith("stt:203.0.113.9", { limit: 20, windowMs: 60_000 });
  });

  it("rejects a missing, empty or non-file upload", async () => {
    expect((await POST(request({ language: "en" }))).status).toBe(400);
    expect((await POST(request({ file: audio("audio/webm", 0) }))).status).toBe(400);
    expect((await POST(request({ file: "not a file" }))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects files over 5 MB", async () => {
    const res = await POST(request({ file: audio("audio/webm", 5 * 1024 * 1024 + 1) }));
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an oversized request from the content-length header before reading it", async () => {
    const res = await POST(request({ file: audio() }, { "content-length": String(50 * 1024 * 1024) }));
    expect(res.status).toBe(413);
  });

  it("rejects files that are not audio", async () => {
    expect((await POST(request({ file: audio("text/html") }))).status).toBe(400);
    expect((await POST(request({ file: audio("application/pdf") }))).status).toBe(400);
  });

  it("accepts the audio types browsers record", async () => {
    for (const type of ["audio/webm", "audio/mp4", "audio/ogg", "video/webm"]) {
      expect((await POST(request({ file: audio(type) }))).status).toBe(200);
    }
  });

  it("rejects a malformed language", async () => {
    expect((await POST(request({ file: audio(), language: "en\nignore" }))).status).toBe(400);
    expect((await POST(request({ file: audio(), language: "x".repeat(50) }))).status).toBe(400);
  });

  it("returns 400, not 500, for a body that is not a form", async () => {
    const res = await POST(new Request("http://localhost/api/stt", { method: "POST", body: "plain text" }));
    expect(res.status).toBe(400);
  });

  it("maps ElevenLabs failures to clean errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response("denied", { status: 401 }));
    expect((await POST(request({ file: audio() }))).status).toBe(503);
    fetchMock.mockResolvedValueOnce(new Response("slow down", { status: 429 }));
    expect((await POST(request({ file: audio() }))).status).toBe(429);
    fetchMock.mockResolvedValueOnce(new Response("boom", { status: 500 }));
    expect((await POST(request({ file: audio() }))).status).toBe(502);
  });
});
