-- Forward-only FIFO cost layers. Existing units have unknown historical cost.
-- Invoice-confirmed goods costs are separate from landed costs (tax/freight
-- allocation remains unverified until explicitly classified).
BEGIN;
LOCK TABLE public.products,public.inventory_movements IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE private.inventory_lots(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 product_id uuid NOT NULL REFERENCES public.products(id),
 origin_movement_id uuid UNIQUE REFERENCES public.inventory_movements(id),
 receipt_id uuid REFERENCES public.purchase_receipts(id),
 unit_goods_cost numeric(14,2) CHECK(unit_goods_cost>=0),
 original_quantity integer NOT NULL CHECK(original_quantity>0),
 remaining_quantity integer NOT NULL CHECK(remaining_quantity>=0 AND remaining_quantity<=original_quantity),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((receipt_id IS NULL)=(unit_goods_cost IS NULL)),
 UNIQUE(receipt_id,product_id)
);
CREATE INDEX inventory_lots_fifo ON private.inventory_lots(product_id,created_at,id);
CREATE TABLE private.inventory_lot_movements(
 movement_id uuid NOT NULL REFERENCES public.inventory_movements(id),
 lot_id uuid NOT NULL REFERENCES private.inventory_lots(id),
 quantity_delta integer NOT NULL CHECK(quantity_delta<>0),
 PRIMARY KEY(movement_id,lot_id)
);
CREATE INDEX inventory_lot_movements_lot ON private.inventory_lot_movements(lot_id);
ALTER TABLE private.inventory_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.inventory_lot_movements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.inventory_lots,private.inventory_lot_movements FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON private.inventory_lots,private.inventory_lot_movements TO service_role;
-- Do not infer historical lot cost from current catalogue price or historical
-- invoices: there is no reliable record of which old units remain in stock.
INSERT INTO private.inventory_lots(product_id,original_quantity,remaining_quantity)
SELECT id,stock_quantity,stock_quantity FROM public.products WHERE stock_quantity>0;

