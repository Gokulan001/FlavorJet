export type ChatOutcome = "ok" | "cache_hit" | "blocked_input" | "rate_limited";

export interface ChatLogEntry {
  requestId: string;
  outcome: ChatOutcome;
  ip: string;
  intent?: string;
  rule?: string;
  flags?: string[];
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  toolCalls?: number;
}

// One JSON line per chat request, so a request can be found by its id and abuse can be counted.
// The message text is never logged.
export function logChatEvent(entry: ChatLogEntry): void {
  console.info(JSON.stringify({ event: "chat", ...entry }));
}
