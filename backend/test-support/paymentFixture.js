"use strict";
const fs=require("node:fs");
const path=require("node:path");
const dir=path.join(__dirname,"../migrations");
const migration=prefix=>fs.readFileSync(path.join(dir,fs.readdirSync(dir).find(x=>x.startsWith(prefix))),"utf8");
const admin="11111111-1111-4111-8111-111111111111";
const staff="22222222-2222-4222-8222-222222222222";
const order="33333333-3333-4333-8333-333333333333";
const order2="44444444-4444-4444-8444-444444444444";
const product="55555555-5555-4555-8555-555555555555";
const fixture=`
CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA private;
CREATE TABLE profiles(id uuid PRIMARY KEY,role text NOT NULL);
CREATE TABLE permission_catalog(code text PRIMARY KEY,module_key text,label text,description text,sort_order int,is_active bool DEFAULT true);
CREATE TABLE user_permissions(user_id uuid REFERENCES profiles,permission_code text REFERENCES permission_catalog,is_active bool DEFAULT true);
CREATE TABLE orders(id uuid PRIMARY KEY,order_number text UNIQUE,status text,total_amount numeric,ordered_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
CREATE TABLE products(id uuid PRIMARY KEY,stock_quantity integer NOT NULL CHECK(stock_quantity>=0),updated_at timestamptz DEFAULT now());
CREATE TABLE order_items(order_id uuid REFERENCES orders,product_id uuid REFERENCES products,quantity integer);
CREATE TABLE inventory_movements(id uuid DEFAULT gen_random_uuid(),product_id uuid REFERENCES products,movement_type text,quantity_delta integer,quantity_before integer,quantity_after integer,reason text,reference_type text,reference_id uuid,created_by uuid,created_at timestamptz DEFAULT now());
INSERT INTO profiles VALUES ('${admin}','admin'),('${staff}','staff');
INSERT INTO products VALUES ('${product}',3);
INSERT INTO orders(id,order_number,status,total_amount,ordered_at) VALUES ('${order}','ORDER-A','pending',100.15,'2020-01-01'),('${order2}','ORDER-B','completed',50,'2020-01-01');
INSERT INTO order_items VALUES ('${order}','${product}',2);
GRANT USAGE ON SCHEMA private TO service_role;
GRANT SELECT ON profiles,permission_catalog,user_permissions TO service_role;
GRANT ALL ON orders,products,order_items,inventory_movements TO service_role;
`;
const stock=migration("002_");
const setup=fixture+stock.slice(stock.indexOf("CREATE OR REPLACE FUNCTION private.guard_bizinsight_stock_change()"),stock.indexOf("CREATE OR REPLACE FUNCTION public.record_bizinsight_stock_movement("))+
stock.slice(stock.indexOf("CREATE OR REPLACE FUNCTION public.set_bizinsight_order_status("),stock.indexOf("CREATE OR REPLACE FUNCTION public.admin_update_bizinsight_user_role("))+
migration("20261223064554_")+migration("20261223065328_");
module.exports={setup,admin,staff,order,order2,product};
