-- Supplier invoice, credit and actual cash settlement are separate events.
BEGIN;
INSERT INTO public.permission_catalog(code,module_key,label,description,sort_order) VALUES
('supplier_finance.view','purchasing','View supplier payables','View invoices, credits and cash settlement history',125),
('supplier_finance.invoice','purchasing','Record supplier invoices','Match supplier invoices to received stock',126),
('supplier_finance.pay','purchasing','Pay supplier','Record actual supplier disbursements',127),
('supplier_finance.return','purchasing','Return to supplier','Record stock sent back with confirmed supplier credit',128),
('supplier_finance.refund','purchasing','Record supplier refund','Record cash recovered from supplier',129),
('supplier_finance.void','purchasing','Void supplier cash','Correct erroneous supplier cash records',130);
ALTER TABLE public.finance_entries DROP CONSTRAINT finance_entries_source_type_check;
ALTER TABLE public.finance_entries ADD CHECK(source_type IN ('manual','order_payment','order_refund','supplier_payment','supplier_refund'));
CREATE TABLE public.supplier_invoices(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 receipt_id uuid NOT NULL UNIQUE REFERENCES public.purchase_receipts(id),
 supplier_id uuid NOT NULL REFERENCES public.suppliers(id),
 invoice_ref text NOT NULL CHECK(length(btrim(invoice_ref)) BETWEEN 1 AND 120),
 invoice_date date NOT NULL, amount numeric(14,2) NOT NULL CHECK(amount>=0),
 goods_amount numeric(14,2) NOT NULL CHECK(goods_amount>=0),
 tax_amount numeric(14,2) NOT NULL CHECK(tax_amount>=0),
 freight_amount numeric(14,2) NOT NULL CHECK(freight_amount>=0),
 other_charges numeric(14,2) NOT NULL CHECK(other_charges>=0),
 CHECK(amount=goods_amount+tax_amount+freight_amount+other_charges),
 created_by uuid NOT NULL REFERENCES public.profiles(id), created_at timestamptz NOT NULL DEFAULT now(),
 request_key uuid NOT NULL, UNIQUE(created_by,request_key)
);
CREATE UNIQUE INDEX supplier_invoice_ref ON public.supplier_invoices(supplier_id,lower(invoice_ref));
-- Each receipt can be matched to exactly one invoice; invoices may span orders
-- belonging to the same supplier. Store the agreed net goods value per receipt.
CREATE TABLE public.supplier_invoice_receipts(
 receipt_id uuid PRIMARY KEY REFERENCES public.purchase_receipts(id),
 invoice_id uuid NOT NULL REFERENCES public.supplier_invoices(id),
 goods_amount numeric(14,2) NOT NULL CHECK(goods_amount>=0),
 UNIQUE(invoice_id,receipt_id)
);
CREATE INDEX supplier_invoice_receipts_invoice ON public.supplier_invoice_receipts(invoice_id);
CREATE TABLE public.supplier_returns(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), number text NOT NULL UNIQUE,
 invoice_id uuid NOT NULL REFERENCES public.supplier_invoices(id),
 receipt_id uuid NOT NULL REFERENCES public.purchase_receipts(id),
 FOREIGN KEY(invoice_id,receipt_id) REFERENCES public.supplier_invoice_receipts(invoice_id,receipt_id),
 supplier_id uuid NOT NULL REFERENCES public.suppliers(id),
 credit_ref text NOT NULL CHECK(length(btrim(credit_ref)) BETWEEN 1 AND 120),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 250),
 amount numeric(14,2) NOT NULL CHECK(amount>=0), request_items jsonb NOT NULL,
 goods_amount numeric(14,2) NOT NULL CHECK(goods_amount>=0),
 tax_amount numeric(14,2) NOT NULL CHECK(tax_amount>=0),
 freight_amount numeric(14,2) NOT NULL CHECK(freight_amount>=0),
 other_charges numeric(14,2) NOT NULL CHECK(other_charges>=0),
 CHECK(amount=goods_amount+tax_amount+freight_amount+other_charges),
 created_by uuid NOT NULL REFERENCES public.profiles(id),created_at timestamptz NOT NULL DEFAULT now(),
 request_key uuid NOT NULL,UNIQUE(created_by,request_key)
);
CREATE UNIQUE INDEX supplier_credit_ref ON public.supplier_returns(supplier_id,lower(credit_ref));
CREATE INDEX supplier_returns_invoice ON public.supplier_returns(invoice_id);
CREATE TABLE public.supplier_return_items(
 return_id uuid NOT NULL REFERENCES public.supplier_returns(id),
 product_id uuid NOT NULL REFERENCES public.products(id),
 quantity integer NOT NULL CHECK(quantity>0),unit_cost numeric(14,2) NOT NULL CHECK(unit_cost>=0),
 PRIMARY KEY(return_id,product_id)
);
CREATE TABLE public.supplier_cash(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), number text NOT NULL UNIQUE,
 invoice_id uuid NOT NULL REFERENCES public.supplier_invoices(id),
 finance_entry_id uuid NOT NULL UNIQUE REFERENCES public.finance_entries(id),
 kind text NOT NULL CHECK(kind IN ('payment','refund')),
 original_id uuid REFERENCES public.supplier_cash(id),
 CHECK((kind='payment' AND original_id IS NULL) OR (kind='refund' AND original_id IS NOT NULL))
);
CREATE INDEX supplier_cash_invoice ON public.supplier_cash(invoice_id);
CREATE INDEX supplier_cash_original ON public.supplier_cash(original_id);
CREATE UNIQUE INDEX supplier_cash_reference ON public.finance_entries(source_type,payment_method,lower(reference))
 WHERE source_type IN ('supplier_payment','supplier_refund') AND payment_method<>'cash' AND voided_at IS NULL;
