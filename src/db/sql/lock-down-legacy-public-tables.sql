-- One-off hardening for the legacy tables in the Supabase public schema.
-- Applied once to the live project. A fresh project does not have these tables.
--
-- The tables below hold old copies of user data (including password hashes) and were
-- readable and writable with the public anon key because row level security was off.
-- The app does not use them: it reads and writes the flavorjet schema over a direct
-- database connection, and the menu through the service role key. Both bypass RLS.

-- User data: RLS on, no policies, so the anon and authenticated roles see nothing.
ALTER TABLE IF EXISTS public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.order_item_modifiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.cart_item_modifiers ENABLE ROW LEVEL SECURITY;

-- Menu tables: public read only, the same as menu_items and categories already have.
ALTER TABLE IF EXISTS public.modifier_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.modifiers ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF to_regclass('public.modifier_groups') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'modifier_groups') THEN
    CREATE POLICY "Public read" ON public.modifier_groups FOR SELECT TO public USING (true);
  END IF;
  IF to_regclass('public.modifiers') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'modifiers') THEN
    CREATE POLICY "Public read" ON public.modifiers FOR SELECT TO public USING (true);
  END IF;
END $$;
