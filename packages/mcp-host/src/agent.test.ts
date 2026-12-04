// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { runAgent, type AgentDeps, type AgentMessage, type LlmTurn } from "./agent";
import { MAX_STEPS, MAX_TOOL_INPUT_CHARS, MAX_TOOL_RESULT_CHARS } from "./policy";

const say = (text: string): LlmTurn => ({ content: [{ type: "text", text }], stopReason: "end_turn", inputTokens: 10, outputTokens: 5 });
const useTool = (name: string, input: unknown = {}, id = `call-${name}`): LlmTurn => ({
  content: [{ type: "tool_use", id, name, input }],
  stopReason: "tool_use",
  inputTokens: 10,
  outputTokens: 5,
});

// Builds the loop's dependencies with sensible defaults. `turns` are the model's replies in order.
function setup(turns: LlmTurn[], overrides: Partial<AgentDeps> = {}) {
  const seen: AgentMessage[][] = [];
  let next = 0;
  const deps: AgentDeps = {
    llm: vi.fn(async (messages: AgentMessage[]) => {
      seen.push(JSON.parse(JSON.stringify(messages)));
      return turns[Math.min(next++, turns.length - 1)];
    }),
    hasTool: () => true,
    needsConfirmation: () => false,
    confirm: vi.fn(async () => true),
    callTool: vi.fn(async () => "ok"),
    log: vi.fn(),
    ...overrides,
  };
  return { deps, seen };
}

const lastToolResult = (seen: AgentMessage[][], call: number) => {
  const message = seen[call].at(-1);
  return (message?.content as { content: string; is_error?: boolean }[])[0];
};

describe("runAgent: normal flow", () => {
  it("returns after a reply that needs no tools", async () => {
    const { deps } = setup([say("Hello!")]);
    expect(await runAgent("hi", deps)).toMatchObject({ steps: 1, finished: true, toolCalls: 0 });
  });

  it("runs a tool, gives the result to the model and finishes on the next reply", async () => {
    const { deps, seen } = setup([useTool("flavorjet__view_cart"), say("Your cart is empty.")], { callTool: vi.fn(async () => "[]") });
    const result = await runAgent("show my cart", deps);

    expect(result).toMatchObject({ steps: 2, finished: true, toolCalls: 1, declined: 0 });
    expect(deps.callTool).toHaveBeenCalledWith("flavorjet__view_cart", {});
    expect(lastToolResult(seen, 1)).toEqual({ type: "tool_result", tool_use_id: "call-flavorjet__view_cart", content: "[]" });
  });

  it("adds up token usage across steps", async () => {
    const { deps } = setup([useTool("a"), say("done")]);
    expect(await runAgent("x", deps)).toMatchObject({ inputTokens: 20, outputTokens: 10 });
  });

  it("runs several tool calls from one reply", async () => {
    const two: LlmTurn = {
      content: [{ type: "tool_use", id: "1", name: "a", input: {} }, { type: "text", text: "..." }, { type: "tool_use", id: "2", name: "b", input: {} }],
      stopReason: "tool_use",
    };
    const { deps, seen } = setup([two, say("done")]);
    await runAgent("x", deps);
    expect(deps.callTool).toHaveBeenCalledTimes(2);
    expect((seen[1].at(-1)?.content as unknown[]).length).toBe(2);
  });
});

describe("runAgent: step limit", () => {
  it("stops a model that keeps asking for tools, and does not run the last request", async () => {
    const { deps } = setup([useTool("loop")]);
    const result = await runAgent("go", deps);

    expect(result.finished).toBe(false);
    expect(result.steps).toBe(MAX_STEPS);
    expect(deps.llm).toHaveBeenCalledTimes(MAX_STEPS);
    expect(deps.callTool).toHaveBeenCalledTimes(MAX_STEPS - 1);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining(`Stopped after ${MAX_STEPS} steps`));
  });

  it("uses a custom limit", async () => {
    const { deps } = setup([useTool("loop")], { maxSteps: 3 });
    const result = await runAgent("go", deps);
    expect(result).toMatchObject({ steps: 3, finished: false, toolCalls: 2 });
  });

  it("does not report a stop when the answer arrives on the last allowed step", async () => {
    const { deps } = setup([useTool("a"), say("done")], { maxSteps: 2 });
    expect(await runAgent("go", deps)).toMatchObject({ steps: 2, finished: true });
    expect(deps.log).not.toHaveBeenCalledWith(expect.stringContaining("Stopped"));
  });
});

