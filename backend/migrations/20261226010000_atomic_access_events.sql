BEGIN;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS access_enabled boolean NOT NULL DEFAULT true;

-- Preserve previous notifications. Non-permission events have no permission code.
ALTER TABLE public.access_notifications ALTER COLUMN permission_code DROP NOT NULL;
ALTER TABLE public.access_notifications DROP CONSTRAINT IF EXISTS access_notifications_event_type_check;
ALTER TABLE public.access_notifications ADD CONSTRAINT access_notifications_event_type_check
 CHECK (event_type IN ('permission_granted','permission_revoked','delegation_granted','delegation_updated','delegation_revoked',
 'login','permission_denied','role_changed','account_activated','account_deactivated'));
CREATE INDEX IF NOT EXISTS access_notifications_user_history_idx
 ON public.access_notifications(user_id,created_at DESC,id DESC);

-- Service-only, with explicit actor and target; cannot be called using a user JWT.
CREATE OR REPLACE FUNCTION public.record_bizinsight_access_event(
 p_user_id uuid, p_actor_id uuid, p_event text, p_details jsonb DEFAULT '{}'::jsonb,
 p_permission_code text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_title text; v_message text; v_label text; v_id uuid;
BEGIN
 SELECT label INTO v_label FROM public.permission_catalog WHERE code=p_permission_code;
 v_label := COALESCE(v_label,p_permission_code,'');
 CASE p_event
 WHEN 'permission_granted' THEN v_title:='Access permission granted'; v_message:='Your access to "'||v_label||'" was granted.';
 WHEN 'permission_revoked' THEN v_title:='Access permission revoked'; v_message:='Your access to "'||v_label||'" was revoked.';
 WHEN 'delegation_granted' THEN v_title:='Manager authority delegated'; v_message:='You received authority for "'||v_label||'".';
 WHEN 'delegation_updated' THEN v_title:='Manager authority updated'; v_message:='Your authority for "'||v_label||'" changed.';
 WHEN 'delegation_revoked' THEN v_title:='Manager authority revoked'; v_message:='Your authority for "'||v_label||'" was revoked.';
 WHEN 'login' THEN v_title:='New sign-in'; v_message:='Your account signed in to BizInsight. Contact your administrator if this was not you.';
 WHEN 'permission_denied' THEN v_title:='Access denied'; v_message:='An action was blocked because your account does not have the required access.';
 WHEN 'role_changed' THEN v_title:='Account role changed'; v_message:='Your assigned role has changed. Review your current permissions.';
 WHEN 'account_activated' THEN v_title:='Account activated'; v_message:='Your employee account was activated.';
 WHEN 'account_deactivated' THEN v_title:='Account deactivated'; v_message:='Your employee account was deactivated.';
 ELSE RAISE EXCEPTION 'Invalid access event';
 END CASE;
 IF p_event IN ('permission_granted','permission_revoked','delegation_granted','delegation_updated','delegation_revoked')
    AND p_permission_code IS NULL THEN RAISE EXCEPTION 'Permission code required'; END IF;
 INSERT INTO public.access_notifications(user_id,actor_id,event_type,permission_code,title,message,details)
 VALUES(p_user_id,p_actor_id,p_event,p_permission_code,v_title,left(v_message,500),COALESCE(p_details,'{}'::jsonb))
 RETURNING id INTO v_id;
 RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.record_bizinsight_access_event(uuid,uuid,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_bizinsight_access_event(uuid,uuid,text,jsonb,text) TO service_role;

-- Serialize all changes against the actor and target profile rows. Authorization,
-- audit and alert creation share the same transaction as the permission mutation.
CREATE OR REPLACE FUNCTION public.change_bizinsight_permission(
 p_actor_id uuid,p_target_id uuid,p_code text,p_action text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE a public.profiles%ROWTYPE; t public.profiles%ROWTYPE; changed boolean; details jsonb;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('grant','revoke') THEN RAISE EXCEPTION 'Invalid action'; END IF;
 PERFORM id FROM public.profiles WHERE id IN (p_actor_id,p_target_id) ORDER BY id FOR UPDATE;
 SELECT * INTO a FROM public.profiles WHERE id=p_actor_id;
 SELECT * INTO t FROM public.profiles WHERE id=p_target_id;
 IF a.id IS NULL OR NOT a.access_enabled OR t.id IS NULL OR t.role='admin' OR a.role NOT IN ('admin','manager') THEN
  RAISE EXCEPTION 'Permission change denied' USING ERRCODE='42501';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.permission_catalog WHERE code=p_code AND is_active) THEN RAISE EXCEPTION 'Unknown permission'; END IF;
 IF a.role='manager' THEN
  IF t.role<>'staff' OR p_code LIKE 'staff.%' OR p_code LIKE 'permissions.%'
   OR p_code IN ('communication.complaints.review','communication.responsibility.manage')
   OR (a.manager_scope='company' OR (a.manager_scope='department' AND a.department_id IS NOT NULL AND a.department_id=t.department_id)) IS NOT TRUE
   OR NOT EXISTS (SELECT 1 FROM public.manager_delegations d WHERE d.manager_id=a.id AND d.permission_code=p_code AND d.is_active
    AND ((a.manager_scope='company' AND d.department_id IS NULL) OR (a.manager_scope='department' AND d.department_id=a.department_id))
    AND CASE WHEN p_action='grant' THEN d.can_grant ELSE d.can_revoke END)
   THEN RAISE EXCEPTION 'Permission change denied' USING ERRCODE='42501'; END IF;
 END IF;
 IF p_action='grant' THEN
  INSERT INTO public.user_permissions(user_id,permission_code,granted_by)
  VALUES(t.id,p_code,a.id) ON CONFLICT (user_id,permission_code) WHERE is_active=true DO NOTHING;
  changed:=FOUND;
 ELSE
  UPDATE public.user_permissions SET is_active=false,revoked_by=a.id,revoked_at=now()
  WHERE user_id=t.id AND permission_code=p_code AND is_active;
  changed:=FOUND;
 END IF;
 IF NOT changed THEN RETURN false; END IF;
 details:=jsonb_build_object('department_id',t.department_id);
 INSERT INTO public.permission_audit_logs(actor_id,target_user_id,permission_code,action,details)
 VALUES(a.id,t.id,p_code,p_action,details);
 PERFORM public.record_bizinsight_access_event(t.id,a.id,CASE WHEN p_action='grant' THEN 'permission_granted' ELSE 'permission_revoked' END,details,p_code);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.change_bizinsight_permission(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.change_bizinsight_permission(uuid,uuid,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.set_bizinsight_delegation(
 p_actor_id uuid,p_manager_id uuid,p_code text,p_department_id uuid,
 p_can_grant boolean,p_can_revoke boolean,p_is_active boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE a public.profiles%ROWTYPE; m public.profiles%ROWTYPE; prior public.manager_delegations%ROWTYPE;
 saved public.manager_delegations%ROWTYPE; event text; details jsonb;
BEGIN
 PERFORM id FROM public.profiles WHERE id IN (p_actor_id,p_manager_id) ORDER BY id FOR UPDATE;
 SELECT * INTO a FROM public.profiles WHERE id=p_actor_id;
 SELECT * INTO m FROM public.profiles WHERE id=p_manager_id;
 IF a.id IS NULL OR NOT a.access_enabled OR a.role<>'admin' OR m.id IS NULL OR m.role<>'manager' THEN
  RAISE EXCEPTION 'Delegation change denied' USING ERRCODE='42501'; END IF;
 IF p_can_grant IS NULL OR p_can_revoke IS NULL OR p_is_active IS NULL OR (p_is_active AND NOT(p_can_grant OR p_can_revoke)) THEN RAISE EXCEPTION 'Invalid delegation actions'; END IF;
 IF ((m.manager_scope='company' AND p_department_id IS NULL) OR (m.manager_scope='department' AND m.department_id IS NOT NULL AND p_department_id=m.department_id)) IS NOT TRUE THEN
  RAISE EXCEPTION 'Invalid delegation scope' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.permission_catalog WHERE code=p_code AND is_active) THEN RAISE EXCEPTION 'Unknown permission'; END IF;
 SELECT * INTO prior FROM public.manager_delegations WHERE manager_id=m.id AND permission_code=p_code
 AND department_id IS NOT DISTINCT FROM p_department_id AND is_active;
 IF prior.id IS NULL AND NOT p_is_active THEN RETURN jsonb_build_object('changed',false); END IF;
 IF prior.id IS NOT NULL AND p_is_active AND prior.can_grant=p_can_grant AND prior.can_revoke=p_can_revoke THEN
  RETURN jsonb_build_object('changed',false,'delegation',to_jsonb(prior)); END IF;
 IF prior.id IS NOT NULL THEN
  UPDATE public.manager_delegations SET can_grant=p_can_grant,can_revoke=p_can_revoke,is_active=p_is_active,
   revoked_at=CASE WHEN p_is_active THEN NULL ELSE now() END WHERE id=prior.id RETURNING * INTO saved;
 ELSE
  INSERT INTO public.manager_delegations(manager_id,permission_code,department_id,can_grant,can_revoke,granted_by)
  VALUES(m.id,p_code,p_department_id,p_can_grant,p_can_revoke,a.id) RETURNING * INTO saved;
 END IF;
 event:=CASE WHEN NOT p_is_active THEN 'delegation_revoked' WHEN prior.id IS NOT NULL THEN 'delegation_updated' ELSE 'delegation_granted' END;
 details:=jsonb_build_object('department_id',p_department_id,'can_grant',p_can_grant,'can_revoke',p_can_revoke);
 INSERT INTO public.permission_audit_logs(actor_id,target_user_id,permission_code,action,details)
 VALUES(a.id,m.id,p_code,CASE WHEN p_is_active THEN 'delegate' ELSE 'undelegate' END,details);
 PERFORM public.record_bizinsight_access_event(m.id,a.id,event,details,p_code);
 RETURN jsonb_build_object('changed',true,'delegation',to_jsonb(saved));
END $$;
REVOKE ALL ON FUNCTION public.set_bizinsight_delegation(uuid,uuid,text,uuid,boolean,boolean,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_bizinsight_delegation(uuid,uuid,text,uuid,boolean,boolean,boolean) TO service_role;

-- Wrap existing employee assignment; role change and alert succeed or roll back together.
CREATE OR REPLACE FUNCTION public.set_bizinsight_employee_with_alert(
 p_actor_id uuid,p_employee_id uuid,p_role text,p_department_id uuid DEFAULT NULL,
 p_designation text DEFAULT NULL,p_manager_scope text DEFAULT NULL,p_reports_to uuid DEFAULT NULL
) RETURNS public.profiles LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE a public.profiles%ROWTYPE; prior public.profiles%ROWTYPE; saved public.profiles%ROWTYPE;
BEGIN
 PERFORM id FROM public.profiles WHERE id IN (p_actor_id,p_employee_id) ORDER BY id FOR UPDATE;
 SELECT * INTO a FROM public.profiles WHERE id=p_actor_id;
 SELECT * INTO prior FROM public.profiles WHERE id=p_employee_id;
 IF a.id IS NULL OR NOT a.access_enabled THEN RAISE EXCEPTION 'Employee change denied' USING ERRCODE='42501'; END IF;
 IF a.role='manager' AND (prior.role<>'staff' OR (a.manager_scope='company' OR
  (a.manager_scope='department' AND a.department_id IS NOT NULL AND a.department_id=prior.department_id)) IS NOT TRUE) THEN
  RAISE EXCEPTION 'Employee change denied' USING ERRCODE='42501'; END IF;
 saved:=public.admin_set_bizinsight_employee(p_actor_id,p_employee_id,p_role,p_department_id,p_designation,p_manager_scope,p_reports_to);
 IF prior.role IS DISTINCT FROM saved.role THEN
  PERFORM public.record_bizinsight_access_event(saved.id,p_actor_id,'role_changed',jsonb_build_object('previous_role',prior.role,'new_role',saved.role));
 END IF;
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.set_bizinsight_employee_with_alert(uuid,uuid,text,uuid,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_bizinsight_employee_with_alert(uuid,uuid,text,uuid,text,text,uuid) TO service_role;
-- Disable app access without deleting an employee, transactions or history.
CREATE OR REPLACE FUNCTION private.bizinsight_account_enabled()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND access_enabled)
$$;
REVOKE ALL ON FUNCTION private.bizinsight_account_enabled() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.bizinsight_account_enabled() TO authenticated,service_role;
-- Restrictive policies AND with current permissive policies. They protect
-- existing access tokens on all current RLS-enabled application tables.
DO $$
DECLARE tbl record;
BEGIN
 FOR tbl IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relrowsecurity
  AND c.relname IN ('profiles','products','orders','order_items','customers','inventory_movements',
   'departments','company_preferences','employee_compensation','permission_catalog','user_permissions',
   'manager_delegations','permission_audit_logs','communication_messages','communication_issues',
   'communication_complaints','communication_complaint_responses','communication_responsibilities',
   'communication_notifications','access_notifications','finance_entries','order_payments','suppliers',
   'purchase_orders','purchase_order_items','purchase_receipts','purchase_receipt_items','order_returns',
   'order_return_items','supplier_invoices','supplier_invoice_receipts','supplier_returns',
   'supplier_return_items','supplier_cash','supplier_unbilled_returns','supplier_unbilled_return_items','accounting_postings')
 LOOP
  EXECUTE format('CREATE POLICY bizinsight_enabled_account ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT private.bizinsight_account_enabled())) WITH CHECK ((SELECT private.bizinsight_account_enabled()))',tbl.relname);
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.set_bizinsight_account_access(
 p_actor_id uuid,p_employee_id uuid,p_enabled boolean
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE a public.profiles%ROWTYPE; t public.profiles%ROWTYPE;
BEGIN
 PERFORM id FROM public.profiles WHERE id IN(p_actor_id,p_employee_id) ORDER BY id FOR UPDATE;
 SELECT * INTO a FROM public.profiles WHERE id=p_actor_id;
 SELECT * INTO t FROM public.profiles WHERE id=p_employee_id;
 IF a.id IS NULL OR a.role<>'admin' OR NOT a.access_enabled OR t.id IS NULL OR t.role='admin' OR p_enabled IS NULL
 THEN RAISE EXCEPTION 'Account access change denied' USING ERRCODE='42501'; END IF;
 IF t.access_enabled=p_enabled THEN RETURN false; END IF;
 UPDATE public.profiles SET access_enabled=p_enabled,updated_at=now() WHERE id=t.id;
 PERFORM public.record_bizinsight_access_event(t.id,a.id,CASE WHEN p_enabled THEN 'account_activated' ELSE 'account_deactivated' END,
  jsonb_build_object('access_enabled',p_enabled));
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.set_bizinsight_account_access(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_bizinsight_account_access(uuid,uuid,boolean) TO service_role;
COMMIT;
