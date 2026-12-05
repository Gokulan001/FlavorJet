import { embedText } from "./embeddings";
import { searchSimilar } from "./pinecone";
import { detectCategory } from "./categories";
import { isRerankEnabled, rerankItems } from "./rerank";
import { getMenuItemsByIds } from "@/lib/supabase/queries/menu";
import type { MenuItemResult } from "@/lib/supabase/queries/menu";

// ── Types ────────────────────────────────────────────────────────────────────

export interface SearchResult extends MenuItemResult {
  score: number; // Pinecone similarity score (0-1)
}

const MAX_CANDIDATES = 50;

export interface PriceFilter {
  maxDollars?: number; // e.g. 12 for "under $12"
  minDollars?: number; // e.g. 20 for "over $20"
}

export interface DietaryFilter {
  vegan?: boolean;
  vegetarian?: boolean;
  glutenFree?: boolean;
}

// Dietary flags are stored on every vector, so Pinecone can filter before it ranks.
// Vegan already implies vegetarian, so only one of the two is sent.
function toMetadataFilter(dietary?: DietaryFilter): Record<string, unknown> | undefined {
  if (!dietary) return undefined;
  const filter: Record<string, unknown> = {};
  if (dietary.vegan) filter.is_vegan = { $eq: true };
  else if (dietary.vegetarian) filter.is_vegetarian = { $eq: true };
  if (dietary.glutenFree) filter.is_gluten_free = { $eq: true };
  return Object.keys(filter).length > 0 ? filter : undefined;
}

// ── Semantic Search Pipeline ─────────────────────────────────────────────────
// 1. Embed the user's query with gemini-embedding-001
// 2. Search Pinecone for similar menu item vectors
// 3. Enrich top results with live Supabase data (price, availability, full details)
// 4. Optionally filter by price (in-memory, parses "$12.99" format)
// 5. Rerank the remaining candidates against the query (falls back to similarity order)
// 6. Return the top results

export async function semanticSearch(
  query: string,
  topK: number = 6,
  priceFilter?: PriceFilter,
  dietary?: DietaryFilter
): Promise<SearchResult[]> {
  try {
    // Fetch more items when price-filtering so we have enough after filtering
    const baseK = priceFilter ? Math.max(topK * 2, 12) : topK;
    // The reranker needs a wider candidate pool to have something to reorder
    const rerank = isRerankEnabled();
    const fetchK = rerank ? Math.min(Math.max(topK * 3, 20, baseK), MAX_CANDIDATES) : baseK;

    // Step 1: Embed the query (use RETRIEVAL_QUERY task type for search queries)
    const queryVector = await embedText(query);

    // Step 2: Search Pinecone for similar vectors
    const matches = await searchSimilar(queryVector, fetchK, toMetadataFilter(dietary));

    if (matches.length === 0) return [];

    // Step 3: Extract Supabase IDs from Pinecone results
    const supabaseIds = matches
      .map((m) => parseInt(m.id))
      .filter((id) => !isNaN(id));

    if (supabaseIds.length === 0) return [];

    // Step 4: Enrich with live Supabase data
    const enrichedItems = await getMenuItemsByIds(supabaseIds);

    // Step 5: Merge Pinecone scores with Supabase data, maintain score order
    const scoreMap = new Map(matches.map((m) => [parseInt(m.id), m.score ?? 0]));

    let results: SearchResult[] = enrichedItems
      .map((item) => ({
        ...item,
        score: scoreMap.get(item.id) ?? 0,
      }))
      .sort((a, b) => b.score - a.score);

    // Step 6: Smart category filtering (if user mentioned a specific category)
    const detectedCategory = detectCategory(query);
    if (detectedCategory) {
      results = results.filter((item) =>
        item.categorySlug.toLowerCase() === detectedCategory.toLowerCase()
      );
      console.log(`[search_menu] Category filter applied: "${detectedCategory}" (${results.length} items)`);
    }

    // Step 7: In-memory price filtering (Supabase price is a formatted string e.g. "$12.99")
    if (priceFilter) {
      results = results.filter((item) => {
        const price = parseFloat(item.price.replace(/[^0-9.]/g, ""));
        if (isNaN(price)) return true; // Keep items with unparseable prices
        if (priceFilter.maxDollars !== undefined && price > priceFilter.maxDollars) return false;
        if (priceFilter.minDollars !== undefined && price < priceFilter.minDollars) return false;
        return true;
      });
    }

    if (rerank) results = await rerankItems(query, results, topK);

    return results.slice(0, topK);
  } catch (error) {
    console.error("[RAG Search] Error:", error);
    return [];
  }
}
