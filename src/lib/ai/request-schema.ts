import { z } from "zod";
import type { UIMessage } from "ai";
import { sanitizePromptField } from "@/lib/security/sanitize";
import { SUPPORTED_LANGUAGES } from "@/lib/ai/system-prompt";

// Size limits for everything the client sends
export const LIMITS = {
  maxBodyBytes: 10_000_000,
  maxMessages: 50,
  maxPartsPerMessage: 12,
  maxUserTextChars: 2_000,
  maxAssistantMessageChars: 20_000, // serialized parts incl. tool outputs
  maxImageDataUrlChars: 4_000_000, // ~3 MB image
} as const;

// Images must be base64 data URLs. An https URL would make the model provider
// fetch an address the client picked. The media type is read from the file's
// first bytes, so a mislabelled or fake image is corrected or rejected.

const DATA_URL_PREFIX_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function sniffImageType(head: Buffer): string | null {
  if (head[0] === 0x89 && head.toString("latin1", 1, 4) === "PNG") return "image/png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.toString("latin1", 0, 4) === "GIF8") return "image/gif";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export function detectImageType(url: string): string | null {
  const prefix = DATA_URL_PREFIX_RE.exec(url);
  if (!prefix) return null;
  const b64 = url.slice(prefix[0].length);
  if (b64.length < 16 || !BASE64_RE.test(b64)) return null;
  return sniffImageType(Buffer.from(b64.slice(0, 16), "base64"));
}

const imagePart = z
  .object({
    type: z.literal("file"),
    mediaType: z.string().max(100),
    url: z.string().max(LIMITS.maxImageDataUrlChars),
  })
  .refine((p) => detectImageType(p.url) !== null, "Unsupported or invalid image")
  .transform((p) => ({ type: "file" as const, mediaType: detectImageType(p.url)!, url: p.url }));

// These values end up in the system prompt, so they are cleaned and shortened here

const promptText = (max: number) =>
  z.string().max(max * 4).transform((s) => sanitizePromptField(s, max));

const weatherSchema = z
  .object({
    temp: z.number().min(-100).max(150),
    feels_like: z.number().min(-100).max(150).optional(),
    description: promptText(60),
    humidity: z.number().min(0).max(100).optional(),
  })
  .transform((w) => ({
    temp: w.temp,
    feels_like: w.feels_like ?? w.temp,
    description: w.description,
    humidity: w.humidity ?? 0,
  }));

const cartSchema = z.object({
  items: z
    .array(
      z.object({
        name: promptText(80),
        qty: z.number().min(0).max(99),
        price: promptText(16),
        slug: z.string().max(100).optional().default(""),
      }),
    )
    .max(50),
  total: promptText(16),
});

const pendingSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().max(64),
        rawName: promptText(80),
        qty: z.number().min(0).max(99),
        slug: z.string().max(100).optional(),
        itemId: z.number().optional(),
        status: z.enum(["searching", "needs_clarification", "awaiting_modifier", "modifier_done", "added", "not_found"]),
        modifiers: z.array(z.object({ groupId: z.number(), optionId: z.number() })).max(20).optional(),
      }),
    )
    .max(20),
  focusId: z.string().max(64).nullable().default(null),
});

// Only "user" and "assistant" roles are allowed. A "system" message from the
// client would reach the model as trusted instructions.

const userMessage = z.object({
  id: z.string().max(100),
  role: z.literal("user"),
  parts: z
    .array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("text"), text: z.string().max(LIMITS.maxUserTextChars) }),
        imagePart,
      ]),
    )
    .min(1)
    .max(LIMITS.maxPartsPerMessage),
});

// Assistant history keeps tool results so follow-ups like "add the second one" still work.
// File and source parts are not allowed because their URLs are not validated.
const isAssistantPartAllowed = (type: string) =>
  type === "text" || type === "step-start" || type === "reasoning" || type.startsWith("tool-") || type.startsWith("data-");

const assistantMessage = z.object({
  id: z.string().max(100),
  role: z.literal("assistant"),
  parts: z
    .array(z.looseObject({ type: z.string().max(100) }))
    .max(LIMITS.maxPartsPerMessage)
    .refine((parts) => parts.every((p) => isAssistantPartAllowed(p.type)), "Unsupported assistant part")
    .refine((parts) => JSON.stringify(parts).length <= LIMITS.maxAssistantMessageChars, "Assistant message too large"),
});

export const ChatRequestSchema = z.object({
  messages: z
    .array(z.discriminatedUnion("role", [userMessage, assistantMessage]))
    .min(1, "At least one message required")
    .max(LIMITS.maxMessages)
    .refine((m) => m[m.length - 1]?.role === "user", "Last message must be from the user"),
  language: z.enum(SUPPORTED_LANGUAGES).optional(),
  weather: weatherSchema.nullish(),
  cartContext: cartSchema.nullish(),
  pendingQueue: pendingSchema.nullish(),
  isVoiceMode: z.boolean().optional(),
});

export type ParsedChatRequest = Omit<z.infer<typeof ChatRequestSchema>, "messages"> & { messages: UIMessage[] };

export function parseChatRequest(raw: unknown):
  | { success: true; data: ParsedChatRequest }
  | { success: false; issues: { path: string; message: string }[] } {
  const result = ChatRequestSchema.safeParse(raw);
  if (!result.success) {
    return {
      success: false,
      issues: result.error.issues.slice(0, 5).map((i) => ({ path: i.path.join("."), message: i.message })),
    };
  }
  // The schema already checks roles and parts; the cast only satisfies the SDK's stricter part types
  return { success: true, data: { ...result.data, messages: result.data.messages as unknown as UIMessage[] } };
}
