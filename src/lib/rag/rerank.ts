import { pc } from "./pinecone";

// Second pass over search candidates: a reranking model reads the query together
// with each item and orders them by relevance. Any failure keeps the original order.

export interface Rerankable {
  id: number;
  name: string;
  description: string;
  category: string;
}

const DEFAULT_MODEL = "pinecone-rerank-v0";
const TIMEOUT_MS = 3000;
const PAUSE_MS = 10 * 60 * 1000; // after an error (for example the monthly quota) skip reranking for a while
const CACHE_TTL = 5 * 60 * 1000;
const CACHE_MAX = 100;

const cache = new Map<string, { ids: number[]; ts: number }>();
let pausedUntil = 0;

// RERANK_MODEL=off turns the step off; empty or unset uses the default
function getModel(): string | null {
  const model = process.env.RERANK_MODEL?.trim() || DEFAULT_MODEL;
  return model.toLowerCase() === "off" ? null : model;
}

export function isRerankEnabled(): boolean {
  return getModel() !== null && Date.now() >= pausedUntil;
}

export function itemToDocument(item: Rerankable): string {
  return `${item.name}: ${item.description} (${item.category})`;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`rerank timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}

function reorder<T extends Rerankable>(items: T[], ids: number[]): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const ordered = ids.map((id) => byId.get(id)).filter((item): item is T => item !== undefined);
  const seen = new Set(ordered.map((item) => item.id));
  return [...ordered, ...items.filter((item) => !seen.has(item.id))];
}

export async function rerankItems<T extends Rerankable>(
  query: string,
  items: T[],
  topN: number
): Promise<T[]> {
  const model = getModel();
  if (!model || Date.now() < pausedUntil || items.length < 2) return items;

  const key = `${query.trim().toLowerCase()}|${items.map((i) => i.id).sort((a, b) => a - b).join(",")}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL) return reorder(items, cached.ids);

  try {
    const response = await withTimeout(
      pc.inference.rerank({
        model,
        query,
        documents: items.map((item) => ({ text: itemToDocument(item) })),
        topN: Math.min(topN, items.length),
        returnDocuments: false,
      }),
      TIMEOUT_MS
    );

    const ids = response.data.map((row) => items[row.index]?.id).filter((id): id is number => id !== undefined);
    if (ids.length === 0) return items;

    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(key, { ids, ts: Date.now() });
    return reorder(items, ids);
  } catch (error) {
    pausedUntil = Date.now() + PAUSE_MS;
    console.error("[rerank] failed, keeping the original order:", error instanceof Error ? error.message : error);
    return items;
  }
}

export function resetRerankState() {
  cache.clear();
  pausedUntil = 0;
}