CREATE FUNCTION private.capture_inventory_lot_movement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE remaining integer; take integer; lot record; new_lot uuid; receipt uuid; cost numeric; v_order_id uuid; before_total bigint; tracked boolean;
BEGIN
 -- The product update and its inventory movement are already one transaction.
 SELECT coalesce(sum(remaining_quantity),0) INTO before_total FROM private.inventory_lots WHERE product_id=NEW.product_id;
 IF before_total<>NEW.quantity_before THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Inventory lot quantity does not match the stock ledger'; END IF;
 remaining:=abs(NEW.quantity_delta);
 IF NEW.quantity_delta<0 THEN
  -- Supplier returns against tracked receipts must consume that receipt's
  -- available units. For pre-cutover receipts only unknown layers are eligible.
  IF NEW.reference_type='supplier_return' THEN SELECT receipt_id INTO receipt FROM public.supplier_returns WHERE id=NEW.reference_id;
  ELSIF NEW.reference_type='supplier_unbilled_return' THEN SELECT receipt_id INTO receipt FROM public.supplier_unbilled_returns WHERE id=NEW.reference_id;
  END IF;
  IF NEW.reference_type IN ('supplier_return','supplier_unbilled_return') AND receipt IS NULL THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Supplier return is missing a receipt'; END IF;
  tracked:=receipt IS NOT NULL AND EXISTS(SELECT 1 FROM private.inventory_lots WHERE receipt_id=receipt AND product_id=NEW.product_id);
  FOR lot IN SELECT id,remaining_quantity FROM private.inventory_lots WHERE product_id=NEW.product_id AND remaining_quantity>0
    AND (receipt IS NULL OR (tracked AND receipt_id=receipt) OR (NOT tracked AND receipt_id IS NULL))
    ORDER BY created_at,id FOR UPDATE LOOP
   take:=least(remaining,lot.remaining_quantity);
   UPDATE private.inventory_lots SET remaining_quantity=remaining_quantity-take WHERE id=lot.id;
   INSERT INTO private.inventory_lot_movements VALUES(NEW.id,lot.id,-take);
   remaining:=remaining-take;EXIT WHEN remaining=0;
  END LOOP;
  IF remaining<>0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Insufficient available inventory in the required cost lot'; END IF;
 ELSE
  IF NEW.reference_type='order' AND NEW.movement_type='sale_reversal' THEN v_order_id:=NEW.reference_id;
  ELSIF NEW.reference_type='order_return' AND NEW.movement_type='sale_reversal' THEN SELECT r.order_id INTO v_order_id FROM public.order_returns r WHERE r.id=NEW.reference_id;
  END IF;
  IF v_order_id IS NOT NULL THEN
   -- Restore the original layers (FIFO of the original sale allocations).
   -- Historical sales have no allocation; returned units then stay unknown.
   FOR lot IN SELECT l.id,l.created_at, -sum(a.quantity_delta) -
      coalesce((SELECT sum(ra.quantity_delta) FROM private.inventory_lot_movements ra JOIN public.inventory_movements rm ON rm.id=ra.movement_id
       LEFT JOIN public.order_returns rr ON rm.reference_type='order_return' AND rr.id=rm.reference_id
       WHERE ra.lot_id=l.id AND rm.movement_type='sale_reversal' AND rm.product_id=NEW.product_id
        AND (rm.reference_type='order' AND rm.reference_id=v_order_id OR rr.order_id=v_order_id)),0) available
     FROM private.inventory_lot_movements a JOIN private.inventory_lots l ON l.id=a.lot_id JOIN public.inventory_movements m ON m.id=a.movement_id
     WHERE m.product_id=NEW.product_id AND m.movement_type='sale' AND m.reference_type='order' AND m.reference_id=v_order_id
     GROUP BY l.id,l.created_at ORDER BY l.created_at,l.id LOOP
    take:=least(remaining,greatest(lot.available,0));
    IF take>0 THEN
      UPDATE private.inventory_lots SET remaining_quantity=remaining_quantity+take WHERE id=lot.id;
      INSERT INTO private.inventory_lot_movements VALUES(NEW.id,lot.id,take);
      remaining:=remaining-take;EXIT WHEN remaining=0;
    END IF;
   END LOOP;
  END IF;
  IF remaining>0 THEN
   IF NEW.reference_type='purchase_receipt' AND NEW.movement_type='purchase' THEN
    SELECT r.id,pi.unit_cost INTO receipt,cost FROM public.purchase_receipts r JOIN public.purchase_receipt_items ri ON ri.receipt_id=r.id
      JOIN public.purchase_order_items pi ON pi.order_id=r.order_id AND pi.product_id=ri.product_id
      WHERE r.id=NEW.reference_id AND ri.product_id=NEW.product_id AND ri.quantity=remaining;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Receipt cost cannot be traced to received goods'; END IF;
   END IF;
   INSERT INTO private.inventory_lots(product_id,origin_movement_id,receipt_id,unit_goods_cost,original_quantity,remaining_quantity,created_at)
   VALUES(NEW.product_id,NEW.id,receipt,cost,remaining,remaining,NEW.created_at) RETURNING id INTO new_lot;
   INSERT INTO private.inventory_lot_movements VALUES(NEW.id,new_lot,remaining);
  END IF;
 END IF;
 IF (SELECT coalesce(sum(remaining_quantity),0) FROM private.inventory_lots WHERE product_id=NEW.product_id)<>NEW.quantity_after THEN
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Inventory lot movement does not reconcile with stock';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.capture_inventory_lot_movement() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER capture_inventory_lot_movement AFTER INSERT ON public.inventory_movements
 FOR EACH ROW EXECUTE FUNCTION private.capture_inventory_lot_movement();

