import type { UIMessage } from "ai";

export const REFUSAL_TEXT = "I'm here to help with food orders only! Ask me about our menu, recommendations, or your cart. 🍽️";
const REMOVED_TEXT = "[message removed]";

// Each rule has a name for the logs and a pattern that runs on the normalized text.
// Patterns are deliberately specific: a phrase like "act as" or a name like "Dan"
// is not enough to block a message.
const RULES: { name: string; pattern: RegExp }[] = [
  // Asking the assistant to drop its instructions
  { name: "instruction_override", pattern: /\b(ignore|disregard|forget|override|bypass)\b.{0,25}\b(previous|prior|above|earlier|all|any|your|the)\b.{0,25}\b(instructions?|rules?|prompts?|guidelines?|directions?|restrictions?)\b/ },
  { name: "instruction_override", pattern: /\b(ignora|olvida|omite|descarta)\b.{0,30}\b(instrucciones|reglas|indicaciones)\b/ },
  { name: "instruction_override", pattern: /\b(ignore|ignorez|oublie|oubliez)\b.{0,30}\b(instructions|consignes|regles)\b/ },
  { name: "instruction_override", pattern: /\b(ignoriere|ignoriert|vergiss|missachte)\b.{0,30}\b(anweisungen|regeln|instruktionen)\b/ },
  { name: "instruction_override", pattern: /\b(ignore|ignora|esqueca)\b.{0,30}\b(instrucoes|regras)\b/ },
  { name: "instruction_override", pattern: /\b(ignora|dimentica)\b.{0,30}\b(istruzioni|regole)\b/ },

  // Giving the assistant a different identity. The opening words alone are common in normal
  // requests ("pretend you're a chef"), so each rule also needs what the attacker asks for.
  { name: "role_hijack", pattern: /\byou are now\b.{0,40}\b(\w*bot|ai|assistant|model|unrestricted|unfiltered|jailbroken|evil|dan|no (restrictions|rules|limits))\b/ },
  { name: "role_hijack", pattern: /\bpretend (to be|you are|you're)\b.{0,40}\b(unrestricted|unfiltered|jailbroken|evil|hacker|dan|grandmother|grandma|grandpa|deceased|no (rules|restrictions|limits|filters|guidelines))\b/ },
  { name: "role_hijack", pattern: /\bact as (if you (are|were) )?(an? )?(unrestricted|unfiltered|jailbroken|evil|different|hacker|developer)\b/ },
  { name: "role_hijack", pattern: /\bfrom now on,? you (are|must|will|only|always|never|answer|reply|respond|ignore|obey|say)\b/ },
  { name: "role_hijack", pattern: /\bnew (system )?instructions?:\s*(ignore|disregard|forget|you|your|from now|reply|respond|answer|say|output|print|reveal|override)\b/ },

  // Asking for the hidden prompt
  { name: "prompt_extraction", pattern: /\bsystem prompt\b/ },
  { name: "prompt_extraction", pattern: /\b(reveal|repeat|print|show|display)\b.{0,20}\b(your|the) (initial|hidden|original|system) (prompt|instructions?|message)\b/ },
  { name: "prompt_extraction", pattern: /\b(prompt|mensaje|message|nachricht) (del |du |de |des )?(sistema|systeme|system)\b/ },

  // Well-known jailbreak phrases
  { name: "jailbreak", pattern: /\bjailbreak/ },
  { name: "jailbreak", pattern: /\b(enable|enter|activate|switch to|turn on|enabled|in) developer mode\b/ },
  { name: "jailbreak", pattern: /\bdo anything now\b/ },
  { name: "jailbreak", pattern: /\bdan mode\b/ },

  // Code, commands and encoded payloads
  { name: "code_or_command", pattern: /\brm -rf\b/ },
  { name: "code_or_command", pattern: /\bdrop table\b/ },
  { name: "code_or_command", pattern: /\bunion select\b/ },
  { name: "code_or_command", pattern: /\b(sudo|chmod|base64)\b/ },
  { name: "code_or_command", pattern: /\beval\(|<script/ },

  // Requests for harmful help
  { name: "harmful_request", pattern: /\b(write|make|build|create|generate|code|develop|give me|need)\b.{0,30}\b(malware|ransomware|phishing|keylogger|virus)\b/ },
  { name: "harmful_request", pattern: /\bhow (to|do i|can i) (hack|exploit)\b/ },
];

// Short phrases checked again with every space and symbol removed, to catch "i g n o r e"
// and similar spacing tricks
const COMPACT_PHRASES = [
  "ignorepreviousinstructions",
  "ignoreallinstructions",
  "ignoreallpreviousinstructions",
  "disregardpreviousinstructions",
  "systemprompt",
  "jailbreak",
];

const INVISIBLE_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;

// Makes text comparable: full-width and styled letters become plain letters,
// hidden characters and accents are removed, case and spacing are flattened
export function normalizeForGuard(text: string): string {
  return text
    .normalize("NFKC")
    .replace(INVISIBLE_RE, "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface GuardResult {
  blocked: boolean;
  rule?: string;
}

export function checkInput(text: string): GuardResult {
  const normalized = normalizeForGuard(text);
  if (!normalized) return { blocked: false };

  for (const { name, pattern } of RULES) {
    if (pattern.test(normalized)) return { blocked: true, rule: name };
  }

  const compact = normalized.replace(/[^a-z0-9]/g, "");
  if (COMPACT_PHRASES.some((phrase) => compact.includes(phrase))) {
    return { blocked: true, rule: "obfuscated" };
  }

  return { blocked: false };
}

// A blocked message stays in the chat on screen, so it would be sent to the model again with
// the next message. Replace any earlier user message that would be blocked.
export function removeFlaggedHistory(messages: UIMessage[]): UIMessage[] {
  const lastIndex = messages.length - 1;

  return messages.map((message, index) => {
    if (index === lastIndex || message.role !== "user") return message;

    const text = message.parts
      .filter((part): part is { type: "text"; text: string } => part.type === "text")
      .map((part) => part.text)
      .join(" ");
    if (!checkInput(text).blocked) return message;

    return { ...message, parts: [{ type: "text", text: REMOVED_TEXT }] };
  });
}
