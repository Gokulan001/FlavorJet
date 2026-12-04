// Server-side proxy for ElevenLabs Text-to-Speech
// Keeps API key on server, never exposed to client

import { rateLimit } from "@/lib/security/rateLimit";
import { getClientIp } from "@/lib/security/clientIp";

const MAX_REQUEST_CHARS = 2000;
const SPOKEN_CHARS = 500;
const LANGUAGE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

export async function POST(req: Request) {
  try {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) {
      return Response.json({ error: "TTS not configured" }, { status: 503 });
    }

    const { allowed } = rateLimit(`tts:${getClientIp(req.headers)}`, { limit: 30, windowMs: 60_000 });
    if (!allowed) {
      return Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "60" } });
    }

    let body: { text?: unknown; language?: unknown };
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) {
      return Response.json({ error: "No text provided" }, { status: 400 });
    }
    if (text.length > MAX_REQUEST_CHARS) {
      return Response.json({ error: "Text too long" }, { status: 413 });
    }

    const language = typeof body.language === "string" && body.language ? body.language : "en";
    if (!LANGUAGE_RE.test(language)) {
      return Response.json({ error: "Invalid language" }, { status: 400 });
    }

    const voiceId = process.env.ELEVENLABS_VOICE_ID || "EXAVITQu4vr4xnSDxMaL"; // Sarah

    const wasTruncated = text.length > SPOKEN_CHARS;

    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
      method: "POST",
      headers: {
        Accept: "audio/mpeg",
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: text.slice(0, SPOKEN_CHARS),
        model_id: "eleven_turbo_v2_5",
        language_code: language,
        voice_settings: { stability: 0.5, similarity_boost: 0.75 },
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error("[TTS] ElevenLabs error:", res.status, errText);
      if (res.status === 401) return Response.json({ error: "TTS service misconfigured" }, { status: 503 });
      if (res.status === 429) return Response.json({ error: "TTS rate limited" }, { status: 429, headers: { "Retry-After": "60" } });
      return Response.json({ error: "TTS failed" }, { status: 502 });
    }

    const audioBuffer = await res.arrayBuffer();
    const headers: Record<string, string> = {
      "Content-Type": "audio/mpeg",
      "Cache-Control": "no-store",
    };
    if (wasTruncated) headers["X-Text-Truncated"] = "true";

    return new Response(audioBuffer, { headers });
  } catch (error) {
    console.error("[TTS] Error:", error);
    return Response.json({ error: "TTS error" }, { status: 500 });
  }
}
