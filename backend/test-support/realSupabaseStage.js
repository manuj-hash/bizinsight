"use strict";
// Explicit local-only test runner for a disposable actual Supabase CLI stack.
// All accounts and transactions are synthetic. No network calls to production.
const assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const {randomUUID}=require("node:crypto");
const {createClient}=require("@supabase/supabase-js");
const {chromium}=require(process.env.BIZINSIGHT_PLAYWRIGHT_MODULE||"playwright");
const fs=require("node:fs"),path=require("node:path");
const stage=process.env.BIZINSIGHT_STAGE_DIR;
assert.ok(stage&&process.env.BIZINSIGHT_LOCAL_STAGE==="1","Explicit disposable local staging opt-in required");
assert.ok(!fs.existsSync(path.join(stage,"supabase",".temp","project-ref")),"Refusing a linked project");
const status=execFileSync("supabase",["status","-o","env"],{cwd:stage,encoding:"utf8",stdio:["ignore","pipe","pipe"]});
const env=Object.fromEntries(status.split(/\r?\n/).map(s=>s.match(/^([A-Z_]+)="([^"]*)"$/)).filter(Boolean).map(m=>[m[1],m[2]]));
const localUrl=env.API_URL;
assert.ok(["http://127.0.0.1:54321","http://localhost:54321"].includes(localUrl),"Refusing a nonlocal API URL");
const mailUrl=(env.MAILPIT_URL||env.INBUCKET_URL||"http://127.0.0.1:54324").replace(/\/$/,"");
assert.ok(["http://127.0.0.1:54324","http://localhost:54324"].includes(mailUrl),"Refusing nonlocal mail");
process.env.SUPABASE_URL=localUrl;process.env.SUPABASE_PUBLISHABLE_KEY=env.ANON_KEY||env.PUBLISHABLE_KEY;
process.env.SUPABASE_SECRET_KEY=env.SERVICE_ROLE_KEY||env.SECRET_KEY;
assert.ok(process.env.SUPABASE_PUBLISHABLE_KEY&&process.env.SUPABASE_SECRET_KEY,"Local keys missing");
process.env.BIZINSIGHT_PUBLIC_URL="http://127.0.0.1:3200";process.env.CUSTOMER_IDENTITY_SECRET=randomUUID()+randomUUID();
const db=createClient(localUrl,process.env.SUPABASE_SECRET_KEY,{auth:{autoRefreshToken:false,persistSession:false}});
const app=require("../server");
const base=process.env.BIZINSIGHT_PUBLIC_URL;
const password="Stage-"+randomUUID()+"!";
const adminEmail="admin-"+randomUUID()+"@example.invalid", staffEmail="staff-"+randomUUID()+"@example.invalid";
let browser,server,adminToken;
const dateParts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
const today=["year","month","day"].map(k=>dateParts.find(x=>x.type===k).value).join("-");
const api=async(route,{method="GET",body,token=adminToken,expect=200,key=randomUUID()}={})=>{
 const response=await fetch(base+"/api"+route,{method,headers:{"Content-Type":"application/json","Idempotency-Key":key,...(token?{Authorization:"Bearer "+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 assert.equal(response.status,expect,route+" returned "+response.status+" (expected "+expect+")");
 return response.status===204?null:response.json();
};
async function invitationLink(){
 for(let i=0;i<30;i++){
  const messages=await fetch(mailUrl+"/api/v1/messages").then(r=>r.json());
  const found=messages.messages?.find(m=>m.Subject==="BizInsight staging invitation"&&m.To?.some(x=>x.Address===staffEmail));
  if(found){const detail=await fetch(mailUrl+"/api/v1/message/"+encodeURIComponent(found.ID)).then(r=>r.json());
   const href=detail.HTML?.match(/href="([^"]*token_hash=[^"]+)"/)?.[1]?.replaceAll("&amp;","&");
   if(href){const url=new URL(href);assert.equal(url.origin,base);assert.equal(url.pathname,"/signup.html");assert.equal(url.searchParams.get("type"),"invite");return url.href;}
  }
  await new Promise(r=>setTimeout(r,1000));
 }
 throw new Error("Local invitation email was not captured in Mailpit");
}
async function signin(page,email){
 await page.goto(base+"/index.html");
 await page.locator("#email").fill(email);
 await page.locator("#password").fill(password);
 await page.locator("#loginButton").click();
 await page.waitForFunction(()=>Boolean(sessionStorage.getItem("bizinsight_token")));
 await page.waitForURL(url=>url.pathname!=="/index.html");
}
(async()=>{
 try{
  server=app.listen(3200,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
  const created=await db.auth.admin.createUser({email:adminEmail,password,email_confirm:true,user_metadata:{full_name:"Staging Admin"}});
  assert.ok(!created.error&&created.data.user,"Unable to seed isolated administrator");
  const adminId=created.data.user.id;
  // Bootstrap the synthetic admin as the local database owner, not via the
  // intentionally restricted Data API. Refuse all remote or linked databases.
  const dbUrl=new URL(env.DB_URL);
  assert.ok(["127.0.0.1","localhost"].includes(dbUrl.hostname)&&dbUrl.port==="54322"&&dbUrl.pathname==="/postgres","Refusing nonlocal PostgreSQL bootstrap");
  assert.match(adminId,/^[0-9a-f-]{36}$/i);
  const pgEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith("PG")));
  const output=execFileSync("psql",["-X","-qAt","-v","ON_ERROR_STOP=1","-h",dbUrl.hostname,"-p",dbUrl.port,"-U",decodeURIComponent(dbUrl.username),"-d","postgres","-c","UPDATE public.profiles SET role='admin' WHERE id='"+adminId+"' RETURNING id"],{env:{...pgEnv,PGPASSWORD:decodeURIComponent(dbUrl.password)},encoding:"utf8",stdio:["ignore","pipe","pipe"]});
  assert.equal(output.trim(),adminId,"Unable to configure isolated administrator profile");
  const probe=await db.from("profiles").select("id,role").eq("id",adminId).single();
  assert.ok(!probe.error&&probe.data?.role==="admin","Service role cannot read seeded profile (code "+(probe.error?.code||"unknown")+")");
  adminToken=(await api("/auth/login",{method:"POST",body:{email:adminEmail,password},token:null})).token;
  assert.ok(adminToken,"Admin login failed");
  const department=(await api("/staff/departments",{method:"POST",body:{name:"Staging operations"},expect:201})).department;
  const invite=await api("/staff/invite",{method:"POST",body:{email:staffEmail,full_name:"Staging Staff",role:"staff",department_id:department.id},expect:201});
  assert.equal(invite.employee.role,"staff");
  const link=await invitationLink();
  browser=await chromium.launch({headless:true});
  const context=await browser.newContext();
  await context.route("**/*",route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  const page=await context.newPage();
  await page.goto(link);
  await page.locator("#password").fill(password);await page.locator("#confirm").fill(password);await page.locator("#submit").click();
  await page.getByRole("heading",{name:"Account activated"}).waitFor();
  assert.equal(new URL(page.url()).search,"","Invite token must be removed from address bar");
  await signin(page,staffEmail);
  const staffToken=await page.evaluate(()=>sessionStorage.getItem("bizinsight_token"));
  assert.ok(staffToken);
  assert.equal((await api("/auth/me",{token:staffToken})).profile.role,"staff");
  await api("/staff/invite",{method:"POST",body:{},token:staffToken,expect:403});
  await api("/supplier-finance",{token:staffToken,expect:403});
  // Real PostgREST/RLS grants; no raw sensitive columns via a staff JWT.
  const staffDb=createClient(localUrl,process.env.SUPABASE_PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:"Bearer "+staffToken}}});
  assert.ok((await staffDb.from("products").select("cost_price")).error,"Staff must not access product cost");
  assert.ok((await staffDb.from("supplier_cash").select("*")).error,"Staff must not bypass backend finance permissions");
  await page.goto(base+"/profile.html");await page.locator("#logoutLink").click();await page.waitForURL("**/index.html");
  assert.equal(await page.evaluate(()=>sessionStorage.getItem("bizinsight_token")),null);
  const staffRelogin=await api("/auth/login",{method:"POST",body:{email:staffEmail,password},token:null});
  assert.ok(staffRelogin.token);
  await api("/auth/logout",{method:"POST",token:staffRelogin.token,expect:204});
  console.log("PASS real Supabase Auth invitation email, browser activation, login, role boundary and local provider logout");
  // New staff session for permission checks after the prior sessions were logged out.
  const staffApiToken=(await api("/auth/login",{method:"POST",body:{email:staffEmail,password},token:null})).token;
  // Real inventory, sales, cash and purchasing transactions via the API.
  const product=(await api("/products",{method:"POST",body:{sku:"STAGE-001",name:"Staging product",price:50,cost_price:20,stock_quantity:10},expect:201})).product;
  const order=(await api("/orders",{method:"POST",body:{items:[{product_id:product.id,quantity:2}],status:"completed"},expect:201})).order;
  const payment=await api("/payments/"+order.id,{method:"POST",body:{amount:"100",method:"cash",payment_date:today},expect:201});
  await api("/returns/"+order.id,{method:"POST",body:{items:[{product_id:product.id,quantity:1,restock:true}],reason:"Staging customer return"},expect:201});
  await api("/payments/"+order.id+"/"+payment.id+"/refund",{method:"POST",body:{amount:"50",method:"cash",payment_date:today,reason:"Staging refund"},expect:201});
  const supplier=await api("/purchasing/suppliers",{method:"POST",body:{code:"STAGE-SUP",name:"Staging supplier"},expect:201});
  const po=await api("/purchasing/orders",{method:"POST",body:{supplier_id:supplier.id,items:[{product_id:product.id,quantity:4,unit_cost:"20"}]},expect:201});
  const receipt=await api("/purchasing/orders/"+po+"/receive",{method:"POST",body:{items:[{product_id:product.id,quantity:2}]},expect:201});
  const receipt2=await api("/purchasing/orders/"+po+"/receive",{method:"POST",body:{items:[{product_id:product.id,quantity:2}]},expect:201});
  const preBody={reference:"STAGE-PRE",reason:"Staging unbilled return",items:[{product_id:product.id,quantity:1}]},preRoute="/supplier-finance/receipts/"+receipt+"/returns",preKey=randomUUID();
  await api(preRoute,{method:"POST",body:preBody,token:staffApiToken,expect:403});
  const pre=await api(preRoute,{method:"POST",body:preBody,key:preKey,expect:201});
  assert.equal(await api(preRoute,{method:"POST",body:preBody,key:preKey,expect:201}),pre);
  const invoice=await api("/supplier-finance/invoices",{method:"POST",body:{receipt_ids:[receipt,receipt2],reference:"STAGE-INV",invoice_date:today,amount:"70",tax_amount:"6",freight_amount:"2",other_charges:"2"},expect:201});
  const costPath="/supplier-finance/invoices/"+invoice+"/costing",costKey=randomUUID(),costBody={capitalized_tax:"0",capitalized_freight:"2",capitalized_other:"2",evidence_ref:"STAGE-LANDED"};
  await api(costPath,{method:"POST",body:costBody,token:staffApiToken,expect:403});
  assert.equal(await api(costPath,{method:"POST",body:costBody,key:costKey,expect:201}),invoice);
  assert.equal(await api(costPath,{method:"POST",body:costBody,key:costKey,expect:201}),invoice);
  assert.equal(Number((await api(costPath)).classification.capitalized_freight),2);
  const classifiedLots=await api("/finance/lots?start="+today+"&end="+today);
  assert.equal(classifiedLots.unverified_landed_units,9);
  const supplierPayment=await api("/supplier-finance/invoices/"+invoice+"/payments",{method:"POST",body:{amount:"70",method:"cash",entry_date:today},expect:201});
  const supplierCredit=await api("/supplier-finance/invoices/"+invoice+"/returns",{method:"POST",body:{receipt_id:receipt2,reference:"STAGE-CN",reason:"Staging supplier return",amount:"30",tax_amount:"6",freight_amount:"2",other_charges:"2",items:[{product_id:product.id,quantity:1}]},expect:201});
  await api("/supplier-finance/invoices/"+invoice+"/refunds",{method:"POST",body:{amount:"30",method:"cash",entry_date:today,original_id:supplierPayment},expect:201});
  const creditCostPath="/supplier-finance/credits/"+supplierCredit+"/costing",creditCostKey=randomUUID(),creditCostBody={capitalized_tax:"0",capitalized_freight:"2",capitalized_other:"2",evidence_ref:"STAGE-CREDIT-COST"};
  await api(creditCostPath,{method:"POST",body:creditCostBody,token:staffApiToken,expect:403});
  assert.equal(await api(creditCostPath,{method:"POST",body:creditCostBody,key:creditCostKey,expect:201}),supplierCredit);
  assert.equal(await api(creditCostPath,{method:"POST",body:creditCostBody,key:creditCostKey,expect:201}),supplierCredit);
  const report=await api("/finance/reconciliation?start="+today+"&end="+today);
  assert.equal(Number(report.net_cash),10);
  const products=await api("/products");assert.equal(products.find(p=>p.id===product.id).stock_quantity,11);
  await api("/finance/lots?start="+today+"&end="+today,{token:staffApiToken,expect:403});
  const lots=await api("/finance/lots?start="+today+"&end="+today);
  assert.equal(lots.inventory_units,11);assert.equal(lots.unverified_goods_units,9);assert.equal(lots.unverified_landed_units,9);
  assert.equal(Number(lots.invoice_confirmed_inventory_goods_value),40);
  assert.equal(lots.verified_cogs,null);
  const posting={recognized_on:today,kind:"operating_expense",category:"Staging rent",amount:"10",document_ref:"STAGE-EXPENSE",notes:"Synthetic accounting fixture"};
  await api("/finance/accounting",{method:"POST",body:posting,token:staffApiToken,expect:403});
  const expenseKey=randomUUID(),expense=await api("/finance/accounting",{method:"POST",body:posting,key:expenseKey,expect:201});
  assert.equal((await api("/finance/accounting",{method:"POST",body:posting,key:expenseKey,expect:201})).id,expense.id);
  const pl=await api("/finance/accounting?start="+today+"&end="+today);
  assert.equal(Number(pl.net_recognized_sales),50);assert.equal(Number(pl.recorded_operating_expenses),10);assert.equal(pl.unreconciled_supplier_credits,0);assert.equal(Number(pl.supplier_return_cost_variance),2.67);assert.equal(pl.recorded_net_profit,null);
  await api("/auth/logout",{method:"POST",token:staffApiToken,expect:204});
  console.log("PASS real Supabase sale, customer refund, purchase receipt, supplier credit, FIFO lots and cash/period accounting reconciliation");
  // Browser visits every existing business page against the real services.
  await signin(page,adminEmail);
  const pages=["dashboard","inventory","orders","customers","analytics","reports","staff","access-control","profile","communication","finance","payments","purchasing","returns","supplier-finance"];
  for(const module of pages){
   const errors=[];
   const onResponse=response=>{if(response.url().startsWith(base+"/api/")&&response.status()>=400)errors.push(response.status()+" "+new URL(response.url()).pathname);};
   const onError=error=>errors.push(error.message);
   page.on("response",onResponse);page.on("pageerror",onError);
   await page.goto(base+"/"+module+".html");
   await page.waitForFunction(()=>window.bizInsightAccess?.role==="admin");
   await page.waitForLoadState("networkidle");
   if(module==="supplier-finance"){
    await page.getByText("Invoice landed cost classification",{exact:true}).first().click();
    await page.getByText("STAGE-CREDIT-COST",{exact:false}).first().waitFor({state:"visible"});
   }
   if(module==="finance")await page.getByText("Supplier return cost variance",{exact:true}).waitFor({state:"visible"});
   page.off("response",onResponse);page.off("pageerror",onError);
   assert.equal(new URL(page.url()).pathname,"/"+module+".html");
   assert.deepEqual(errors,[],"Browser module "+module);
   console.log("PASS real Supabase browser module "+module);
  }
  await page.locator("#logout").click();await page.waitForURL("**/index.html");
  console.log("PASS real Supabase browser logout");
 }finally{
  if(browser)await browser.close();if(server)await new Promise(resolve=>server.close(resolve));
 }
})().catch(error=>{console.error("Real local staging test failed:",error.message);process.exitCode=1;});
