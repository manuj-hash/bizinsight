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

CREATE FUNCTION public.inventory_lot_accounting(p_actor uuid,p_start date,p_end date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'finance.reconcile') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Financial reconciliation permission required'; END IF;
 IF p_start IS NULL OR p_end IS NULL OR p_end<p_start OR p_end-p_start>366 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid report range'; END IF;
 WITH lot_cost AS(
  SELECT l.*,i.id IS NOT NULL AS invoice_confirmed,
   (i.id IS NOT NULL AND i.tax_amount=0 AND i.freight_amount=0 AND i.other_charges=0) AS landed_confirmed
  FROM private.inventory_lots l LEFT JOIN public.supplier_invoice_receipts ir ON ir.receipt_id=l.receipt_id LEFT JOIN public.supplier_invoices i ON i.id=ir.invoice_id
 ), valuation AS(
  SELECT coalesce(sum(remaining_quantity),0) units,
    coalesce(sum(remaining_quantity) FILTER(WHERE NOT invoice_confirmed),0) unverified_units,
    coalesce(sum(remaining_quantity) FILTER(WHERE NOT landed_confirmed),0) unverified_landed_units,
    coalesce(sum(remaining_quantity*unit_goods_cost) FILTER(WHERE invoice_confirmed),0) verified_goods_value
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
    coalesce(sum(-a.quantity_delta*l.unit_goods_cost) FILTER(WHERE l.invoice_confirmed),0) verified_goods_cogs
  FROM public.inventory_movements m JOIN private.inventory_lot_movements a ON a.movement_id=m.id JOIN lot_cost l ON l.id=a.lot_id
  LEFT JOIN public.order_returns r ON m.reference_type='order_return' AND r.id=m.reference_id
  JOIN cohort c ON c.id=CASE WHEN m.reference_type='order' THEN m.reference_id ELSE r.order_id END
  WHERE m.movement_type IN ('sale','sale_reversal')
 ), coverage AS(
  SELECT e.sold-e.restocked AS net_units,a.verified_net_units,a.landed_net_units,a.verified_goods_cogs,
    e.sold=a.sold AND e.restocked=a.restocked AND NOT EXISTS(SELECT 1 FROM cohort c WHERE NOT EXISTS(SELECT 1 FROM public.order_items i WHERE i.order_id=c.id)) AS complete
  FROM expected e CROSS JOIN allocated a
 )
 SELECT jsonb_build_object('inventory_units',v.units,'unverified_goods_units',v.unverified_units,'unverified_landed_units',v.unverified_landed_units,
  'invoice_confirmed_inventory_goods_value',round(v.verified_goods_value,2)::text,
  'verified_inventory_value',CASE WHEN v.unverified_landed_units=0 THEN round(v.verified_goods_value,2)::text ELSE NULL END,
  'cohort_net_sold_units',c.net_units,'cohort_verified_goods_units',c.verified_net_units,'allocation_complete',c.complete,
  'invoice_confirmed_goods_cogs',CASE WHEN c.complete AND c.net_units=c.verified_net_units THEN round(c.verified_goods_cogs,2)::text ELSE NULL END,
  'verified_cogs',CASE WHEN c.complete AND c.net_units=c.landed_net_units THEN round(c.verified_goods_cogs,2)::text ELSE NULL END,
  'verified_gross_profit',CASE WHEN c.complete AND c.net_units=c.landed_net_units THEN
    round((public.finance_reconciliation(p_actor,p_start,p_end)->>'net_sales_ex_tax')::numeric-c.verified_goods_cogs,2)::text ELSE NULL END)
 INTO result FROM valuation v CROSS JOIN coverage c;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.inventory_lot_accounting(uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_lot_accounting(uuid,date,date) TO service_role;
COMMIT;
