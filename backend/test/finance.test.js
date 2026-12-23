"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {PGlite}=require("@electric-sql/pglite");
const {record,report}=require("../controllers/financeController");
const admin="11111111-1111-4111-8111-111111111111";
const employee="22222222-2222-4222-8222-222222222222";
const key="33333333-3333-4333-8333-333333333333";
const otherKey="44444444-4444-4444-8444-444444444444";

test("cash ledger permissions, exact totals, retry safety and audited voids in PostgreSQL",async t=>{
    const db=new PGlite();t.after(()=>db.close());
    await db.exec(`
      CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA private;
      CREATE TABLE profiles(id uuid PRIMARY KEY,role text NOT NULL);
      CREATE TABLE permission_catalog(code text PRIMARY KEY,module_key text,label text,description text,sort_order int,is_active bool DEFAULT true);
      CREATE TABLE user_permissions(user_id uuid REFERENCES profiles,permission_code text REFERENCES permission_catalog,is_active bool DEFAULT true);
      INSERT INTO profiles VALUES ('${admin}','admin'),('${employee}','staff');
      GRANT USAGE ON SCHEMA private TO service_role;
      GRANT SELECT ON profiles,permission_catalog,user_permissions TO service_role;
    `);
    await db.exec(fs.readFileSync(path.join(__dirname,"../migrations/20261223064554_finance_cash_ledger.sql"),"utf8"));
    await db.exec("SET ROLE authenticated");
    await assert.rejects(db.query("SELECT * FROM finance_entries"),/permission denied/);
    await assert.rejects(db.query("SELECT public.finance_cash_report($1,'2020-01-01','2020-01-31',0)",[admin]),/permission denied/);
    await db.exec("RESET ROLE; SET ROLE service_role");
    const create=(actor,requestKey,kind,amount)=>db.query("SELECT (public.record_finance_entry($1,$2,'2020-01-15',$3,'Test',$4,'cash',NULL,NULL)).id AS id",[actor,requestKey,kind,amount]);
    await assert.rejects(create(employee,key,"income","10"),/permission required/);
    await assert.rejects(create(admin,key,"income","10.001"),/Invalid cash entry/);
    const first=(await create(admin,key,"income","100.15")).rows[0].id;
    assert.equal((await create(admin,key,"income","100.15")).rows[0].id,first);
    await assert.rejects(create(admin,key,"income","100.16"),/request key conflict/);
    const second=(await create(admin,otherKey,"expense","20.05")).rows[0].id;
    const summary=async()=> (await db.query("SELECT public.finance_cash_report($1,'2020-01-01','2020-01-31',0) AS report",[admin])).rows[0].report;
    let result=await summary();
    assert.equal(result.total,2);assert.equal(result.income,"100.15");assert.equal(result.expenses,"20.05");assert.equal(result.net_cash,"80.10");
    await assert.rejects(db.query("SELECT public.void_finance_entry($1,$2,'Test')",[employee,second]),/permission required/);
    await db.query("SELECT public.void_finance_entry($1,$2,'Duplicate payment')",[admin,second]);
    await db.query("SELECT public.void_finance_entry($1,$2,'Duplicate payment')",[admin,second]);
    await assert.rejects(db.query("SELECT public.void_finance_entry($1,$2,'Different reason')",[admin,second]),/already voided/);
    result=await summary();
    assert.equal(result.total,2);assert.equal(result.expenses,"0");assert.equal(result.net_cash,"100.15");
    assert.equal(result.entries.find(x=>x.id===second).void_reason,"Duplicate payment");
    await assert.rejects(db.query("UPDATE finance_entries SET amount=1 WHERE id=$1",[first]),/permission denied/);
    await assert.rejects(db.query("DELETE FROM finance_entries WHERE id=$1",[first]),/permission denied/);
    await db.exec(`RESET ROLE; INSERT INTO user_permissions VALUES ('${employee}','finance.view',true);SET ROLE service_role`);
    assert.equal((await db.query("SELECT public.finance_cash_report($1,'2020-01-01','2020-01-31',0) AS report",[employee])).rows[0].report.total,2);
    await db.exec("RESET ROLE; UPDATE permission_catalog SET is_active=false WHERE code='finance.view';SET ROLE service_role");
    await assert.rejects(db.query("SELECT public.finance_cash_report($1,'2020-01-01','2020-01-31',0)",[employee]),/permission required/);
});
function response(){const result={status:200};const res={status:n=>{result.status=n;return res;},json:body=>{result.body=body;return res;}};return {res,result};}
test("finance HTTP controllers reject malformed requests before an RPC",async()=>{
    for(const amount of ["0","1.001","1e4","-3",100,null]){
        const {res,result}=response();
        await record({get:()=>key,body:{entry_date:"2020-01-15",kind:"income",category:"Sales",amount,payment_method:"cash"}},res);
        assert.equal(result.status,400);
    }
    const {res,result}=response();
    await report({query:{start:"2020-02-30",end:"2020-03-01"}},res);
    assert.equal(result.status,400);
});
test("finance controller forwards verified actor and retries with same key",async()=>{
    const {res,result}=response();
    await record({get:()=>key,user:{id:admin},body:{entry_date:"2020-01-15",kind:"expense",category:" Rent ",amount:"12.35",payment_method:"upi"},
        adminDb:{rpc:async(name,args)=>{assert.equal(name,"record_finance_entry");assert.equal(args.p_actor,admin);assert.equal(args.p_request_key,key);assert.equal(args.p_amount,"12.35");assert.equal(args.p_category,"Rent");return {data:{id:key}};}}
    },res);
    assert.equal(result.status,201);
});
