"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
// Stub the Supabase boundary only; exercise the actual controller.
process.env.SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_PUBLISHABLE_KEY = "local-test-key";
const config = require("../config/supabase");
let existing, calls;
config.getAdminClient = () => ({
    from(table) {
        calls.push(["from",table]);
        const q = {
            select() { return q; },
            eq(column,value) { calls.push(["eq",column,value]); return q; },
            is(column,value) { calls.push(["is",column,value]); return q; },
            maybeSingle() {
                if (table === "profiles") return Promise.resolve({data:{role:"manager",manager_scope:"department",department_id:"dept"}});
                if (table === "permission_catalog") return Promise.resolve({data:{code:"orders.view"}});
                return Promise.resolve({data:existing});
            },
            insert() { throw new Error("Unexpected write"); },
            update() { throw new Error("Unexpected write"); }
        };
        return q;
    }
});
const {setDelegation,changeStaffPermission} = require("../controllers/permissionController");
function response() {
    return {statusCode:200,status(n){this.statusCode=n;return this;},json(data){this.body=data;return this;}};
}
test("repeated department delegation uses UUID equality and performs no writes",async()=>{
    calls=[];existing={id:"existing",can_grant:true,can_revoke:false};
    const res=response();
    await setDelegation({profile:{role:"admin"},user:{id:"admin"},body:{manager_id:"manager",permission_code:"orders.view",department_id:"dept",can_grant:true}},res);
    assert.equal(res.statusCode,200);
    assert.match(res.body.message,/already active/);
    assert.ok(calls.some(c=>c[0]==="eq"&&c[1]==="department_id"&&c[2]==="dept"));
    assert.ok(!calls.some(c=>c[0]==="is"&&c[1]==="department_id"));
});
test("repeated revocation without active delegation does not insert a record",async()=>{
    calls=[];existing=null;
    const res=response();
    await setDelegation({profile:{role:"admin"},user:{id:"admin"},body:{manager_id:"manager",permission_code:"orders.view",department_id:"dept",is_active:false}},res);
    assert.equal(res.statusCode,200);
    assert.match(res.body.message,/already inactive/);
});
test("invalid permission action cannot accidentally grant access",async()=>{
    const res=response();
    await changeStaffPermission({params:{id:"staff"},method:"POST",body:{permission_code:"orders.view",action:"typo"}},res);
    assert.equal(res.statusCode,400);
});
