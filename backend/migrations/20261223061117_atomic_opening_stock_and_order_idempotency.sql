-- Review and test on a development database before applying to production.
BEGIN;
ALTER TABLE private.customer_identity_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.order_customer_identity ENABLE ROW LEVEL SECURITY;

CREATE TABLE private.order_request_keys (
    actor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    request_key uuid NOT NULL,
    request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    order_id uuid NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (actor_id, request_key)
);
ALTER TABLE private.order_request_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.order_request_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON private.order_request_keys TO service_role;

CREATE FUNCTION public.create_bizinsight_product_atomic(
    p_actor_id uuid, p_sku text, p_name text, p_description text,
    p_category text, p_price numeric, p_cost_price numeric,
    p_opening_stock integer, p_reorder_level integer
) RETURNS public.products
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    saved public.products%ROWTYPE;
BEGIN
    IF p_actor_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=p_actor_id) THEN
        RAISE EXCEPTION 'Employee profile required';
    END IF;
    IF p_opening_stock IS NULL OR p_opening_stock < 0 THEN
        RAISE EXCEPTION 'Opening stock must be nonnegative';
    END IF;
    PERFORM set_config('bizinsight.allow_stock_change','true',true);
    PERFORM set_config('bizinsight.movement_type','opening',true);
    PERFORM set_config('bizinsight.movement_reason','Opening stock at product creation',true);
    PERFORM set_config('bizinsight.reference_type','',true);
    PERFORM set_config('bizinsight.reference_id','',true);
    PERFORM set_config('bizinsight.created_by',p_actor_id::text,true);
    INSERT INTO public.products(sku,name,description,category,price,cost_price,stock_quantity,reorder_level)
    VALUES(p_sku,p_name,p_description,p_category,p_price,p_cost_price,p_opening_stock,p_reorder_level)
    RETURNING * INTO saved;
    RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION public.create_bizinsight_product_atomic(uuid,text,text,text,text,numeric,numeric,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_bizinsight_product_atomic(uuid,text,text,text,text,numeric,numeric,integer,integer) TO service_role;

CREATE FUNCTION public.create_bizinsight_order_once(
    p_request_key uuid, p_request_hash text, p_order_number text,
    p_customer_id uuid, p_items jsonb, p_tax_amount numeric,
    p_discount_amount numeric, p_status text, p_created_by uuid,
    p_customer_fingerprint text, p_customer_name text, p_customer_email text,
    p_customer_phone text, p_customer_address text
) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    existing private.order_request_keys%ROWTYPE;
    created_id uuid;
BEGIN
    IF p_created_by IS NULL OR p_request_key IS NULL OR p_request_hash IS NULL
       OR p_request_hash !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid order request identity';
    END IF;
    -- Serialize concurrent retries for this actor/key; collisions only serialize unrelated transactions.
    PERFORM pg_advisory_xact_lock(hashtextextended(p_created_by::text || ':' || p_request_key::text, 0));
    SELECT * INTO existing FROM private.order_request_keys
    WHERE actor_id=p_created_by AND request_key=p_request_key;
    IF FOUND THEN
        IF existing.request_hash <> p_request_hash THEN
            RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='Order request key already used with different details';
        END IF;
        RETURN existing.order_id;
    END IF;
    created_id := public.create_bizinsight_order(
        p_order_number,p_customer_id,p_items,p_tax_amount,p_discount_amount,
        p_status,p_created_by,p_customer_fingerprint,p_customer_name,p_customer_email,
        p_customer_phone,p_customer_address);
    INSERT INTO private.order_request_keys(actor_id,request_key,request_hash,order_id)
    VALUES(p_created_by,p_request_key,p_request_hash,created_id);
    RETURN created_id;
END;
$$;
REVOKE ALL ON FUNCTION public.create_bizinsight_order_once(uuid,text,text,uuid,jsonb,numeric,numeric,text,uuid,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_bizinsight_order_once(uuid,text,text,uuid,jsonb,numeric,numeric,text,uuid,text,text,text,text,text) TO service_role;
COMMIT;