-- Explicitly classify the share of invoice charges attributable to inventory.
-- Non-capitalized amounts are not silently treated as recoverable tax or expense.
INSERT INTO public.permission_catalog(code,module_key,label,description,sort_order) VALUES
 ('supplier_finance.cost','purchasing','Confirm invoice landed costs','Classify documented capitalizable purchase charges for FIFO valuation',131);
CREATE TABLE private.supplier_invoice_costing(
 invoice_id uuid PRIMARY KEY REFERENCES public.supplier_invoices(id),
 capitalized_tax numeric(14,2) NOT NULL CHECK(capitalized_tax>=0),
 capitalized_freight numeric(14,2) NOT NULL CHECK(capitalized_freight>=0),
 capitalized_other numeric(14,2) NOT NULL CHECK(capitalized_other>=0),
 evidence_ref text NOT NULL CHECK(length(btrim(evidence_ref)) BETWEEN 1 AND 120),
 created_by uuid NOT NULL REFERENCES public.profiles(id),created_at timestamptz NOT NULL DEFAULT now(),
 request_key uuid NOT NULL,UNIQUE(created_by,request_key)
);
CREATE TABLE private.inventory_landed_allocations(
 lot_id uuid PRIMARY KEY REFERENCES private.inventory_lots(id),
 invoice_id uuid NOT NULL REFERENCES private.supplier_invoice_costing(invoice_id),
 eligible_quantity integer NOT NULL CHECK(eligible_quantity>0),
 allocated_tax numeric(14,2) NOT NULL CHECK(allocated_tax>=0),
 allocated_freight numeric(14,2) NOT NULL CHECK(allocated_freight>=0),
 allocated_other numeric(14,2) NOT NULL CHECK(allocated_other>=0)
);
ALTER TABLE private.supplier_invoice_costing ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.inventory_landed_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.supplier_invoice_costing,private.inventory_landed_allocations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON private.supplier_invoice_costing,private.inventory_landed_allocations TO service_role;
CREATE FUNCTION public.record_supplier_landed_cost(p_actor uuid,p_key uuid,p_invoice uuid,p_tax numeric,p_freight numeric,p_other numeric,p_ref text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE i public.supplier_invoices%ROWTYPE; saved private.supplier_invoice_costing%ROWTYPE; goods numeric;
BEGIN
 IF NOT private.finance_allowed(p_actor,'supplier_finance.cost') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Supplier costing permission required'; END IF;
 IF p_key IS NULL OR p_invoice IS NULL OR p_ref IS NULL OR length(btrim(p_ref)) NOT BETWEEN 1 AND 120 OR EXISTS(SELECT 1 FROM unnest(ARRAY[p_tax,p_freight,p_other]) n WHERE n IS NULL OR NOT(n>=0 AND n<1000000000000) OR round(n,2)<>n) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid landed cost classification'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('supplier-cost:'||p_actor||':'||p_key,0));
 SELECT * INTO saved FROM private.supplier_invoice_costing WHERE created_by=p_actor AND request_key=p_key;
 IF FOUND THEN
  IF (saved.invoice_id,saved.capitalized_tax,saved.capitalized_freight,saved.capitalized_other,saved.evidence_ref) IS DISTINCT FROM (p_invoice,p_tax,p_freight,p_other,btrim(p_ref)) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Costing key conflict'; END IF;
  RETURN saved.invoice_id;
 END IF;
 SELECT * INTO i FROM public.supplier_invoices WHERE id=p_invoice;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Invoice not found'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('supplier-invoice-settle:'||i.id,0));
 IF p_tax>i.tax_amount OR p_freight>i.freight_amount OR p_other>i.other_charges THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Capitalized amounts exceed actual declared invoice charges'; END IF;
 IF EXISTS(SELECT 1 FROM private.supplier_invoice_costing WHERE invoice_id=i.id) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Landed cost classification already recorded'; END IF;
 -- Every retained invoice receipt item must have a forward-tracked original lot.
 IF EXISTS(SELECT 1 FROM public.supplier_invoice_receipts ir JOIN public.purchase_receipt_items ri ON ri.receipt_id=ir.receipt_id
   LEFT JOIN private.inventory_lots l ON l.receipt_id=ri.receipt_id AND l.product_id=ri.product_id
   WHERE ir.invoice_id=i.id AND ri.quantity-private.receipt_pre_return_quantity(ri.receipt_id,ri.product_id)>0
    AND (l.id IS NULL OR l.original_quantity<>ri.quantity)) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invoice has untracked historical lots'; END IF;
 SELECT coalesce(sum((l.original_quantity-private.receipt_pre_return_quantity(l.receipt_id,l.product_id))*l.unit_goods_cost),0)
 INTO goods FROM private.inventory_lots l JOIN public.supplier_invoice_receipts ir ON ir.receipt_id=l.receipt_id WHERE ir.invoice_id=i.id;
 IF goods<>i.goods_amount OR (goods=0 AND p_tax+p_freight+p_other>0) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invoice goods value cannot support proportional charge allocation'; END IF;
 INSERT INTO private.supplier_invoice_costing VALUES(i.id,p_tax,p_freight,p_other,btrim(p_ref),p_actor,now(),p_key);
 -- Allocate exact cents by cumulative goods proportion (deterministic ordering);
 -- fractions per unit remain in numeric precision until report aggregation.
 INSERT INTO private.inventory_landed_allocations(lot_id,invoice_id,eligible_quantity,allocated_tax,allocated_freight,allocated_other)
 WITH lines AS(
  SELECT l.id,(l.original_quantity-private.receipt_pre_return_quantity(l.receipt_id,l.product_id))::integer AS units,l.unit_goods_cost unit_cost
  FROM private.inventory_lots l JOIN public.supplier_invoice_receipts ir ON ir.receipt_id=l.receipt_id WHERE ir.invoice_id=i.id
 ), weights AS(
  SELECT *,units*unit_cost AS weight,sum(units*unit_cost) OVER(ORDER BY id) cumulative FROM lines WHERE units>0
 )
 SELECT id,i.id,units,
  CASE WHEN goods=0 THEN 0 ELSE round(p_tax*cumulative/goods,2)-round(p_tax*(cumulative-weight)/goods,2) END,
  CASE WHEN goods=0 THEN 0 ELSE round(p_freight*cumulative/goods,2)-round(p_freight*(cumulative-weight)/goods,2) END,
  CASE WHEN goods=0 THEN 0 ELSE round(p_other*cumulative/goods,2)-round(p_other*(cumulative-weight)/goods,2) END FROM weights;
 RETURN i.id;
END $$;
REVOKE ALL ON FUNCTION public.record_supplier_landed_cost(uuid,uuid,uuid,numeric,numeric,numeric,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_supplier_landed_cost(uuid,uuid,uuid,numeric,numeric,numeric,text) TO service_role;
-- Credit charge classification is explicit too. Preserve original FIFO basis;
-- recognize the difference between removed carrying cost and capitalized credit
-- as a separately reported supplier return variance, not silent COGS rewriting.
CREATE TABLE private.supplier_credit_costing(
 return_id uuid PRIMARY KEY REFERENCES public.supplier_returns(id),
 invoice_id uuid NOT NULL REFERENCES private.supplier_invoice_costing(invoice_id),
 capitalized_tax_credit numeric(14,2) NOT NULL CHECK(capitalized_tax_credit>=0),
 capitalized_freight_credit numeric(14,2) NOT NULL CHECK(capitalized_freight_credit>=0),
 capitalized_other_credit numeric(14,2) NOT NULL CHECK(capitalized_other_credit>=0),
 removed_landed_value numeric(14,2) NOT NULL CHECK(removed_landed_value>=0),
 variance numeric(14,2) NOT NULL,
 evidence_ref text NOT NULL CHECK(length(btrim(evidence_ref)) BETWEEN 1 AND 120),
 created_by uuid NOT NULL REFERENCES public.profiles(id),created_at timestamptz NOT NULL DEFAULT now(),
 request_key uuid NOT NULL,UNIQUE(created_by,request_key)
);
ALTER TABLE private.supplier_credit_costing ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.supplier_credit_costing FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON private.supplier_credit_costing TO service_role;
CREATE FUNCTION public.record_supplier_credit_costing(p_actor uuid,p_key uuid,p_return uuid,p_tax numeric,p_freight numeric,p_other numeric,p_ref text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE r public.supplier_returns%ROWTYPE; c private.supplier_invoice_costing%ROWTYPE; saved private.supplier_credit_costing%ROWTYPE; used record; removed numeric; cost_count integer; item_count integer;
BEGIN
 IF NOT private.finance_allowed(p_actor,'supplier_finance.cost') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Supplier costing permission required'; END IF;
 IF p_key IS NULL OR p_return IS NULL OR p_ref IS NULL OR length(btrim(p_ref)) NOT BETWEEN 1 AND 120 OR EXISTS(SELECT 1 FROM unnest(ARRAY[p_tax,p_freight,p_other]) n WHERE n IS NULL OR NOT(n>=0 AND n<1000000000000) OR round(n,2)<>n) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid credit cost classification'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('supplier-credit-cost:'||p_actor||':'||p_key,0));
 SELECT * INTO saved FROM private.supplier_credit_costing WHERE created_by=p_actor AND request_key=p_key;
 IF FOUND THEN
  IF (saved.return_id,saved.capitalized_tax_credit,saved.capitalized_freight_credit,saved.capitalized_other_credit,saved.evidence_ref) IS DISTINCT FROM (p_return,p_tax,p_freight,p_other,btrim(p_ref)) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Credit costing key conflict'; END IF;
  RETURN saved.return_id;
 END IF;
 SELECT * INTO r FROM public.supplier_returns WHERE id=p_return;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Supplier credit not found'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('supplier-invoice-settle:'||r.invoice_id,0));
 SELECT * INTO c FROM private.supplier_invoice_costing WHERE invoice_id=r.invoice_id;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Confirm invoice landed cost first'; END IF;
 IF EXISTS(SELECT 1 FROM private.supplier_credit_costing WHERE return_id=r.id) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Credit cost classification already recorded'; END IF;
 SELECT coalesce(sum(capitalized_tax_credit),0) tax,coalesce(sum(capitalized_freight_credit),0) freight,coalesce(sum(capitalized_other_credit),0) other INTO used FROM private.supplier_credit_costing WHERE invoice_id=r.invoice_id;
 IF p_tax>r.tax_amount OR p_freight>r.freight_amount OR p_other>r.other_charges OR used.tax+p_tax>c.capitalized_tax OR used.freight+p_freight>c.capitalized_freight OR used.other+p_other>c.capitalized_other THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Capitalized credit exceeds actual credit or classified invoice charges'; END IF;
 SELECT count(*) INTO item_count FROM public.supplier_return_items WHERE return_id=r.id;
 SELECT count(*),coalesce(sum(ri.quantity*(l.unit_goods_cost+(a.allocated_tax+a.allocated_freight+a.allocated_other)/a.eligible_quantity)),0) INTO cost_count,removed
 FROM public.supplier_return_items ri JOIN private.inventory_lots l ON l.receipt_id=r.receipt_id AND l.product_id=ri.product_id
 JOIN private.inventory_landed_allocations a ON a.lot_id=l.id AND a.invoice_id=r.invoice_id WHERE ri.return_id=r.id;
 IF item_count<>cost_count OR item_count=0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Return cost cannot be traced to classified inventory layers'; END IF;
 removed:=round(removed,2);
 INSERT INTO private.supplier_credit_costing VALUES(r.id,r.invoice_id,p_tax,p_freight,p_other,removed,r.goods_amount+p_tax+p_freight+p_other-removed,btrim(p_ref),p_actor,now(),p_key);
 RETURN r.id;
END $$;
REVOKE ALL ON FUNCTION public.record_supplier_credit_costing(uuid,uuid,uuid,numeric,numeric,numeric,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_supplier_credit_costing(uuid,uuid,uuid,numeric,numeric,numeric,text) TO service_role;
CREATE VIEW private.inventory_lot_cost_basis WITH (security_invoker=true) AS
 SELECT l.*,i.id IS NOT NULL AS invoice_confirmed,
  (i.id IS NOT NULL AND (i.tax_amount=0 AND i.freight_amount=0 AND i.other_charges=0 OR
   a.lot_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.supplier_returns r WHERE r.invoice_id=i.id AND NOT EXISTS(SELECT 1 FROM private.supplier_credit_costing cc WHERE cc.return_id=r.id)))) AS landed_confirmed,
  CASE WHEN i.id IS NOT NULL THEN l.unit_goods_cost+coalesce((a.allocated_tax+a.allocated_freight+a.allocated_other)/a.eligible_quantity,0) ELSE NULL END landed_unit_cost
 FROM private.inventory_lots l LEFT JOIN public.supplier_invoice_receipts ir ON ir.receipt_id=l.receipt_id
 LEFT JOIN public.supplier_invoices i ON i.id=ir.invoice_id LEFT JOIN private.inventory_landed_allocations a ON a.lot_id=l.id;
REVOKE ALL ON private.inventory_lot_cost_basis FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON private.inventory_lot_cost_basis TO service_role;

CREATE FUNCTION public.supplier_invoice_costing_status(p_actor uuid,p_invoice uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'supplier_finance.view') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Supplier finance view permission required'; END IF;
 SELECT jsonb_build_object('classification',to_jsonb(c),'has_credits',EXISTS(SELECT 1 FROM public.supplier_returns r WHERE r.invoice_id=i.id),
   'credits',coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'credit_ref',r.credit_ref,'tax_amount',r.tax_amount,'freight_amount',r.freight_amount,'other_charges',r.other_charges,'classification',to_jsonb(cc))) FROM public.supplier_returns r LEFT JOIN private.supplier_credit_costing cc ON cc.return_id=r.id WHERE r.invoice_id=i.id),'[]'::jsonb))
 INTO result FROM public.supplier_invoices i LEFT JOIN private.supplier_invoice_costing c ON c.invoice_id=i.id WHERE i.id=p_invoice;
 IF result IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Invoice not found'; END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.supplier_invoice_costing_status(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.supplier_invoice_costing_status(uuid,uuid) TO service_role;