ALTER TABLE public.supplier_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_invoice_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_return_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_cash ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_invoices,public.supplier_invoice_receipts,public.supplier_returns,public.supplier_return_items,public.supplier_cash FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.supplier_invoices,public.supplier_invoice_receipts,public.supplier_returns,public.supplier_return_items,public.supplier_cash TO service_role;

-- Goods returned before invoicing are physical movements, not financial credits.
CREATE TABLE public.supplier_unbilled_returns(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), number text NOT NULL UNIQUE,
 receipt_id uuid NOT NULL REFERENCES public.purchase_receipts(id), supplier_id uuid NOT NULL REFERENCES public.suppliers(id),
 return_ref text NOT NULL CHECK(length(btrim(return_ref)) BETWEEN 1 AND 120),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 250),
 agreed_value numeric(14,2) NOT NULL CHECK(agreed_value>=0), request_items jsonb NOT NULL,
 created_by uuid NOT NULL REFERENCES public.profiles(id), created_at timestamptz NOT NULL DEFAULT now(),
 request_key uuid NOT NULL, UNIQUE(created_by,request_key)
);
CREATE UNIQUE INDEX supplier_unbilled_return_ref ON public.supplier_unbilled_returns(supplier_id,lower(return_ref));
CREATE INDEX supplier_unbilled_return_receipt ON public.supplier_unbilled_returns(receipt_id);
CREATE TABLE public.supplier_unbilled_return_items(
 return_id uuid NOT NULL REFERENCES public.supplier_unbilled_returns(id),
 product_id uuid NOT NULL REFERENCES public.products(id),
 quantity integer NOT NULL CHECK(quantity>0),unit_cost numeric(14,2) NOT NULL CHECK(unit_cost>=0),
 PRIMARY KEY(return_id,product_id)
);
ALTER TABLE public.supplier_unbilled_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_unbilled_return_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_unbilled_returns,public.supplier_unbilled_return_items FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.supplier_unbilled_returns,public.supplier_unbilled_return_items TO service_role;

