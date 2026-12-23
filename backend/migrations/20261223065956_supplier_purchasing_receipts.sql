-- Supplier directory and physical purchase receipts. Supplier payment and costing
-- reconciliation are separate workflows; receiving stock does not imply payment.
BEGIN;
INSERT INTO public.permission_catalog(code,module_key,label,description,sort_order) VALUES
('purchasing.view','purchasing','View Purchasing','View supplier contacts, purchase orders and receiving history',120),
('suppliers.manage','purchasing','Manage Suppliers','Create, edit and archive supplier profiles',121),
('purchasing.create','purchasing','Create Purchase Orders','Record ordered quantities and agreed unit costs',122),
('purchasing.receive','purchasing','Receive Purchase Stock','Receive actual quantities into the stock ledger',123),
('purchasing.cancel','purchasing','Cancel Purchase Orders','Cancel unreceived quantities with a reason',124);
CREATE TABLE public.suppliers(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),code text NOT NULL UNIQUE CHECK(char_length(code) BETWEEN 1 AND 60),
 name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 150),
 email text CHECK(char_length(email)<=254),phone text CHECK(char_length(phone)<=40),address text CHECK(char_length(address)<=500),
 active boolean NOT NULL DEFAULT true,created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(),updated_by uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.purchase_orders(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),number text NOT NULL UNIQUE,
 supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','partially_received','received','cancelled')),
 request_key uuid NOT NULL,request_items jsonb NOT NULL,notes text CHECK(char_length(notes)<=500),
 created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,created_at timestamptz NOT NULL DEFAULT now(),
 cancelled_by uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,cancelled_at timestamptz,cancel_reason text,
 UNIQUE(created_by,request_key),
 CHECK((status='cancelled' AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL AND char_length(btrim(cancel_reason)) BETWEEN 1 AND 250)
 OR(status<>'cancelled' AND cancelled_by IS NULL AND cancelled_at IS NULL AND cancel_reason IS NULL))
);
CREATE TABLE public.purchase_order_items(
 order_id uuid NOT NULL REFERENCES public.purchase_orders(id) ON DELETE RESTRICT,
 product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,quantity integer NOT NULL CHECK(quantity>0),
 unit_cost numeric(14,2) NOT NULL CHECK(unit_cost>=0 AND unit_cost<1000000000000),
 received_quantity integer NOT NULL DEFAULT 0 CHECK(received_quantity BETWEEN 0 AND quantity),
 PRIMARY KEY(order_id,product_id)
);
CREATE TABLE public.purchase_receipts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),number text NOT NULL UNIQUE,
 order_id uuid NOT NULL REFERENCES public.purchase_orders(id) ON DELETE RESTRICT,
 request_key uuid NOT NULL,request_items jsonb NOT NULL,reference text CHECK(char_length(reference)<=120),
 created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(created_by,request_key)
);
CREATE TABLE public.purchase_receipt_items(
 receipt_id uuid REFERENCES public.purchase_receipts(id) ON DELETE RESTRICT,
 product_id uuid REFERENCES public.products(id) ON DELETE RESTRICT,
 quantity integer NOT NULL CHECK(quantity>0),PRIMARY KEY(receipt_id,product_id)
);
CREATE INDEX purchase_orders_supplier_idx ON public.purchase_orders(supplier_id);
CREATE INDEX purchase_order_items_product_idx ON public.purchase_order_items(product_id);
CREATE INDEX purchase_receipts_order_idx ON public.purchase_receipts(order_id,created_at DESC);
CREATE INDEX purchase_receipt_items_product_idx ON public.purchase_receipt_items(product_id);
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_receipt_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.suppliers,public.purchase_orders,public.purchase_order_items,public.purchase_receipts,public.purchase_receipt_items FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.suppliers,public.purchase_orders,public.purchase_order_items,public.purchase_receipts,public.purchase_receipt_items TO service_role;
GRANT UPDATE(name,email,phone,address,active,updated_by,updated_at) ON public.suppliers TO service_role;
GRANT UPDATE(status,cancelled_by,cancelled_at,cancel_reason) ON public.purchase_orders TO service_role;
GRANT UPDATE(received_quantity) ON public.purchase_order_items TO service_role;

