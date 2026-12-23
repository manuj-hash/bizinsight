"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {PGlite}=require("@electric-sql/pglite");
const {hasCostAccess,productColumns,omitCostIfRestricted}=require("../utils/productAccess");
test("product and inventory analytics do not expose purchase costs to order/dashboard-only users",()=>{
    for(const permission of ["orders.view","orders.create","dashboard.view"]){
        const req={profile:{role:"staff"},permissions:new Set([permission])};
        assert.equal(hasCostAccess(req),false);assert.doesNotMatch(productColumns(req),/cost_price/);
        assert.deepEqual(omitCostIfRestricted(req,{id:1,cost_price:15,price:20}),{id:1,price:20});
    }
    for(const permission of ["inventory.view","reports.view","analytics.view"]){
        const req={profile:{role:"staff"},permissions:new Set([permission])};
        assert.equal(hasCostAccess(req),true);assert.match(productColumns(req),/cost_price/);
    }
});
test("direct Data API role cannot bypass product cost projection",async t=>{
    const db=new PGlite();t.after(()=>db.close());
    await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE products(id uuid PRIMARY KEY,sku text,name text,description text,category text,price numeric,cost_price numeric,stock_quantity int,reorder_level int,is_active bool,created_at timestamptz,updated_at timestamptz);
    INSERT INTO products(id,name,price,cost_price) VALUES(gen_random_uuid(),'Product',100,60);
    GRANT SELECT ON products TO authenticated,service_role;`);
    await db.exec(fs.readFileSync(path.join(__dirname,"../migrations/20261223064937_restrict_product_cost_access.sql"),"utf8"));
    await db.exec("SET ROLE authenticated");
    assert.equal((await db.query("SELECT name,price FROM products")).rows[0].name,"Product");
    await assert.rejects(db.query("SELECT cost_price FROM products"),/permission denied/);
    await db.exec("RESET ROLE; SET ROLE service_role");
    assert.equal((await db.query("SELECT cost_price FROM products")).rows[0].cost_price,"60");
});
