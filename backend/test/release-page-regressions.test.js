"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Execute the real page scripts with a minimal DOM and a strictly scoped
// fixture API. No production credentials, browser network or remote writes.
function page(filename, responses) {
    const html = fs.readFileSync(path.join(__dirname, "../../front-end", filename), "utf8");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const script = scripts.find(match=>!match[1].includes("BizInsight single-sidebar direct-route"))[1];
    const elements = new Map(), requests = [], downloads = [], ready = [];
    const el = () => ({
        textContent: "", innerHTML: "", style: {}, hidden: false, disabled: false,
        children: [], append(...children) { this.children.push(...children); },
        replaceChildren(...children) { this.children = children; },
        click() {}, addEventListener() {}
    });
    const find = id => {
        if (!elements.has(id)) elements.set(id, el());
        return elements.get(id);
    };
    const ctx = vm.createContext({
        document: {
            getElementById: find, querySelector: find, createElement: el,
            addEventListener: (name, fn) => { if (name === "DOMContentLoaded") ready.push(fn); }
        },
        sessionStorage: { getItem: () => "fixture-token" },
        fetch: async url => {
            requests.push(url);
            assert.ok(Object.hasOwn(responses, url), "Unexpected request: " + url);
            const data = responses[url];
            return { ok: !(data instanceof Error), json: async () => data instanceof Error ? { message: data.message } : data };
        },
        URL: { createObjectURL: blob => { downloads.push(blob); return "blob:fixture"; }, revokeObjectURL() {} },
        Blob, console
    });
    vm.runInContext(script, ctx);
    return { find, requests, downloads, ready, run: source => vm.runInContext(source, ctx) };
}

test("analytics loads admin and restricted inventory modes using real API paths without Chart.js", async () => {
    const admin = page("analytics.html", {
        "/api/permissions/me": { role: "admin" },
        "/api/analytics": { currentMonthSales: 125, totalOrders: 2, growthPercent: null },
        "/api/analytics/sales": { monthlySales: [{ month: "2026-12", sales: 125 }] }
    });
    // Page startup must work even if a CDN fails.
    for (const init of admin.ready) await init();
    assert.deepEqual(admin.requests, ["/api/permissions/me", "/api/analytics", "/api/analytics/sales"]);
    assert.match(admin.find("todaySales").textContent, /125/);
    assert.equal(admin.find("salesChartFallback").children.length, 1);
    const staff = page("analytics.html", {
        "/api/permissions/me": { role: "staff", permissions: ["inventory.view"] },
        "/api/analytics/inventory": { totalProducts: 4, lowStockCount: 1, inventoryValue: 75 }
    });
    await staff.run("loadAnalytics()");
    assert.deepEqual(staff.requests, ["/api/permissions/me", "/api/analytics/inventory"]);
    assert.match(staff.find(".analytics-cards").innerHTML, /75/);
    assert.equal(staff.find(".chart-box").hidden, true);
});

test("reports distinguish unknown data from zero and never export a failed source", async () => {
    const p = page("reports.html", {
        "/api/products": new Error("unavailable"),
        "/api/orders": [],
        "/api/analytics": new Error("unavailable")
    });
    await p.run("loadReports()");
    assert.equal(p.find("inventoryValue").textContent, "—");
    assert.match(p.find("salesValue").textContent, /0/);
    assert.equal(p.find("revenueValue").textContent, "—");
    p.run("downloadInventoryReport(); downloadRevenueReport();");
    assert.equal(p.downloads.length, 0);
    p.run("downloadSalesReport()");
    assert.equal(p.downloads.length, 1);
});

test("report category names cannot collide with prototype fields; CSV neutralizes formula strings", async () => {
    const p = page("reports.html", {
        "/api/products": [
            { name: "=1+1", sku: "+2", category: "__proto__", stock_quantity: 2, price: 5 },
            { name: "normal", sku: "\t@SUM(1)", category: "constructor", stock_quantity: 3, price: 8 },
            { name: "another", sku: "plain", category: "toString", stock_quantity: 4, price: 10 }
        ],
        "/api/orders": [],
        "/api/analytics": { totalSales: 0 }
    });
    await p.run("loadReports()");
    for (const category of ["__proto__", "constructor", "toString"]) assert.match(p.find("categoryTable").innerHTML, new RegExp(category));
    assert.equal(p.run("Object.prototype.count"), undefined);
    p.run("downloadInventoryReport()");
    const csv = await p.downloads[0].text();
    assert.ok(csv.includes("\"'=1+1\""));
    assert.ok(csv.includes("\"'+2\""));
    assert.ok(csv.includes("\"'\t@SUM(1)\""));
    assert.ok(csv.includes("\"2\",\"5\""));
});
