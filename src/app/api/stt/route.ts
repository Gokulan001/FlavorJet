// Server-side proxy for ElevenLabs Speech-to-Text
// Keeps API key on server, never exposed to client

import { rateLimit } from "@/lib/security/rateLimit";
import { getClientIp } from "@/lib/security/clientIp";

const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const LANGUAGE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

export async function POST(req: Request) {
  try {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) {
      return Response.json({ error: "STT not configured" }, { status: 503 });
    }

    const { allowed } = rateLimit(`stt:${getClientIp(req.headers)}`, { limit: 20, windowMs: 60_000 });
    if (!allowed) {
      return Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "60" } });
    }

    // Allow a little extra for the multipart envelope around the audio
    if (Number(req.headers.get("content-length") ?? 0) > MAX_AUDIO_BYTES + 100_000) {
      return Response.json({ error: "Audio file too large" }, { status: 413 });
    }

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return Response.json({ error: "Invalid form data" }, { status: 400 });
    }

    const file = formData.get("file");
    if (!(file instanceof Blob) || file.size === 0) {
      return Response.json({ error: "No audio file" }, { status: 400 });
    }
    if (file.size > MAX_AUDIO_BYTES) {
      return Response.json({ error: "Audio file too large" }, { status: 413 });
    }
    if (!file.type.startsWith("audio/") && file.type !== "video/webm") {
      return Response.json({ error: "Unsupported file type" }, { status: 400 });
    }

    const rawLanguage = formData.get("language");
    const language = typeof rawLanguage === "string" && rawLanguage ? rawLanguage : "en";
    if (!LANGUAGE_RE.test(language)) {
      return Response.json({ error: "Invalid language" }, { status: 400 });
    }

    // Forward to ElevenLabs
    const elevenFormData = new FormData();
    elevenFormData.append("file", file, "recording.webm");
    elevenFormData.append("model_id", "scribe_v1");
    elevenFormData.append("language_code", language.split("-")[0]);

    const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": apiKey },
      body: elevenFormData,
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error("[STT] ElevenLabs error:", res.status, errText);
      if (res.status === 401) return Response.json({ error: "STT service misconfigured" }, { status: 503 });
      if (res.status === 429) return Response.json({ error: "STT rate limited" }, { status: 429, headers: { "Retry-After": "60" } });
      return Response.json({ error: "STT failed" }, { status: 502 });
    }

    const result = await res.json();
    return Response.json({ text: result?.text ?? "" });
  } catch (error) {
    console.error("[STT] Error:", error);
    return Response.json({ error: "STT error" }, { status: 500 });
  }
}
