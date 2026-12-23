"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");
process.env.SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_PUBLISHABLE_KEY = "test";
const { customerColumns } = require("../controllers/customerController");
const dir = path.join(__dirname,"../migrations");
const migration = prefix => fs.readFileSync(path.join(dir,fs.readdirSync(dir).find(x=>x.startsWith(prefix))),"utf8");

test("customer contacts are only returned to Admin and explicitly permissioned users", () => {
    for (const permission of ["orders.view","reports.view","analytics.view"]) {
        const cols = customerColumns({ profile: { role: "manager" }, permissions: new Set([permission]) });
        assert.equal(cols, "id,name");
    }
    assert.match(customerColumns({ profile:{role:"manager"}, permissions:new Set(["customers.view"]) }), /email,phone,address/);
    assert.match(customerColumns({profile:{role:"admin"}}), /email,phone,address/);
});
test("database restricts contact columns and archives only as Admin without deleting historical records", async t => {
    const db = new PGlite(); t.after(() => db.close());
    const admin = "11111111-1111-4111-8111-111111111111";
    const staff = "22222222-2222-4222-8222-222222222222";
    const customer = "33333333-3333-4333-8333-333333333333";
    await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA private; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
    CREATE TABLE public.profiles(id uuid PRIMARY KEY,role text);
    CREATE TABLE public.products(id uuid PRIMARY KEY,is_active boolean);
    CREATE TABLE public.customers(id uuid PRIMARY KEY,name text,email text,phone text,address text,is_active boolean,is_valuable boolean,qualification_reason text,order_count int,lifetime_value numeric,created_at timestamptz);
    CREATE TABLE public.orders(id uuid PRIMARY KEY,customer_id uuid REFERENCES public.customers);
    INSERT INTO profiles VALUES ('${admin}','admin'),('${staff}','staff');
    INSERT INTO customers VALUES ('${customer}','Test customer','test@example.invalid','123','Test address',true,true,'frequent',3,100,now());
    INSERT INTO orders VALUES (gen_random_uuid(),'${customer}');
    GRANT SELECT ON customers TO authenticated;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    `);
    const original = migration("002_");
    await db.exec(original.slice(original.indexOf("CREATE OR REPLACE FUNCTION private.guard_bizinsight_archive()"),original.indexOf("-- Preserve a baseline movement")));
    await db.exec(migration("20261223064315_"));
    await db.exec("SET ROLE authenticated");
    assert.equal((await db.query("SELECT name FROM customers")).rows[0].name,"Test customer");
    await assert.rejects(db.query("SELECT email FROM customers"),/permission denied/);
    await assert.rejects(db.query("SELECT public.archive_bizinsight_customer($1,$2)",[admin,customer]),/permission denied/);
    await db.exec("RESET ROLE; SET ROLE service_role");
    await assert.rejects(db.query("SELECT public.archive_bizinsight_customer($1,$2)",[staff,customer]),/Only Admin/);
    assert.equal((await db.query("SELECT public.archive_bizinsight_customer($1,$2) AS id",[admin,customer])).rows[0].id,customer);
    assert.equal((await db.query("SELECT is_active FROM customers")).rows[0].is_active,false);
    assert.equal((await db.query("SELECT customer_id FROM orders")).rows[0].customer_id,customer);
});
