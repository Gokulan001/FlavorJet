import { MAX_STEPS, MAX_TOOL_INPUT_CHARS, truncateResult } from "./policy";

export interface AssistantBlock {
  type: string;
  id?: string;
  name?: string;
  input?: unknown;
  text?: string;
  [key: string]: unknown;
}

export interface LlmTurn {
  content: AssistantBlock[];
  stopReason: string | null;
  inputTokens?: number;
  outputTokens?: number;
}

export interface AgentMessage {
  role: "user" | "assistant";
  content: string | unknown[];
}

export interface AgentDeps {
  llm: (messages: AgentMessage[]) => Promise<LlmTurn>;
  hasTool: (name: string) => boolean;
  needsConfirmation: (name: string) => boolean;
  confirm: (name: string, input: Record<string, unknown>) => Promise<boolean>;
  callTool: (name: string, input: Record<string, unknown>) => Promise<string>;
  log: (line: string) => void;
  maxSteps?: number;
}

export interface AgentResult {
  steps: number;
  finished: boolean;
  toolCalls: number;
  declined: number;
  inputTokens: number;
  outputTokens: number;
}

interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

async function runToolCall(block: AssistantBlock, deps: AgentDeps, result: AgentResult): Promise<ToolResultBlock> {
  const id = String(block.id);
  const name = String(block.name);
  const input = block.input && typeof block.input === "object" ? (block.input as Record<string, unknown>) : {};
  const fail = (content: string): ToolResultBlock => ({ type: "tool_result", tool_use_id: id, content, is_error: true });

  if (!deps.hasTool(name)) return fail(`Unknown tool: ${name}`);

  const size = JSON.stringify(input).length;
  if (size > MAX_TOOL_INPUT_CHARS) return fail(`Tool input is too large (${size} characters, the limit is ${MAX_TOOL_INPUT_CHARS}).`);

  if (deps.needsConfirmation(name) && !(await deps.confirm(name, input))) {
    result.declined++;
    return fail("The user declined this action. Do not try it again; tell the user it was not done.");
  }

  deps.log(`\n[tool] ${name}`);
  result.toolCalls++;
  try {
    return { type: "tool_result", tool_use_id: id, content: truncateResult(await deps.callTool(name, input)) };
  } catch (err) {
    return fail(String(err));
  }
}

// Keeps calling the model until it gives a final answer, but never for more than maxSteps calls
export async function runAgent(query: string, deps: AgentDeps): Promise<AgentResult> {
  const maxSteps = deps.maxSteps ?? MAX_STEPS;
  const messages: AgentMessage[] = [{ role: "user", content: query }];
  const result: AgentResult = { steps: 0, finished: false, toolCalls: 0, declined: 0, inputTokens: 0, outputTokens: 0 };

  for (let step = 1; step <= maxSteps; step++) {
    const turn = await deps.llm(messages);
    result.steps = step;
    result.inputTokens += turn.inputTokens ?? 0;
    result.outputTokens += turn.outputTokens ?? 0;
    messages.push({ role: "assistant", content: turn.content });

    if (turn.stopReason !== "tool_use") {
      result.finished = true;
      return result;
    }
    // The tools requested in the last allowed step are not run
    if (step === maxSteps) break;

    const toolResults: ToolResultBlock[] = [];
    for (const block of turn.content) {
      if (block.type === "tool_use") toolResults.push(await runToolCall(block, deps, result));
    }
    messages.push({ role: "user", content: toolResults });
  }

  deps.log(`\nStopped after ${maxSteps} steps without a final answer.`);
  return result;
}
