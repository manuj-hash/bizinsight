-- Older Supabase projects automatically granted the API service role table
-- privileges. Fresh projects may not. Grant only the operations used by the
-- existing trusted backend; leave anon/authenticated and RLS unchanged.
BEGIN;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT,INSERT,UPDATE ON public.profiles,public.products,public.customers,public.orders,
 public.departments,public.company_preferences,public.employee_compensation TO service_role;
GRANT SELECT,INSERT ON public.order_items TO service_role;
GRANT SELECT ON public.inventory_movements TO service_role;
COMMIT;
