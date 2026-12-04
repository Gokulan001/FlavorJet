import { streamText, convertToModelMessages, stepCountIs, createUIMessageStream, createUIMessageStreamResponse } from "ai";
import type { UIMessage } from "ai";
import { getModel } from "@/lib/ai/providers";
import { buildSystemPrompt, getWeatherKey } from "@/lib/ai/system-prompt";
import { LIMITS, parseChatRequest } from "@/lib/ai/request-schema";
import { checkInput, removeFlaggedHistory, REFUSAL_TEXT } from "@/lib/ai/inputGuard";
import { logChatEvent } from "@/lib/ai/audit";
import { buildGroundingText, reviewReply, type ReplyReview } from "@/lib/ai/outputGuard";
import { createRAGTools } from "@/lib/rag/tools";
import { detectIntent, getToolsForIntent } from "@/lib/ai/intent-router";
import { buildCacheKey, getCachedResponse, isCacheable, isCartWriteTool, storeResponse } from "@/lib/cache/responseCache";
import { rateLimit } from "@/lib/security/rateLimit";
import { getClientIp } from "@/lib/security/clientIp";

// ── Helpers ─────────────────────────────────────────────────────────────────

function getUIMessageText(msg: UIMessage): string {
  return msg.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("");
}

// ── Strip imageUrl from tool outputs (saves ~400-600 tokens per turn) ────────
// imageUrl is only needed by the frontend for rendering cards, not by the AI.

function stripImagesFromToolOutputs(messages: UIMessage[]): UIMessage[] {
  return messages.map((msg) => ({
    ...msg,
    parts: msg.parts.map((part) => {
      if (!part.type.startsWith("tool-")) return part;

      const tp = part as unknown as { type: string; state: string; output?: unknown };
      if (tp.state !== "output-available" || !tp.output) return part;

      const output = tp.output as Record<string, unknown>;
      if (!output.items || !Array.isArray(output.items)) return part;

      // Remove imageUrl from each item in the output
      const stripped = {
        ...output,
        items: (output.items as Record<string, unknown>[]).map(({ imageUrl: _u, ...rest }) => rest),
      };

      return { ...part, output: stripped } as unknown as typeof part;
    }),
  }));
}

// ── Extract image context from assistant response ────────────────────────────
// Looks at what the assistant identified in the image, then adds that as text
// context when we strip the image data. This preserves conversational context.

