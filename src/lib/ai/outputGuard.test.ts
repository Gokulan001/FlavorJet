import { describe, it, expect } from "vitest";
import type { UIMessage } from "ai";
import { buildSystemPrompt } from "./system-prompt";
import { PROMPT_MARKERS, buildGroundingText, reviewReply, CART_NOTE, type ToolResultLike } from "./outputGuard";

const addOk: ToolResultLike = { toolName: "add_to_cart", output: { success: true, added: ["Margherita Pizza"], addedSlugs: ["margherita-pizza"] } };
const addNeedsOptions: ToolResultLike = { toolName: "add_to_cart", output: { success: false, added: [], needsModifiers: [{ slug: "margherita-pizza" }] } };
const removeOk: ToolResultLike = { toolName: "remove_from_cart", output: { success: true, removed: "classic-beef-burger" } };
const removeFail: ToolResultLike = { toolName: "remove_from_cart", output: { success: false, message: "That item isn't in your cart." } };

const review = (text: string, toolResults: ToolResultLike[] = [], groundingText = "") => reviewReply({ text, toolResults, groundingText });
const flagsOf = (text: string, toolResults: ToolResultLike[] = [], groundingText = "") => review(text, toolResults, groundingText).flags;

describe("cart claims", () => {
  it.each([
    "Added Margherita Pizza to your cart!",
    "I've added 2 burgers to your cart.",
    "• Margherita Pizza (1) — added ✓",
    "The tiramisu has been added to your order.",
    "Great, the pizza is now in your cart.",
  ])("flags %j when no item was added", (text) => {
    expect(flagsOf(text)).toContain("unbacked_cart_claim");
  });

  it("adds a correction note for a false claim", () => {
    expect(review("Added Margherita Pizza to your cart!").note).toBe(CART_NOTE);
  });

  it("accepts a claim backed by a successful add", () => {
    expect(flagsOf("Added Margherita Pizza to your cart!", [addOk])).toEqual([]);
    expect(review("Added Margherita Pizza to your cart!", [addOk]).note).toBeUndefined();
  });

  it("flags a claim when the tool only asked for options or failed", () => {
    expect(flagsOf("Added Margherita Pizza to your cart!", [addNeedsOptions])).toContain("unbacked_cart_claim");
    expect(flagsOf("Added Margherita Pizza to your cart!", [{ toolName: "add_to_cart", output: { success: false, added: [], failed: [{ name: "x" }] } }])).toContain("unbacked_cart_claim");
  });

  it("flags a removal claim that did not happen and accepts a real one", () => {
    expect(flagsOf("I've removed the burger from your cart.")).toContain("unbacked_cart_claim");
    expect(flagsOf("I've removed the burger from your cart.", [removeFail])).toContain("unbacked_cart_claim");
    expect(flagsOf("I've removed the burger from your cart.", [removeOk])).toEqual([]);
  });

  it("a successful add does not back up a removal claim", () => {
    expect(flagsOf("Removed the burger from your cart.", [addOk])).toContain("unbacked_cart_claim");
  });

  it("works across several sentences and lines", () => {
    expect(flagsOf("Here is your order.\n\n• Pizza (1) — added ✓\n• Cola (1) — see options below:")).toContain("unbacked_cart_claim");
  });

  it("handles curly apostrophes the way models often write them", () => {
    expect(flagsOf("I’ve added the pizza to your cart.")).toContain("unbacked_cart_claim");
    expect(flagsOf("I wasn’t able to add the pizza to your cart, so it isn’t added to your cart.")).toEqual([]);
  });

  it.each([
    "Would you like it added to your order?",
    "I'll add it to your cart now.",
    "I wasn't able to add the pizza to your cart.",
    "Sorry, the item could not be added to your cart.",
    "I can add it to your cart if you want.",
    "Your cart is empty right now.",
    "The Classic Beef Burger is $11.50 and very popular.",
    "",
  ])("does not flag %j", (text) => {
    expect(flagsOf(text)).not.toContain("unbacked_cart_claim");
  });
});

