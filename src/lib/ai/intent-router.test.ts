import { describe, it, expect } from "vitest";
import { detectIntent, getToolsForIntent } from "./intent-router";

const allTools = Object.fromEntries(
  [
    "search_menu",
    "get_items_by_name",
    "get_category_items",
    "get_popular_items",
    "get_dietary_guide",
    "get_modifiers",
    "add_to_cart",
    "remove_from_cart",
    "get_restaurant_info",
    "get_order_history",
  ].map((name) => [name, {}]),
);
const toolsFor = (text: string) => Object.keys(getToolsForIntent(detectIntent(text), allTools));

describe("detectIntent: adding to the cart", () => {
  it.each([
    "add a margherita pizza to my cart",
    "Add 2 burgers to my cart please",
    "put a tiramisu in my cart",
    "can you add the fish tacos to the cart",
    "add this to my order",
  ])("routes '%s' to ordering so add_to_cart is available", (text) => {
    expect(detectIntent(text)).toBe("direct_order");
    expect(toolsFor(text)).toContain("add_to_cart");
  });

  it("can still remove an item in the same message", () => {
    const text = "remove the burger from my cart and add a pizza to my cart";
    expect(detectIntent(text)).toBe("direct_order");
    expect(toolsFor(text)).toEqual(expect.arrayContaining(["add_to_cart", "remove_from_cart"]));
  });

  it("gives ordering requests without the word cart the remove tool as well", () => {
    expect(toolsFor("I want 2 pizzas and remove the burger")).toContain("remove_from_cart");
  });
});

describe("detectIntent: other cart messages are unchanged", () => {
  it.each([
    "remove the burger from my cart",
    "clear my cart",
    "show my cart",
    "what's in my cart",
    "view cart",
  ])("keeps '%s' as a cart action", (text) => {
    expect(detectIntent(text)).toBe("cart_action");
  });

  it("a cart action can remove items", () => {
    expect(toolsFor("clear my cart")).toEqual(["remove_from_cart"]);
  });
});

describe("detectIntent: everything else", () => {
  it.each([
    ["hello", "chitchat"],
    ["what are your opening hours", "info"],
    ["reorder my usual", "reorder"],
    ["show my recent orders", "reorder"],
    ["what did I order last week", "reorder"],
    ["any promotions today", "info"],
    ["do you have any deals or discounts", "info"],
    ["clear my orders from the cart", "cart_action"],
    ["show me vegan options", "dietary_search"],
    ["what is popular right now", "popular_browse"],
    ["show me the pizza menu", "category_browse"],
    ["something spicy and light", "food_search"],
    ["I want 3 tacos", "direct_order"],
  ])("'%s' is %s", (text, intent) => {
    expect(detectIntent(text)).toBe(intent);
  });

  it("any message with an image is an image intent", () => {
    expect(detectIntent("do you have this?", true)).toBe("image");
  });
});
