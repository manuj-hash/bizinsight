-- Actual receipts/disbursements, distinct from fulfillment and future return credits.
BEGIN;
INSERT INTO public.permission_catalog(code,module_key,label,description,sort_order) VALUES
('payments.view','payments','View Order Payments','View payment balances, audit history and receipts',110),
('payments.record','payments','Record Order Payments','Record funds actually received against an order',111),
('payments.refund','payments','Record Order Refunds','Record funds actually returned against a receipt',112),
('payments.void','payments','Void Order Payments','Correct erroneous payment/refund entries without deleting them',113);

ALTER TABLE public.finance_entries ADD COLUMN source_type text NOT NULL DEFAULT 'manual'
 CHECK(source_type IN ('manual','order_payment','order_refund'));
-- Supabase default privileges may be broader than the explicit grants.
REVOKE ALL ON public.finance_entries FROM service_role;
GRANT SELECT,INSERT ON public.finance_entries TO service_role;
GRANT UPDATE(voided_by,voided_at,void_reason) ON public.finance_entries TO service_role;
CREATE TABLE public.order_payments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
 finance_entry_id uuid NOT NULL UNIQUE REFERENCES public.finance_entries(id) ON DELETE RESTRICT,
 kind text NOT NULL CHECK(kind IN ('payment','refund')),
 original_payment_id uuid REFERENCES public.order_payments(id) ON DELETE RESTRICT,
 receipt_number text NOT NULL UNIQUE,
 request_key uuid NOT NULL,
 created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(created_by,request_key),
 CHECK((kind='payment' AND original_payment_id IS NULL) OR (kind='refund' AND original_payment_id IS NOT NULL))
);
ALTER TABLE public.order_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_payments FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.order_payments TO service_role;
CREATE INDEX order_payments_order_idx ON public.order_payments(order_id,created_at DESC,id);
CREATE INDEX order_payments_original_idx ON public.order_payments(original_payment_id);
-- A noncash reference identifies one actual transfer, not a reusable card number.
CREATE UNIQUE INDEX finance_order_transfer_ref_idx
 ON public.finance_entries(source_type,payment_method,lower(reference))
 WHERE source_type IN ('order_payment','order_refund') AND payment_method <> 'cash' AND reference IS NOT NULL AND voided_at IS NULL;

