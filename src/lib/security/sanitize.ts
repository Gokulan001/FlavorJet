/**
 * Strips HTML and script tags from user input before passing to AI.
 * Prevents injection of markup into LLM context.
 */
export function sanitize(input: string): string {
  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
    .replace(/<\/?[^>]+(>|$)/g, "")
    .trim();
}

// Control, zero-width and bidi-override characters. They are invisible, so they can hide text.
const INVISIBLE_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/g;

/**
 * Cleans a client-supplied value before it goes into the system prompt: strips markup,
 * invisible characters and newlines (so a value can't start a new instruction line),
 * collapses whitespace and truncates to `maxLen`.
 */
export function sanitizePromptField(input: string, maxLen = 80): string {
  return sanitize(input)
    .replace(INVISIBLE_RE, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}
