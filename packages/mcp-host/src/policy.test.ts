// @vitest-environment node
import { describe, it, expect } from "vitest";
import { MAX_SAMPLING_TOKENS, MAX_TOOL_RESULT_CHARS, clampSamplingTokens, contentToText, needsConfirmation, truncateResult } from "./policy";

describe("needsConfirmation", () => {
  it("asks before placing an order or removing cart items on the FlavorJet server", () => {
    expect(needsConfirmation("flavorjet", "place_order")).toBe(true);
    expect(needsConfirmation("flavorjet", "remove_from_cart")).toBe(true);
  });

  it("does not ask for the other FlavorJet tools", () => {
    for (const tool of ["ping", "login", "view_cart", "add_to_cart", "find_items_by_name", "get_order_history", "recommend_meal"]) {
      expect(needsConfirmation("flavorjet", tool), tool).toBe(false);
    }
  });

  it("trusts other servers only for tools marked read-only", () => {
    expect(needsConfirmation("fs", "read_text_file", { readOnlyHint: true })).toBe(false);
    expect(needsConfirmation("fs", "write_file", { readOnlyHint: false, destructiveHint: true })).toBe(true);
    expect(needsConfirmation("fs", "move_file", { readOnlyHint: false })).toBe(true);
  });

  it("asks when a tool from another server says nothing about itself", () => {
    expect(needsConfirmation("fs", "mystery_tool")).toBe(true);
    expect(needsConfirmation("fs", "mystery_tool", {})).toBe(true);
    expect(needsConfirmation("new-server", "anything")).toBe(true);
  });
});

describe("truncateResult", () => {
  it("leaves short results alone", () => {
    expect(truncateResult("hello")).toBe("hello");
    expect(truncateResult("a".repeat(MAX_TOOL_RESULT_CHARS))).toHaveLength(MAX_TOOL_RESULT_CHARS);
  });

  it("cuts long results and says how much was removed", () => {
    const out = truncateResult("a".repeat(50), 20);
    expect(out.startsWith("a".repeat(20))).toBe(true);
    expect(out).toContain("[truncated 30 characters]");
    expect(out.length).toBeLessThan(80);
  });
});

describe("contentToText", () => {
  it("reads a text block, a list of blocks and a plain string", () => {
    expect(contentToText({ type: "text", text: "hello" })).toBe("hello");
    expect(contentToText([{ type: "text", text: "a" }, { type: "text", text: "b" }])).toBe("ab");
    expect(contentToText("plain")).toBe("plain");
  });

  it("ignores everything that is not text", () => {
    expect(contentToText({ type: "image", data: "xxx" })).toBe("");
    expect(contentToText([{ type: "image" }, { type: "text", text: "kept" }])).toBe("kept");
    expect(contentToText({ type: "text" })).toBe("");
    expect(contentToText(null)).toBe("");
    expect(contentToText(undefined)).toBe("");
  });
});

describe("clampSamplingTokens", () => {
  it("keeps a sensible request as it is", () => {
    expect(clampSamplingTokens(200)).toBe(200);
  });

  it("limits a large request and fixes bad values", () => {
    expect(clampSamplingTokens(1_000_000)).toBe(MAX_SAMPLING_TOKENS);
    expect(clampSamplingTokens(0)).toBe(1);
    expect(clampSamplingTokens(-5)).toBe(1);
    expect(clampSamplingTokens(Number.NaN)).toBe(512);
    expect(clampSamplingTokens(undefined)).toBe(512);
    expect(clampSamplingTokens(99.9)).toBe(99);
  });
});