CREATE FUNCTION private.order_payment_totals(p_order uuid)
RETURNS TABLE(received numeric,refunded numeric,net numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT COALESCE(sum(f.amount) FILTER(WHERE p.kind='payment' AND f.voided_at IS NULL),0),
        COALESCE(sum(f.amount) FILTER(WHERE p.kind='refund' AND f.voided_at IS NULL),0),
        COALESCE(sum(CASE WHEN p.kind='payment' THEN f.amount ELSE -f.amount END) FILTER(WHERE f.voided_at IS NULL),0)
 FROM public.order_payments p JOIN public.finance_entries f ON f.id=p.finance_entry_id WHERE p.order_id=p_order
$$;
REVOKE ALL ON FUNCTION private.order_payment_totals(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.order_payment_totals(uuid) TO service_role;

CREATE FUNCTION private.order_payment_summary(p_order uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT jsonb_build_object('id',o.id,'order_number',o.order_number,'order_status',o.status,
  'total',o.total_amount::text,'received',t.received::text,'refunded',t.refunded::text,'net_paid',t.net::text,
  'outstanding',(CASE WHEN o.status='cancelled' THEN 0 ELSE greatest(o.total_amount-t.net,0) END)::text,
  'payment_status',CASE WHEN t.net=0 AND t.refunded>0 THEN 'refunded'
      WHEN o.status='cancelled' THEN 'unpaid'
      WHEN t.net=o.total_amount THEN 'paid' WHEN t.net>0 THEN 'partially_paid' ELSE 'unpaid' END,
  'currency','INR')
 FROM public.orders o CROSS JOIN LATERAL private.order_payment_totals(o.id) t WHERE o.id=p_order
$$;
REVOKE ALL ON FUNCTION private.order_payment_summary(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.order_payment_summary(uuid) TO service_role;

CREATE FUNCTION private.order_payment_detail(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT jsonb_build_object('id',p.id,'order_id',p.order_id,'order_number',o.order_number,
  'kind',p.kind,'original_payment_id',p.original_payment_id,'receipt_number',p.receipt_number,
  'amount',f.amount::text,'currency','INR','date',f.entry_date,'method',f.payment_method,
  'reference',f.reference,'reason',f.description,
  'recorded_by',p.created_by,'created_at',p.created_at,'voided_at',f.voided_at,'voided_by',f.voided_by,'void_reason',f.void_reason,
  'refundable',(CASE WHEN p.kind='payment' AND f.voided_at IS NULL THEN f.amount-COALESCE((
      SELECT sum(rf.amount) FROM public.order_payments r JOIN public.finance_entries rf ON rf.id=r.finance_entry_id
      WHERE r.original_payment_id=p.id AND rf.voided_at IS NULL),0) ELSE 0 END)::text)
 FROM public.order_payments p JOIN public.finance_entries f ON f.id=p.finance_entry_id JOIN public.orders o ON o.id=p.order_id
 WHERE p.id=p_id
$$;
REVOKE ALL ON FUNCTION private.order_payment_detail(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.order_payment_detail(uuid) TO service_role;

CREATE FUNCTION public.record_order_payment(
 p_actor uuid,p_order uuid,p_key uuid,p_amount numeric,p_method text,p_date date,p_reference text,
 p_original uuid,p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
 o public.orders%ROWTYPE; existing public.order_payments%ROWTYPE; f public.finance_entries%ROWTYPE;
 original public.order_payments%ROWTYPE; original_entry public.finance_entries%ROWTYPE;
 paid numeric; already_refunded numeric; new_id uuid:=gen_random_uuid();
 event_kind text:=CASE WHEN p_original IS NULL THEN 'payment' ELSE 'refund' END;
 receipt text; clean_reference text:=nullif(btrim(p_reference),''); clean_reason text:=nullif(btrim(p_reason),'');
BEGIN
 IF NOT private.finance_allowed(p_actor,CASE WHEN p_original IS NULL THEN 'payments.record' ELSE 'payments.refund' END) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Payment permission required';
 END IF;
 IF p_key IS NULL OR p_order IS NULL OR p_date IS NULL OR p_date>(now() AT TIME ZONE 'Asia/Kolkata')::date
    OR p_amount IS NULL OR NOT(p_amount>0 AND p_amount<1000000000000) OR round(p_amount,2)<>p_amount
    OR p_method IS NULL OR p_method NOT IN ('cash','upi','bank_transfer','card','other')
    OR char_length(clean_reference)>120 OR char_length(clean_reason)>250
    OR (p_method<>'cash' AND clean_reference IS NULL) OR (p_original IS NOT NULL AND clean_reason IS NULL) THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid payment or refund details';
 END IF;
 -- Serialize retries across all orders for the actor/key, then serialize all changes to this order.
 PERFORM pg_advisory_xact_lock(hashtextextended('order-payment:'||p_actor::text||':'||p_key::text,0));
 SELECT * INTO existing FROM public.order_payments WHERE created_by=p_actor AND request_key=p_key;
 IF FOUND THEN
   SELECT * INTO f FROM public.finance_entries WHERE id=existing.finance_entry_id;
   IF (existing.order_id,existing.original_payment_id,f.amount,f.payment_method,f.entry_date,f.reference,f.description)
      IS DISTINCT FROM (p_order,p_original,p_amount,p_method,p_date,clean_reference,clean_reason) THEN
     RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Payment request key conflict';
   END IF;
   RETURN private.order_payment_detail(existing.id);
 END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Order not found'; END IF;
 IF o.status='cancelled' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Cancelled orders cannot accept payments or refunds'; END IF;
 IF p_date < (o.ordered_at AT TIME ZONE 'Asia/Kolkata')::date THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Payment date cannot precede order date';
 END IF;
 IF o.total_amount IS NULL OR o.total_amount<0 OR round(o.total_amount,2)<>o.total_amount THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Order total requires correction before payment';
 END IF;
 SELECT t.net INTO paid FROM private.order_payment_totals(o.id) t;
 IF p_original IS NULL THEN
   IF p_amount>o.total_amount-paid THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Payment exceeds outstanding balance'; END IF;
 ELSE
   SELECT * INTO original FROM public.order_payments WHERE id=p_original AND order_id=o.id AND kind='payment';
   IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Original payment not found for this order'; END IF;
   SELECT * INTO original_entry FROM public.finance_entries WHERE id=original.finance_entry_id;
   IF original_entry.voided_at IS NOT NULL OR p_date<original_entry.entry_date THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Refund requires an active earlier payment'; END IF;
   SELECT COALESCE(sum(rf.amount),0) INTO already_refunded FROM public.order_payments r
     JOIN public.finance_entries rf ON rf.id=r.finance_entry_id
     WHERE r.original_payment_id=original.id AND rf.voided_at IS NULL;
   IF p_amount>original_entry.amount-already_refunded OR p_amount>paid THEN
     RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Refund exceeds remaining refundable amount';
   END IF;
 END IF;
 receipt:=(CASE WHEN p_original IS NULL THEN 'REC-' ELSE 'REF-' END)||upper(replace(new_id::text,'-',''));
 INSERT INTO public.finance_entries(request_key,entry_date,kind,category,amount,payment_method,reference,description,created_by,source_type)
 VALUES(gen_random_uuid(),p_date,CASE WHEN p_original IS NULL THEN 'income' ELSE 'expense' END,
   CASE WHEN p_original IS NULL THEN 'Order payment' ELSE 'Order refund' END,p_amount,p_method,clean_reference,clean_reason,p_actor,
   CASE WHEN p_original IS NULL THEN 'order_payment' ELSE 'order_refund' END)
 RETURNING * INTO f;
 INSERT INTO public.order_payments(id,order_id,finance_entry_id,kind,original_payment_id,receipt_number,request_key,created_by)
 VALUES(new_id,o.id,f.id,event_kind,p_original,receipt,p_key,p_actor);
 RETURN private.order_payment_detail(new_id);
END $$;
REVOKE ALL ON FUNCTION public.record_order_payment(uuid,uuid,uuid,numeric,text,date,text,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_order_payment(uuid,uuid,uuid,numeric,text,date,text,uuid,text) TO service_role;

CREATE FUNCTION public.void_order_payment(p_actor uuid,p_order uuid,p_id uuid,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.orders%ROWTYPE; p public.order_payments%ROWTYPE; f public.finance_entries%ROWTYPE; paid numeric;
BEGIN
 IF NOT private.finance_allowed(p_actor,'payments.void') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Payment void permission required'; END IF;
 IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 1 AND 250 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Void reason required'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Order not found'; END IF;
 SELECT * INTO p FROM public.order_payments WHERE id=p_id AND order_id=o.id;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Payment not found'; END IF;
 SELECT * INTO f FROM public.finance_entries WHERE id=p.finance_entry_id FOR UPDATE;
 IF f.voided_at IS NOT NULL THEN
   IF f.voided_by=p_actor AND f.void_reason=btrim(p_reason) THEN RETURN private.order_payment_detail(p.id); END IF;
   RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Payment already voided';
 END IF;
 IF p.kind='payment' AND EXISTS(SELECT 1 FROM public.order_payments r JOIN public.finance_entries rf ON rf.id=r.finance_entry_id
    WHERE r.original_payment_id=p.id AND rf.voided_at IS NULL) THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Cannot void a payment with active refunds';
 END IF;
 SELECT t.net INTO paid FROM private.order_payment_totals(o.id) t;
 IF p.kind='refund' AND (o.status='cancelled' OR paid+f.amount>o.total_amount) THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Voiding this refund would leave an invalid order balance';
 END IF;
 UPDATE public.finance_entries SET voided_by=p_actor,voided_at=now(),void_reason=btrim(p_reason) WHERE id=f.id;
 RETURN private.order_payment_detail(p.id);
END $$;
REVOKE ALL ON FUNCTION public.void_order_payment(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.void_order_payment(uuid,uuid,uuid,text) TO service_role;

-- The existing cancellation RPC locks the order and restores stock transactionally.
-- This trigger protects every status update, including the legacy RPC, and rolls back stock if funds remain.
CREATE FUNCTION private.guard_order_payment_cancellation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF NEW.status='cancelled' AND OLD.status IS DISTINCT FROM NEW.status
    AND EXISTS(SELECT 1 FROM private.order_payment_totals(NEW.id) t WHERE t.net<>0) THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Refund all recorded payments before cancelling this order';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_order_payment_cancellation() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.guard_order_payment_cancellation() TO service_role;
CREATE TRIGGER guard_order_payment_cancellation BEFORE UPDATE OF status ON public.orders
 FOR EACH ROW EXECUTE FUNCTION private.guard_order_payment_cancellation();

-- Make generic finance voids refuse order-linked entries; corrections must take the order lock.
CREATE OR REPLACE FUNCTION public.void_finance_entry(p_actor uuid,p_id uuid,p_reason text)
RETURNS public.finance_entries LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE saved public.finance_entries%ROWTYPE;
BEGIN
 IF NOT private.finance_allowed(p_actor,'finance.void') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finance void permission required'; END IF;
 IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 1 AND 250 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='A void reason is required'; END IF;
 SELECT * INTO saved FROM public.finance_entries WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Cash entry not found'; END IF;
 IF saved.source_type<>'manual' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Use Order Payments to correct this linked transaction'; END IF;
 IF saved.voided_at IS NOT NULL THEN
   IF saved.voided_by=p_actor AND saved.void_reason=btrim(p_reason) THEN RETURN saved; END IF;
   RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Cash entry already voided';
 END IF;
 UPDATE public.finance_entries SET voided_by=p_actor,voided_at=now(),void_reason=btrim(p_reason) WHERE id=p_id RETURNING * INTO saved;
 RETURN saved;
END $$;

CREATE FUNCTION public.list_order_payment_balances(p_actor uuid,p_offset integer,p_search text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'payments.view') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Payment view permission required'; END IF;
 IF p_offset IS NULL OR p_offset<0 OR char_length(p_search)>100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid payment list filter'; END IF;
 WITH filtered AS(SELECT id,ordered_at FROM public.orders WHERE p_search IS NULL OR strpos(lower(order_number),lower(p_search))>0),
 page AS(SELECT id,ordered_at FROM filtered ORDER BY ordered_at DESC,id DESC LIMIT 50 OFFSET p_offset)
 SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'orders',
   COALESCE((SELECT jsonb_agg(private.order_payment_summary(id) ORDER BY ordered_at DESC,id DESC) FROM page),'[]'::jsonb))
 INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.list_order_payment_balances(uuid,integer,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_order_payment_balances(uuid,integer,text) TO service_role;

CREATE FUNCTION public.get_order_payment_history(p_actor uuid,p_order uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE summary jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'payments.view') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Payment view permission required'; END IF;
 summary:=private.order_payment_summary(p_order);
 IF summary IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Order not found'; END IF;
 RETURN jsonb_build_object('order',summary,'history',COALESCE((SELECT jsonb_agg(private.order_payment_detail(id) ORDER BY created_at DESC,id DESC)
     FROM public.order_payments WHERE order_id=p_order),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.get_order_payment_history(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_order_payment_history(uuid,uuid) TO service_role;
COMMIT;
