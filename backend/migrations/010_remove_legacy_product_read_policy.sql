-- Review-only migration. Requires the permission-aware policy from 006.
-- PostgreSQL permissive policies are OR-combined. The residual policy from
-- migration 001 allows unpermissioned Staff to read products.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename = 'products'
      AND policyname = 'Permissioned users read products'
      AND cmd = 'SELECT'
  ) THEN
    RAISE EXCEPTION 'Install and verify permission-aware migration 006 first';
  END IF;
END;
$$;
DROP POLICY IF EXISTS "Staff and admins read products" ON public.products;
COMMIT;
