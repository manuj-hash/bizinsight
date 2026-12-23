-- Completed-order returns, proportional order credits, and optional physical restocking.
-- Cash refunds remain explicit linked payment transactions; credits are not cash expenses.
BEGIN;
INSERT INTO public.permission_catalog(code,module_key,label,description,sort_order) VALUES
('returns.view','returns','View Sales Returns','View completed-order return eligibility and credit history',130),
('returns.record','returns','Record Sales Returns','Record actual returned items and order credits',131);
CREATE TABLE public.order_returns(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),credit_number text NOT NULL UNIQUE,
 order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
 request_key uuid NOT NULL,request_items jsonb NOT NULL,
 credit_amount numeric(14,2) NOT NULL CHECK(credit_amount>=0),
 reason text NOT NULL CHECK(char_length(btrim(reason)) BETWEEN 1 AND 250),
 created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(created_by,request_key)
);
CREATE TABLE public.order_return_items(
 return_id uuid NOT NULL REFERENCES public.order_returns(id) ON DELETE RESTRICT,
 product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
 quantity integer NOT NULL CHECK(quantity>0),restock boolean NOT NULL,
 unit_price numeric(14,2) NOT NULL CHECK(unit_price>=0),PRIMARY KEY(return_id,product_id)
);
CREATE INDEX order_returns_order_idx ON public.order_returns(order_id,created_at DESC);
CREATE INDEX order_return_items_product_idx ON public.order_return_items(product_id);
ALTER TABLE public.order_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_return_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_returns,public.order_return_items FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.order_returns,public.order_return_items TO service_role;

