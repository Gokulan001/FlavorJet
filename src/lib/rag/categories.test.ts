import { describe, expect, it } from "vitest";
import { MENU_CATEGORY_SLUGS, detectCategory } from "./categories";

describe("detectCategory", () => {
  it.each([
    ["warm soup for a cold day", "beverages"],
    ["any clam chowder?", "beverages"],
    ["pizza with pineapple", "pizza"],
    ["show me the burgers", "burgers"],
    ["a chicken sandwich", "burgers"],
    ["spaghetti carbonara", "pasta"],
    ["something with ramen", "asian"],
    ["chocolate dessert", "desserts"],
    ["fruit tart", "desserts"],
    ["seafood please", "seafood"],
  ])("maps %j to %s", (query, slug) => {
    expect(detectCategory(query)).toBe(slug);
  });

  it("does not filter on ingredients or cooking words", () => {
    expect(detectCategory("grilled chicken")).toBeNull();
    expect(detectCategory("vegetable noodles")).toBeNull();
    expect(detectCategory("something with shrimp")).toBeNull();
    expect(detectCategory("crab cakes")).toBeNull();
    expect(detectCategory("spicy but not too heavy")).toBeNull();
  });

  it("matches whole words only", () => {
    expect(detectCategory("what is a good starter")).toBe("appetizers");
    expect(detectCategory("dipping sauce on the side")).toBeNull();
    expect(detectCategory("pizzaiolo special")).toBeNull();
  });

  it("does not filter when the query names two categories", () => {
    expect(detectCategory("a pizza and a salad")).toBeNull();
    expect(detectCategory("soup then dessert")).toBeNull();
  });

  it("only returns known slugs", () => {
    for (const query of ["soup", "pizza", "burger", "pasta", "salad", "dessert", "seafood", "starter", "ramen"]) {
      expect(MENU_CATEGORY_SLUGS).toContain(detectCategory(query));
    }
  });
});
