// Category slugs as stored in Supabase (soups are filed under "beverages").
export const MENU_CATEGORY_SLUGS = [
  "burgers",
  "pizza",
  "pasta",
  "salads",
  "beverages",
  "appetizers",
  "desserts",
  "seafood",
  "asian",
] as const;

// Words that name a category. Ingredients such as "shrimp", "fish" or "chicken" are left out
// on purpose: those items live in several categories.
const CATEGORY_KEYWORDS: Record<(typeof MENU_CATEGORY_SLUGS)[number], string[]> = {
  burgers: ["burger", "burgers", "sandwich", "sandwiches", "wrap", "wraps", "taco", "tacos", "patty"],
  pizza: ["pizza", "pizzas", "margherita", "pepperoni", "hawaiian"],
  pasta: ["pasta", "pastas", "spaghetti", "carbonara", "fettuccine", "penne", "linguine", "risotto", "alfredo", "arrabiata", "lo mein"],
  salads: ["salad", "salads", "caesar"],
  beverages: ["soup", "soups", "chowder", "bisque"],
  appetizers: ["appetizer", "appetizers", "starter", "starters", "poppers", "bruschetta", "dip", "onion rings", "spring rolls", "wings"],
  desserts: ["dessert", "desserts", "tiramisu", "cheesecake", "cupcake", "cupcakes", "creme brulee", "lava cake", "tart", "tarts", "pudding", "ice cream"],
  seafood: ["seafood", "lobster", "paella", "scampi"],
  asian: ["asian", "ramen", "pho", "pad thai", "sushi", "teriyaki", "kung pao"],
};

const CATEGORY_PATTERNS = Object.entries(CATEGORY_KEYWORDS).map(
  ([slug, words]) => [slug, new RegExp(`\\b(?:${words.join("|")})\\b`)] as const
);

// Returns a category slug only when the query names exactly one category.
// "pizza and a salad" names two, so nothing is filtered.
export function detectCategory(query: string): string | null {
  const text = query.toLowerCase();
  const matched = CATEGORY_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([slug]) => slug);
  return matched.length === 1 ? matched[0] : null;
}
