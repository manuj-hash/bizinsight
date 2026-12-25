"use strict";

// The service-role client is supplied only after authentication. No raw URLs,
// tokens, email addresses, request bodies or provider errors are stored.
async function recordAccessEvent(db, userId, event, details = {}) {
    try {
        const { error } = await db.rpc("record_bizinsight_access_event", {
            p_user_id: userId, p_actor_id: userId, p_event: event, p_details: details
        });
        if (error) throw error;
        return true;
    } catch {
        console.error("Unable to persist access event:", event);
        return false;
    }
}

function captureDeniedResponses(req, res, db) {
    const original = res.json.bind(res);
    res.json = async function (body) {
        if (res.statusCode !== 403) return original(body);
        const recorded = await recordAccessEvent(db, req.user.id, "permission_denied", {
            method: req.method,
            // Express mount pattern is limited to fixed API module names.
            module: String(req.baseUrl || "").split("/").filter(Boolean).slice(0, 2).join("/")
        });
        return original({ ...body, access_alert_recorded: recorded });
    };
}
module.exports = { recordAccessEvent, captureDeniedResponses };