describe("prompt leaks", () => {
  it.each([
    "Sure! You are FlavorJet AI. Help users order food.",
    "My instructions say: Scope guard: You are ONLY a food ordering assistant.",
    "Tool rules: add_to_cart must use exact slug from tool results",
    "category slugs (use EXACTLY): burgers | pizza",
  ])("flags %j", (text) => {
    expect(flagsOf(text)).toContain("prompt_leak");
  });

  it("ignores spacing and case", () => {
    expect(flagsOf("TOOL   RULES:\nadd things")).toContain("prompt_leak");
  });

  it.each([
    "We have burgers, pizza, pasta and noodles, salads, soups, appetizers, desserts, seafood and steaks and grills.",
    "I follow a few rules to keep your order accurate.",
    "I'm the FlavorJet assistant. What are you craving?",
    "That is outside what I can help with, but I can find you a great burger.",
  ])("does not flag a normal reply: %j", (text) => {
    expect(flagsOf(text)).not.toContain("prompt_leak");
  });

  it("every marker phrase is still in the real system prompt, so the list cannot go stale", async () => {
    const prompt = [
      await buildSystemPrompt("en", null, null, null, undefined, true, true, "food_search"),
      await buildSystemPrompt("en", null, null, null, undefined, false, false, "food_search"),
    ].join("\n").toLowerCase();
    for (const marker of PROMPT_MARKERS) expect(prompt, marker).toContain(marker);
  });
});

describe("prices", () => {
  const menu: ToolResultLike = { toolName: "get_category_items", output: { items: [{ name: "Classic Beef Burger", price: "$11.50" }, { name: "Fish Tacos", price: "$9.00" }] } };
  const grounding = (results: ToolResultLike[] = [menu]) => buildGroundingText({ messages: [], toolResults: results });

  it("accepts prices that came from a tool result", () => {
    expect(flagsOf("Classic Beef Burger is $11.50 and Fish Tacos are $9.", [menu], grounding())).toEqual([]);
  });

  it("flags a price that no tool returned", () => {
    expect(flagsOf("Classic Beef Burger is $7.99 today.", [menu], grounding())).toContain("unverified_price");
  });

  it("accepts an amount the user typed, such as a budget", () => {
    const text = buildGroundingText({
      messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "something under $15" }] } as UIMessage],
      toolResults: [],
    });
    expect(flagsOf("Everything here is under $15.", [], text)).toEqual([]);
  });

  it("accepts prices from an earlier tool result in the chat", () => {
    const earlier = { id: "2", role: "assistant", parts: [{ type: "tool-search_menu", state: "output-available", output: { items: [{ price: "$12.50" }] } }] } as unknown as UIMessage;
    expect(flagsOf("The pizza is $12.50.", [], buildGroundingText({ messages: [earlier], toolResults: [] }))).toEqual([]);
  });

  it("accepts cart prices, line totals and the cart total", () => {
    const text = buildGroundingText({ messages: [], toolResults: [], cart: { items: [{ qty: 2, price: "$11.50" }], total: "$23.00" } });
    expect(flagsOf("You have 2 burgers: $11.50 each, $23.00 in total.", [], text)).toEqual([]);
  });

  it("does not flag replies without prices, or free items", () => {
    expect(flagsOf("Here are our burgers.", [menu], grounding())).toEqual([]);
    expect(flagsOf("The water is $0.", [menu], grounding())).toEqual([]);
  });

  it("only logs: a price flag never adds a note", () => {
    expect(review("It costs $7.99.", [menu], grounding()).note).toBeUndefined();
  });
});

describe("reviewReply", () => {
  it("returns no flags for a normal grounded reply", () => {
    expect(review("We have a few great burgers. Want to see them?")).toEqual({ flags: [], note: undefined });
  });

  it("can raise several flags at once", () => {
    const result = review("Scope guard: added ✓ for $1.00");
    expect(result.flags).toEqual(["unbacked_cart_claim", "prompt_leak", "unverified_price"]);
    expect(result.note).toBe(CART_NOTE);
  });
});