describe("runAgent: confirmation", () => {
  it("runs a tool that needs confirmation only after the user agrees", async () => {
    const { deps } = setup([useTool("flavorjet__place_order", { street: "1 Main St" }), say("Order placed.")], {
      needsConfirmation: (name) => name === "flavorjet__place_order",
      confirm: vi.fn(async () => true),
    });
    const result = await runAgent("order", deps);

    expect(deps.confirm).toHaveBeenCalledWith("flavorjet__place_order", { street: "1 Main St" });
    expect(deps.callTool).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ toolCalls: 1, declined: 0 });
  });

  it("does not run the tool when the user declines, and tells the model so", async () => {
    const { deps, seen } = setup([useTool("flavorjet__place_order"), say("Okay, I did not place the order.")], {
      needsConfirmation: () => true,
      confirm: vi.fn(async () => false),
    });
    const result = await runAgent("order", deps);

    expect(deps.callTool).not.toHaveBeenCalled();
    expect(result).toMatchObject({ declined: 1, toolCalls: 0, finished: true });
    const toolResult = lastToolResult(seen, 1);
    expect(toolResult.is_error).toBe(true);
    expect(toolResult.content).toContain("The user declined");
  });

  it("does not ask about tools that do not need it", async () => {
    const { deps } = setup([useTool("flavorjet__view_cart"), say("ok")]);
    await runAgent("x", deps);
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it("asks separately for each tool in one reply and runs only the approved ones", async () => {
    const two: LlmTurn = {
      content: [{ type: "tool_use", id: "1", name: "keep", input: {} }, { type: "tool_use", id: "2", name: "drop", input: {} }],
      stopReason: "tool_use",
    };
    const { deps } = setup([two, say("done")], { needsConfirmation: () => true, confirm: vi.fn(async (name: string) => name === "keep") });
    await runAgent("x", deps);
    expect(deps.callTool).toHaveBeenCalledTimes(1);
    expect(deps.callTool).toHaveBeenCalledWith("keep", {});
  });
});

describe("runAgent: tool problems", () => {
  it("reports an unknown tool to the model without calling anything", async () => {
    const { deps, seen } = setup([useTool("made_up"), say("done")], { hasTool: () => false });
    await runAgent("x", deps);
    expect(deps.callTool).not.toHaveBeenCalled();
    expect(lastToolResult(seen, 1)).toMatchObject({ is_error: true, content: "Unknown tool: made_up" });
  });

  it("refuses tool input that is too large, before asking the user or calling the tool", async () => {
    const { deps, seen } = setup([useTool("big", { text: "a".repeat(MAX_TOOL_INPUT_CHARS) }), say("done")], { needsConfirmation: () => true });
    await runAgent("x", deps);
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.callTool).not.toHaveBeenCalled();
    expect(lastToolResult(seen, 1)).toMatchObject({ is_error: true });
    expect(lastToolResult(seen, 1).content).toContain("too large");
  });

  it("cuts a very large tool result before giving it to the model", async () => {
    const { deps, seen } = setup([useTool("read"), say("done")], { callTool: vi.fn(async () => "x".repeat(50_000)) });
    await runAgent("x", deps);
    const content = lastToolResult(seen, 1).content;
    expect(content.length).toBeLessThan(MAX_TOOL_RESULT_CHARS + 100);
    expect(content).toContain("[truncated");
  });

  it("turns a failing tool into an error result and keeps going", async () => {
    const { deps, seen } = setup([useTool("flaky"), say("Sorry, that failed.")], {
      callTool: vi.fn(async () => {
        throw new Error("database is down");
      }),
    });
    const result = await runAgent("x", deps);
    expect(result.finished).toBe(true);
    expect(lastToolResult(seen, 1)).toMatchObject({ is_error: true });
    expect(lastToolResult(seen, 1).content).toContain("database is down");
  });

  it("treats a missing or odd input as empty", async () => {
    const turn: LlmTurn = { content: [{ type: "tool_use", id: "1", name: "a", input: "oops" }], stopReason: "tool_use" };
    const { deps } = setup([turn, say("done")]);
    await runAgent("x", deps);
    expect(deps.callTool).toHaveBeenCalledWith("a", {});
  });
});
