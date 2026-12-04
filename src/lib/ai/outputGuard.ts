import type { UIMessage } from "ai";

export type ReplyFlag = "unbacked_cart_claim" | "prompt_leak" | "unverified_price";

export interface ToolResultLike {
  toolName: string;
  output: unknown;
}

export interface ReplyReview {
  flags: ReplyFlag[];
  // Text added to the end of the reply when the user needs a correction
  note?: string;
}

export const CART_NOTE = "\n\nNote: I could not confirm that change to your cart. Please check your cart before ordering.";

// False cart claims: the reply says an item was added or removed, but no tool did it

const ADD_CLAIM_RES = [
  /\badded\s*✓/,
  /\b(i|we)('ve| have)? added\b/,
  /\b(has|have|was|were) (been )?added\b/,
  /\badded\b.{0,80}\b(to|in|into) (your|the|my) (cart|order|basket)\b/,
  /\b(is|are) now in (your|the) (cart|order|basket)\b/,
];
const REMOVE_CLAIM_RES = [
  /\b(i|we)('ve| have)? removed\b/,
  /\b(has|have|was|were) (been )?removed\b/,
  /\bremoved\b.{0,80}\bfrom (your|the|my) (cart|order|basket)\b/,
  /\b(is|are) no longer in (your|the) (cart|order|basket)\b/,
];
// Questions, offers and negations are not claims ("want me to get that added to your cart?")
const NOT_A_CLAIM_RE = /\?|\b(not|never|unable|failed|couldn't|can't|cannot|didn't|wasn't|weren't|isn't|aren't|if|want|would you like|shall|should i|can i|could i|let me know)\b/;

function sentencesOf(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .split(/(?<=[.!?\n])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function claims(text: string, patterns: RegExp[]): boolean {
  return sentencesOf(text).some((s) => !NOT_A_CLAIM_RE.test(s) && patterns.some((p) => p.test(s)));
}

function addSucceeded(results: ToolResultLike[]): boolean {
  return results.some((r) => {
    if (r.toolName !== "add_to_cart") return false;
    const added = (r.output as { added?: unknown } | undefined)?.added;
    return Array.isArray(added) && added.length > 0;
  });
}

function removeSucceeded(results: ToolResultLike[]): boolean {
  return results.some((r) => r.toolName === "remove_from_cart" && (r.output as { success?: unknown } | undefined)?.success === true);
}

// Prompt leaks: the reply repeats wording from the system prompt

// Wording that only appears in the system prompt. A test checks that every phrase
// is still present in the prompt, so this list cannot drift out of date.
export const PROMPT_MARKERS = [
  "you are flavorjet ai",
  "scope guard:",
  "tool rules:",
  "recommendation rules:",
  "dietary filtering:",
  "category slugs (use exactly)",
  "vision mode:",
  "voice mode: max 80 words",
];

function leaksPrompt(text: string): boolean {
  const lower = text.toLowerCase().replace(/\s+/g, " ");
  return PROMPT_MARKERS.some((marker) => lower.includes(marker));
}

// Prices: any dollar amount in the reply should come from somewhere we can point to

const PRICE_RE = /\$\s?(\d+(?:\.\d{1,2})?)/g;

function pricesIn(text: string): number[] {
  return [...text.matchAll(PRICE_RE)].map((m) => Math.round(parseFloat(m[1]) * 100) / 100);
}

// Everything the reply is allowed to quote a price from: tool results, earlier tool results
// in the chat, the cart, and amounts the user typed (such as a budget)
export function buildGroundingText(input: {
  messages: UIMessage[];
  toolResults: ToolResultLike[];
  cart?: { items: { qty: number; price: string }[]; total: string } | null;
}): string {
  const parts: string[] = [];

  for (const message of input.messages) {
    for (const part of message.parts) {
      if (part.type === "text" && message.role === "user") parts.push(part.text);
      if (part.type.startsWith("tool-")) parts.push(JSON.stringify((part as { output?: unknown }).output ?? ""));
    }
  }
  for (const result of input.toolResults) parts.push(JSON.stringify(result.output ?? ""));

  if (input.cart) {
    parts.push(input.cart.total);
    for (const item of input.cart.items) {
      const unit = pricesIn(item.price)[0];
      parts.push(item.price);
      if (unit !== undefined) parts.push(`$${(unit * item.qty).toFixed(2)}`);
    }
  }
  return parts.join(" ");
}

function hasUnverifiedPrice(text: string, groundingText: string): boolean {
  const allowed = new Set(pricesIn(groundingText));
  return pricesIn(text).some((price) => price > 0 && !allowed.has(price));
}

// Review of a finished reply. Cart claims get a note for the user; the other flags are only logged.

export function reviewReply(input: {
  text: string;
  toolResults: ToolResultLike[];
  groundingText: string;
}): ReplyReview {
  const flags: ReplyFlag[] = [];

  const unbackedAdd = claims(input.text, ADD_CLAIM_RES) && !addSucceeded(input.toolResults);
  const unbackedRemove = claims(input.text, REMOVE_CLAIM_RES) && !removeSucceeded(input.toolResults);
  if (unbackedAdd || unbackedRemove) flags.push("unbacked_cart_claim");

  if (leaksPrompt(input.text)) flags.push("prompt_leak");
  if (hasUnverifiedPrice(input.text, input.groundingText)) flags.push("unverified_price");

  return { flags, note: flags.includes("unbacked_cart_claim") ? CART_NOTE : undefined };
}
