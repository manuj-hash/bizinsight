"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");
const dir = path.join(__dirname,"../migrations");
const migration = prefix => fs.readFileSync(path.join(dir,fs.readdirSync(dir).find(x=>x.startsWith(prefix))),"utf8");
const actor = "11111111-1111-4111-8111-111111111111";
const key = "22222222-2222-4222-8222-222222222222";
const otherKey = "33333333-3333-4333-8333-333333333333";
const hash = "a".repeat(64);
test("real PostgreSQL functions: opening stock, order retry, conflict, rollback and grants", async t => {
    const db = new PGlite();
    t.after(()=>db.close());
    // Isolated schema fixture, no production data. Match fields/constraints used by the actual legacy functions.
    await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA private;
    CREATE TABLE public.profiles(id uuid PRIMARY KEY);
    CREATE TABLE public.products(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sku text UNIQUE NOT NULL,name text NOT NULL,
      description text,category text,price numeric NOT NULL CHECK(price>=0),cost_price numeric,
      stock_quantity integer NOT NULL DEFAULT 0 CHECK(stock_quantity>=0),reorder_level integer DEFAULT 0,is_active boolean DEFAULT true,updated_at timestamptz DEFAULT now());
    CREATE TABLE public.inventory_movements(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),product_id uuid REFERENCES public.products(id),
      movement_type text,quantity_before integer,quantity_after integer,quantity_delta integer,reason text,reference_type text,reference_id uuid,
      created_by uuid REFERENCES public.profiles(id),created_at timestamptz DEFAULT now());
    CREATE TABLE public.customers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text,email text,phone text,address text,is_active boolean DEFAULT true,
      is_valuable boolean DEFAULT true, qualification_reason text,order_count integer DEFAULT 0,lifetime_value numeric DEFAULT 0);
    CREATE TABLE public.orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),order_number text UNIQUE,customer_id uuid REFERENCES public.customers(id),
      status text,subtotal numeric,tax_amount numeric,discount_amount numeric,total_amount numeric);
    CREATE TABLE public.order_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),order_id uuid REFERENCES public.orders(id),
      product_id uuid REFERENCES public.products(id),quantity integer CHECK(quantity>0),unit_price numeric,UNIQUE(order_id,product_id));
    CREATE TABLE public.company_preferences(id boolean PRIMARY KEY,frequent_customer_min_orders integer,high_value_customer_amount numeric);
    CREATE TABLE private.customer_identity_keys(fingerprint text PRIMARY KEY,customer_id uuid REFERENCES public.customers(id));
    CREATE TABLE private.order_customer_identity(order_id uuid PRIMARY KEY REFERENCES public.orders(id),fingerprint text);
    INSERT INTO public.profiles VALUES ('${actor}');
    GRANT USAGE ON SCHEMA private TO service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public,private TO service_role;
    `);
    const stock = migration("002_");
    await db.exec(stock.slice(stock.indexOf("CREATE OR REPLACE FUNCTION private.guard_bizinsight_stock_change()"),stock.indexOf("CREATE OR REPLACE FUNCTION public.record_bizinsight_stock_movement(")));
    const order = migration("003_");
    await db.exec(order.slice(order.indexOf("CREATE OR REPLACE FUNCTION public.create_bizinsight_order("),order.lastIndexOf("COMMIT;")));
    await db.exec(migration("20261223061117_"));
    const can = await db.query("SELECT has_function_privilege('authenticated','public.create_bizinsight_product_atomic(uuid,text,text,text,text,numeric,numeric,integer,integer)','EXECUTE') AS allowed, has_function_privilege('anon','public.create_bizinsight_order_once(uuid,text,text,uuid,jsonb,numeric,numeric,text,uuid,text,text,text,text,text)','EXECUTE') AS anon_order, has_function_privilege('authenticated','public.create_bizinsight_order_once(uuid,text,text,uuid,jsonb,numeric,numeric,text,uuid,text,text,text,text,text)','EXECUTE') AS user_order");
    assert.equal(can.rows[0].anon_order,false);
    assert.equal(can.rows[0].user_order,false);
    assert.equal(can.rows[0].allowed,false);
    await db.exec("SET ROLE service_role");
    const saved = await db.query("SELECT (public.create_bizinsight_product_atomic($1,'SKU-A','Product',NULL,NULL,100,60,5,1)).id AS id",[actor]);
    const product = saved.rows[0].id;
    const opening = await db.query("SELECT movement_type,quantity_delta,quantity_after,created_by FROM inventory_movements");
    assert.deepEqual(opening.rows,[{movement_type:"opening",quantity_delta:5,quantity_after:5,created_by:actor}]);
    const makeOrder = (requestKey,requestHash,number,qty) => db.query("SELECT public.create_bizinsight_order_once($1,$2,$3,NULL,$4::jsonb,0,0,'pending',$5,NULL,NULL,NULL,NULL,NULL) AS id",[requestKey,requestHash,number,JSON.stringify([{product_id:product,quantity:qty}]),actor]);
    const first = await makeOrder(key,hash,"ORD-A",2);
    const retry = await makeOrder(key,hash,"ORD-B",2);
    assert.equal(first.rows[0].id,retry.rows[0].id);
    await assert.rejects(makeOrder(key,"b".repeat(64),"ORD-C",1),/different details/);
    await assert.rejects(makeOrder(otherKey,hash,"ORD-D",4),/Insufficient stock/);
    const balance = await db.query("SELECT stock_quantity,(SELECT count(*)::int FROM orders) AS orders,(SELECT count(*)::int FROM inventory_movements) AS movements,(SELECT count(*)::int FROM private.order_request_keys) AS keys FROM products WHERE id=$1",[product]);
    assert.deepEqual(balance.rows,[{stock_quantity:3,orders:1,movements:2,keys:1}]);
    await db.exec("RESET ROLE; ALTER TABLE inventory_movements ADD CHECK(quantity_after <= 10); SET ROLE service_role");
    await assert.rejects(db.query("SELECT public.create_bizinsight_product_atomic($1,'SKU-FAIL','Failure',NULL,NULL,100,60,11,1)",[actor]));
    assert.equal((await db.query("SELECT count(*)::int AS n FROM products WHERE sku='SKU-FAIL'")).rows[0].n,0);
});
