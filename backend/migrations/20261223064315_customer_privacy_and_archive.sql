-- Apply only after approval, together with the matching server changes.
BEGIN;
-- Sensitive fields are read exclusively through authorized server endpoints.
-- Keep non-contact columns for order joins and dashboard counts.
REVOKE SELECT ON public.customers FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, name, is_active, is_valuable, qualification_reason, order_count, lifetime_value, created_at)
ON public.customers TO authenticated;

CREATE FUNCTION public.archive_bizinsight_customer(p_actor_id uuid, p_customer_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE archived_id uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_actor_id AND role = 'admin') THEN
        RAISE EXCEPTION 'Only Admin can archive a customer';
    END IF;
    PERFORM set_config('request.jwt.claim.sub', p_actor_id::text, true);
    UPDATE public.customers SET is_active = false
    WHERE id = p_customer_id AND is_valuable = true
    RETURNING id INTO archived_id;
    RETURN archived_id;
END;
$$;
REVOKE ALL ON FUNCTION public.archive_bizinsight_customer(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.archive_bizinsight_customer(uuid, uuid) TO service_role;
COMMIT;
