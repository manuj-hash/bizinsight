-- Forward-only cost capture; historical costs must never be invented from today's catalog.
BEGIN;
INSERT INTO public.permission_catalog(code,module_key,label,description,sort_order) VALUES
('finance.reconcile','finance','View Financial Reconciliation','Compare completed order value, returns, cash and estimated cost coverage',103);
CREATE TABLE private.order_line_costs(
 order_item_id uuid PRIMARY KEY REFERENCES public.order_items(id) ON DELETE RESTRICT,
 unit_cost numeric CHECK(unit_cost>0 AND unit_cost<1000000000000),
 captured_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.order_line_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.order_line_costs FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON private.order_line_costs TO service_role;
CREATE FUNCTION private.capture_order_line_cost()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 INSERT INTO private.order_line_costs(order_item_id,unit_cost)
 SELECT NEW.id,CASE WHEN cost_price>0 AND cost_price<1000000000000 THEN cost_price ELSE NULL END
 FROM public.products WHERE id=NEW.product_id;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.capture_order_line_cost() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.capture_order_line_cost() TO service_role;
CREATE TRIGGER capture_order_line_cost AFTER INSERT ON public.order_items FOR EACH ROW EXECUTE FUNCTION private.capture_order_line_cost();

CREATE FUNCTION public.finance_reconciliation(p_actor uuid,p_start date,p_end date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'finance.reconcile') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Financial reconciliation permission required'; END IF;
 IF p_start IS NULL OR p_end IS NULL OR p_end<p_start OR p_end-p_start>366 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid report range'; END IF;
 -- Sales cohort uses order placement date and current completed status; credits
 -- reflect all returns recorded so far against that cohort. Cash uses entry date.
 WITH cohort AS(
   SELECT o.id,o.total_amount,o.tax_amount,private.order_credit_total(o.id) AS credit
   FROM public.orders o WHERE o.status='completed'
      AND o.ordered_at>=p_start::timestamp AT TIME ZONE 'Asia/Kolkata'
      AND o.ordered_at<(p_end+1)::timestamp AT TIME ZONE 'Asia/Kolkata'
 ), sales AS(
   SELECT count(*) AS completed_count,count(*) FILTER(WHERE NOT EXISTS(SELECT 1 FROM public.order_items i WHERE i.order_id=cohort.id)) AS missing_orders,COALESCE(sum(total_amount),0) AS gross,
      COALESCE(sum(credit),0) AS credited,
      COALESCE(sum(total_amount-credit),0) AS net_value,
      COALESCE(sum(CASE WHEN total_amount>0 THEN round((total_amount-credit)*(total_amount-COALESCE(tax_amount,0))/total_amount,2) ELSE 0 END),0) AS net_ex_tax
   FROM cohort
 ), lines AS(
   SELECT i.id,l.unit_cost,i.quantity,
     COALESCE((SELECT sum(ri.quantity) FROM public.order_return_items ri JOIN public.order_returns r ON r.id=ri.return_id
      WHERE r.order_id=i.order_id AND ri.product_id=i.product_id AND ri.restock),0) AS restocked,
     (SELECT count(*) FROM public.order_items d WHERE d.order_id=i.order_id AND d.product_id=i.product_id) AS same_product_lines
   FROM cohort c JOIN public.order_items i ON i.order_id=c.id
   LEFT JOIN private.order_line_costs l ON l.order_item_id=i.id
 ), costs AS(
   SELECT count(*) AS line_count,
      count(*) FILTER(WHERE unit_cost IS NULL OR same_product_lines<>1 OR restocked>quantity) AS unknown_count,
      COALESCE(sum(unit_cost*(quantity-restocked)) FILTER(WHERE unit_cost IS NOT NULL AND same_product_lines=1 AND restocked<=quantity),0) AS known_cost
   FROM lines
 ), cash AS(
   SELECT COALESCE(sum(amount) FILTER(WHERE kind='income'),0) AS income,
    COALESCE(sum(amount) FILTER(WHERE kind='expense'),0) AS expense,
    COALESCE(sum(amount) FILTER(WHERE source_type='order_payment'),0) AS order_receipts,
    COALESCE(sum(amount) FILTER(WHERE source_type='order_refund'),0) AS order_refunds,
    COALESCE(sum(amount) FILTER(WHERE source_type='manual' AND kind='income'),0) AS manual_income,
    COALESCE(sum(amount) FILTER(WHERE source_type='manual' AND kind='expense'),0) AS manual_expense
   FROM public.finance_entries WHERE entry_date BETWEEN p_start AND p_end AND voided_at IS NULL
 )
 SELECT jsonb_build_object('completed_orders',completed_count,'gross_order_value',gross::text,'return_credits',credited::text,
   'net_order_value',net_value::text,'net_sales_ex_tax',net_ex_tax::text,'line_count',line_count,'unknown_cost_lines',unknown_count,'orders_without_lines',missing_orders,
   'known_cost',round(known_cost,2)::text,
   'estimated_cogs',CASE WHEN unknown_count=0 AND missing_orders=0 THEN round(known_cost,2)::text ELSE NULL END,
   'estimated_gross_margin',CASE WHEN unknown_count=0 AND missing_orders=0 THEN round(net_ex_tax-known_cost,2)::text ELSE NULL END,
   'cash_income',income::text,'cash_expense',expense::text,'net_cash',(income-expense)::text,
   'order_receipts',order_receipts::text,'order_refunds',order_refunds::text,'manual_income',manual_income::text,'manual_expense',manual_expense::text)
 INTO result FROM sales,costs,cash;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.finance_reconciliation(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_reconciliation(uuid,date,date) TO service_role;
COMMIT;