function extractImageContext(assistantResponse: string): string | null {
  // Try to find common food item names the assistant would mention
  const patterns = [
    /we have\s+(?:a\s+)?([^.!]+?)(?:\s+\(|[.!]|—|—|with|for)/i,
    /yes[^.]*?(?:we\s+)?(?:have|offer)\s+(?:a\s+)?([^.!]+?)(?:\s+\(|[.!]|—|with)/i,
    /that's\s+(?:a\s+)?([^.!]+?)(?:\s+\(|[.!]|—|with)/i,
    /looks like\s+(?:a\s+)?([^.!]+?)(?:\s+\(|[.!]|—|with)/i,
  ];

  for (const pattern of patterns) {
    const match = assistantResponse.match(pattern);
    if (match && match[1]) {
      return `[Image: ${match[1].trim()}]`;
    }
  }

  // Fallback: detect intent from keywords
  if (assistantResponse.match(/don't have|not on menu/i)) {
    return `[Image: searched item (not on menu)]`;
  }
  if (assistantResponse.match(/cannot|unclear|non-food|appropriate/i)) {
    return `[Non-food or unclear image]`;
  }

  // Last resort
  return `[Food image]`;
}

// ── Strip uploaded image data from older messages (saves tokens) ─────────────
// Only keeps file parts in the most recent message that contains them.
// When stripping older images, adds text context extracted from the assistant's
// response so follow-up questions have context about what was in the image.

function stripOldImageParts(messages: UIMessage[]): UIMessage[] {
  let lastImageIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].parts.some((p) => p.type === "file")) {
      lastImageIdx = i;
      break;
    }
  }
  if (lastImageIdx === -1) return messages;

  return messages.map((msg, idx) => {
    if (idx === lastImageIdx) return msg;
    if (!msg.parts.some((p) => p.type === "file")) return msg;

    // If this user message has an image, look at the next assistant message
    // to extract context, then replace image with that context as text
    const hasImage = msg.parts.some((p) => p.type === "file");
    if (hasImage) {
      // Find the next assistant message
      const nextMsgIdx = idx + 1;
      const nextMsg = nextMsgIdx < messages.length ? messages[nextMsgIdx] : null;

      if (nextMsg && nextMsg.role === "assistant") {
        const assistantText = getUIMessageText(nextMsg);
        const context = extractImageContext(assistantText);

        if (context) {
          // Replace image parts with text context
          const withoutImage = msg.parts.filter((p) => p.type !== "file");
          const contextPart: { type: "text"; text: string } = {
            type: "text",
            text: context,
          };

          return {
            ...msg,
            parts: [contextPart, ...withoutImage],
          };
        }
      }
    }

    // Fallback: just remove image with no context
    return { ...msg, parts: msg.parts.filter((p) => p.type !== "file") };
  });
}

// ── Message History Compression ──────────────────────────────────────────────
// keepLast=3: compress older history faster → saves ~560 tokens/turn after 3 turns

function optimizeUIHistory(
  messages: UIMessage[],
  keepLast: number = 3
): UIMessage[] {
  // Strip tool output image URLs + old uploaded image parts
  const stripped = stripOldImageParts(stripImagesFromToolOutputs(messages));

  if (stripped.length <= keepLast) return stripped;

  const older = stripped.slice(0, -keepLast);
  const recent = stripped.slice(-keepLast);

  const userTopics = older
    .filter((m) => m.role === "user")
    .map((m) => getUIMessageText(m).slice(0, 40))
    .slice(-3);

  const summary =
    `[Earlier: User asked about: ${userTopics.join("; ")}]`.trim();

  const summaryMessage: UIMessage = {
    id: "summary",
    role: "user",
    parts: [{ type: "text", text: summary }],
  };

  return [summaryMessage, ...recent];
}

// ── Diagnostic helpers ───────────────────────────────────────────────────────

// JSON/structured data tokenizes at ~2.5 chars/token (not 4) — keys, quotes, braces each count
function estTokens(text: string): number {
  return Math.ceil(text.length / 2.5);
}

/** Serialize tools to readable log (name + description + param names, no execute fn) */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serializeTools(tools: Record<string, any>) {
  return Object.entries(tools).map(([name, t]) => ({
    name,
    description: t.description as string,
    params: t.inputSchema?.shape ? Object.keys(t.inputSchema.shape) : [],
  }));
}

/** Summarize message history for logging */
function summarizeMessages(msgs: UIMessage[]) {
  return msgs.map((m) => {
    const text = getUIMessageText(m).slice(0, 80);
    const hasTool = m.parts.some((p) => p.type.startsWith("tool-"));
    const hasFile = m.parts.some((p) => p.type === "file");
    return `  [${m.role}] ${text}${hasTool ? " +tool" : ""}${hasFile ? " +img" : ""}`;
  });
}

// ── API Route ────────────────────────────────────────────────────────────────

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  try {
    // Reject oversized bodies before parsing them
    if (Number(req.headers.get("content-length") ?? 0) > LIMITS.maxBodyBytes) {
      return new Response(
        JSON.stringify({ error: "Request too large" }),
        { status: 413, headers: { "Content-Type": "application/json" } },
      );
    }

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return new Response(
        JSON.stringify({ error: "Invalid JSON" }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    // Validate and clean everything the client sent. After this point only
    // `parsed.data` is used, never the raw body.
    const parsed = parseChatRequest(raw);
    if (!parsed.success) {
      console.warn("[Chat API] Invalid request:", parsed.issues);
      return new Response(
        JSON.stringify({ error: "Invalid request", issues: parsed.issues }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    const { language, weather, cartContext, pendingQueue, isVoiceMode } = parsed.data;
    const messages = removeFlaggedHistory(parsed.data.messages);

    // ── Rate Limiting ─────────────────────────────────────────────────────────
    // 30 text requests / min / IP, 10 image requests / min / IP
    const clientIp = getClientIp(req.headers);

    const lastUserMsg = [...messages].reverse().find(m => m.role === "user");
    const lastText = lastUserMsg ? getUIMessageText(lastUserMsg) : "";
    const hasImage = lastUserMsg?.parts.some((p) => p.type === "file") ?? false;

    const rlKey = `chat:${clientIp}`;
    const rlLimit = hasImage ? 10 : 30;
    const { allowed } = rateLimit(rlKey, { limit: rlLimit, windowMs: 60_000 });
    if (!allowed) {
      logChatEvent({ requestId, outcome: "rate_limited", ip: clientIp, durationMs: elapsed() });
      return new Response(
        JSON.stringify({ error: "Too many requests. Please slow down." }),
        { status: 429, headers: { "Content-Type": "application/json", "X-Request-Id": requestId } }
      );
    }

    // Input guard. The text is checked even when an image is attached. A refusal is streamed
    // as a normal assistant message, so the user sees a reply instead of an error.
    const guard = checkInput(lastText);
    if (guard.blocked) {
      logChatEvent({ requestId, outcome: "blocked_input", ip: clientIp, rule: guard.rule, durationMs: elapsed() });
      const refusalStream = createUIMessageStream({
        execute: async ({ writer }) => {
          writer.write({ type: "text-start", id: "refusal" });
          writer.write({ type: "text-delta", id: "refusal", delta: REFUSAL_TEXT });
          writer.write({ type: "text-end", id: "refusal" });
        },
      });
      const refusal = createUIMessageStreamResponse({ stream: refusalStream });
      refusal.headers.set("X-Request-Id", requestId);
      refusal.headers.set("X-Guardrail", "input-blocked");
      return refusal;
    }

    // Image type, size and format are checked by the request schema.
    // Gemini safety settings also block NSFW content at the model level.

    // Detect intent from last user message (lastUserMsg, lastText, hasImage already declared above)
    const intent = detectIntent(lastText, hasImage);

    // ── Early history computation (needed for cache key + pristine check) ────
    const filtered = messages.filter((m) => m.id !== "welcome");
    const optimizedMessages = optimizeUIHistory(filtered);

    // ── Response cache check ──────────────────────────────────────────────────
    // Only the first message of a text chat is cached, so people asking the same
    // opening question share one answer. The key covers language and weather too.
    const canCache = isCacheable({
      intent,
      hasImage,
      isVoiceMode,
      messageCount: filtered.length,
      hasPendingItems: (pendingQueue?.items.length ?? 0) > 0,
    });
    const cacheKey = buildCacheKey({
      message: lastText,
      intent,
      language: language ?? "en",
      weatherKey: getWeatherKey(weather),
    });

    if (canCache) {
      const cached = getCachedResponse(cacheKey);
      if (cached) {
        console.log(`[Chat] Response cache hit: "${cacheKey.slice(0, 60)}"`);
        logChatEvent({ requestId, outcome: "cache_hit", ip: clientIp, intent, durationMs: elapsed() });
        cached.headers.set("X-Request-Id", requestId);
        return cached;
      }
    }

    // ── Normal flow ──────────────────────────────────────────────────────────

    // Get only relevant tools for this intent
    const allTools = createRAGTools();
    const tools = getToolsForIntent(intent, allTools);

    const systemPrompt = await buildSystemPrompt(language || "en", weather, cartContext, pendingQueue, undefined, hasImage, isVoiceMode, intent);
    const modelMessages = await convertToModelMessages(optimizedMessages);

    // ── Diagnostic log ───────────────────────────────────────────────────────
    const toolList = serializeTools(tools);
    const sysPTokens = estTokens(systemPrompt);
    const msgTokens = estTokens(JSON.stringify(modelMessages));
    const toolSchemaTokens = estTokens(JSON.stringify(toolList));

    console.log("════════════════════════════════════════════");
    console.log(`[Chat] intent:${intent} | voice:${!!isVoiceMode} | hasImage:${hasImage} | cache:${canCache ? "eligible" : "skip"}`);
    console.log(`[Msgs] raw:${messages.length} → optimized:${optimizedMessages.length}`);
    summarizeMessages(optimizedMessages).forEach((l) => console.log(l));
    console.log(`[SystemPrompt] ~${sysPTokens} tokens (${systemPrompt.length} chars)`);
    console.log(`  └─ ${systemPrompt.slice(0, 200).replace(/\n/g, " | ")}…`);
    console.log(`[Tools→Gemini] count:${toolList.length} | ~${toolSchemaTokens} tokens`);
    toolList.forEach((t) =>
      console.log(`  ├─ ${t.name}: "${t.description}" | params:[${t.params.join(", ")}]`)
    );
    console.log(`[History] ~${msgTokens} tokens`);
    console.log(`[Est.Input] sys:${sysPTokens} + msgs:${msgTokens} + tools:${toolSchemaTokens} = ~${sysPTokens + msgTokens + toolSchemaTokens} tokens (×2 steps)`);
    console.log("════════════════════════════════════════════");

    let inputTokens = 0, outputTokens = 0, toolCallCount = 0;
    let usedCartTool = false;
    let review: ReplyReview = { flags: [] };

    const result = streamText({
      model: getModel(),
      system: systemPrompt,
      messages: modelMessages,
      maxOutputTokens: isVoiceMode ? 200 : 512,
      temperature: 0.7,
      stopWhen: stepCountIs(3),
      tools,
      // ── Gemini-level safety: block NSFW at model layer (no extra API key needed) ──
      // BLOCK_LOW_AND_ABOVE = strictest — blocks anything detected at low confidence or above.
      // This prevents explicit content from reaching users even in image analysis mode.
      providerOptions: {
        google: {
          safetySettings: [
            { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_LOW_AND_ABOVE" },
            { category: "HARM_CATEGORY_HATE_SPEECH",       threshold: "BLOCK_LOW_AND_ABOVE" },
            { category: "HARM_CATEGORY_HARASSMENT",        threshold: "BLOCK_LOW_AND_ABOVE" },
            { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_LOW_AND_ABOVE" },
          ],
        },
      },
      onStepFinish({ usage, toolCalls }) {
        inputTokens += usage?.inputTokens ?? 0;
        outputTokens += usage?.outputTokens ?? 0;
        toolCallCount += (toolCalls?.length ?? 0);
        if (toolCalls?.some((call) => isCartWriteTool(call.toolName))) usedCartTool = true;
      },
    });

    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        writer.merge(result.toUIMessageStream());
        await result.usage;

        // Check the finished reply. It has already streamed, so a problem can be logged,
        // and a false cart claim gets a short correction added at the end.
        const steps = await result.steps;
        const toolResults = steps.flatMap((step) => step.toolResults.map((r) => ({ toolName: r.toolName, output: r.output })));
        review = reviewReply({
          text: steps.map((step) => step.text).join(" "),
          toolResults,
          groundingText: buildGroundingText({ messages, toolResults, cart: cartContext }),
        });
        if (review.note) {
          writer.write({ type: "text-start", id: "reply-note" });
          writer.write({ type: "text-delta", id: "reply-note", delta: review.note });
          writer.write({ type: "text-end", id: "reply-note" });
        }

        logChatEvent({ requestId, outcome: "ok", ip: clientIp, intent, durationMs: elapsed(), inputTokens, outputTokens, toolCalls: toolCallCount, flags: review.flags.length ? review.flags : undefined });
        console.log(`[Tokens] ACTUAL → input:${inputTokens} output:${outputTokens} total:${inputTokens + outputTokens} | est.input was:~${sysPTokens + msgTokens + toolSchemaTokens} | toolCalls:${toolCallCount}`);
        console.log(`[UIBadge] will show → input:${inputTokens} output:${outputTokens} total:${inputTokens + outputTokens}`);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (writer as any).write({
          type: "data-token-usage",
          id: "token-usage",
          data: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, toolCalls: toolCallCount },
        });
      },
      onError: (error) => {
        console.error("[Chat stream] Error:", error);
        return "Sorry, something went wrong. Please try again.";
      },
    });

    const streamResponse = createUIMessageStreamResponse({ stream });
    streamResponse.headers.set("X-Cache-Status", canCache ? "MISS" : "BYPASS");
    streamResponse.headers.set("X-Request-Id", requestId);

    if (!canCache || !streamResponse.body) return streamResponse;

    // The user gets one copy of the stream right away. The other copy is read in the
    // background and stored for the next person who asks the same question.
    const [forClient, forCapture] = streamResponse.body.tee();
    void storeResponse(cacheKey, forCapture, () => usedCartTool || review.flags.length > 0);

    return new Response(forClient, {
      status: streamResponse.status,
      headers: streamResponse.headers,
    });
  } catch (error) {
    console.error("[Chat API] Error:", error);
    return new Response(
      JSON.stringify({ error: "Failed to process chat request" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
