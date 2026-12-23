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
   if(module==="analytics"){
    await page.getByText("Analytics loaded successfully.",{exact:true}).waitFor();
    assert.notEqual(await page.locator("#totalOrders").textContent(),"—");
   }
   if(module==="reports"){
    await page.getByText("Business reports loaded successfully.",{exact:true}).waitFor();
    assert.notEqual(await page.locator("#inventoryValue").textContent(),"—");
    assert.equal(await page.locator("#downloadInventoryButton").isEnabled(),true);
   }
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
  // Exercise mutations through real browser forms, not only API fixtures.
  async function browserWrite(route,method,trigger,expected=201){
   const pending=page.waitForResponse(r=>new URL(r.url()).pathname==="/api"+route&&r.request().method()===method);
   await trigger();const response=await pending;
   const result=await response.json();
   assert.equal(response.status(),expected,method+" "+route+" through browser: "+(response.status()===expected?"":result.message||"Request failed"));
   return result;
  }
  async function open(module){await page.goto(base+"/"+module+".html");await page.waitForFunction(()=>window.bizInsightAccess?.role==="admin");await page.waitForLoadState("networkidle");}
  await open("inventory");
  await page.locator("#productName").fill("Browser verification item");await page.locator("#productSku").fill("STAGE-BROWSER");
  await page.locator("#productStock").fill("3");await page.locator("#productPrice").fill("40");await page.locator("#productCost").fill("15");
  const browserProduct=(await browserWrite("/products","POST",()=>page.locator("#submitBtn").click())).product;
  await page.locator("#productTableBody").getByText("STAGE-BROWSER",{exact:true}).waitFor();
  await open("orders");
  await page.locator(".product-choice").first().selectOption(browserProduct.id);await page.locator(".item-quantity").first().fill("2");
  await page.locator("#customerName").fill("Synthetic unqualified buyer");await page.locator("#customerEmail").fill("synthetic-buyer@example.invalid");
  const browserOrder=(await browserWrite("/orders","POST",()=>page.locator("#createOrderButton").click())).order;
  const buyer=await db.from("customers").select("id").eq("name","Synthetic unqualified buyer");
  assert.ok(!buyer.error&&buyer.data.length===0,"Unqualified buyer was unexpectedly persisted as a customer");
  const orderRow=page.locator("#ordersBody tr").filter({hasText:browserOrder.order_number});await orderRow.waitFor();
  await browserWrite("/orders/"+browserOrder.id,"PUT",()=>orderRow.getByRole("button",{name:"Complete",exact:true}).click(),200);
  await orderRow.getByText("completed",{exact:true}).waitFor();
  await page.goto(base+"/payments.html?order="+browserOrder.id);await page.locator("#paymentForm").waitFor({state:"visible"});
  await page.locator("#amount").fill("30");
  await browserWrite("/payments/"+browserOrder.id,"POST",()=>page.locator("#savePayment").click());
  await page.locator("#orderTitle").filter({hasText:/partially paid/i}).waitFor();
  await page.locator("#amount").fill("50");
  const browserPayment=await browserWrite("/payments/"+browserOrder.id,"POST",()=>page.locator("#savePayment").click());
  await page.locator("#paymentForm").waitFor({state:"hidden"});
  assert.equal((await api("/payments/"+browserOrder.id)).order.payment_status,"paid");
  await page.goto(base+"/returns.html?order="+browserOrder.id);await page.locator("#items .qty").first().fill("1");
  await page.locator("#items .condition").first().selectOption("true");await page.locator("#reason").fill("Synthetic browser saleable return");
  await browserWrite("/returns/"+browserOrder.id,"POST",()=>page.locator("#record").click());
  await page.getByText("Synthetic browser saleable return",{exact:false}).waitFor();
  await page.goto(base+"/payments.html?order="+browserOrder.id);
  const paidRow=page.locator("#paymentHistory tr").filter({hasText:browserPayment.receipt_number});
  await paidRow.getByRole("button",{name:"Refund",exact:true}).click();await page.locator("#amount").fill("40");await page.locator("#reason").fill("Synthetic browser refund");
  await browserWrite("/payments/"+browserOrder.id+"/"+browserPayment.id+"/refund","POST",()=>page.locator("#savePayment").click());
  const balance=(await api("/payments/"+browserOrder.id)).order;
  assert.equal(Number(balance.refund_due),0);assert.equal(Number(balance.outstanding),0);
  assert.equal((await api("/products")).find(p=>p.id===browserProduct.id).stock_quantity,2);
  console.log("PASS real browser product, pending order, completion, partial payments, return and refund forms");
  // Admin grants only specified rights using Access Control, then exercises
  // actual departmental messaging and staff-side permission evaluation.
  const backupInvite=await api("/staff/invite",{method:"POST",body:{email:"backup-"+randomUUID()+"@example.invalid",full_name:"Synthetic backup employee",role:"staff",department_id:department.id},expect:201});
  await open("access-control");
  await page.locator("#employee").selectOption(invite.employee.id);
  for(const permission of ["inventory.view","communication.access","communication.team","communication.issues.access","communication.complaints.submit"]){
   await page.locator('#permissionList input[value="'+permission+'"]').check();
  }
  await page.locator("#savePermissions").click();
  await page.getByText("Permissions saved successfully.",{exact:true}).waitFor();
  const assigned=(await api("/permissions/users/"+invite.employee.id)).assigned.filter(p=>p.is_active).map(p=>p.permission_code);
  for(const permission of ["inventory.view","communication.access","communication.team","communication.issues.access","communication.complaints.submit"])assert.ok(assigned.includes(permission),"Browser grant missing: "+permission);
  const backupAssigned=(await api("/permissions/users/"+backupInvite.employee.id)).assigned.filter(p=>p.is_active).map(p=>p.permission_code);
  assert.ok(!backupAssigned.includes("inventory.view"),"Permission applied to wrong employee");
  await open("communication");
  await page.locator("#teamForm input[name=title]").fill("Synthetic staging team message");
  await page.locator("#teamDepartment").selectOption(department.id);
  await page.locator("#teamForm textarea[name=body]").fill("This is an isolated browser transaction test.");
  await browserWrite("/communication/messages","POST",()=>page.locator("#teamForm button").click());
  await page.locator("#teamList").getByText("Synthetic staging team message",{exact:true}).waitFor();
  await page.locator('button[data-tab="responsibility"]').click();
  await page.locator("#responsibilityDepartment").selectOption(department.id);
  await page.locator("#primaryCommunicator").selectOption(invite.employee.id);
  await page.locator("#backupCommunicator").selectOption(backupInvite.employee.id);
  await page.locator('#responsibilityForm input[name="activate_backup"]').check();
  const responsibility=await browserWrite("/communication/responsibilities","PUT",()=>page.locator("#responsibilityForm button").click(),200);
  assert.equal(responsibility.responsibility.active_publisher_user_id,backupInvite.employee.id);
  // Sign out admin, then verify the newly granted rights from the real staff session.
  await page.locator("#logoutLink").click();await page.waitForURL("**/index.html");
  await signin(page,staffEmail);
  const delegatedToken=await page.evaluate(()=>sessionStorage.getItem("bizinsight_token"));
  assert.equal((await api("/products",{token:delegatedToken})).find(p=>p.id===browserProduct.id).stock_quantity,2);
  await api("/finance/accounting?start="+today+"&end="+today,{token:delegatedToken,expect:403});
  await page.goto(base+"/communication.html");await page.locator("#teamList").getByText("Synthetic staging team message",{exact:true}).waitFor();
  await page.locator('button[data-tab="issues"]').click();
  await page.locator("#issueForm input[name=title]").fill("Synthetic browser issue");
  assert.equal(await page.locator("#issueDepartment").inputValue(),department.id);
  await page.locator("#issueForm textarea[name=description]").fill("Isolated issue test");
  await browserWrite("/communication/issues","POST",()=>page.locator("#issueForm button").click());
  await page.locator("#issueList").getByText("Synthetic browser issue",{exact:true}).waitFor();
  await page.locator('button[data-tab="complaints"]').click();
  await page.locator("#complaintTarget").selectOption(backupInvite.employee.id);
  await page.locator("#complaintForm input[name=category]").fill("Staging test");
  await page.locator("#complaintForm input[name=subject]").fill("Synthetic complaint");
  await page.locator("#complaintForm textarea[name=description]").fill("Confidential fixture, not a real complaint.");
  const complaint=await browserWrite("/communication/complaints","POST",()=>page.locator("#complaintForm button").click());
  const complaintCard=page.locator("#complaintList article").filter({hasText:"Synthetic complaint"});await complaintCard.waitFor();
  await api("/communication/complaints/"+complaint.complaint_id+"/responses",{method:"POST",body:{body:"Synthetic private admin response"},expect:201});
  await complaintCard.getByRole("button",{name:"View private responses"}).click();
  await complaintCard.getByText("Synthetic private admin response",{exact:false}).waitFor();
  const notif=await api("/communication/notifications",{token:delegatedToken});
  assert.ok(notif.some(n=>n.title.includes("Synthetic staging team message")||n.message_id),"Department message notification is missing");
  console.log("PASS real browser permission grants, staff inventory scope, communication, issues, private complaint response, notifications and responsibility switch");
  await page.locator("#logoutLink").click();await page.waitForURL("**/index.html");
  console.log("PASS real Supabase browser logout");
 }finally{
  if(browser)await browser.close();if(server)await new Promise(resolve=>server.close(resolve));
 }
})().catch(error=>{console.error("Real local staging test failed:",error.message);process.exitCode=1;});
