-- Forward-only accounting recognition. Never infer historical completion dates
-- or classify old cash entries automatically.
BEGIN;
LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.permission_catalog(code,module_key,label,description,sort_order) VALUES
 ('finance.accounting.record','finance','Record accounting adjustments','Recognize documented operating expenses, other income/expenses and income tax independently of cash',104),
 ('finance.accounting.void','finance','Void accounting adjustments','Correct recognized accounting postings with an audit reason',105);
CREATE TABLE private.order_completion_events(
 order_id uuid PRIMARY KEY REFERENCES public.orders(id),
 recognized_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_completion_events_date ON private.order_completion_events(recognized_at);
ALTER TABLE private.order_completion_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.order_completion_events FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON private.order_completion_events TO service_role;
CREATE FUNCTION private.capture_order_completion() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.status='completed' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM 'completed') THEN
  INSERT INTO private.order_completion_events(order_id) VALUES(NEW.id);
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.capture_order_completion() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER capture_order_completion AFTER INSERT OR UPDATE OF status ON public.orders
 FOR EACH ROW EXECUTE FUNCTION private.capture_order_completion();

CREATE TABLE public.accounting_postings(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 number text NOT NULL UNIQUE,
 recognized_on date NOT NULL,
 kind text NOT NULL CHECK(kind IN ('operating_expense','other_income','other_expense','income_tax')),
 category text NOT NULL CHECK(length(btrim(category)) BETWEEN 1 AND 80),
 amount numeric(14,2) NOT NULL CHECK(amount>0),
 document_ref text NOT NULL CHECK(length(btrim(document_ref)) BETWEEN 1 AND 120),
 notes text CHECK(length(notes)<=500),
 cash_entry_id uuid REFERENCES public.finance_entries(id),
 created_by uuid NOT NULL REFERENCES public.profiles(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 request_key uuid NOT NULL, UNIQUE(created_by,request_key),
 voided_by uuid REFERENCES public.profiles(id),voided_at timestamptz,void_reason text CHECK(length(btrim(void_reason)) BETWEEN 1 AND 250),
 CHECK((voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL) OR (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL))
);
CREATE UNIQUE INDEX accounting_posting_ref ON public.accounting_postings(lower(document_ref)) WHERE voided_at IS NULL;
CREATE UNIQUE INDEX accounting_posting_cash ON public.accounting_postings(cash_entry_id) WHERE cash_entry_id IS NOT NULL AND voided_at IS NULL;
CREATE INDEX accounting_postings_date ON public.accounting_postings(recognized_on DESC,id);
ALTER TABLE public.accounting_postings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.accounting_postings FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.accounting_postings TO service_role;
GRANT UPDATE(voided_by,voided_at,void_reason) ON public.accounting_postings TO service_role;

CREATE FUNCTION public.record_accounting_posting(p_actor uuid,p_key uuid,p_date date,p_kind text,p_category text,p_amount numeric,p_ref text,p_notes text,p_cash uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE saved public.accounting_postings%ROWTYPE; cash public.finance_entries%ROWTYPE; new_id uuid:=gen_random_uuid();
BEGIN
 IF NOT private.finance_allowed(p_actor,'finance.accounting.record') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Accounting posting permission required'; END IF;
 IF p_key IS NULL OR p_date IS NULL OR p_date>(now() AT TIME ZONE 'Asia/Kolkata')::date OR p_kind IS NULL OR p_kind NOT IN ('operating_expense','other_income','other_expense','income_tax') OR p_category IS NULL OR length(btrim(p_category)) NOT BETWEEN 1 AND 80 OR p_amount IS NULL OR NOT(p_amount>0 AND p_amount<1000000000000) OR round(p_amount,2)<>p_amount OR p_ref IS NULL OR length(btrim(p_ref)) NOT BETWEEN 1 AND 120 OR length(p_notes)>500 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid accounting posting'; END IF;
 p_notes:=nullif(btrim(p_notes),'');
 PERFORM pg_advisory_xact_lock(hashtextextended('accounting:'||p_actor||':'||p_key,0));
 SELECT * INTO saved FROM public.accounting_postings WHERE created_by=p_actor AND request_key=p_key;
 IF FOUND THEN
  IF (saved.recognized_on,saved.kind,saved.category,saved.amount,saved.document_ref,saved.notes,saved.cash_entry_id) IS DISTINCT FROM (p_date,p_kind,btrim(p_category),p_amount,btrim(p_ref),p_notes,p_cash) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Accounting request key conflict'; END IF;
  RETURN saved.id;
 END IF;
 IF p_cash IS NOT NULL THEN
  SELECT * INTO cash FROM public.finance_entries WHERE id=p_cash FOR UPDATE;
  IF NOT FOUND OR cash.voided_at IS NOT NULL OR cash.source_type<>'manual' OR cash.amount<>p_amount OR cash.kind<>(CASE WHEN p_kind='other_income' THEN 'income' ELSE 'expense' END) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Linked manual cash entry must match the posting exactly'; END IF;
 END IF;
 INSERT INTO public.accounting_postings(id,number,recognized_on,kind,category,amount,document_ref,notes,cash_entry_id,created_by,request_key)
 VALUES(new_id,'AP-'||upper(replace(new_id::text,'-','')),p_date,p_kind,btrim(p_category),p_amount,btrim(p_ref),p_notes,p_cash,p_actor,p_key);
 RETURN new_id;
END $$;
CREATE FUNCTION public.void_accounting_posting(p_actor uuid,p_id uuid,p_reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE saved public.accounting_postings%ROWTYPE;
BEGIN
 IF NOT private.finance_allowed(p_actor,'finance.accounting.void') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Accounting void permission required'; END IF;
 IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 250 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Void reason required'; END IF;
 SELECT * INTO saved FROM public.accounting_postings WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Accounting posting not found'; END IF;
 IF saved.voided_at IS NOT NULL THEN
  IF saved.voided_by=p_actor AND saved.void_reason=btrim(p_reason) THEN RETURN saved.id; END IF;
  RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Accounting posting already voided';
 END IF;
 UPDATE public.accounting_postings SET voided_by=p_actor,voided_at=now(),void_reason=btrim(p_reason) WHERE id=p_id;
 RETURN p_id;
END $$;

CREATE FUNCTION public.period_accounting_report(p_actor uuid,p_start date,p_end date,p_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'finance.reconcile') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Financial reconciliation permission required'; END IF;
 IF p_start IS NULL OR p_end IS NULL OR p_end<p_start OR p_end-p_start>366 OR p_offset IS NULL OR p_offset<0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid report range'; END IF;
 WITH period AS(SELECT p_start::timestamp AT TIME ZONE 'Asia/Kolkata' starts,(p_end+1)::timestamp AT TIME ZONE 'Asia/Kolkata' ends),
 completed AS(
  SELECT o.id,o.total_amount-o.tax_amount revenue FROM private.order_completion_events e JOIN public.orders o ON o.id=e.order_id,period p
   WHERE e.recognized_at>=p.starts AND e.recognized_at<p.ends
 ), credit_sequence AS(
  SELECT r.id,r.order_id,r.created_at,r.credit_amount,o.total_amount,o.tax_amount,
   sum(r.credit_amount) OVER(PARTITION BY r.order_id ORDER BY r.created_at,r.id) cumulative
  FROM public.order_returns r JOIN public.orders o ON o.id=r.order_id
 ), credits AS(
  SELECT c.id,c.order_id,CASE WHEN total_amount>0 THEN round(cumulative*(total_amount-tax_amount)/total_amount,2)-round((cumulative-credit_amount)*(total_amount-tax_amount)/total_amount,2) ELSE 0 END revenue
  FROM credit_sequence c,period p WHERE c.created_at>=p.starts AND c.created_at<p.ends
 ), line_events AS(
  SELECT 'sale'::text kind,c.id ref,i.product_id,sum(i.quantity) quantity FROM completed c JOIN public.order_items i ON i.order_id=c.id GROUP BY c.id,i.product_id
  UNION ALL SELECT 'return',c.id,i.product_id,sum(i.quantity) FROM credits c JOIN public.order_return_items i ON i.return_id=c.id WHERE i.restock GROUP BY c.id,i.product_id
 ), priced AS(
  SELECT e.kind,e.ref,e.product_id,e.quantity,
   coalesce(sum(abs(a.quantity_delta)),0) allocated,
   coalesce(sum(abs(a.quantity_delta)) FILTER(WHERE l.landed_confirmed),0) verified,
   coalesce(sum(abs(a.quantity_delta)*l.landed_unit_cost) FILTER(WHERE l.landed_confirmed),0) cost
  FROM line_events e
  LEFT JOIN public.inventory_movements m ON m.product_id=e.product_id AND m.reference_id=e.ref AND ((e.kind='sale' AND m.reference_type='order' AND m.movement_type='sale') OR (e.kind='return' AND m.reference_type='order_return' AND m.movement_type='sale_reversal'))
  LEFT JOIN private.inventory_lot_movements a ON a.movement_id=m.id LEFT JOIN private.inventory_lot_cost_basis l ON l.id=a.lot_id
  GROUP BY e.kind,e.ref,e.product_id,e.quantity
 ), costing AS(
  SELECT count(*) FILTER(WHERE quantity<>allocated OR quantity<>verified) unverified_lines,
   coalesce(sum(CASE WHEN kind='sale' THEN cost ELSE -cost END),0) cogs
  FROM priced
 ), income AS(
  SELECT coalesce((SELECT sum(revenue) FROM completed),0) sales,coalesce((SELECT sum(revenue) FROM credits),0) returns,
   (SELECT count(*) FROM completed c WHERE NOT EXISTS(SELECT 1 FROM public.order_items i WHERE i.order_id=c.id)) missing_orders,
   (SELECT count(*) FROM public.orders o WHERE o.status='completed' AND NOT EXISTS(SELECT 1 FROM private.order_completion_events e WHERE e.order_id=o.id)) historical_orders
 ), postings AS(
  SELECT coalesce(sum(amount) FILTER(WHERE kind='operating_expense'),0) operating_expense,
   coalesce(sum(amount) FILTER(WHERE kind='other_income'),0) other_income,
   coalesce(sum(amount) FILTER(WHERE kind='other_expense'),0) other_expense,
   coalesce(sum(amount) FILTER(WHERE kind='income_tax'),0) income_tax
  FROM public.accounting_postings WHERE recognized_on BETWEEN p_start AND p_end AND voided_at IS NULL
 ), purchase_variances AS(
  SELECT count(*) FILTER(WHERE (i.tax_amount+i.freight_amount+i.other_charges)>0 AND cc.return_id IS NULL) missing_credit_costs,
   coalesce(sum(cc.variance),0) variance
  FROM public.supplier_returns r JOIN public.supplier_invoices i ON i.id=r.invoice_id LEFT JOIN private.supplier_credit_costing cc ON cc.return_id=r.id,period p
  WHERE r.created_at>=p.starts AND r.created_at<p.ends
 ), history AS(
  SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) items FROM (
   SELECT a.*,CASE WHEN a.cash_entry_id IS NULL THEN 'unlinked' WHEN f.voided_at IS NULL THEN 'linked' ELSE 'cash_voided' END cash_status
   FROM public.accounting_postings a LEFT JOIN public.finance_entries f ON f.id=a.cash_entry_id
   WHERE a.recognized_on BETWEEN p_start AND p_end ORDER BY a.recognized_on DESC,a.created_at DESC,a.id LIMIT 50 OFFSET p_offset
  ) q
 )
 SELECT jsonb_build_object('sales_ex_tax',sales::text,'return_credits_ex_tax',returns::text,
 'net_recognized_sales',(sales-returns)::text,'unverified_cost_lines',unverified_lines,'historical_orders_without_recognition_date',historical_orders,
 'unreconciled_supplier_credits',missing_credit_costs,'supplier_return_cost_variance',variance::text,
 'recorded_operating_expenses',operating_expense::text,'recorded_other_income',other_income::text,'recorded_other_expenses',other_expense::text,'recorded_income_tax',income_tax::text,
 'verified_period_cogs',CASE WHEN unverified_lines=0 AND missing_orders=0 THEN round(cogs,2)::text ELSE NULL END,
 'recorded_gross_profit',CASE WHEN unverified_lines=0 AND missing_orders=0 THEN round(sales-returns-round(cogs,2),2)::text ELSE NULL END,
 'recorded_operating_profit',CASE WHEN unverified_lines=0 AND missing_orders=0 AND missing_credit_costs=0 THEN round(sales-returns-round(cogs,2)-operating_expense+variance,2)::text ELSE NULL END,
 'recorded_net_profit',CASE WHEN unverified_lines=0 AND missing_orders=0 AND missing_credit_costs=0 THEN round(sales-returns-round(cogs,2)-operating_expense+variance+other_income-other_expense-income_tax,2)::text ELSE NULL END,
 'total',(SELECT count(*) FROM public.accounting_postings WHERE recognized_on BETWEEN p_start AND p_end),'postings',items)
 INTO result FROM income,costing,postings,purchase_variances,history;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.record_accounting_posting(uuid,uuid,date,text,text,numeric,text,text,uuid),public.void_accounting_posting(uuid,uuid,text),public.period_accounting_report(uuid,date,date,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_accounting_posting(uuid,uuid,date,text,text,numeric,text,text,uuid),public.void_accounting_posting(uuid,uuid,text),public.period_accounting_report(uuid,date,date,integer) TO service_role;
COMMIT;
