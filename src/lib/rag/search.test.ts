import { beforeEach, describe, expect, it, vi } from "vitest";

const { searchSimilar, getMenuItemsByIds } = vi.hoisted(() => ({
  searchSimilar: vi.fn(),
  getMenuItemsByIds: vi.fn(),
}));

vi.mock("./embeddings", () => ({ embedText: vi.fn(async () => [0.1, 0.2]) }));
vi.mock("./pinecone", () => ({ searchSimilar }));
vi.mock("./rerank", () => ({ isRerankEnabled: () => false, rerankItems: vi.fn() }));
vi.mock("@/lib/supabase/queries/menu", () => ({ getMenuItemsByIds }));

import { semanticSearch } from "./search";

const filterSent = () => searchSimilar.mock.calls[0][2];

describe("semanticSearch dietary filter", () => {
  beforeEach(() => {
    searchSimilar.mockReset().mockResolvedValue([{ id: "1", score: 0.9, metadata: {} }]);
    getMenuItemsByIds.mockReset().mockResolvedValue([{ id: 1, name: "Lentil Soup", categorySlug: "beverages", price: "$11.50" }]);
  });

  it("sends no filter when nothing dietary is asked", async () => {
    await semanticSearch("soup", 4);
    expect(filterSent()).toBeUndefined();

    searchSimilar.mockClear();
    await semanticSearch("soup", 4, undefined, { vegan: false, vegetarian: false, glutenFree: false });
    expect(filterSent()).toBeUndefined();
  });

  it("filters on the stored flags", async () => {
    await semanticSearch("soup", 4, undefined, { vegetarian: true, glutenFree: true });
    expect(filterSent()).toEqual({ is_vegetarian: { $eq: true }, is_gluten_free: { $eq: true } });
  });

  it("sends only the vegan flag when both vegan and vegetarian are set", async () => {
    await semanticSearch("soup", 4, undefined, { vegan: true, vegetarian: true });
    expect(filterSent()).toEqual({ is_vegan: { $eq: true } });
  });

  it("still returns the matching items", async () => {
    const results = await semanticSearch("soup", 4, undefined, { vegan: true });
    expect(results.map((r) => r.name)).toEqual(["Lentil Soup"]);
  });
});