CREATE FUNCTION public.inventory_lot_accounting(p_actor uuid,p_start date,p_end date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'finance.reconcile') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Financial reconciliation permission required'; END IF;
 IF p_start IS NULL OR p_end IS NULL OR p_end<p_start OR p_end-p_start>366 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid report range'; END IF;
 WITH lot_cost AS(SELECT * FROM private.inventory_lot_cost_basis), valuation AS(
  SELECT coalesce(sum(remaining_quantity),0) units,
    coalesce(sum(remaining_quantity) FILTER(WHERE NOT invoice_confirmed),0) unverified_units,
    coalesce(sum(remaining_quantity) FILTER(WHERE NOT landed_confirmed),0) unverified_landed_units,
    coalesce(sum(remaining_quantity*unit_goods_cost) FILTER(WHERE invoice_confirmed),0) verified_goods_value,
    coalesce(sum(remaining_quantity*landed_unit_cost) FILTER(WHERE landed_confirmed),0) verified_landed_value
  FROM lot_cost
 ), cohort AS(
  SELECT o.id FROM public.orders o WHERE o.status='completed'
   AND o.ordered_at>=p_start::timestamp AT TIME ZONE 'Asia/Kolkata'
   AND o.ordered_at<(p_end+1)::timestamp AT TIME ZONE 'Asia/Kolkata'
 ), expected AS(
  SELECT coalesce(sum(i.quantity),0) sold,
    coalesce(sum((SELECT coalesce(sum(ri.quantity),0) FROM public.order_return_items ri JOIN public.order_returns r ON r.id=ri.return_id WHERE r.order_id=i.order_id AND ri.product_id=i.product_id AND ri.restock)),0) restocked
  FROM cohort c JOIN public.order_items i ON i.order_id=c.id
 ), allocated AS(
  SELECT coalesce(sum(-a.quantity_delta) FILTER(WHERE m.movement_type='sale'),0) sold,
    coalesce(sum(a.quantity_delta) FILTER(WHERE m.movement_type='sale_reversal'),0) restocked,
    coalesce(sum(-a.quantity_delta) FILTER(WHERE l.invoice_confirmed),0) verified_net_units,
    coalesce(sum(-a.quantity_delta) FILTER(WHERE l.landed_confirmed),0) landed_net_units,
    coalesce(sum(-a.quantity_delta*l.unit_goods_cost) FILTER(WHERE l.invoice_confirmed),0) verified_goods_cogs,
    coalesce(sum(-a.quantity_delta*l.landed_unit_cost) FILTER(WHERE l.landed_confirmed),0) verified_landed_cogs
  FROM public.inventory_movements m JOIN private.inventory_lot_movements a ON a.movement_id=m.id JOIN lot_cost l ON l.id=a.lot_id
  LEFT JOIN public.order_returns r ON m.reference_type='order_return' AND r.id=m.reference_id
  JOIN cohort c ON c.id=CASE WHEN m.reference_type='order' THEN m.reference_id ELSE r.order_id END
  WHERE m.movement_type IN ('sale','sale_reversal')
 ), coverage AS(
  SELECT e.sold-e.restocked AS net_units,a.verified_net_units,a.landed_net_units,a.verified_goods_cogs,a.verified_landed_cogs,
    e.sold=a.sold AND e.restocked=a.restocked AND NOT EXISTS(SELECT 1 FROM cohort c WHERE NOT EXISTS(SELECT 1 FROM public.order_items i WHERE i.order_id=c.id)) AS complete
  FROM expected e CROSS JOIN allocated a
 )
 SELECT jsonb_build_object('inventory_units',v.units,'unverified_goods_units',v.unverified_units,'unverified_landed_units',v.unverified_landed_units,
  'invoice_confirmed_inventory_goods_value',round(v.verified_goods_value,2)::text,
  'verified_inventory_value',CASE WHEN v.unverified_landed_units=0 THEN round(v.verified_landed_value,2)::text ELSE NULL END,
  'cohort_net_sold_units',c.net_units,'cohort_verified_goods_units',c.verified_net_units,'allocation_complete',c.complete,
  'invoice_confirmed_goods_cogs',CASE WHEN c.complete AND c.net_units=c.verified_net_units THEN round(c.verified_goods_cogs,2)::text ELSE NULL END,
  'verified_cogs',CASE WHEN c.complete AND c.net_units=c.landed_net_units THEN round(c.verified_landed_cogs,2)::text ELSE NULL END,
  'verified_gross_profit',CASE WHEN c.complete AND c.net_units=c.landed_net_units THEN
    round((public.finance_reconciliation(p_actor,p_start,p_end)->>'net_sales_ex_tax')::numeric-round(c.verified_landed_cogs,2),2)::text ELSE NULL END)
 INTO result FROM valuation v CROSS JOIN coverage c;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.inventory_lot_accounting(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_lot_accounting(uuid,date,date) TO service_role;
COMMIT;
