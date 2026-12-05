// @vitest-environment node
// Live check of menu search with and without reranking. Run with: npm run eval:rerank
// Needs the Pinecone, Supabase and embedding keys in .env.local. Each query uses one rerank request
// (the Pinecone plan has a monthly limit), so the file is skipped unless RERANK_EVAL=1.
import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));

const MODEL_UNDER_TEST = process.env.RERANK_MODEL;

interface Case {
  query: string;
  relevant: string[]; // names that are a correct answer
  hard?: boolean; // vague, negated or indirect wording
}

const CASES: Case[] = [
  { query: "warm soup for a cold day", relevant: ["Tomato Basil Soup", "Chicken Noodle Soup", "Minestrone Soup", "Lentil Soup", "Spicy Pumpkin Soup", "Clam Chowder"] },
  { query: "creamy Italian dessert with coffee", relevant: ["Tiramisu"] },
  { query: "something with chickpeas", relevant: ["Mediterranean Chickpea Salad"] },
  { query: "a dish with shrimp", relevant: ["Shrimp Cocktail", "Shrimp Alfredo Pasta", "Shrimp Scampi"] },
  { query: "sweet and savory glazed chicken", relevant: ["Chicken Teriyaki"] },
  { query: "crispy fried snack to share", relevant: ["Crispy Onion Rings", "Stuffed Jalapeno Poppers", "Vegetable Spring Rolls"] },
  { query: "pizza with ham and fruit", relevant: ["Hawaiian Pizza"] },
  { query: "beef broth with rice noodles", relevant: ["Pho"] },
  { query: "a burger without meat", relevant: ["Vegetarian Portobello Burger", "Spicy Black Bean Burger"] },
  { query: "a rich chocolate treat", relevant: ["Chocolate Lava Cake"] },
  { query: "stir fried chicken with peanuts and chilies", relevant: ["Kung Pao Chicken"] },
  { query: "Italian pasta with eggs and bacon", relevant: ["Spaghetti Carbonara"] },
  { query: "battered fish with fries", relevant: ["Fish and Chips"] },
  { query: "Spanish rice dish with seafood", relevant: ["Paella"] },
  { query: "something with mushrooms", relevant: ["Mushroom Risotto", "Vegetarian Portobello Burger"] },
  { query: "a wrap with turkey", relevant: ["Turkey and Avocado Wrap"] },
  { query: "pasta that is not spicy", relevant: ["Spaghetti Carbonara", "Shrimp Alfredo Pasta", "Mushroom Risotto", "Linguine", "Vegetable Lo Mein"], hard: true },
  { query: "something filling and meaty", relevant: ["Classic Beef Burger", "Supreme Meat Lovers Pizza", "Pepperoni Pizza", "Spaghetti Carbonara"], hard: true },
  { query: "a light starter before dinner", relevant: ["Caprese Bruschetta", "Shrimp Cocktail", "Vegetable Spring Rolls"], hard: true },
  { query: "I want to eat healthy", relevant: ["Mediterranean Chickpea Salad", "Fruit and Nut Salad", "Greek Salad", "Grilled Salmon", "Lentil Soup"], hard: true },
  { query: "comfort food for a rainy day", relevant: ["Chicken Noodle Soup", "Tomato Basil Soup", "Spaghetti Carbonara", "Classic Beef Burger", "Clam Chowder", "Mushroom Risotto", "Minestrone Soup"], hard: true },
  { query: "something sweet but not chocolate", relevant: ["New York Cheesecake", "Fruit Tart", "Creme Brulee", "Tiramisu", "Red Velvet Cupcake"], hard: true },
  { query: "seafood without shellfish", relevant: ["Grilled Salmon", "Fish and Chips"], hard: true },
  { query: "a dish for someone who loves heat", relevant: ["Kung Pao Chicken", "Penne Arrabiata", "Stuffed Jalapeno Poppers", "Spicy Pumpkin Soup", "Spicy Black Bean Burger"], hard: true },
  { query: "vegetarian main course", relevant: ["Vegetarian Portobello Burger", "Vegetarian Supreme Pizza", "Mushroom Risotto", "Spicy Black Bean Burger", "Vegetable Lo Mein", "Penne Arrabiata"], hard: true },
  { query: "Japanese food", relevant: ["Sushi Rolls", "Chicken Teriyaki", "Miso Ramen"], hard: true },
];

interface Scores {
  hit1: number;
  hit3: number;
  mrr: number;
}

function score(names: string[], relevant: string[]): Scores {
  const first = names.findIndex((name) => relevant.includes(name));
  return {
    hit1: first === 0 ? 1 : 0,
    hit3: first >= 0 && first < 3 ? 1 : 0,
    mrr: first >= 0 ? 1 / (first + 1) : 0,
  };
}

// Loaded here because importing them creates the Pinecone client, which needs the API key
async function run(rerank: boolean): Promise<string[][]> {
  const { semanticSearch } = await import("./search");
  const { isRerankEnabled, resetRerankState } = await import("./rerank");
  resetRerankState();
  if (!rerank) process.env.RERANK_MODEL = "off";
  else if (MODEL_UNDER_TEST === undefined) delete process.env.RERANK_MODEL;
  else process.env.RERANK_MODEL = MODEL_UNDER_TEST;

  const rows: string[][] = [];
  for (const { query } of CASES) {
    const results = await semanticSearch(query, 6);
    rows.push(results.map((r) => r.name));
  }
  if (rerank) expect(isRerankEnabled(), "reranking failed during the run, results are not valid").toBe(true);
  return rows;
}

function total(rows: string[][], hard: boolean): { n: number } & Scores {
  const sum = { n: 0, hit1: 0, hit3: 0, mrr: 0 };
  rows.forEach((names, i) => {
    if (Boolean(CASES[i].hard) !== hard) return;
    const s = score(names, CASES[i].relevant);
    sum.n += 1;
    sum.hit1 += s.hit1;
    sum.hit3 += s.hit3;
    sum.mrr += s.mrr;
  });
  return sum;
}

function summary(label: string, before: string[][], after: string[][], hard: boolean): string {
  const b = total(before, hard);
  const a = total(after, hard);
  const pct = (x: number, n: number) => `${Math.round((x / n) * 100)}%`;
  return [
    `${label} (${b.n} queries)`,
    `  top-1 correct:  ${pct(b.hit1, b.n)} -> ${pct(a.hit1, a.n)}`,
    `  top-3 contains: ${pct(b.hit3, b.n)} -> ${pct(a.hit3, a.n)}`,
    `  mean reciprocal rank: ${(b.mrr / b.n).toFixed(2)} -> ${(a.mrr / a.n).toFixed(2)}`,
  ].join("\n");
}

describe.skipIf(!process.env.RERANK_EVAL)("search quality with and without reranking", () => {
  it("compares both orderings on labelled queries", { timeout: 180_000 }, async () => {
    const before = await run(false);
    const after = await run(true);

    const lines = CASES.map((c, i) => {
      const b = score(before[i], c.relevant);
      const a = score(after[i], c.relevant);
      const mark = a.mrr > b.mrr ? "better" : a.mrr < b.mrr ? "worse " : "same  ";
      return `${mark} | ${c.query}\n         before: ${before[i].slice(0, 3).join(", ")}\n         after:  ${after[i].slice(0, 3).join(", ")}`;
    });
    console.info(
      ["", ...lines, "", summary("direct queries", before, after, false), summary("vague or negated queries", before, after, true)].join("\n")
    );

    for (const rows of [before, after]) for (const names of rows) expect(names.length).toBeGreaterThan(0);
  });
});
