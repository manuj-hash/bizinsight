-- Keep purchase costs behind explicit server-side inventory/report authorization.
BEGIN;
REVOKE SELECT ON public.products FROM PUBLIC,anon,authenticated;
GRANT SELECT (id,sku,name,description,category,price,stock_quantity,reorder_level,is_active,created_at,updated_at)
ON public.products TO authenticated;
COMMIT;