CREATE FUNCTION public.save_bizinsight_supplier(p_actor uuid,p_id uuid,p_code text,p_name text,p_email text,p_phone text,p_address text,p_active boolean)
RETURNS public.suppliers LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE saved public.suppliers%ROWTYPE;
BEGIN
 IF NOT private.finance_allowed(p_actor,'suppliers.manage') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Supplier management permission required'; END IF;
 IF p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 150 OR char_length(p_email)>254 OR char_length(p_phone)>40 OR char_length(p_address)>500 OR p_active IS NULL THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid supplier details'; END IF;
 IF p_id IS NULL THEN
  IF p_code IS NULL OR char_length(btrim(p_code)) NOT BETWEEN 1 AND 60 OR NOT p_active THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Active supplier and code required'; END IF;
  INSERT INTO public.suppliers(code,name,email,phone,address,created_by) VALUES(upper(btrim(p_code)),btrim(p_name),p_email,p_phone,p_address,p_actor) RETURNING * INTO saved;
 ELSE
  UPDATE public.suppliers SET name=btrim(p_name),email=p_email,phone=p_phone,address=p_address,active=p_active,updated_by=p_actor,updated_at=now()
   WHERE id=p_id RETURNING * INTO saved;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Supplier not found'; END IF;
 END IF;
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.save_bizinsight_supplier(uuid,uuid,text,text,text,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_bizinsight_supplier(uuid,uuid,text,text,text,text,text,boolean) TO service_role;

CREATE FUNCTION public.create_purchase_order(p_actor uuid,p_key uuid,p_supplier uuid,p_items jsonb,p_notes text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE saved public.purchase_orders%ROWTYPE; item record; new_id uuid:=gen_random_uuid(); normalized jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'purchasing.create') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Purchase creation permission required'; END IF;
 IF p_key IS NULL OR p_supplier IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array'
   OR char_length(p_notes)>500 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid purchase order'; END IF;
 IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Select 1–100 products'; END IF;
 SELECT jsonb_agg(value ORDER BY value->>'product_id') INTO normalized FROM jsonb_array_elements(p_items);
 PERFORM pg_advisory_xact_lock(hashtextextended('purchase-order:'||p_actor::text||':'||p_key::text,0));
 SELECT * INTO saved FROM public.purchase_orders WHERE created_by=p_actor AND request_key=p_key;
 IF FOUND THEN
  IF (saved.supplier_id,saved.request_items,saved.notes) IS DISTINCT FROM (p_supplier,normalized,p_notes) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Purchase request key conflict'; END IF;
  RETURN saved.id;
 END IF;
 PERFORM 1 FROM public.suppliers WHERE id=p_supplier AND active FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Active supplier required'; END IF;
 INSERT INTO public.purchase_orders(id,number,supplier_id,request_key,request_items,notes,created_by)
 VALUES(new_id,'PO-'||upper(replace(new_id::text,'-','')),p_supplier,p_key,normalized,p_notes,p_actor);
 FOR item IN SELECT * FROM jsonb_to_recordset(normalized) AS x(product_id uuid,quantity numeric,unit_cost numeric) LOOP
  IF item.product_id IS NULL OR item.quantity IS NULL OR item.quantity<=0 OR item.quantity>2147483647 OR trunc(item.quantity)<>item.quantity
    OR item.unit_cost IS NULL OR NOT(item.unit_cost>=0 AND item.unit_cost<1000000000000) OR round(item.unit_cost,2)<>item.unit_cost THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid purchase quantity or unit cost'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.products WHERE id=item.product_id AND is_active) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Product inactive or missing'; END IF;
  INSERT INTO public.purchase_order_items(order_id,product_id,quantity,unit_cost) VALUES(new_id,item.product_id,item.quantity::integer,item.unit_cost);
 END LOOP;
 RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION public.create_purchase_order(uuid,uuid,uuid,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_purchase_order(uuid,uuid,uuid,jsonb,text) TO service_role;

CREATE FUNCTION public.receive_purchase_order(p_actor uuid,p_key uuid,p_order uuid,p_items jsonb,p_reference text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.purchase_orders%ROWTYPE; existing public.purchase_receipts%ROWTYPE; line public.purchase_order_items%ROWTYPE;
 item record; new_id uuid:=gen_random_uuid(); normalized jsonb; p public.products%ROWTYPE;
BEGIN
 IF NOT private.finance_allowed(p_actor,'purchasing.receive') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Purchase receipt permission required'; END IF;
 IF p_key IS NULL OR p_order IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR char_length(p_reference)>120 THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid purchase receipt'; END IF;
 IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Select receipt quantities'; END IF;
 SELECT jsonb_agg(value ORDER BY value->>'product_id') INTO normalized FROM jsonb_array_elements(p_items);
 PERFORM pg_advisory_xact_lock(hashtextextended('purchase-receipt:'||p_actor::text||':'||p_key::text,0));
 SELECT * INTO existing FROM public.purchase_receipts WHERE created_by=p_actor AND request_key=p_key;
 IF FOUND THEN
  IF (existing.order_id,existing.request_items,existing.reference) IS DISTINCT FROM (p_order,normalized,p_reference) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Purchase receipt request key conflict'; END IF;
  RETURN existing.id;
 END IF;
 SELECT * INTO o FROM public.purchase_orders WHERE id=p_order FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Purchase order not found'; END IF;
 IF o.status NOT IN ('open','partially_received') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Purchase order no longer accepts receipts'; END IF;
 INSERT INTO public.purchase_receipts(id,number,order_id,request_key,request_items,reference,created_by)
 VALUES(new_id,'GRN-'||upper(replace(new_id::text,'-','')),o.id,p_key,normalized,p_reference,p_actor);
 PERFORM set_config('bizinsight.allow_stock_change','true',true);
 PERFORM set_config('bizinsight.movement_type','purchase',true);
 PERFORM set_config('bizinsight.movement_reason','Purchase stock received',true);
 PERFORM set_config('bizinsight.reference_type','purchase_receipt',true);
 PERFORM set_config('bizinsight.reference_id',new_id::text,true);
 PERFORM set_config('bizinsight.created_by',p_actor::text,true);
 FOR item IN SELECT * FROM jsonb_to_recordset(normalized) AS x(product_id uuid,quantity numeric) ORDER BY product_id LOOP
  SELECT * INTO line FROM public.purchase_order_items WHERE order_id=o.id AND product_id=item.product_id;
  IF NOT FOUND OR item.quantity IS NULL OR item.quantity<=0 OR trunc(item.quantity)<>item.quantity OR item.quantity>line.quantity-line.received_quantity THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Receipt exceeds outstanding order quantity or invalid product'; END IF;
  SELECT * INTO p FROM public.products WHERE id=item.product_id FOR UPDATE;
  IF NOT FOUND OR NOT p.is_active OR p.stock_quantity::numeric+item.quantity>2147483647 THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Product inactive or stock limit exceeded'; END IF;
  INSERT INTO public.purchase_receipt_items VALUES(new_id,item.product_id,item.quantity::integer);
  UPDATE public.purchase_order_items SET received_quantity=received_quantity+item.quantity::integer WHERE order_id=o.id AND product_id=item.product_id;
  UPDATE public.products SET stock_quantity=stock_quantity+item.quantity::integer,updated_at=now() WHERE id=item.product_id;
 END LOOP;
 UPDATE public.purchase_orders SET status=CASE WHEN EXISTS(SELECT 1 FROM public.purchase_order_items WHERE order_id=o.id AND received_quantity<quantity)
   THEN 'partially_received' ELSE 'received' END WHERE id=o.id;
 RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION public.receive_purchase_order(uuid,uuid,uuid,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.receive_purchase_order(uuid,uuid,uuid,jsonb,text) TO service_role;

CREATE FUNCTION public.cancel_purchase_order(p_actor uuid,p_order uuid,p_reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.purchase_orders%ROWTYPE;
BEGIN
 IF NOT private.finance_allowed(p_actor,'purchasing.cancel') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Purchase cancellation permission required'; END IF;
 IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 1 AND 250 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Cancellation reason required'; END IF;
 SELECT * INTO o FROM public.purchase_orders WHERE id=p_order FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Purchase order not found'; END IF;
 IF o.status='cancelled' AND o.cancelled_by=p_actor AND o.cancel_reason=btrim(p_reason) THEN RETURN o.id; END IF;
 IF o.status NOT IN ('open','partially_received') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Only outstanding purchase quantities may be cancelled'; END IF;
 UPDATE public.purchase_orders SET status='cancelled',cancelled_by=p_actor,cancelled_at=now(),cancel_reason=btrim(p_reason) WHERE id=o.id;
 RETURN o.id;
END $$;
REVOKE ALL ON FUNCTION public.cancel_purchase_order(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_purchase_order(uuid,uuid,text) TO service_role;

CREATE FUNCTION public.get_purchasing_workspace(p_actor uuid,p_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'purchasing.view') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Purchasing view permission required'; END IF;
 IF p_offset IS NULL OR p_offset<0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid page'; END IF;
 WITH page AS(SELECT o.*,s.name AS supplier_name FROM public.purchase_orders o JOIN public.suppliers s ON s.id=o.supplier_id ORDER BY o.created_at DESC,o.id DESC LIMIT 50 OFFSET p_offset)
 SELECT jsonb_build_object('total',(SELECT count(*) FROM public.purchase_orders),
 'suppliers',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.name) FROM public.suppliers s),'[]'::jsonb),
 'products',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'sku',sku) ORDER BY name) FROM public.products WHERE is_active),'[]'::jsonb),
 'orders',COALESCE((SELECT jsonb_agg((to_jsonb(page)-'request_items'-'request_key')||jsonb_build_object(
    'items',(SELECT jsonb_agg(to_jsonb(i)||jsonb_build_object('name',p.name,'sku',p.sku) ORDER BY p.name) FROM public.purchase_order_items i JOIN public.products p ON p.id=i.product_id WHERE i.order_id=page.id),
    'receipts',COALESCE((SELECT jsonb_agg((to_jsonb(r)-'request_items'-'request_key')||jsonb_build_object('items',
      (SELECT jsonb_agg(to_jsonb(ri)||jsonb_build_object('name',rp.name) ORDER BY rp.name) FROM public.purchase_receipt_items ri JOIN public.products rp ON rp.id=ri.product_id WHERE ri.receipt_id=r.id)) ORDER BY r.created_at DESC) FROM public.purchase_receipts r WHERE r.order_id=page.id),'[]'::jsonb)) ORDER BY page.created_at DESC,page.id DESC) FROM page),'[]'::jsonb))
 INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.get_purchasing_workspace(uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_purchasing_workspace(uuid,integer) TO service_role;
COMMIT;
