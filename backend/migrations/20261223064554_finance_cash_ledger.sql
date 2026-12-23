-- Cash ledger for actual recorded receipts and disbursements, not order revenue.
BEGIN;
INSERT INTO public.permission_catalog(code,module_key,label,description,sort_order) VALUES
('finance.view','finance','View Cash Ledger','View company-wide cash entries and summaries',100),
('finance.create','finance','Record Cash Entries','Record actual income and expenses in INR',101),
('finance.void','finance','Void Cash Entries','Void incorrect cash entries with an audit reason',102);

CREATE TABLE public.finance_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    request_key uuid NOT NULL,
    entry_date date NOT NULL,
    kind text NOT NULL CHECK (kind IN ('income','expense')),
    category text NOT NULL CHECK (char_length(btrim(category)) BETWEEN 1 AND 80),
    amount numeric(14,2) NOT NULL CHECK (amount > 0 AND amount < 1000000000000),
    currency_code text NOT NULL DEFAULT 'INR' CHECK (currency_code = 'INR'),
    payment_method text NOT NULL CHECK (payment_method IN ('cash','upi','bank_transfer','card','other')),
    reference text CHECK (char_length(reference) <= 120),
    description text CHECK (char_length(description) <= 500),
    created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    voided_by uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
    voided_at timestamptz,
    void_reason text CHECK (char_length(btrim(void_reason)) BETWEEN 1 AND 250),
    UNIQUE(created_by,request_key),
    CHECK ((voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL)
        OR (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL))
);
ALTER TABLE public.finance_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.finance_entries FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.finance_entries TO service_role;
GRANT UPDATE (voided_by,voided_at,void_reason) ON public.finance_entries TO service_role;
CREATE INDEX finance_entries_date_idx ON public.finance_entries(entry_date DESC,created_at DESC,id DESC);
CREATE INDEX finance_entries_voided_by_idx ON public.finance_entries(voided_by);

CREATE FUNCTION private.finance_allowed(p_actor uuid,p_permission text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id=p_actor AND (p.role='admin' OR EXISTS (
        SELECT 1 FROM public.user_permissions u
        JOIN public.permission_catalog c ON c.code=u.permission_code
        WHERE u.user_id=p.id AND u.is_active AND c.is_active AND c.code=p_permission
      ))
    )
$$;
REVOKE ALL ON FUNCTION private.finance_allowed(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.finance_allowed(uuid,text) TO service_role;

CREATE FUNCTION public.record_finance_entry(
 p_actor uuid,p_request_key uuid,p_entry_date date,p_kind text,p_category text,p_amount numeric,
 p_payment_method text,p_reference text,p_description text
) RETURNS public.finance_entries LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE saved public.finance_entries%ROWTYPE;
BEGIN
 IF NOT private.finance_allowed(p_actor,'finance.create') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finance creation permission required'; END IF;
 IF p_request_key IS NULL OR p_entry_date IS NULL OR p_entry_date > (now() AT TIME ZONE 'Asia/Kolkata')::date
    OR p_amount IS NULL OR NOT (p_amount>0 AND p_amount<1000000000000) OR round(p_amount,2)<>p_amount
    OR p_kind IS NULL OR p_kind NOT IN ('income','expense')
    OR p_category IS NULL OR char_length(btrim(p_category)) NOT BETWEEN 1 AND 80
    OR p_payment_method IS NULL OR p_payment_method NOT IN ('cash','upi','bank_transfer','card','other')
    OR char_length(p_reference)>120 OR char_length(p_description)>500 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid cash entry';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text||':'||p_request_key::text,0));
 SELECT * INTO saved FROM public.finance_entries WHERE created_by=p_actor AND request_key=p_request_key;
 IF FOUND THEN
    IF (saved.entry_date,saved.kind,saved.category,saved.amount,saved.payment_method,saved.reference,saved.description)
       IS DISTINCT FROM (p_entry_date,p_kind,btrim(p_category),p_amount,p_payment_method,p_reference,p_description) THEN
       RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Cash entry request key conflict';
    END IF;
    RETURN saved;
 END IF;
 INSERT INTO public.finance_entries(request_key,entry_date,kind,category,amount,payment_method,reference,description,created_by)
 VALUES(p_request_key,p_entry_date,p_kind,btrim(p_category),p_amount,p_payment_method,p_reference,p_description,p_actor)
 RETURNING * INTO saved;
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.record_finance_entry(uuid,uuid,date,text,text,numeric,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_finance_entry(uuid,uuid,date,text,text,numeric,text,text,text) TO service_role;

CREATE FUNCTION public.void_finance_entry(p_actor uuid,p_id uuid,p_reason text)
RETURNS public.finance_entries LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE saved public.finance_entries%ROWTYPE;
BEGIN
 IF NOT private.finance_allowed(p_actor,'finance.void') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finance void permission required'; END IF;
 IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 1 AND 250 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='A void reason is required';
 END IF;
 SELECT * INTO saved FROM public.finance_entries WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='Cash entry not found'; END IF;
 IF saved.voided_at IS NOT NULL THEN
    IF saved.voided_by=p_actor AND saved.void_reason=btrim(p_reason) THEN RETURN saved; END IF;
    RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Cash entry already voided';
 END IF;
 UPDATE public.finance_entries SET voided_by=p_actor,voided_at=now(),void_reason=btrim(p_reason)
 WHERE id=p_id RETURNING * INTO saved;
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.void_finance_entry(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.void_finance_entry(uuid,uuid,text) TO service_role;

CREATE FUNCTION public.finance_cash_report(p_actor uuid,p_start date,p_end date,p_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT private.finance_allowed(p_actor,'finance.view') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finance view permission required'; END IF;
 IF p_start IS NULL OR p_end IS NULL OR p_end<p_start OR p_end-p_start>366 OR p_offset IS NULL OR p_offset<0 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid report date range or offset';
 END IF;
 WITH filtered AS (
    SELECT * FROM public.finance_entries WHERE entry_date BETWEEN p_start AND p_end
 ), totals AS (
    SELECT count(*) AS total,
      COALESCE(sum(amount) FILTER (WHERE kind='income' AND voided_at IS NULL),0) AS income,
      COALESCE(sum(amount) FILTER (WHERE kind='expense' AND voided_at IS NULL),0) AS expenses
    FROM filtered
 ), page AS (
    SELECT * FROM filtered ORDER BY entry_date DESC,created_at DESC,id DESC LIMIT 50 OFFSET p_offset
 )
 SELECT jsonb_build_object('total',total,'income',income::text,'expenses',expenses::text,
   'net_cash',(income-expenses)::text,'currency','INR',
   'entries',COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY entry_date DESC,created_at DESC,id DESC) FROM page),'[]'::jsonb))
 INTO result FROM totals;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.finance_cash_report(uuid,date,date,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_cash_report(uuid,date,date,integer) TO service_role;
COMMIT;
