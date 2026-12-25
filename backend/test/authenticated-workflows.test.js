"use strict";
// Integration test: actual Express app, middleware and supabase-js requests,
// local Auth/REST protocol fixture, and isolated PostgreSQL functions. No live account.
const test=require("node:test");
const assert=require("node:assert/strict");
const express=require("express");
const fs=require("node:fs");
const path=require("node:path");
const {randomUUID}=require("node:crypto");
const {PGlite}=require("@electric-sql/pglite");
const {setup,admin,staff,order2,product}=require("../test-support/paymentFixture");
const dir=path.join(__dirname,"../migrations");
const load=prefix=>fs.readFileSync(path.join(dir,fs.readdirSync(dir).find(x=>x.startsWith(prefix))),"utf8");
async function listen(app,t){const server=app.listen(0,"127.0.0.1");await new Promise(resolve=>server.once("listening",resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));return "http://127.0.0.1:"+server.address().port;}
test("authenticated HTTP workflows exercise payment, purchasing, return and reconciliation RPCs through Express",async t=>{
 const db=new PGlite();t.after(()=>db.close());await db.exec(setup);
 await db.exec(`ALTER TABLE orders ADD COLUMN tax_amount numeric DEFAULT 0;ALTER TABLE products ADD COLUMN name text DEFAULT 'Product',ADD COLUMN sku text DEFAULT 'SKU',ADD COLUMN is_active boolean DEFAULT true,ADD COLUMN cost_price numeric DEFAULT 10;
 ALTER TABLE order_items ADD COLUMN id uuid DEFAULT gen_random_uuid() PRIMARY KEY,ADD COLUMN unit_price numeric DEFAULT 50;
 INSERT INTO order_items(order_id,product_id,quantity,unit_price) VALUES('${order2}','${product}',1,50);
 INSERT INTO user_permissions VALUES('${staff}','payments.view',true);`);
 for(const prefix of ["20261223065956_","20261223070452_","20261223070940_","20261223072000_"])await db.exec(load(prefix));
 await db.exec("SET ROLE service_role");
 const stub=express();stub.use(express.json());
 const identities={"Bearer admin-fixture":{id:admin,role:"admin"},"Bearer staff-fixture":{id:staff,role:"staff"}};
 const revoked=new Set();
 stub.post("/auth/v1/token",(req,res)=>{
  const role=req.body.email==="admin@fixture.invalid"?"admin":req.body.email==="staff@fixture.invalid"?"staff":null;
  if(!role||req.body.password!=="fixture-password")return res.status(400).json({message:"Invalid fixture credentials"});
  const token=role+"-fixture",identity=identities["Bearer "+token];revoked.delete("Bearer "+token);
  res.json({access_token:token,refresh_token:"fixture-refresh",expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:"bearer",user:{id:identity.id,email:req.body.email,aud:"authenticated",role:"authenticated"}});
 });
 stub.post("/auth/v1/logout",(req,res)=>{if(req.query.scope!=="local")return res.status(400).json({message:"Expected local scope"});revoked.add(req.get("Authorization"));res.status(204).end();});
 stub.get("/rest/v1/permission_catalog",async(req,res)=>{if(req.get("apikey")!=="fixture-service-key")return res.status(403).json({});res.json((await db.query("SELECT * FROM permission_catalog WHERE is_active ORDER BY sort_order")).rows);});
 for(const table of ["products","orders"])stub.get("/rest/v1/"+table,async(req,res)=>res.json((await db.query("SELECT * FROM "+table+" ORDER BY id LIMIT $1 OFFSET $2",[Number(req.query.limit||1000),Number(req.query.offset||0)])).rows));
 stub.get("/rest/v1/customers",(req,res)=>res.set("Content-Range","*/0").json([]));
 stub.get("/rest/v1/inventory_movements",async(req,res)=>res.json((await db.query("SELECT * FROM inventory_movements")).rows));
 stub.get("/rest/v1/access_notifications",(req,res)=>res.json([]));
 stub.get("/rest/v1/communication_notifications",(req,res)=>res.json([]));
 stub.get("/auth/v1/user",(req,res)=>{const user=revoked.has(req.get("Authorization"))?null:identities[req.get("Authorization")];return user?res.json({id:user.id,email:"fixture@example.invalid",aud:"authenticated",role:"authenticated"}):res.status(401).json({message:"Invalid fixture identity"});});
 stub.get("/rest/v1/profiles",(req,res)=>{const user=identities[req.get("Authorization")];return res.json(user&&req.query.id==="eq."+user.id?[{...user,full_name:"Fixture user"}]:[]);});
 stub.get("/rest/v1/user_permissions",async(req,res)=>{
  if(req.get("apikey")!=="fixture-service-key")return res.status(403).json({});
  const id=String(req.query.user_id).slice(3);
  const {rows}=await db.query("SELECT u.permission_code,jsonb_build_object('code',c.code) AS permission_catalog FROM user_permissions u JOIN permission_catalog c ON c.code=u.permission_code WHERE user_id=$1 AND u.is_active AND c.is_active",[id]);
  res.json(rows);
 });
 const accessEvents=[];
 stub.post("/rest/v1/rpc/record_bizinsight_access_event",(req,res)=>{
  if(req.get("apikey")!=="fixture-service-key")return res.status(403).json({});
  accessEvents.push(req.body);res.json("fixture-access-event");
 });
 const allowed=new Set(["record_order_payment","list_order_payment_balances","get_order_payment_history","save_bizinsight_supplier","create_purchase_order","receive_purchase_order","get_purchasing_workspace","record_order_return","get_sales_returns","finance_reconciliation","supplier_finance_workspace","record_supplier_invoice","record_supplier_invoice_group","record_supplier_receipt_return","record_supplier_unbilled_return","record_supplier_cash","record_supplier_return","void_supplier_cash","supplier_accounting_report"]);
 stub.post("/rest/v1/rpc/:name",async(req,res)=>{
  if(req.get("apikey")!=="fixture-service-key"||!allowed.has(req.params.name)||!Object.keys(req.body).every(k=>/^p_[a-z_]+$/.test(k)))return res.status(403).json({});
  try{const keys=Object.keys(req.body);const args=keys.map((k,n)=>k+"=>$"+(n+1)).join(",");
      const values=keys.map(k=>Array.isArray(req.body[k])?JSON.stringify(req.body[k]):req.body[k]);
      const {rows}=await db.query("SELECT to_jsonb(public."+req.params.name+"("+args+")) AS result",values);
      res.json(rows[0].result);
  }catch(e){res.status(e.code==="42501"?403:e.code==="23505"?409:400).json({code:e.code,message:e.message});}
 });
 const stubUrl=await listen(stub,t);
 process.env.SUPABASE_URL=stubUrl;process.env.SUPABASE_PUBLISHABLE_KEY="fixture-anon-key";process.env.SUPABASE_SECRET_KEY="fixture-service-key";
 const app=require("../server");const base=await listen(app,t);
 async function request(route,method="GET",body,actor="admin-fixture",key=randomUUID()){
   const response=await fetch(base+"/api"+route,{method,headers:{"Authorization":"Bearer "+actor,"Content-Type":"application/json","Idempotency-Key":key},...(body?{body:JSON.stringify(body)}:{})});
   return {code:response.status,body:await response.json()};
 }
 assert.equal((await request("/payments/"+order2,"GET",null,"invalid-fixture")).code,401);
 assert.equal((await request("/payments/"+order2,"GET",null,"staff-fixture")).code,200);
 const payload={amount:"50",method:"cash",payment_date:"2020-01-15"};
 const denied=await request("/payments/"+order2,"POST",payload,"staff-fixture");assert.equal(denied.code,403);assert.equal(denied.body.access_alert_recorded,true);assert.equal(accessEvents.at(-1).p_user_id,staff);assert.equal(accessEvents.at(-1).p_event,"permission_denied");
 const paymentKey=randomUUID(),payment=await request("/payments/"+order2,"POST",payload,"admin-fixture",paymentKey);
 assert.equal(payment.code,201,JSON.stringify(payment.body));assert.equal((await request("/payments/"+order2,"POST",payload,"admin-fixture",paymentKey)).body.id,payment.body.id);
 assert.equal((await request("/payments/"+order2)).body.order.payment_status,"paid");
 const ret=await request("/returns/"+order2,"POST",{items:[{product_id:product,quantity:1,restock:true}],reason:"Returned"});
 assert.equal(ret.code,201,JSON.stringify(ret.body));
 assert.equal(Number((await request("/returns/"+order2)).body.order.refund_due),50);
 const refund=await request("/payments/"+order2+"/"+payment.body.id+"/refund","POST",{...payload,reason:"Returned goods"});
 assert.equal(refund.code,201,JSON.stringify(refund.body));
 assert.equal((await request("/payments/"+order2)).body.order.payment_status,"refunded");
 const sup=await request("/purchasing/suppliers","POST",{code:"HTTP-SUP",name:"Fixture supplier"});
 assert.equal(sup.code,201,JSON.stringify(sup.body));
 const po=await request("/purchasing/orders","POST",{supplier_id:sup.body.id,items:[{product_id:product,quantity:3,unit_cost:"12"}]});
 assert.equal(po.code,201,JSON.stringify(po.body));
 const receipt=await request("/purchasing/orders/"+po.body+"/receive","POST",{items:[{product_id:product,quantity:3}]});
 assert.equal(receipt.code,201,JSON.stringify(receipt.body));
 assert.equal((await request("/purchasing")).body.orders[0].status,"received");
 assert.equal((await request("/finance/reconciliation?start=2020-01-01&end=2020-01-31","GET",null,"staff-fixture")).code,403);
 const summary=await request("/finance/reconciliation?start=2020-01-01&end=2020-01-31");
 assert.equal(summary.code,200,JSON.stringify(summary.body));assert.equal(Number(summary.body.net_cash),0);
 assert.equal((await request("/supplier-finance","GET",null,"staff-fixture")).code,403);
 const preBody={reference:"PRE-HTTP",reason:"Damaged on receipt",items:[{product_id:product,quantity:1}]},preRoute="/supplier-finance/receipts/"+receipt.body+"/returns",preKey=randomUUID();
 assert.equal((await request(preRoute,"POST",preBody,"staff-fixture")).code,403);
 const pre=await request(preRoute,"POST",preBody,"admin-fixture",preKey);assert.equal(pre.code,201,JSON.stringify(pre.body));
 assert.equal((await request(preRoute,"POST",preBody,"admin-fixture",preKey)).body,pre.body);
 assert.equal(Number((await request("/supplier-finance")).body.receipts[0].expected_amount),24);
 const invoiceBody={receipt_id:receipt.body,reference:"INV-HTTP",invoice_date:"2020-01-01",amount:"24"};
 assert.equal((await request("/supplier-finance/invoices","POST",invoiceBody,"staff-fixture")).code,403);
 const invoice=await request("/supplier-finance/invoices","POST",invoiceBody);
 assert.equal(invoice.code,201,JSON.stringify(invoice.body));
 const paymentBody={amount:"24",method:"upi",reference:"HTTP-SUP-UTR",entry_date:"2020-01-15"};
 const supplierPaymentKey=randomUUID(),payRoute="/supplier-finance/invoices/"+invoice.body+"/payments";
 assert.equal((await request(payRoute,"POST",paymentBody,"staff-fixture")).code,403);
 const supplierPayment=await request(payRoute,"POST",paymentBody,"admin-fixture",supplierPaymentKey);
 assert.equal(supplierPayment.code,201,JSON.stringify(supplierPayment.body));
 assert.equal((await request(payRoute,"POST",paymentBody,"admin-fixture",supplierPaymentKey)).body,supplierPayment.body);
 const supplierReturn=await request("/supplier-finance/invoices/"+invoice.body+"/returns","POST",{reference:"CN-HTTP",reason:"Damaged",amount:"12",items:[{product_id:product,quantity:1}]});
 assert.equal(supplierReturn.code,201,JSON.stringify(supplierReturn.body));
 const supplierRefund=await request("/supplier-finance/invoices/"+invoice.body+"/refunds","POST",{amount:"12",method:"cash",entry_date:"2020-01-16",original_id:supplierPayment.body});
 assert.equal(supplierRefund.code,201,JSON.stringify(supplierRefund.body));
 const workspace=await request("/supplier-finance");assert.equal(workspace.code,200);assert.equal(workspace.body.receipts[0].balance.refund_due,0);
 const supplierReport=await request("/supplier-finance/report?start=2020-01-01&end=2020-01-31");
 assert.equal(supplierReport.code,200);assert.equal(Number(supplierReport.body.period_supplier_payments),24);assert.equal(Number(supplierReport.body.period_supplier_refunds),12);
 const reconciled=await request("/finance/reconciliation?start=2020-01-01&end=2020-01-31");assert.equal(Number(reconciled.body.net_cash),-12);
 await t.test("Chromium browser signs in, enforces navigation permissions, records supplier return and refund, and signs out",{
  skip:!process.env.BIZINSIGHT_PLAYWRIGHT_MODULE&&!process.env.BIZINSIGHT_REQUIRE_BROWSER?"Playwright browser not configured":false
 },async bt=>{
  const {chromium}=require(process.env.BIZINSIGHT_PLAYWRIGHT_MODULE||"playwright");
  const browser=await chromium.launch({headless:true,...(process.env.BIZINSIGHT_CHROMIUM?{executablePath:process.env.BIZINSIGHT_CHROMIUM}:{}),args:["--no-sandbox"]});bt.after(()=>browser.close());
  const context=await browser.newContext();
  // Refuse all external requests; tests cannot contact production or public assets.
  await context.route("**/*",route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  const page=await context.newPage();
  await page.goto(base+"/supplier-finance.html");
  await page.waitForURL("**/index.html");
  async function signIn(role){
   await page.locator("#email").fill(role+"@fixture.invalid");
   await page.locator("#password").fill("fixture-password");
   await page.locator("#loginButton").click();
   await page.waitForFunction(()=>Boolean(sessionStorage.getItem("bizinsight_token")));
   await page.waitForURL(url=>!url.pathname.endsWith("/index.html"));
  }
  await signIn("staff");
  await page.goto(base+"/supplier-finance.html");
  await page.waitForURL("**/dashboard.html#/payments.html");
  await page.frameLocator("#moduleFrame").locator("#bizinsight-access-notice").waitFor({state:"visible"});
  await page.locator("#logoutButton").click();
  await page.waitForURL("**/index.html");
  assert.equal(await page.evaluate(()=>sessionStorage.getItem("bizinsight_token")),null);
  await signIn("admin");
  await page.goto(base+"/supplier-finance.html");
  const module=page.frameLocator("#moduleFrame");
  await module.getByText("INV-HTTP",{exact:false}).first().waitFor({state:"visible"});
  await module.getByText("Return goods with confirmed supplier credit",{exact:true}).click();
  const returnForm=module.locator("details").filter({hasText:"Return goods with confirmed supplier credit"});
  await returnForm.getByLabel(/Product \(remaining/).fill("1");
  await returnForm.getByLabel("Supplier credit note reference").fill("CN-BROWSER");
  await returnForm.getByLabel("Return reason").fill("Final return through browser");
  await returnForm.getByLabel("Actual supplier credit amount").fill("12");
  await returnForm.getByRole("button",{name:"Record return and credit"}).click();
  await module.getByText("CN-BROWSER",{exact:false}).waitFor({state:"visible"});
  const supplierBalance=(await request("/supplier-finance")).body.receipts[0].balance;
  assert.equal(Number(supplierBalance.refund_due),12);
  await module.getByText("Record supplier cash refund",{exact:true}).click();
  const refundForm=module.locator("details").filter({hasText:"Record supplier cash refund"});
  await refundForm.getByLabel(/Amount \(max/).fill("12");
  await refundForm.getByRole("button",{name:"Record received refund"}).click();
  await module.getByText("Record supplier cash refund",{exact:true}).waitFor({state:"detached"});
  assert.equal(Number((await request("/supplier-finance")).body.receipts[0].balance.refund_due),0);
  await page.locator("#logoutButton").click();
  await page.waitForURL("**/index.html");
  assert.equal(await page.evaluate(()=>sessionStorage.getItem("bizinsight_token")),null);
  await page.goto(base+"/supplier-finance.html");await page.waitForURL("**/index.html");
 });


});
