"use strict";
const fs=require("node:fs");
const path=require("node:path");
const dir=path.join(__dirname,"../migrations");
const schema=path.join(__dirname,"staging");
const files=fs.readdirSync(dir).filter(name=>name.endsWith(".sql")).sort();
const platform=fs.readFileSync(path.join(schema,"platform-fixture.sql"),"utf8");
const initial=fs.readFileSync(path.join(schema,"initial-schema.sql"),"utf8");
const migration=name=>fs.readFileSync(path.join(dir,name),"utf8");
const admin="11111111-1111-4111-8111-111111111111";
const staff="22222222-2222-4222-8222-222222222222";
const product="55555555-5555-4555-8555-555555555555";
const customer="66666666-6666-4666-8666-666666666666";
const order="33333333-3333-4333-8333-333333333333";
// Existing synthetic records exercise the upgrade path, not just empty DDL.
const seed=`
INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
 ('${admin}','admin@fixture.invalid','{"full_name":"Fixture Admin"}'),
 ('${staff}','staff@fixture.invalid','{"full_name":"Fixture Staff"}');
UPDATE public.profiles SET role='admin' WHERE id='${admin}';
INSERT INTO public.products(id,sku,name,price,cost_price,stock_quantity) VALUES ('${product}','FIX-1','Fixture product',50,20,5);
INSERT INTO public.customers(id,name,email,phone) VALUES ('${customer}','Fixture customer','customer@fixture.invalid','0000000000');
INSERT INTO public.orders(id,order_number,customer_id,status,subtotal,total_amount) VALUES ('${order}','FIX-ORDER','${customer}','completed',50,50);
INSERT INTO public.order_items(order_id,product_id,quantity,unit_price) VALUES ('${order}','${product}',1,50);
`;
async function install(db,{onMigration=()=>{}}={}){
 await db.exec(platform);await db.exec(initial);await db.exec(seed);
 for(const name of files){try{await db.exec(migration(name));onMigration(name);}catch(error){throw new Error("Migration failed: "+name+": "+error.message,{cause:error});}}
}
module.exports={install,files,platform,initial,migration,seed,admin,staff,product,customer,order};
