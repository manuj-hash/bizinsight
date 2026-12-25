"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const admin = { id: "11111111-1111-4111-8111-111111111111", email: "admin@fixture.invalid", aud: "authenticated", role: "authenticated" };
const staff = { id: "22222222-2222-4222-8222-222222222222", email: "staff@fixture.invalid", aud: "authenticated", role: "authenticated" };
const auth = token => ({ Authorization: "Bearer " + token });
async function listen(app, t) {
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    return "http://127.0.0.1:" + server.address().port;
}

test("list endpoints preserve complete results and permissions; password change revokes temporary session", async t => {
    const stub = express();
    stub.use(express.json());
    const calls = [];
    const data = Array.from({ length: 1003 }, (_, i) => ({ id: "item-" + i, name: "Product " + i, sku: "SKU-" + i, category: i===0?"__proto__":"General", stock_quantity: 2, reorder_level: 1, is_active: true, price: 10, cost_price: 5, status: "completed", total_amount: 10, ordered_at: new Date().toISOString() }));
    const identities = { "Bearer admin-token": admin, "Bearer staff-token": staff };
    let rejectRevoke = false, wrongIdentity = false, failSecondPage = false, staffPermission = "orders.view";
    stub.get("/auth/v1/user", (req, res) => {
        const user = identities[req.get("Authorization")];
        return user ? res.json(user) : res.status(401).json({message:"invalid"});
    });
    stub.get("/rest/v1/profiles", (req, res) => {
        const user = identities[req.get("Authorization")];
        return res.json(user ? [{id:user.id, role:user === admin ? "admin" : "staff"}] : []);
    });
    stub.get("/rest/v1/user_permissions", (req,res) => res.json([
        {permission_code:staffPermission,permission_catalog:{code:staffPermission}}
    ]));
    stub.get("/rest/v1/permission_catalog", (req,res) => res.json(["orders.view","inventory.view","reports.view","reports.export","analytics.view"].map(code=>({code}))));
    stub.get("/rest/v1/access_notifications", (req,res) => res.json([]));
    stub.get("/rest/v1/inventory_movements", (req,res) => res.json([]));
    stub.post("/rest/v1/rpc/record_bizinsight_access_event",(req,res)=>res.json("fixture-event"));
    stub.get("/rest/v1/communication_notifications", (req,res) => res.json([]));
    for (const table of ["products", "orders", "customers"]) stub.get("/rest/v1/" + table, (req,res) => {
        const offset = Number(req.query.offset || 0);
        calls.push({table, offset, order: req.query.order, select: req.query.select, key: req.get("apikey"), valuable: req.query.is_valuable, active: req.query.is_active});
        if (table === "customers" && req.method === "HEAD") {
            assert.equal(req.query.is_valuable,"eq.true");
            assert.equal(req.query.is_active,"eq.true");
            return res.set("Content-Range","0-0/7").status(200).end();
        }
        if (failSecondPage && offset) return res.status(503).json({message:"fixture outage"});
        // Model a server configured with a lower limit than the client request.
        const limit = Math.min(500, Number(req.query.limit || 1000));
        const rows = data.slice(offset, offset + limit);
        return res.json(rows);
    });
    stub.post("/auth/v1/token", (req,res) => {
        calls.push({auth:"verify"});
        if (req.body.password !== "fixture-current-password") return res.status(400).json({code:"invalid_credentials",msg:"Invalid credentials"});
        res.json({access_token:"verification-token",refresh_token:"verification-refresh",token_type:"bearer",expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,user:wrongIdentity?staff:admin});
    });
    stub.post("/auth/v1/logout", (req,res) => {
        calls.push({auth:"revoke", scope:req.query.scope, bearer:req.get("Authorization")});
        return rejectRevoke ? res.status(503).json({message:"fixture outage"}) : res.status(204).end();
    });
    stub.put("/auth/v1/admin/users/:id", (req,res) => {
        calls.push({auth:"update", id:req.params.id, key:req.get("apikey")});
        assert.equal(req.body.password, "new-valid-password");
        return res.json(admin);
    });
    Object.assign(process.env,{SUPABASE_URL:await listen(stub,t),SUPABASE_PUBLISHABLE_KEY:"fixture-publishable-key",SUPABASE_SECRET_KEY:"fixture-service-key"});
    const base = await listen(require("../server"), t);
    const list = (table, token="admin-token") => fetch(base+"/api/"+table,{headers:auth(token)});
    for (const table of ["products","orders","customers"]) {
        const response = await list(table);
        assert.equal(response.status,200,await response.clone().text());
        assert.equal((await response.json()).length,1003);
        const pages = calls.filter(c=>c.table===table);
        assert.deepEqual(pages.map(c=>c.offset),[0,500,1000,1003]);
        assert.ok(pages.every(c=>c.order.endsWith(",id.asc")));
    }
    assert.ok(calls.filter(c=>c.table==="customers").every(c=>c.valuable==="eq.true"&&c.active==="eq.true"));
    calls.length=0;
    assert.equal((await list("products","staff-token")).status,200);
    assert.ok(calls.every(c=>!c.select.includes("cost_price")&&c.key==="fixture-publishable-key"));
    calls.length=0;
    assert.equal((await list("customers","staff-token")).status,200);
    assert.ok(calls.every(c=>c.select==="id,name"));
    failSecondPage=true;
    assert.equal((await list("orders")).status,500,"A partial page must not be returned as a successful list");
    failSecondPage=false;
    const change = (current,newPassword) => fetch(base+"/api/users/me/password",{
        method:"PUT",headers:{...auth("admin-token"),"Content-Type":"application/json"},
        body:JSON.stringify({current_password:current,new_password:newPassword})
    });
    calls.length=0;
    assert.equal((await change("fixture-current-password","12345678901")).status,400);
    assert.equal((await change("fixture-current-password","அ".repeat(25))).status,400);
    assert.deepEqual(calls,[]);
    assert.equal((await change("invalid","new-valid-password")).status,400);
    assert.deepEqual(calls,[{auth:"verify"}]);
    calls.length=0;
    wrongIdentity=true;
    assert.equal((await change("fixture-current-password","new-valid-password")).status,400);
    assert.deepEqual(calls,[{auth:"verify"},{auth:"revoke",scope:"local",bearer:"Bearer verification-token"}]);
    wrongIdentity=false;
    calls.length=0;
    rejectRevoke=true;
    assert.equal((await change("fixture-current-password","new-valid-password")).status,503);
    assert.equal(calls.some(c=>c.auth==="update"),false);
    calls.length=0;
    rejectRevoke=false;
    const saved=await change("fixture-current-password","new-valid-password");
    assert.equal(saved.status,200,await saved.clone().text());
    assert.equal(saved.headers.get("cache-control"),"no-store");
    assert.deepEqual(calls,[{auth:"verify"},{auth:"revoke",scope:"local",bearer:"Bearer verification-token"},{auth:"update",id:admin.id,key:"fixture-service-key"}]);
    assert.ok(!(await saved.text()).includes("verification-token"));

    await t.test("actual Chromium loads complete analytics and reports for admin, inventory-only analytics for staff", {
        skip: !process.env.BIZINSIGHT_PLAYWRIGHT_MODULE && !process.env.BIZINSIGHT_REQUIRE_BROWSER ? "Playwright browser not configured" : false
    }, async bt => {
        const { chromium } = require(process.env.BIZINSIGHT_PLAYWRIGHT_MODULE || "playwright");
        const browser = await chromium.launch({headless:true,...(process.env.BIZINSIGHT_CHROMIUM?{executablePath:process.env.BIZINSIGHT_CHROMIUM}:{}),args:["--no-sandbox"]});
        bt.after(()=>browser.close());
        const context = await browser.newContext();
        await context.route("**/*",route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        page.on("response", response => {
            if (response.url().startsWith(base) && response.status()>=400) errors.push(response.status()+" "+new URL(response.url()).pathname);
        });
        await page.addInitScript(()=>{sessionStorage.setItem("bizinsight_token","admin-token");sessionStorage.setItem("bizinsight_user",JSON.stringify({role:"admin",full_name:"Fixture Admin"}));});
        await page.goto(base+"/dashboard.html");
        const dashboardFrame=page.frameLocator("#moduleFrame");
        await dashboardFrame.getByText("Live data loaded successfully from BizInsight backend.",{exact:true}).waitFor();
        assert.equal(await dashboardFrame.getByRole("heading",{name:"Gross Completed Sales",exact:true}).count(),1);
        assert.equal(await dashboardFrame.locator("#totalCustomers").textContent(),"7");
        await page.goto(base+"/dashboard.html#/analytics.html");
        const analyticsFrame=page.frameLocator("#moduleFrame");
        await analyticsFrame.getByText("Analytics loaded successfully.",{exact:true}).waitFor();
        assert.match(await analyticsFrame.locator("#totalOrders").textContent(),/1,003/);
        assert.equal(await analyticsFrame.locator("#salesChartFallback").isVisible(),true);
        await page.goto(base+"/dashboard.html#/reports.html");
        const reportsFrame=page.frameLocator("#moduleFrame");
        await reportsFrame.getByText("Business reports loaded successfully.",{exact:true}).waitFor();
        assert.match(await reportsFrame.locator("#inventoryValue").textContent(),/1,003/);
        assert.equal(await reportsFrame.getByRole("cell",{name:"__proto__",exact:true}).count(),1);
        assert.equal(await reportsFrame.locator("#downloadInventoryButton").isEnabled(),true);
        const downloaded=page.waitForEvent("download");
        await reportsFrame.locator("#downloadInventoryButton").click();
        assert.equal((await downloaded).suggestedFilename(),"BizInsight_Inventory_Report.csv");
        staffPermission="inventory.view";
        const staffContext=await browser.newContext();
        await staffContext.route("**/*",route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        await staffContext.addInitScript(()=>{sessionStorage.setItem("bizinsight_token","staff-token");sessionStorage.setItem("bizinsight_user",JSON.stringify({role:"staff",full_name:"Fixture Staff"}));});
        const staffPage=await staffContext.newPage();
        staffPage.on("pageerror",error=>errors.push(error.message));
        await staffPage.goto(base+"/dashboard.html#/analytics.html");
        const staffAnalytics=staffPage.frameLocator("#moduleFrame");
        await staffAnalytics.getByText("Inventory analytics loaded.",{exact:true}).waitFor();
        assert.match(await staffAnalytics.locator(".analytics-cards").textContent(),/1,003/);
        assert.equal(await staffAnalytics.locator(".chart-box").isVisible(),false);
        assert.deepEqual(errors,[]);
    });
});
