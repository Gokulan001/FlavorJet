import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { supabaseServer } from "@/lib/supabase/server";
import { embedBatch } from "./embeddings";
import { upsertVectors } from "./pinecone";

const fetchMenuItems = async () => {
  const { data, error } = await supabaseServer.from("menu_items").select("*, categories(slug)");
  if (error) {
    console.error("Error fetching menu items:", error);
    throw error;
  }
  return data;
};

export const seedVectors = async () => {
  try {
    const items = await fetchMenuItems();
    const descriptions = items.map((item) => {
      const dietaryFlags = [
        item.is_vegetarian ? "vegetarian" : null,
        item.is_vegan ? "vegan" : null,
        item.is_gluten_free ? "gluten-free" : null,
      ]
        .filter(Boolean)
        .join(", ");
      return `${item.name}: ${item.description} (${dietaryFlags})`;
    });

    const embeddings = await embedBatch(descriptions);

    const records = items.map((item, idx) => ({
      id: String(item.id),
      values: embeddings[idx],
      metadata: {
        name: item.name,
        category_id: item.category_id,
        category: item.categories?.slug ?? "",
        price: item.price,
        is_vegetarian: item.is_vegetarian,
        is_vegan: item.is_vegan,
        is_gluten_free: item.is_gluten_free,
        is_spicy: item.is_spicy,
        allergens: item.allergens,
      },
    }));

    await upsertVectors(records);

    console.log("✅ Vectors seeded successfully");
  } catch (error) {
    console.error("❌ Error seeding vectors:", error);
    throw error;
  }
};

// Run the seed script directly
seedVectors()
  .then(() => {
    console.log("Done!");
    process.exit(0);
  })
  .catch((error) => {
    console.error("Failed:", error);
    process.exit(1);
  });
