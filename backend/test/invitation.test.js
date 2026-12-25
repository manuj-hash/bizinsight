"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createInvitationHandler, invitationRedirect } = require("../utils/invitation");

const token = "a".repeat(64);
const password = "a strong password 123";
async function activate({ body = { token_hash: token, password }, invalid = false, profile = { role: "staff", department_id: "department" }, updateFails = false, auditFails = false } = {}) {
    const actions = [];
    const client = { auth: {
        verifyOtp: async args => {
            actions.push(["verify", args]);
            return invalid ? { error: { message: "secret" } } : { data: { user: { id: "employee" }, session: { access_token: "private-session" } } };
        },
        updateUser: async args => { actions.push(["update", args]); return { error: updateFails ? new Error("private error") : null }; },
        signOut: async args => { actions.push(["logout", args]); }
    }};
    const handler = createInvitationHandler({
        createAnonClient: () => client,
        recordActivation: async id => { actions.push(["activation",id]);return !auditFails; },
        createUserClient: jwt => {
            assert.equal(jwt, "private-session");
            return { from: () => ({ select: () => ({ eq: (field, id) => {
                assert.equal(field, "id"); assert.equal(id, "employee");
                return { maybeSingle: async () => ({ data: profile }) };
            } }) }) };
        }
    });
    const result = { status: 200 };
    const res = { set: (key, value) => { result[key] = value; }, status: code => { result.status = code; return res; }, json: data => { result.body = data; } };
    await handler({ body }, res);
    return { result, actions };
}
test("invitation activates only the verified employee; no session is exposed", async () => {
    const { result, actions } = await activate();
    assert.equal(result.status, 200);
    assert.equal(result.body.access_alert_recorded,true);
    assert.equal(result["Cache-Control"], "no-store");
    assert.deepEqual(actions, [["verify", { token_hash: token, type: "invite" }], ["update", { password }], ["activation","employee"], ["logout", { scope: "local" }]]);
    assert.equal(JSON.stringify(result).includes("private-session"), false);
});
test("invalid input never consumes invitation", async () => {
    for (const body of [{ token_hash: token, password: "short" }, { token_hash: "bogus", password }, { token_hash: token, password: "é".repeat(37) }]) {
        const { result, actions } = await activate({ body });
        assert.equal(result.status, 400); assert.deepEqual(actions, []);
    }
});
test("invalid invitation, unassigned employees and admin profiles cannot update passwords", async () => {
    for (const options of [{ invalid: true }, { profile: null }, { profile: { role: "staff" } }, { profile: { role: "admin" } }]) {
        const { result, actions } = await activate(options);
        assert.ok([400,403].includes(result.status));
        assert.equal(actions.some(a => a[0] === "update"), false);
    }
});
test("password policy failure does not leak provider details", async () => {
    const { result, actions } = await activate({ updateFails: true });
    assert.equal(result.status, 400);
    assert.equal(JSON.stringify(result).includes("private error"), false);
    assert.equal(actions.at(-1)[0], "logout");
});
test("trusted application origin is required for invitation redirects", () => {
    const old = process.env.BIZINSIGHT_PUBLIC_URL;
    try {
        for (const invalid of ["https://example.com/path", "http://example.com", "https://user:pass@example.com", "https://example.com?x=1"]) {
            process.env.BIZINSIGHT_PUBLIC_URL = invalid;
            assert.throws(invitationRedirect);
        }
        process.env.BIZINSIGHT_PUBLIC_URL = "https://example.com";
        assert.equal(invitationRedirect(), "https://example.com/signup.html");
    } finally {
        if (old === undefined) delete process.env.BIZINSIGHT_PUBLIC_URL; else process.env.BIZINSIGHT_PUBLIC_URL = old;
    }
});

test("activation reports an audit outage without falsely claiming alert delivery",async()=>{const {result}=await activate({auditFails:true});assert.equal(result.status,200);assert.equal(result.body.access_alert_recorded,false);assert.match(result.body.message,/could not be recorded/);});
