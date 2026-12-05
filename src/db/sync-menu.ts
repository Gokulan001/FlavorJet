// Copies the menu from Supabase (source of truth) into the local SQLite database.
// Run with: npm run db:sync-menu           (add -- --dry-run to preview without changing anything)
import Database from "better-sqlite3";
import path from "path";
import { supabaseServer } from "@/lib/supabase/server";
import { syncMenu, type SourceCategory, type SourceItem } from "./menu-sync";

async function main() {
  const dryRun = process.argv.includes("--dry-run");

  const [categories, items] = await Promise.all([
    supabaseServer.from("categories").select("*").order("display_order"),
    supabaseServer.from("menu_items").select("*").order("id"),
  ]);
  if (categories.error) throw categories.error;
  if (items.error) throw items.error;

  const dbPath = process.env.FLAVORJET_DB_PATH || path.join(process.cwd(), "data", "flavorjet.db");
  const sqlite = new Database(dbPath);
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");

  const summary = syncMenu(
    sqlite,
    { categories: categories.data as SourceCategory[], items: items.data as SourceItem[] },
    { dryRun }
  );
  sqlite.close();

  console.log(`${dryRun ? "Dry run, nothing changed. " : ""}Menu synced into ${dbPath}`);
  console.log("Categories:", summary.categories);
  console.log("Items:     ", summary.items);
  if (summary.keptCategories.length > 0) {
    console.log(`Kept because past orders use their items: ${summary.keptCategories.join(", ")}`);
  }
}

main().catch((error) => {
  console.error("Menu sync failed:", error);
  process.exit(1);
});
