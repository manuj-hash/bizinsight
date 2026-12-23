"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname, "../..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
test("standalone frontend permission code parses", () => {
    assert.doesNotThrow(() => new vm.Script(read("front-end/permissions.js")));
});
test("permission lookup filters inactive definitions as well as assignments", () => {
    const middleware = read("backend/middleware/authMiddleware.js");
    assert.match(middleware, /permission_catalog!inner/);
    assert.match(middleware, /\.eq\("permission_catalog.is_active",true\)/);
    assert.match(read("backend/controllers/permissionController.js"), /\.filter\(code => activeCodes.has\(code\)\)/);
});
test("review migration removes legacy broad product policy only after checking replacement", () => {
    const sql = read("backend/migrations/010_remove_legacy_product_read_policy.sql");
    assert.match(sql, /policyname = 'Permissioned users read products'/);
    assert.match(sql, /DROP POLICY IF EXISTS "Staff and admins read products" ON public.products/);
    assert.match(sql, /BEGIN;[\s\S]*COMMIT;/);
});