CREATE FUNCTION private.order_credit_total(p_order uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT COALESCE(sum(credit_amount),0) FROM public.order_returns WHERE order_id=p_order
$$;
REVOKE ALL ON FUNCTION private.order_credit_total(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.order_credit_total(uuid) TO service_role;
CREATE OR REPLACE FUNCTION private.order_payment_summary(p_order uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT jsonb_build_object('id',o.id,'order_number',o.order_number,'order_status',o.status,
  'total',o.total_amount::text,'credits',c.credit::text,'collectible',(o.total_amount-c.credit)::text,
  'received',t.received::text,'refunded',t.refunded::text,'net_paid',t.net::text,
  'outstanding',(CASE WHEN o.status='cancelled' THEN 0 ELSE greatest(o.total_amount-c.credit-t.net,0) END)::text,
  'refund_due',greatest(t.net-(CASE WHEN o.status='cancelled' THEN 0 ELSE o.total_amount-c.credit END),0)::text,
  'payment_status',CASE WHEN t.net=0 AND t.refunded>0 THEN 'refunded'
      WHEN o.status='cancelled' THEN 'unpaid'
      WHEN t.net>=o.total_amount-c.credit THEN 'paid' WHEN t.net>0 THEN 'partially_paid' ELSE 'unpaid' END,
  'currency','INR')
 FROM public.orders o CROSS JOIN LATERAL private.order_payment_totals(o.id) t
 CROSS JOIN LATERAL(SELECT private.order_credit_total(o.id) AS credit) c WHERE o.id=p_order
$$;

-- All record_order_payment calls already lock the order. This additional check
-- enforces the credit-adjusted outstanding balance even via the legacy payment function.
CREATE FUNCTION private.guard_payment_against_returns()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE total numeric; net_paid numeric; incoming numeric;
BEGIN
 IF NEW.kind='payment' THEN
  SELECT total_amount INTO total FROM public.orders WHERE id=NEW.order_id FOR UPDATE;
  SELECT t.net INTO net_paid FROM private.order_payment_totals(NEW.order_id) t;
  SELECT amount INTO incoming FROM public.finance_entries WHERE id=NEW.finance_entry_id;
  IF incoming>total-private.order_credit_total(NEW.order_id)-net_paid THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Payment exceeds credit-adjusted outstanding balance';
  END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_payment_against_returns() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.guard_payment_against_returns() TO service_role;
CREATE TRIGGER guard_payment_against_returns BEFORE INSERT ON public.order_payments FOR EACH ROW EXECUTE FUNCTION private.guard_payment_against_returns();

CREATE FUNCTION public.record_order_return(p_actor uuid,p_order uuid,p_key uuid,p_items jsonb,p_reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.orders%ROWTYPE; existing public.order_returns%ROWTYPE; item record;
 normalized jsonb; new_id uuid:=gen_random_uuid(); sold_qty bigint; sold_price numeric; returned_qty bigint;
 current_subtotal numeric:=0; already_subtotal numeric; sold_subtotal numeric; old_credit numeric; new_credit numeric;
 all_quantity bigint; returned_all bigint; current_quantity bigint:=0;
BEGIN
 IF NOT private.finance_allowed(p_actor,'returns.record') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Return recording permission required'; END IF;
 IF p_order IS NULL OR p_key IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR p_reason IS NULL
   OR char_length(btrim(p_reason)) NOT BETWEEN 1 AND 250 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid return details'; END IF;
 IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Select 1–100 returned products'; END IF;
 SELECT jsonb_agg(value ORDER BY value->>'product_id') INTO normalized FROM jsonb_array_elements(p_items);
 PERFORM pg_advisory_xact_lock(hashtextextended('order-return:'||p_actor::text||':'||p_key::text,0));
 SELECT * INTO existing FROM public.order_returns WHERE created_by=p_actor AND request_key=p_key;
 IF FOUND THEN
  IF (existing.order_id,existing.request_items,existing.reason) IS DISTINCT FROM (p_order,normalized,btrim(p_reason)) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Return request key conflict'; END IF;
  RETURN existing.id;
 END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Order not found'; END IF;
 IF o.status<>'completed' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Only completed orders can receive sales returns; cancel outstanding orders instead'; END IF;
 IF o.total_amount IS NULL OR o.total_amount<0 OR round(o.total_amount,2)<>o.total_amount THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid historical order total'; END IF;
 IF (SELECT count(DISTINCT value->>'product_id') FROM jsonb_array_elements(normalized))<>jsonb_array_length(normalized) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Duplicate returned product'; END IF;
 SELECT COALESCE(sum(quantity*unit_price),0),COALESCE(sum(quantity),0) INTO sold_subtotal,all_quantity FROM public.order_items WHERE order_id=o.id;
 SELECT COALESCE(sum(i.quantity*i.unit_price),0),COALESCE(sum(i.quantity),0) INTO already_subtotal,returned_all
 FROM public.order_return_items i JOIN public.order_returns r ON r.id=i.return_id WHERE r.order_id=o.id;
 old_credit:=private.order_credit_total(o.id);
 FOR item IN SELECT * FROM jsonb_to_recordset(normalized) AS x(product_id uuid,quantity numeric,restock boolean) ORDER BY product_id LOOP
  SELECT sum(quantity),min(unit_price) INTO sold_qty,sold_price FROM public.order_items WHERE order_id=o.id AND product_id=item.product_id;
  IF (SELECT count(DISTINCT unit_price) FROM public.order_items WHERE order_id=o.id AND product_id=item.product_id)>1 THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Historical mixed unit prices require manual return review';
  END IF;
  SELECT COALESCE(sum(i.quantity),0) INTO returned_qty FROM public.order_return_items i JOIN public.order_returns r ON r.id=i.return_id WHERE r.order_id=o.id AND i.product_id=item.product_id;
  IF sold_qty IS NULL OR sold_price IS NULL OR item.restock IS NULL OR item.quantity IS NULL OR item.quantity<=0 OR trunc(item.quantity)<>item.quantity OR item.quantity>sold_qty-returned_qty THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Return exceeds sold quantity or invalid product'; END IF;
  current_subtotal:=current_subtotal+sold_price*item.quantity;current_quantity:=current_quantity+item.quantity::bigint;
 END LOOP;
 -- Cumulative proportional allocation of order-level discount/tax avoids rounding drift.
 -- This is an operational credit, not a jurisdiction-specific tax invoice.
 IF returned_all+current_quantity=all_quantity THEN new_credit:=o.total_amount-old_credit;
 ELSIF sold_subtotal>0 THEN new_credit:=round(o.total_amount*(already_subtotal+current_subtotal)/sold_subtotal,2)-old_credit;
 ELSIF o.total_amount=0 THEN new_credit:=0;
 ELSE RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Zero-price partial return requires manual review'; END IF;
 IF new_credit<0 OR new_credit>o.total_amount-old_credit THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Return credit exceeds remaining order value'; END IF;
 INSERT INTO public.order_returns(id,credit_number,order_id,request_key,request_items,credit_amount,reason,created_by)
 VALUES(new_id,'CR-'||upper(replace(new_id::text,'-','')),o.id,p_key,normalized,new_credit,btrim(p_reason),p_actor);
 PERFORM set_config('bizinsight.allow_stock_change','true',true);
 PERFORM set_config('bizinsight.movement_type','sale_reversal',true);
 PERFORM set_config('bizinsight.movement_reason','Saleable customer return',true);
 PERFORM set_config('bizinsight.reference_type','order_return',true);
 PERFORM set_config('bizinsight.reference_id',new_id::text,true);
 PERFORM set_config('bizinsight.created_by',p_actor::text,true);
 FOR item IN SELECT * FROM jsonb_to_recordset(normalized) AS x(product_id uuid,quantity numeric,restock boolean) ORDER BY product_id LOOP
  SELECT min(unit_price) INTO sold_price FROM public.order_items WHERE order_id=o.id AND product_id=item.product_id;
  INSERT INTO public.order_return_items VALUES(new_id,item.product_id,item.quantity::integer,item.restock,sold_price);
  IF item.restock THEN
   UPDATE public.products SET stock_quantity=stock_quantity+item.quantity::integer,updated_at=now() WHERE id=item.product_id;
  END IF;
 END LOOP;
 RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION public.record_order_return(uuid,uuid,uuid,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_order_return(uuid,uuid,uuid,jsonb,text) TO service_role;

CREATE FUNCTION public.get_sales_returns(p_actor uuid,p_order uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'returns.view') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Return view permission required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.orders WHERE id=p_order) THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Order not found'; END IF;
 SELECT jsonb_build_object('order',private.order_payment_summary(p_order),
 'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',i.product_id,'name',p.name,'quantity',i.quantity,'unit_price',i.unit_price,
   'returned',COALESCE((SELECT sum(ri.quantity) FROM public.order_return_items ri JOIN public.order_returns r ON r.id=ri.return_id WHERE r.order_id=p_order AND ri.product_id=i.product_id),0)) ORDER BY p.name)
   FROM public.order_items i JOIN public.products p ON p.id=i.product_id WHERE i.order_id=p_order),'[]'::jsonb),
 'returns',COALESCE((SELECT jsonb_agg((to_jsonb(r)-'request_items'-'request_key')||jsonb_build_object('items',
   (SELECT jsonb_agg(to_jsonb(ri)||jsonb_build_object('name',p.name)) FROM public.order_return_items ri JOIN public.products p ON p.id=ri.product_id WHERE ri.return_id=r.id)) ORDER BY r.created_at DESC)
   FROM public.order_returns r WHERE r.order_id=p_order),'[]'::jsonb))
 INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.get_sales_returns(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_sales_returns(uuid,uuid) TO service_role;
CREATE FUNCTION public.list_returnable_orders(p_actor uuid,p_offset integer,p_search text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'returns.view') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Return view permission required'; END IF;
 IF p_offset IS NULL OR p_offset<0 OR char_length(p_search)>100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid filter'; END IF;
 WITH filtered AS(SELECT id,order_number,ordered_at FROM public.orders WHERE status='completed' AND (p_search IS NULL OR strpos(lower(order_number),lower(p_search))>0)),
 page AS(SELECT * FROM filtered ORDER BY ordered_at DESC,id DESC LIMIT 50 OFFSET p_offset)
 SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'orders',COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY ordered_at DESC,id DESC) FROM page),'[]'::jsonb)) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.list_returnable_orders(uuid,integer,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_returnable_orders(uuid,integer,text) TO service_role;
COMMIT;
