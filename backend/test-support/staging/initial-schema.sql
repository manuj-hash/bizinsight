-- Reviewed schema-only historical migrations preceding repository migration 001.
-- No production rows or identity values. Only use with empty isolated databases.
-- Historical schema 20261111051142 create_bizinsight_core_tables

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  phone text,
  role text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  sku text unique,
  name text not null,
  description text,
  category text,
  price numeric(12,2) not null check (price >= 0),
  cost_price numeric(12,2) check (cost_price is null or cost_price >= 0),
  stock_quantity integer not null default 0 check (stock_quantity >= 0),
  reorder_level integer not null default 0 check (reorder_level >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text,
  phone text,
  address text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique,
  customer_id uuid references public.customers(id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'completed', 'cancelled')),
  subtotal numeric(12,2) not null default 0 check (subtotal >= 0),
  tax_amount numeric(12,2) not null default 0 check (tax_amount >= 0),
  discount_amount numeric(12,2) not null default 0 check (discount_amount >= 0),
  total_amount numeric(12,2) not null default 0 check (total_amount >= 0),
  ordered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete restrict,
  quantity integer not null check (quantity > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  line_total numeric(12,2) generated always as (quantity * unit_price) stored,
  created_at timestamptz not null default now(),
  unique (order_id, product_id)
);

create index products_name_idx on public.products (name);
create index products_category_idx on public.products (category);
create index customers_email_idx on public.customers (email);
create index orders_customer_id_idx on public.orders (customer_id);
create index orders_ordered_at_idx on public.orders (ordered_at desc);
create index orders_status_idx on public.orders (status);
create index order_items_order_id_idx on public.order_items (order_id);
create index order_items_product_id_idx on public.order_items (product_id);

create trigger profiles_set_updated_at before update on public.profiles
for each row execute function public.set_updated_at();
create trigger products_set_updated_at before update on public.products
for each row execute function public.set_updated_at();
create trigger customers_set_updated_at before update on public.customers
for each row execute function public.set_updated_at();
create trigger orders_set_updated_at before update on public.orders
for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.customers enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;


-- Historical schema 20261111062015 allow_authenticated_product_access
CREATE POLICY "Allow authenticated product access"
ON public.products
FOR ALL
TO authenticated
USING (true)
WITH CHECK (true);

-- Historical schema 20261111062244 secure_bizinsight_profiles_and_admin_access

-- Create a private helper used by RLS policies.
CREATE OR REPLACE FUNCTION public.is_bizinsight_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'admin'
  );
$$;

REVOKE ALL ON FUNCTION public.is_bizinsight_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_bizinsight_admin() TO authenticated;

-- Automatically create a profile whenever a new Supabase Auth user registers.
CREATE OR REPLACE FUNCTION public.handle_new_bizinsight_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, phone, role)
  VALUES (
    NEW.id,
    NULLIF(NEW.raw_user_meta_data ->> 'full_name', ''),
    NULLIF(NEW.raw_user_meta_data ->> 'phone', ''),
    'user'
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_bizinsight_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created_bizinsight ON auth.users;
CREATE TRIGGER on_auth_user_created_bizinsight
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION public.handle_new_bizinsight_user();

-- Production owner backfill intentionally omitted; never reuse production identities.

-- Remove the broad product policy and restrict business data to admins.
DROP POLICY IF EXISTS "Allow authenticated product access" ON public.products;

CREATE POLICY "Admins manage products"
ON public.products
FOR ALL
TO authenticated
USING (public.is_bizinsight_admin())
WITH CHECK (public.is_bizinsight_admin());

CREATE POLICY "Users read own profile and admins read all"
ON public.profiles
FOR SELECT
TO authenticated
USING (id = auth.uid() OR public.is_bizinsight_admin());

CREATE POLICY "Users update own profile"
ON public.profiles
FOR UPDATE
TO authenticated
USING (id = auth.uid())
WITH CHECK (id = auth.uid());

REVOKE UPDATE ON public.profiles FROM authenticated;
GRANT UPDATE (full_name, phone) ON public.profiles TO authenticated;

CREATE POLICY "Admins manage customers"
ON public.customers
FOR ALL
TO authenticated
USING (public.is_bizinsight_admin())
WITH CHECK (public.is_bizinsight_admin());

CREATE POLICY "Admins manage orders"
ON public.orders
FOR ALL
TO authenticated
USING (public.is_bizinsight_admin())
WITH CHECK (public.is_bizinsight_admin());

CREATE POLICY "Admins manage order items"
ON public.order_items
FOR ALL
TO authenticated
USING (public.is_bizinsight_admin())
WITH CHECK (public.is_bizinsight_admin());

-- This helper is an administrative operation, not an API endpoint for clients.
-- Platform helper is not part of the application baseline.


-- Historical schema 20261111062305 move_admin_rls_helper_to_private_schema

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;

CREATE OR REPLACE FUNCTION private.is_bizinsight_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'admin'
  );
$$;

REVOKE ALL ON FUNCTION private.is_bizinsight_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_bizinsight_admin() TO authenticated;

DROP POLICY IF EXISTS "Admins manage products" ON public.products;
CREATE POLICY "Admins manage products"
ON public.products FOR ALL TO authenticated
USING (private.is_bizinsight_admin())
WITH CHECK (private.is_bizinsight_admin());

DROP POLICY IF EXISTS "Users read own profile and admins read all" ON public.profiles;
CREATE POLICY "Users read own profile and admins read all"
ON public.profiles FOR SELECT TO authenticated
USING (id = auth.uid() OR private.is_bizinsight_admin());

DROP POLICY IF EXISTS "Admins manage customers" ON public.customers;
CREATE POLICY "Admins manage customers"
ON public.customers FOR ALL TO authenticated
USING (private.is_bizinsight_admin())
WITH CHECK (private.is_bizinsight_admin());

DROP POLICY IF EXISTS "Admins manage orders" ON public.orders;
CREATE POLICY "Admins manage orders"
ON public.orders FOR ALL TO authenticated
USING (private.is_bizinsight_admin())
WITH CHECK (private.is_bizinsight_admin());

DROP POLICY IF EXISTS "Admins manage order items" ON public.order_items;
CREATE POLICY "Admins manage order items"
ON public.order_items FOR ALL TO authenticated
USING (private.is_bizinsight_admin())
WITH CHECK (private.is_bizinsight_admin());

DROP FUNCTION IF EXISTS public.is_bizinsight_admin();


-- Historical schema 20261111062835 optimize_profile_rls_auth_checks

DROP POLICY IF EXISTS "Users read own profile and admins read all" ON public.profiles;
CREATE POLICY "Users read own profile and admins read all"
ON public.profiles FOR SELECT TO authenticated
USING (id = (SELECT auth.uid()) OR (SELECT private.is_bizinsight_admin()));

DROP POLICY IF EXISTS "Users update own profile" ON public.profiles;
CREATE POLICY "Users update own profile"
ON public.profiles FOR UPDATE TO authenticated
USING (id = (SELECT auth.uid()))
WITH CHECK (id = (SELECT auth.uid()));