CREATE FUNCTION private.receipt_pre_return_quantity(p_receipt uuid,p_product uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT coalesce(sum(i.quantity),0) FROM public.supplier_unbilled_returns r JOIN public.supplier_unbilled_return_items i ON i.return_id=r.id WHERE r.receipt_id=p_receipt AND i.product_id=p_product
$$;
CREATE FUNCTION private.receipt_net_value(p_receipt uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT coalesce(sum((ri.quantity-private.receipt_pre_return_quantity(pr.id,ri.product_id))*pi.unit_cost),0)
 FROM public.purchase_receipts pr JOIN public.purchase_receipt_items ri ON ri.receipt_id=pr.id JOIN public.purchase_order_items pi ON pi.order_id=pr.order_id AND pi.product_id=ri.product_id WHERE pr.id=p_receipt
$$;
CREATE FUNCTION public.record_supplier_unbilled_return(p_actor uuid,p_key uuid,p_receipt uuid,p_ref text,p_reason text,p_items jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE pr public.purchase_receipts%ROWTYPE; o public.purchase_orders%ROWTYPE; saved public.supplier_unbilled_returns%ROWTYPE; item record; line record; stock integer; expected numeric:=0; new_id uuid:=gen_random_uuid(); normalized jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'supplier_finance.return') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Supplier return permission required'; END IF;
 IF p_key IS NULL OR p_receipt IS NULL OR p_ref IS NULL OR length(btrim(p_ref)) NOT BETWEEN 1 AND 120 OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 250 OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid supplier return'; END IF;
 IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Select returned products'; END IF;
 SELECT jsonb_agg(value ORDER BY value->>'product_id') INTO normalized FROM jsonb_array_elements(p_items);
 IF (SELECT count(DISTINCT (value->>'product_id')::uuid) FROM jsonb_array_elements(normalized))<>jsonb_array_length(normalized) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Duplicate or missing returned product'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('supplier-pre-return:'||p_actor||':'||p_key,0));
 SELECT * INTO saved FROM public.supplier_unbilled_returns WHERE created_by=p_actor AND request_key=p_key;
 IF FOUND THEN
  IF (saved.receipt_id,saved.return_ref,saved.reason,saved.request_items) IS DISTINCT FROM (p_receipt,btrim(p_ref),btrim(p_reason),normalized) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Return key conflict'; END IF;
  RETURN saved.id;
 END IF;
 SELECT * INTO pr FROM public.purchase_receipts WHERE id=p_receipt;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Receipt not found'; END IF;
 SELECT * INTO o FROM public.purchase_orders WHERE id=pr.order_id FOR UPDATE;
 -- Serializes with invoice creation for the same purchase order.
 IF EXISTS(SELECT 1 FROM public.supplier_invoice_receipts WHERE receipt_id=pr.id) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invoice already recorded; use the supplier credit workflow'; END IF;
 FOR item IN SELECT * FROM jsonb_to_recordset(normalized) AS x(product_id uuid,quantity numeric) ORDER BY product_id LOOP
  SELECT ri.quantity,pi.unit_cost INTO line FROM public.purchase_receipt_items ri JOIN public.purchase_order_items pi ON pi.order_id=o.id AND pi.product_id=ri.product_id WHERE ri.receipt_id=pr.id AND ri.product_id=item.product_id;
  IF NOT FOUND OR item.quantity IS NULL OR item.quantity<=0 OR trunc(item.quantity)<>item.quantity OR item.quantity>2147483647 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid returned quantity'; END IF;
  SELECT stock_quantity INTO stock FROM public.products WHERE id=item.product_id FOR UPDATE;
  IF item.quantity>line.quantity-private.receipt_pre_return_quantity(pr.id,item.product_id) OR item.quantity>stock THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Return exceeds received quantity or stock on hand'; END IF;
  expected:=expected+item.quantity*line.unit_cost;
 END LOOP;
 IF NOT(expected>=0 AND expected<1000000000000) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Return value is out of range'; END IF;
 INSERT INTO public.supplier_unbilled_returns(id,number,receipt_id,supplier_id,return_ref,reason,agreed_value,request_items,created_by,request_key) VALUES(new_id,'SUR-'||upper(replace(new_id::text,'-','')),pr.id,o.supplier_id,btrim(p_ref),btrim(p_reason),expected,normalized,p_actor,p_key);
 PERFORM set_config('bizinsight.allow_stock_change','true',true);
 PERFORM set_config('bizinsight.movement_type','adjustment',true);
 PERFORM set_config('bizinsight.movement_reason','Unbilled supplier return: '||btrim(p_reason),true);
 PERFORM set_config('bizinsight.reference_type','supplier_unbilled_return',true);
 PERFORM set_config('bizinsight.reference_id',new_id::text,true);
 PERFORM set_config('bizinsight.created_by',p_actor::text,true);
 FOR item IN SELECT * FROM jsonb_to_recordset(normalized) AS x(product_id uuid,quantity numeric) ORDER BY product_id LOOP
  INSERT INTO public.supplier_unbilled_return_items SELECT new_id,item.product_id,item.quantity::integer,pi.unit_cost FROM public.purchase_order_items pi WHERE pi.order_id=o.id AND pi.product_id=item.product_id;
  UPDATE public.products SET stock_quantity=stock_quantity-item.quantity::integer,updated_at=now() WHERE id=item.product_id;
 END LOOP;
 RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION private.receipt_pre_return_quantity(uuid,uuid),private.receipt_net_value(uuid),public.record_supplier_unbilled_return(uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.receipt_pre_return_quantity(uuid,uuid),private.receipt_net_value(uuid),public.record_supplier_unbilled_return(uuid,uuid,uuid,text,text,jsonb) TO service_role;

CREATE FUNCTION private.supplier_balance(p_invoice uuid)
RETURNS TABLE(gross numeric,credit numeric,net_paid numeric,outstanding numeric,refund_due numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT i.amount,c.credit,p.paid,greatest(i.amount-c.credit-p.paid,0),greatest(p.paid-i.amount+c.credit,0)
 FROM public.supplier_invoices i
 CROSS JOIN LATERAL (SELECT coalesce(sum(amount),0) credit FROM public.supplier_returns WHERE invoice_id=i.id)c
 CROSS JOIN LATERAL (SELECT coalesce(sum(CASE WHEN s.kind='payment' THEN f.amount ELSE -f.amount END),0) paid
 FROM public.supplier_cash s JOIN public.finance_entries f ON f.id=s.finance_entry_id WHERE s.invoice_id=i.id AND f.voided_at IS NULL)p
 WHERE i.id=p_invoice
$$;
CREATE FUNCTION public.record_supplier_invoice_group(p_actor uuid,p_key uuid,p_receipts jsonb,p_ref text,p_date date,p_amount numeric,p_tax numeric,p_freight numeric,p_charges numeric)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE i public.supplier_invoices%ROWTYPE; expected numeric; receipts uuid[]; saved uuid[]; supplier uuid; supplier_count integer; receipt_count integer;
BEGIN
 IF NOT private.finance_allowed(p_actor,'supplier_finance.invoice') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invoice permission required'; END IF;
 IF p_key IS NULL OR p_ref IS NULL OR length(btrim(p_ref)) NOT BETWEEN 1 AND 120 OR p_date IS NULL OR p_date>(now() AT TIME ZONE 'Asia/Kolkata')::date OR jsonb_typeof(p_receipts) IS DISTINCT FROM 'array' OR EXISTS(SELECT 1 FROM unnest(ARRAY[p_amount,p_tax,p_freight,p_charges]) n WHERE n IS NULL OR NOT(n>=0 AND n<1000000000000) OR round(n,2)<>n) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid invoice'; END IF;
 IF jsonb_array_length(p_receipts) NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Choose 1–50 receipts'; END IF;
 SELECT array_agg(DISTINCT value::uuid ORDER BY value::uuid) INTO receipts FROM jsonb_array_elements_text(p_receipts);
 IF cardinality(receipts)<>jsonb_array_length(p_receipts) OR array_position(receipts,NULL) IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Duplicate or missing receipt'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('supplier-invoice:'||p_actor||':'||p_key,0));
 SELECT * INTO i FROM public.supplier_invoices WHERE created_by=p_actor AND request_key=p_key;
 IF FOUND THEN
  SELECT array_agg(receipt_id ORDER BY receipt_id) INTO saved FROM public.supplier_invoice_receipts WHERE invoice_id=i.id;
  IF (saved,i.invoice_ref,i.invoice_date,i.amount,i.tax_amount,i.freight_amount,i.other_charges) IS DISTINCT FROM (receipts,btrim(p_ref),p_date,p_amount,p_tax,p_freight,p_charges) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Invoice key conflict'; END IF;
  RETURN i.id;
 END IF;
 -- Acquire all PO locks in deterministic order, including pre-invoice return writers.
 PERFORM 1 FROM public.purchase_orders o WHERE o.id IN (SELECT order_id FROM public.purchase_receipts WHERE id=ANY(receipts)) ORDER BY o.id FOR UPDATE;
 SELECT count(*),count(DISTINCT o.supplier_id),(array_agg(o.supplier_id))[1] INTO receipt_count,supplier_count,supplier FROM public.purchase_receipts r JOIN public.purchase_orders o ON o.id=r.order_id WHERE r.id=ANY(receipts);
 IF receipt_count<>cardinality(receipts) THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Receipt not found'; END IF;
 IF supplier_count<>1 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='All invoice receipts must belong to the same supplier'; END IF;
 IF EXISTS(SELECT 1 FROM public.supplier_invoice_receipts WHERE receipt_id=ANY(receipts)) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Receipt already matched to an invoice'; END IF;
 SELECT sum(private.receipt_net_value(r)) INTO expected FROM unnest(receipts) r;
 IF expected+p_tax+p_freight+p_charges IS DISTINCT FROM p_amount THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invoice must match received quantity at agreed cost net of unbilled returns plus explicit charges'; END IF;
 INSERT INTO public.supplier_invoices(receipt_id,supplier_id,invoice_ref,invoice_date,amount,goods_amount,tax_amount,freight_amount,other_charges,created_by,request_key) VALUES(receipts[1],supplier,btrim(p_ref),p_date,p_amount,expected,p_tax,p_freight,p_charges,p_actor,p_key) RETURNING * INTO i;
 INSERT INTO public.supplier_invoice_receipts(receipt_id,invoice_id,goods_amount) SELECT r,i.id,private.receipt_net_value(r) FROM unnest(receipts) r;
 RETURN i.id;
END $$;
-- Keep the existing single-receipt RPC as a compatibility wrapper.
CREATE FUNCTION public.record_supplier_invoice(p_actor uuid,p_key uuid,p_receipt uuid,p_ref text,p_date date,p_amount numeric)
RETURNS uuid LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT public.record_supplier_invoice_group(p_actor,p_key,jsonb_build_array(p_receipt),p_ref,p_date,p_amount,0,0,0)
$$;

CREATE FUNCTION public.record_supplier_receipt_return(p_actor uuid,p_key uuid,p_invoice uuid,p_receipt uuid,p_ref text,p_reason text,p_amount numeric,p_items jsonb,p_tax numeric,p_freight numeric,p_charges numeric)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE i public.supplier_invoices%ROWTYPE; r public.supplier_returns%ROWTYPE; item record; line record; already numeric; stock integer; expected numeric:=0; new_id uuid:=gen_random_uuid(); normalized jsonb; used record;
BEGIN
 IF NOT private.finance_allowed(p_actor,'supplier_finance.return') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Supplier return permission required'; END IF;
 IF p_key IS NULL OR p_receipt IS NULL OR EXISTS(SELECT 1 FROM unnest(ARRAY[p_tax,p_freight,p_charges]) n WHERE n IS NULL OR NOT(n>=0 AND n<1000000000000) OR round(n,2)<>n) OR p_ref IS NULL OR length(btrim(p_ref)) NOT BETWEEN 1 AND 120 OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 250 OR p_amount IS NULL OR NOT(p_amount>=0 AND p_amount<1000000000000) OR round(p_amount,2)<>p_amount OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid supplier return'; END IF;
 IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Select returned products'; END IF;
 SELECT jsonb_agg(value ORDER BY value->>'product_id') INTO normalized FROM jsonb_array_elements(p_items);
 IF (SELECT count(DISTINCT (value->>'product_id')::uuid) FROM jsonb_array_elements(normalized))<>jsonb_array_length(normalized) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Duplicate or missing returned product'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('supplier-return:'||p_actor||':'||p_key,0));
 SELECT * INTO r FROM public.supplier_returns WHERE created_by=p_actor AND request_key=p_key;
 IF FOUND THEN
 IF (r.invoice_id,r.receipt_id,r.credit_ref,r.reason,r.amount,r.request_items,r.tax_amount,r.freight_amount,r.other_charges) IS DISTINCT FROM (p_invoice,p_receipt,btrim(p_ref),btrim(p_reason),p_amount,normalized,p_tax,p_freight,p_charges) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Return key conflict'; END IF; RETURN r.id; END IF;
 SELECT * INTO i FROM public.supplier_invoices WHERE id=p_invoice;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Invoice not found'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('supplier-invoice-settle:'||i.id,0));
 IF NOT EXISTS(SELECT 1 FROM public.supplier_invoice_receipts WHERE invoice_id=i.id AND receipt_id=p_receipt) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Receipt does not belong to this invoice'; END IF;
 SELECT coalesce(sum(tax_amount),0) tax,coalesce(sum(freight_amount),0) freight,coalesce(sum(other_charges),0) charges INTO used FROM public.supplier_returns WHERE invoice_id=i.id;
 IF used.tax+p_tax>i.tax_amount OR used.freight+p_freight>i.freight_amount OR used.charges+p_charges>i.other_charges THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Credit exceeds original invoice charges'; END IF;
 PERFORM 1 FROM public.purchase_orders o JOIN public.purchase_receipts pr ON pr.order_id=o.id WHERE pr.id=p_receipt FOR UPDATE OF o;
 -- Validate and lock stock in the same order as receiving and sales.
 FOR item IN SELECT * FROM jsonb_to_recordset(normalized) AS x(product_id uuid,quantity numeric) ORDER BY product_id LOOP
 SELECT ri.quantity,pi.unit_cost INTO line FROM public.purchase_receipt_items ri JOIN public.purchase_receipts pr ON pr.id=ri.receipt_id JOIN public.purchase_order_items pi ON pi.order_id=pr.order_id AND pi.product_id=ri.product_id WHERE ri.receipt_id=p_receipt AND ri.product_id=item.product_id;
 IF NOT FOUND OR item.quantity IS NULL OR item.quantity<=0 OR trunc(item.quantity)<>item.quantity THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid returned quantity'; END IF;
 SELECT coalesce(sum(ri.quantity),0) INTO already FROM public.supplier_return_items ri JOIN public.supplier_returns sr ON sr.id=ri.return_id WHERE sr.invoice_id=i.id AND sr.receipt_id=p_receipt AND ri.product_id=item.product_id;
 SELECT stock_quantity INTO stock FROM public.products WHERE id=item.product_id FOR UPDATE;
 IF item.quantity>line.quantity-private.receipt_pre_return_quantity(p_receipt,item.product_id)-already OR item.quantity>stock THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Return exceeds received quantity or stock on hand'; END IF;
 expected:=expected+item.quantity*line.unit_cost;
 END LOOP;
 IF expected+p_tax+p_freight+p_charges IS DISTINCT FROM p_amount THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Credit must match returned quantity at agreed cost plus confirmed credited charges'; END IF;
 INSERT INTO public.supplier_returns(id,number,invoice_id,receipt_id,supplier_id,credit_ref,reason,amount,goods_amount,tax_amount,freight_amount,other_charges,request_items,created_by,request_key) VALUES(new_id,'SCN-'||upper(replace(new_id::text,'-','')),i.id,p_receipt,i.supplier_id,btrim(p_ref),btrim(p_reason),p_amount,expected,p_tax,p_freight,p_charges,normalized,p_actor,p_key);
 PERFORM set_config('bizinsight.allow_stock_change','true',true);
 PERFORM set_config('bizinsight.movement_type','adjustment',true);
 PERFORM set_config('bizinsight.movement_reason','Supplier return: '||btrim(p_reason),true);
 PERFORM set_config('bizinsight.reference_type','supplier_return',true);
 PERFORM set_config('bizinsight.reference_id',new_id::text,true);
 PERFORM set_config('bizinsight.created_by',p_actor::text,true);
 FOR item IN SELECT * FROM jsonb_to_recordset(normalized) AS x(product_id uuid,quantity numeric) ORDER BY product_id LOOP
 INSERT INTO public.supplier_return_items SELECT new_id,item.product_id,item.quantity::integer,pi.unit_cost FROM public.purchase_order_items pi JOIN public.purchase_receipts pr ON pr.order_id=pi.order_id WHERE pr.id=p_receipt AND pi.product_id=item.product_id;
 UPDATE public.products SET stock_quantity=stock_quantity-item.quantity::integer,updated_at=now() WHERE id=item.product_id;
 END LOOP;
 RETURN new_id;
END $$;

CREATE FUNCTION public.record_supplier_return(p_actor uuid,p_key uuid,p_invoice uuid,p_ref text,p_reason text,p_amount numeric,p_items jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE receipt uuid;
BEGIN
 IF NOT private.finance_allowed(p_actor,'supplier_finance.return') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Supplier return permission required'; END IF;
 SELECT receipt_id INTO receipt FROM public.supplier_invoices WHERE id=p_invoice;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Invoice not found'; END IF;
 IF (SELECT count(*) FROM public.supplier_invoice_receipts WHERE invoice_id=p_invoice)>1 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Select the receipt for this consolidated invoice'; END IF;
 RETURN public.record_supplier_receipt_return(p_actor,p_key,p_invoice,receipt,p_ref,p_reason,p_amount,p_items,0,0,0);
END $$;

CREATE FUNCTION public.record_supplier_cash(p_actor uuid,p_key uuid,p_invoice uuid,p_kind text,p_amount numeric,p_method text,p_ref text,p_date date,p_original uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE i public.supplier_invoices%ROWTYPE; s public.supplier_cash%ROWTYPE; f public.finance_entries%ROWTYPE; b record; available numeric; new_id uuid:=gen_random_uuid();
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN ('payment','refund') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid cash kind'; END IF;
 IF NOT private.finance_allowed(p_actor,CASE WHEN p_kind='payment' THEN 'supplier_finance.pay' ELSE 'supplier_finance.refund' END) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Supplier cash permission required'; END IF;
 IF p_key IS NULL OR p_amount IS NULL OR NOT(p_amount>0 AND p_amount<1000000000000) OR round(p_amount,2)<>p_amount OR p_method IS NULL OR p_method NOT IN ('cash','upi','bank_transfer','card','other') OR length(p_ref)>120 OR (p_method<>'cash' AND nullif(btrim(p_ref),'') IS NULL) OR p_date IS NULL OR p_date>(now() AT TIME ZONE 'Asia/Kolkata')::date OR (p_kind='payment' AND p_original IS NOT NULL) OR (p_kind='refund' AND p_original IS NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid cash details'; END IF;
 p_ref:=nullif(btrim(p_ref),'');
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text||':'||p_key::text,0));
 SELECT * INTO f FROM public.finance_entries WHERE created_by=p_actor AND request_key=p_key;
 IF FOUND THEN
 SELECT * INTO s FROM public.supplier_cash WHERE finance_entry_id=f.id;
 IF NOT FOUND OR (s.invoice_id,s.kind,f.amount,f.payment_method,f.reference,f.entry_date,s.original_id) IS DISTINCT FROM (p_invoice,p_kind,p_amount,p_method,p_ref,p_date,p_original) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Cash request key conflict'; END IF; RETURN s.id; END IF;
 SELECT * INTO i FROM public.supplier_invoices WHERE id=p_invoice;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Invoice not found'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('supplier-invoice-settle:'||i.id,0));
 SELECT * INTO b FROM private.supplier_balance(i.id);
 IF p_kind='payment' AND p_amount>b.outstanding THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Payment exceeds outstanding payable'; END IF;
 IF p_kind='refund' THEN
 SELECT f0.amount-coalesce((SELECT sum(f1.amount) FROM public.supplier_cash s1 JOIN public.finance_entries f1 ON f1.id=s1.finance_entry_id WHERE s1.original_id=s0.id AND f1.voided_at IS NULL),0) INTO available
 FROM public.supplier_cash s0 JOIN public.finance_entries f0 ON f0.id=s0.finance_entry_id WHERE s0.id=p_original AND s0.invoice_id=i.id AND s0.kind='payment' AND f0.voided_at IS NULL AND f0.entry_date<=p_date;
 IF NOT FOUND OR p_amount>available OR p_amount>b.refund_due THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Refund exceeds supplier credit or original payment'; END IF; END IF;
 INSERT INTO public.finance_entries(request_key,entry_date,kind,category,amount,payment_method,reference,description,created_by,source_type)
 VALUES(p_key,p_date,CASE WHEN p_kind='payment' THEN 'expense' ELSE 'income' END,'Supplier '||p_kind,p_amount,p_method,p_ref,'Supplier invoice '||i.invoice_ref,p_actor,'supplier_'||p_kind) RETURNING * INTO f;
 INSERT INTO public.supplier_cash(id,number,invoice_id,finance_entry_id,kind,original_id) VALUES(new_id,'SV-'||upper(replace(new_id::text,'-','')),i.id,f.id,p_kind,p_original);
 RETURN new_id;
END $$;

CREATE FUNCTION public.void_supplier_cash(p_actor uuid,p_id uuid,p_reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE s public.supplier_cash%ROWTYPE; f public.finance_entries%ROWTYPE;
BEGIN
 IF NOT private.finance_allowed(p_actor,'supplier_finance.void') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Supplier void permission required'; END IF;
 IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 250 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Void reason required'; END IF;
 SELECT * INTO s FROM public.supplier_cash WHERE id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Voucher not found'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('supplier-invoice-settle:'||s.invoice_id,0));
 SELECT * INTO f FROM public.finance_entries WHERE id=s.finance_entry_id FOR UPDATE;
 IF f.voided_at IS NOT NULL THEN
 IF f.voided_by=p_actor AND f.void_reason=btrim(p_reason) THEN RETURN s.id; END IF;
 RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Voucher already voided'; END IF;
 IF EXISTS(SELECT 1 FROM public.supplier_cash r JOIN public.finance_entries rf ON rf.id=r.finance_entry_id WHERE r.original_id=s.id AND rf.voided_at IS NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Void linked refunds first'; END IF;
 UPDATE public.finance_entries SET voided_by=p_actor,voided_at=now(),void_reason=btrim(p_reason) WHERE id=f.id;
 RETURN s.id;
END $$;

CREATE FUNCTION public.supplier_finance_workspace(p_actor uuid,p_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'supplier_finance.view') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Supplier finance view permission required'; END IF;
 IF p_offset IS NULL OR p_offset<0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid offset'; END IF;
 SELECT jsonb_build_object('total',(SELECT count(*) FROM public.purchase_receipts),'receipts',coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb)) INTO result FROM (
 SELECT pr.id,pr.number,pr.created_at,o.number AS order_number,o.status AS order_status,s.name AS supplier_name,s.id AS supplier_id,
 private.receipt_net_value(pr.id)::text AS expected_amount,
 i.id AS invoice_id,i.invoice_ref,i.invoice_date,to_jsonb(b) AS balance,i.goods_amount,i.tax_amount,i.freight_amount,i.other_charges,
 (SELECT count(*) FROM public.supplier_invoice_receipts ir WHERE ir.invoice_id=i.id) AS invoice_receipt_count,
 (SELECT CASE WHEN bool_or(x.order_count>1) THEN NULL ELSE coalesce(sum(b2.outstanding),0)::text END FROM (SELECT ir.invoice_id,(SELECT count(DISTINCT r3.order_id) FROM public.supplier_invoice_receipts ir3 JOIN public.purchase_receipts r3 ON r3.id=ir3.receipt_id WHERE ir3.invoice_id=ir.invoice_id) order_count FROM public.supplier_invoice_receipts ir JOIN public.purchase_receipts r2 ON r2.id=ir.receipt_id WHERE r2.order_id=o.id GROUP BY ir.invoice_id) x CROSS JOIN LATERAL private.supplier_balance(x.invoice_id) b2) AS order_outstanding,
 (SELECT CASE WHEN bool_or(x.order_count>1) THEN NULL ELSE coalesce(sum(b2.refund_due),0)::text END FROM (SELECT ir.invoice_id,(SELECT count(DISTINCT r3.order_id) FROM public.supplier_invoice_receipts ir3 JOIN public.purchase_receipts r3 ON r3.id=ir3.receipt_id WHERE ir3.invoice_id=ir.invoice_id) order_count FROM public.supplier_invoice_receipts ir JOIN public.purchase_receipts r2 ON r2.id=ir.receipt_id WHERE r2.order_id=o.id GROUP BY ir.invoice_id) x CROSS JOIN LATERAL private.supplier_balance(x.invoice_id) b2) AS order_refund_due,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('product_id',ri.product_id,'name',p.name,'quantity',ri.quantity,'unit_cost',(SELECT pi.unit_cost::text FROM public.purchase_order_items pi WHERE pi.order_id=o.id AND pi.product_id=ri.product_id),'returned',private.receipt_pre_return_quantity(pr.id,ri.product_id)+coalesce((SELECT sum(sri.quantity) FROM public.supplier_return_items sri JOIN public.supplier_returns sr ON sr.id=sri.return_id WHERE sr.invoice_id=i.id AND sr.receipt_id=pr.id AND sri.product_id=ri.product_id),0))), '[]'::jsonb) FROM public.purchase_receipt_items ri JOIN public.products p ON p.id=ri.product_id WHERE ri.receipt_id=pr.id) AS items,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('id',sc.id,'number',sc.number,'kind',sc.kind,'original_id',sc.original_id,'amount',f.amount::text,'method',f.payment_method,'reference',f.reference,'date',f.entry_date,'created_by',f.created_by,'created_at',f.created_at,'voided_by',f.voided_by,'voided_at',f.voided_at,'void_reason',f.void_reason) ORDER BY f.created_at DESC),'[]'::jsonb) FROM public.supplier_cash sc JOIN public.finance_entries f ON f.id=sc.finance_entry_id WHERE sc.invoice_id=i.id) AS cash,
 (SELECT coalesce(jsonb_agg(to_jsonb(sr) || jsonb_build_object('items',(SELECT jsonb_agg(to_jsonb(sri)) FROM public.supplier_return_items sri WHERE sri.return_id=sr.id)) ORDER BY sr.created_at DESC),'[]'::jsonb) FROM public.supplier_returns sr WHERE sr.invoice_id=i.id AND sr.receipt_id=pr.id) AS credits,
 (SELECT coalesce(jsonb_agg(to_jsonb(ur) || jsonb_build_object('items',(SELECT jsonb_agg(to_jsonb(ui)) FROM public.supplier_unbilled_return_items ui WHERE ui.return_id=ur.id)) ORDER BY ur.created_at DESC),'[]'::jsonb) FROM public.supplier_unbilled_returns ur WHERE ur.receipt_id=pr.id) AS unbilled_returns
 FROM public.purchase_receipts pr JOIN public.purchase_orders o ON o.id=pr.order_id JOIN public.suppliers s ON s.id=o.supplier_id
 LEFT JOIN public.supplier_invoice_receipts ir ON ir.receipt_id=pr.id LEFT JOIN public.supplier_invoices i ON i.id=ir.invoice_id LEFT JOIN LATERAL private.supplier_balance(i.id) b ON true
 ORDER BY pr.created_at DESC,pr.id DESC LIMIT 50 OFFSET p_offset
 )q;
 RETURN result;
