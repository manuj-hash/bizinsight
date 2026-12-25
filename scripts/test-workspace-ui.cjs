const {chromium}=require(process.env.BIZINSIGHT_PLAYWRIGHT_MODULE || 'playwright');
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../front-end'),mime={'.html':'text/html','.js':'text/javascript','.css':'text/css'};
const profile={profile:{id:'fixture',full_name:'Test Employee',role:'admin',email:'fixture@example.invalid'},user:{id:'fixture',email:'fixture@example.invalid'}};
let role='admin',readAt=null;
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost');
 if(u.pathname.startsWith('/api/')){
 let data=[];
 if(u.pathname==='/api/auth/me')data=profile;
 if(u.pathname==='/api/permissions/me')data={role,permissions:role==='admin'?[]:['inventory.view','communication.access'],delegations:[]};
 if(u.pathname==='/api/permissions/notifications'){data=[{id:'alert-fixture',title:'New sign-in',message:'Fixture sign-in',created_at:'2026-12-25T00:00:00Z',read_at:readAt}];res.setHeader('X-Unread-Count',readAt?'0':'1');}
 if(u.pathname==='/api/permissions/notifications/alert-fixture/read'&&req.method==='PATCH'){readAt='2026-12-25T00:00:00Z';data={notification:{id:'alert-fixture',read_at:readAt}};}
 if(u.pathname.includes('/communication/notifications'))data=[{id:'fixture',read_at:null}];
 if(u.pathname==='/api/analytics')data={totalProducts:0,totalCustomers:0,totalSales:0,totalOrders:0,lowStockCount:0};
 if(u.pathname==='/api/analytics/inventory')data={products:[]};
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));return;
 }
 let file=path.join(root,u.pathname==='/'?'dashboard.html':u.pathname);
 if(!file.startsWith(root)||!fs.existsSync(file)){res.statusCode=404;res.end('Not found');return;}
 res.setHeader('Content-Type',mime[path.extname(file)]||'text/plain');res.end(fs.readFileSync(file));
});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({...(process.env.BIZINSIGHT_CHROMIUM ? {executablePath:process.env.BIZINSIGHT_CHROMIUM}:{}),headless:true,args:['--no-sandbox']});
 try{
 const context=await browser.newContext({viewport:{width:1440,height:900}});await context.addInitScript(()=>{sessionStorage.setItem('bizinsight_token','fixture');sessionStorage.setItem('bizinsight_user',JSON.stringify({role:'admin',full_name:'Test Employee'}));});
 await context.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
 const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/dashboard.html');await page.locator('#bizinsight-access-notifications').waitFor();await page.locator('#accountProfileLink .avatar-initials').filter({hasText:'TE'}).waitFor();
 assert.equal(await page.locator('#accountProfileLink .account-label').textContent(),'My Profile');
 const alerts=page.locator('#bizinsight-access-notifications');
 await alerts.getByRole('button',{name:'Access alerts 1'}).click();
 await alerts.getByText('New sign-in',{exact:true}).waitFor();
 await alerts.getByRole('button',{name:'Mark as read'}).click();
 await alerts.getByRole('button',{name:'Mark as read'}).waitFor({state:'detached'});
 assert.ok(readAt);await alerts.getByRole('button',{name:'Access alerts',exact:true}).click();
 console.log('PASS access alert delivery, unread count and marking as read');
 await page.getByRole('link',{name:'My Profile',exact:true}).click();await page.frameLocator('#moduleFrame').locator('#profileName').filter({hasText:'Test Employee'}).waitFor();
 assert.ok(page.url().endsWith('#/profile.html'));assert.equal(await page.locator('#workspaceTitle').textContent(),'My Profile');
 const nav=page.locator('a[data-module="communication.html"]');await nav.locator('.nav-label').filter({hasText:'Communication (1)'}).waitFor();assert.equal(await nav.locator('svg').count(),1);
 const modules=['dashboard.html','inventory.html','orders.html','customers.html','analytics.html','reports.html','staff.html','purchasing.html','payments.html','returns.html','finance.html','supplier-finance.html','communication.html','access-control.html'];
 for(const file of modules){
  await page.locator('a[data-module="'+file+'"]').click();
  await page.waitForFunction(f=>{const frame=document.querySelector('#moduleFrame');return frame.contentWindow.location.pathname.endsWith(f==='dashboard.html'?'dashboard-module.html':f)&&frame.contentDocument.readyState==='complete'&&!!frame.contentDocument.getElementById('bizinsight-single-sidebar-frame-style')&&!!frame.contentWindow.bizInsightAccess;},file);
  await page.frameLocator('#moduleFrame').locator('.page-heading p').waitFor();
  const box=await page.evaluate(()=>{const r=e=>e.getBoundingClientRect();const h=r(document.querySelector('#workspaceTitle')),a=r(document.querySelector('.workspace-topbar-actions'));const d=document.querySelector('#moduleFrame').contentDocument;return {title:document.querySelector('#workspaceTitle').textContent,centerDiff:Math.abs((h.top+h.height/2)-(a.top+a.height/2)),hidden:d.defaultView.getComputedStyle(d.querySelector('.page-heading h1')).display,frameX:r(document.querySelector('#moduleFrame')).left,over:document.documentElement.scrollWidth>innerWidth}});
  assert.ok(box.centerDiff<3,file+JSON.stringify(box));assert.equal(box.hidden,'none');assert.equal(box.over,false);console.log('PASS desktop heading',file,box.title);
  if(file==='orders.html'){
   for(const id of ['addItemButton','createOrderButton']){const r=await page.frameLocator('#moduleFrame').locator('#'+id).boundingBox();assert.ok(r.width<200&&r.height<=40,JSON.stringify(r));}
   const rows=page.frameLocator('#moduleFrame').locator('.order-item-row');const n=await rows.count();await page.frameLocator('#moduleFrame').locator('#addItemButton').click();assert.equal(await rows.count(),n+1);
  }
 }
 await page.setViewportSize({width:390,height:844});await page.locator('a[data-module="orders.html"]').click();await page.frameLocator('#moduleFrame').locator('#addItemButton').waitFor();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);console.log('PASS mobile no outer overflow, compact order buttons');
 role='staff';const c2=await browser.newContext({viewport:{width:1440,height:900}});await c2.addInitScript(()=>{sessionStorage.setItem('bizinsight_token','fixture');sessionStorage.setItem('bizinsight_user',JSON.stringify({role:'staff',full_name:'Test Employee'}));});await c2.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());const staff=await c2.newPage();await staff.goto(base+'/dashboard.html#/profile.html');await staff.frameLocator('#moduleFrame').locator('#profileName').filter({hasText:'Test Employee'}).waitFor();assert.ok(staff.url().endsWith('#/profile.html'));await staff.locator('#bizinsight-access-notifications').waitFor();assert.equal(await staff.locator('a[data-module="staff.html"]').isVisible(),false);console.log('PASS employee profile deep link and restricted navigation');
 console.log('page errors:',errors);
 assert.ok(!errors.some(e=>/Unexpected token|Invalid or unexpected token|workspaceTitle|accountProfileLink/.test(e)));
 }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;server.close()});
