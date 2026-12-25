"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
// Local-only configuration. No real Supabase calls are expected for these tests.
process.env.SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_PUBLISHABLE_KEY = "local-test-key";
process.env.SUPABASE_SECRET_KEY = "local-test-key";
const app = require("../server");

test("Express serves the login and permissions script, and rejects unauthenticated API calls", async t => {
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}`;
    const login = await fetch(url + "/");
    assert.equal(login.status, 200);
    assert.match(await login.text(), /BizInsight/i);
    const script = await fetch(url + "/permissions.js");
    assert.equal(script.status, 200);
    assert.doesNotThrow(() => new (require("node:vm").Script)(require("node:fs").readFileSync(require("node:path").join(__dirname,"../../front-end/permissions.js"),"utf8")));
    const financePage = await fetch(url + "/finance.html");
    assert.equal(financePage.status, 200);
    assert.match(await financePage.text(), /Cash ledger/i);
    const paymentsPage = await fetch(url + "/payments.html");
    assert.equal(paymentsPage.status, 200);
    assert.match(await paymentsPage.text(), /Order payments/i);
    const purchasingPage = await fetch(url + "/purchasing.html");
    assert.equal(purchasingPage.status, 200);
    assert.match(await purchasingPage.text(), /Suppliers & Purchasing/);
    const returnsPage = await fetch(url + "/returns.html");
    assert.equal(returnsPage.status, 200);
    assert.match(await returnsPage.text(), /Sales returns/i);
    const health = await fetch(url + "/api/status");
    assert.equal(health.status, 200);
    assert.match((await health.json()).message, /not been checked/);
    for (const route of ["/auth/me","/products","/orders","/customers","/analytics","/inventory/movements","/staff","/users/me","/permissions/me","/communication/messages","/finance","/payments","/purchasing","/returns"]) {
        const response = await fetch(url + "/api" + route);
        assert.equal(response.status, 401, route);
        await response.text();
    }
    const registration = await fetch(url + "/api/auth/register", {method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
    assert.equal(registration.status,403);
    await registration.text();
});
