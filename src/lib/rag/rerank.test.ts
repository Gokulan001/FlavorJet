import { beforeEach, describe, expect, it, vi } from "vitest";

const { rerankMock } = vi.hoisted(() => ({ rerankMock: vi.fn() }));
vi.mock("./pinecone", () => ({ pc: { inference: { rerank: rerankMock } } }));

import { isRerankEnabled, itemToDocument, rerankItems, resetRerankState, type Rerankable } from "./rerank";

function item(id: number, name: string): Rerankable {
  return { id, name, description: `${name} description`, category: "burgers" };
}

const items = [item(1, "A"), item(2, "B"), item(3, "C")];
const ids = (list: Rerankable[]) => list.map((i) => i.id);

describe("rerankItems", () => {
  beforeEach(() => {
    rerankMock.mockReset();
    resetRerankState();
    delete process.env.RERANK_MODEL;
  });

  it("orders items by the reranker and sends one document per item", async () => {
    rerankMock.mockResolvedValue({ data: [{ index: 2 }, { index: 0 }, { index: 1 }] });
    const result = await rerankItems("spicy", items, 3);
    expect(ids(result)).toEqual([3, 1, 2]);
    const call = rerankMock.mock.calls[0][0];
    expect(call.model).toBe("pinecone-rerank-v0");
    expect(call.documents).toHaveLength(3);
    expect(call.topN).toBe(3);
  });

  it("keeps items the reranker did not return, after the ranked ones", async () => {
    rerankMock.mockResolvedValue({ data: [{ index: 1 }] });
    expect(ids(await rerankItems("spicy", items, 1))).toEqual([2, 1, 3]);
  });

  it("keeps the original order and pauses after an error", async () => {
    rerankMock.mockRejectedValue(new Error("quota reached"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(ids(await rerankItems("spicy", items, 3))).toEqual([1, 2, 3]);
    expect(isRerankEnabled()).toBe(false);

    expect(ids(await rerankItems("other", items, 3))).toEqual([1, 2, 3]);
    expect(rerankMock).toHaveBeenCalledTimes(1);
  });

  it("does nothing when switched off or with fewer than two items", async () => {
    process.env.RERANK_MODEL = "off";
    expect(isRerankEnabled()).toBe(false);
    expect(ids(await rerankItems("spicy", items, 3))).toEqual([1, 2, 3]);

    delete process.env.RERANK_MODEL;
    expect(await rerankItems("spicy", [items[0]], 1)).toEqual([items[0]]);
    expect(rerankMock).not.toHaveBeenCalled();
  });

  it("uses the default model when RERANK_MODEL is empty", async () => {
    process.env.RERANK_MODEL = "";
    expect(isRerankEnabled()).toBe(true);
    rerankMock.mockResolvedValue({ data: [{ index: 0 }] });
    await rerankItems("spicy", items, 1);
    expect(rerankMock.mock.calls[0][0].model).toBe("pinecone-rerank-v0");
  });

  it("reuses a recent result for the same query and candidates", async () => {
    rerankMock.mockResolvedValue({ data: [{ index: 1 }, { index: 0 }, { index: 2 }] });
    await rerankItems("Spicy ", items, 3);
    const again = await rerankItems("spicy", [...items].reverse(), 3);
    expect(ids(again)).toEqual([2, 1, 3]);
    expect(rerankMock).toHaveBeenCalledTimes(1);
  });
});

describe("itemToDocument", () => {
  it("joins the name, description and category", () => {
    expect(itemToDocument(item(1, "Burger"))).toBe("Burger: Burger description (burgers)");
  });
});
