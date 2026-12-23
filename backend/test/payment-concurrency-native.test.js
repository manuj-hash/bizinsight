"use strict";
// No remote connection or configurable database URL: this test creates a fresh,
// socket-only PostgreSQL server, and skips if native binaries are unavailable.
const test=require("node:test");
const assert=require("node:assert/strict");
const {execFile,spawnSync}=require("node:child_process");
const {promisify}=require("node:util");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {randomUUID}=require("node:crypto");
const {setup,admin,order,order2,product}=require("../test-support/paymentFixture");
const run=promisify(execFile);
const pgConfig=spawnSync("pg_config",["--bindir"],{encoding:"utf8"});
const bin=process.env.BIZINSIGHT_PG_BIN||(pgConfig.status===0?pgConfig.stdout.trim():"");
const native=bin&&["initdb","pg_ctl","psql"].every(x=>fs.existsSync(path.join(bin,x)))&&process.getuid?.()!==0;
const required=process.env.BIZINSIGHT_REQUIRE_NATIVE_PG==="1";
test("native PostgreSQL independent sessions contend on payment request and order locks",{skip:!native&&!required?"Native PostgreSQL binaries or non-root execution unavailable":false},async t=>{
 assert.ok(native,"Native PostgreSQL binaries and non-root execution are required for release checks");
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"bizinsight-payment-"));
 const data=path.join(root,"db"),socket=path.join(root,"socket");fs.mkdirSync(socket);
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith("PG")));
 const pg=(name,args)=>run(path.join(bin,name),args,{env,timeout:30000,maxBuffer:1024*1024});
 let started=false;
 t.after(async()=>{if(started)await pg("pg_ctl",["-D",data,"-m","immediate","-w","stop"]);fs.rmSync(root,{recursive:true,force:true});});
 await pg("initdb",["-D",data,"-A","trust","-U","fixture_admin"]);
 await pg("pg_ctl",["-D",data,"-l",path.join(root,"postgres.log"),"-o","-h '' -k "+socket+" -p 5432","-w","start"]);started=true;
 const sql=statement=>pg("psql",["-X","-qAt","-v","ON_ERROR_STOP=1","-h",socket,"-p","5432","-U","fixture_admin","-d","postgres","-c",statement]);
 // psql -c wraps a whole string in one transaction; the fixture migrations use
 // BEGIN/COMMIT, so use stdin file instead.
 const fixtureFile=path.join(root,"fixture.sql");fs.writeFileSync(fixtureFile,setup);
 await pg("psql",["-X","-qAt","-v","ON_ERROR_STOP=1","-h",socket,"-p","5432","-U","fixture_admin","-d","postgres","-f",fixtureFile]);
 const payment=(id,key,amount)=>`SELECT public.record_order_payment('${admin}','${id}','${key}',${amount},'cash','2020-01-15',NULL,NULL,NULL)->>'id';`;
 const key=randomUUID();
 const [a,b]=await Promise.all([sql("SET ROLE service_role; BEGIN;"+payment(order,key,40)+"SELECT pg_sleep(1);COMMIT;"),sql("SET ROLE service_role;"+payment(order,key,40))]);
 assert.equal(a.stdout.trim(),b.stdout.trim());
 assert.equal((await sql("SELECT count(*) FROM order_payments WHERE order_id='"+order+"'")).stdout.trim(),"1");
 const results=await Promise.allSettled([sql("SET ROLE service_role;BEGIN;"+payment(order2,randomUUID(),40)+"SELECT pg_sleep(1);COMMIT;"),sql("SET ROLE service_role;"+payment(order2,randomUUID(),40))]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.match(results.find(x=>x.status==="rejected").reason.stderr,/exceeds outstanding/);
 assert.equal((await sql("SELECT count(*) FROM order_payments WHERE order_id='"+order2+"'")).stdout.trim(),"1");
 const ledger=(await sql("SELECT count(*) FROM finance_entries WHERE source_type='order_payment'")).stdout.trim();assert.equal(ledger,"2");
 // Supplier transactions use the same isolated database; contend on a new purchase order.
 const migration=prefix=>fs.readFileSync(path.join(__dirname,"../migrations",fs.readdirSync(path.join(__dirname,"../migrations")).find(x=>x.startsWith(prefix))),"utf8");
 fs.writeFileSync(fixtureFile,"ALTER TABLE products ADD COLUMN name text DEFAULT 'Product',ADD COLUMN sku text DEFAULT 'SKU',ADD COLUMN is_active boolean DEFAULT true,ADD COLUMN cost_price numeric DEFAULT 10;"+migration("20261223065956")+migration("20261223072000"));
 await pg("psql",["-X","-qAt","-v","ON_ERROR_STOP=1","-h",socket,"-p","5432","-U","fixture_admin","-d","postgres","-f",fixtureFile]);
 const service=async statement=>(await sql("SET ROLE service_role;"+statement)).stdout.trim();
 const supplier=await service(`SELECT (public.save_bizinsight_supplier('${admin}',NULL,'NATIVE','Native supplier',NULL,NULL,NULL,true)).id;`);
 const po=await service(`SELECT public.create_purchase_order('${admin}','${randomUUID()}','${supplier}','[{"product_id":"${product}","quantity":10,"unit_cost":10}]',NULL);`);
 const receipt=await service(`SELECT public.receive_purchase_order('${admin}','${randomUUID()}','${po}','[{"product_id":"${product}","quantity":10}]',NULL);`);
 const invoice=await service(`SELECT public.record_supplier_invoice('${admin}','${randomUUID()}','${receipt}','INV-NATIVE','2020-01-01',100);`);
 const supplierPay=(key,amount)=>`SELECT public.record_supplier_cash('${admin}','${key}','${invoice}','payment',${amount},'cash',NULL,'2020-02-01',NULL);`;
 const sk=randomUUID();
 const [sa,sb]=await Promise.all([service("BEGIN;"+supplierPay(sk,40)+"SELECT pg_sleep(1);COMMIT;"),service(supplierPay(sk,40))]);
 assert.equal(sa,sb);
 const supplierRace=await Promise.allSettled([service("BEGIN;"+supplierPay(randomUUID(),60)+"SELECT pg_sleep(1);COMMIT;"),service(supplierPay(randomUUID(),60))]);
 assert.equal(supplierRace.filter(x=>x.status==="fulfilled").length,1);
 assert.match(supplierRace.find(x=>x.status==="rejected").reason.stderr,/exceeds outstanding/);
 assert.equal(await service("SELECT count(*) FROM supplier_cash"),"2");
 assert.equal(await service("SELECT outstanding FROM private.supplier_balance('"+invoice+"')"),"0.00");

 // A pre-invoice return and full-value invoice cannot both commit. Both
 // operations serialize on the purchase order row even with independent keys.
 const po2=await service(`SELECT public.create_purchase_order('${admin}','${randomUUID()}','${supplier}','[{"product_id":"${product}","quantity":10,"unit_cost":10}]',NULL);`);
 const receipt2=await service(`SELECT public.receive_purchase_order('${admin}','${randomUUID()}','${po2}','[{"product_id":"${product}","quantity":10}]',NULL);`);
 const preReturn=(key,ref,quantity)=>`SELECT public.record_supplier_unbilled_return('${admin}','${key}','${receipt2}','${ref}','Damaged','[{"product_id":"${product}","quantity":${quantity}}]');`;
 const preKey=randomUUID();
 const retRace=await Promise.allSettled([service("BEGIN;"+preReturn(preKey,"PRE-NATIVE",2)+"SELECT pg_sleep(1);COMMIT;"),service(`SELECT public.record_supplier_invoice('${admin}','${randomUUID()}','${receipt2}','INV-RACE','2020-01-01',100);`)]);
 assert.equal(retRace.filter(x=>x.status==="fulfilled").length,1);
 assert.match(retRace.find(x=>x.status==="rejected").reason.stderr,/Invoice already recorded|must match/);
 const returnCount=Number(await service(`SELECT count(*) FROM supplier_unbilled_returns WHERE receipt_id='${receipt2}'`));
 const invoiceCount=Number(await service(`SELECT count(*) FROM supplier_invoices WHERE receipt_id='${receipt2}'`));
 assert.equal(returnCount+invoiceCount,1);
 assert.equal(Number(await service(`SELECT private.receipt_net_value('${receipt2}')`)),100-returnCount*20);

 // Concurrent overlapping group invoices must never bill a receipt twice.
 const newReceipt=async()=>{const orderId=await service(`SELECT public.create_purchase_order('${admin}','${randomUUID()}','${supplier}','[{"product_id":"${product}","quantity":2,"unit_cost":10}]',NULL);`);return service(`SELECT public.receive_purchase_order('${admin}','${randomUUID()}','${orderId}','[{"product_id":"${product}","quantity":2}]',NULL);`);};
 const [r3,r4,r5]=await Promise.all([newReceipt(),newReceipt(),newReceipt()]);
 const groupInvoice=(key,ref,receipts)=>`SELECT public.record_supplier_invoice_group('${admin}','${key}','${JSON.stringify(receipts)}','${ref}','2020-01-01',44,2,1,1);`;
 const groupRace=await Promise.allSettled([service("BEGIN;"+groupInvoice(randomUUID(),"GROUP-A",[r3,r4])+"SELECT pg_sleep(1);COMMIT;"),service(groupInvoice(randomUUID(),"GROUP-B",[r4,r5]))]);
 assert.equal(groupRace.filter(x=>x.status==="fulfilled").length,1);
 assert.match(groupRace.find(x=>x.status==="rejected").reason.stderr,/already matched/);
 assert.equal(Number(await service(`SELECT count(*) FROM supplier_invoice_receipts WHERE receipt_id IN ('${r3}','${r4}','${r5}')`)),2);
 // Verify the complete schema on the same native server in a separate empty database.
 // Roles are cluster-wide, so omit their three CREATE ROLE statements here.
 const full=require("../test-support/stagingFixture");
 await sql("CREATE DATABASE full_staging");
 const fullDbArgs=["-X","-qAt","-v","ON_ERROR_STOP=1","-h",socket,"-p","5432","-U","fixture_admin","-d","full_staging"];
 fs.writeFileSync(fixtureFile,full.platform.replace(/^CREATE ROLE .*;$/gm,"")+full.initial+full.seed);
 await pg("psql",[...fullDbArgs,"-f",fixtureFile]);
 for(const name of full.files){
   fs.writeFileSync(fixtureFile,full.migration(name));
   await pg("psql",[...fullDbArgs,"-f",fixtureFile]);
 }
 const fullSql=statement=>pg("psql",[...fullDbArgs,"-c",statement]);
 assert.equal((await fullSql("SELECT count(*) FROM orders")).stdout.trim(),"1");
 assert.equal((await fullSql("SELECT sum(quantity_delta) FROM inventory_movements")).stdout.trim(),"5");
 assert.equal((await fullSql("SELECT count(*) FROM private.order_line_costs")).stdout.trim(),"0");
 // In the full schema, independent sessions race on evidence-backed cost
 // classification, including identical retries and a conflicting credit.
 const fullService=async statement=>(await fullSql("SET ROLE service_role;"+statement)).stdout.trim();
 const fsup=await fullService(`SELECT (public.save_bizinsight_supplier('${full.admin}',NULL,'COST-NATIVE','Cost supplier',NULL,NULL,NULL,true)).id;`);
 const fpo=await fullService(`SELECT public.create_purchase_order('${full.admin}','${randomUUID()}','${fsup}','[{"product_id":"${full.product}","quantity":2,"unit_cost":10}]',NULL);`);
 const freceipt=await fullService(`SELECT public.receive_purchase_order('${full.admin}','${randomUUID()}','${fpo}','[{"product_id":"${full.product}","quantity":2}]',NULL);`);
 const fi=await fullService(`SELECT public.record_supplier_invoice_group('${full.admin}','${randomUUID()}','${JSON.stringify([freceipt])}','COST-INV','2020-01-01',24,0,4,0);`);
 const fk=randomUUID(),classify=`SELECT public.record_supplier_landed_cost('${full.admin}','${fk}','${fi}',0,4,0,'Native evidence');`;
 const costs=await Promise.all([fullService("BEGIN;"+classify+"SELECT pg_sleep(1);COMMIT;"),fullService(classify)]);
 assert.equal(costs[0],costs[1]);assert.equal(Number(await fullService(`SELECT sum(allocated_freight) FROM private.inventory_landed_allocations WHERE invoice_id='${fi}'`)),4);
 const fcredit=await fullService(`SELECT public.record_supplier_receipt_return('${full.admin}','${randomUUID()}','${fi}','${freceipt}','COST-CREDIT','Damaged',10,'[{"product_id":"${full.product}","quantity":1}]',0,0,0);`);
 const creditClass=()=>`SELECT public.record_supplier_credit_costing('${full.admin}','${randomUUID()}','${fcredit}',0,0,0,'Native credit evidence');`;
 const cc=await Promise.allSettled([fullService("BEGIN;"+creditClass()+"SELECT pg_sleep(1);COMMIT;"),fullService(creditClass())]);
 assert.equal(cc.filter(x=>x.status==="fulfilled").length,1);
 assert.match(cc.find(x=>x.status==="rejected").reason.stderr,/already recorded/);
 assert.equal(Number(await fullService(`SELECT variance FROM private.supplier_credit_costing WHERE return_id='${fcredit}'`)),-2);


});