END $$;

CREATE FUNCTION public.supplier_accounting_report(p_actor uuid,p_start date,p_end date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'finance.reconcile') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Reconciliation permission required'; END IF;
 IF p_start IS NULL OR p_end IS NULL OR p_start>p_end THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid period'; END IF;
 SELECT jsonb_build_object(
 'invoice_total',coalesce(sum(b.gross),0)::text,'invoice_goods',coalesce(sum(i.goods_amount),0)::text,'invoice_tax',coalesce(sum(i.tax_amount),0)::text,'invoice_freight',coalesce(sum(i.freight_amount),0)::text,'invoice_other_charges',coalesce(sum(i.other_charges),0)::text,'credit_total',coalesce(sum(b.credit),0)::text,
 'net_paid',coalesce(sum(b.net_paid),0)::text,'outstanding',coalesce(sum(b.outstanding),0)::text,'refund_due',coalesce(sum(b.refund_due),0)::text,
 'unbilled_receipt_value',(SELECT coalesce(sum(private.receipt_net_value(pr.id)),0)::text FROM public.purchase_receipts pr WHERE NOT EXISTS(SELECT 1 FROM public.supplier_invoice_receipts ir WHERE ir.receipt_id=pr.id)),
 'period_supplier_payments',(SELECT coalesce(sum(amount),0)::text FROM public.finance_entries WHERE source_type='supplier_payment' AND voided_at IS NULL AND entry_date BETWEEN p_start AND p_end),
 'period_supplier_refunds',(SELECT coalesce(sum(amount),0)::text FROM public.finance_entries WHERE source_type='supplier_refund' AND voided_at IS NULL AND entry_date BETWEEN p_start AND p_end),
 'estimated_inventory_known_value',(SELECT coalesce(sum(stock_quantity*cost_price),0)::text FROM public.products WHERE cost_price>0 AND cost_price<1000000000000),
 'unknown_inventory_units',(SELECT coalesce(sum(stock_quantity),0) FROM public.products WHERE cost_price IS NULL OR NOT(cost_price>0 AND cost_price<1000000000000))
 ) INTO result FROM public.supplier_invoices i CROSS JOIN LATERAL private.supplier_balance(i.id) b;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION private.supplier_balance(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.supplier_balance(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.record_supplier_invoice_group(uuid,uuid,jsonb,text,date,numeric,numeric,numeric,numeric),public.record_supplier_receipt_return(uuid,uuid,uuid,uuid,text,text,numeric,jsonb,numeric,numeric,numeric),public.record_supplier_invoice(uuid,uuid,uuid,text,date,numeric),public.record_supplier_return(uuid,uuid,uuid,text,text,numeric,jsonb),public.record_supplier_cash(uuid,uuid,uuid,text,numeric,text,text,date,uuid),public.void_supplier_cash(uuid,uuid,text),public.supplier_finance_workspace(uuid,integer),public.supplier_accounting_report(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_supplier_invoice_group(uuid,uuid,jsonb,text,date,numeric,numeric,numeric,numeric),public.record_supplier_receipt_return(uuid,uuid,uuid,uuid,text,text,numeric,jsonb,numeric,numeric,numeric),public.record_supplier_invoice(uuid,uuid,uuid,text,date,numeric),public.record_supplier_return(uuid,uuid,uuid,text,text,numeric,jsonb),public.record_supplier_cash(uuid,uuid,uuid,text,numeric,text,text,date,uuid),public.void_supplier_cash(uuid,uuid,text),public.supplier_finance_workspace(uuid,integer),public.supplier_accounting_report(uuid,date,date) TO service_role;
COMMIT;
