"use strict";
const { validNewPassword } = require("./passwordPolicy");

function invitationRedirect() {
    const url = new URL(process.env.BIZINSIGHT_PUBLIC_URL || "");
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
        url.username || url.password || url.search || url.hash || url.pathname !== "/") {
        throw new Error("BIZINSIGHT_PUBLIC_URL must be the trusted application origin");
    }
    return new URL("/signup.html", url).href;
}

// An invitation OTP is verified by Supabase, not by trusting a browser-provided
// session or a user metadata flag. No tokens are returned to the browser.
function createInvitationHandler({ createAnonClient, createUserClient, recordActivation }) {
    return async (req, res) => {
        res.set("Cache-Control", "no-store");
        const { token_hash, password } = req.body || {};
        if (typeof token_hash !== "string" || !/^[a-zA-Z0-9_-]{32,256}$/.test(token_hash) ||
            !validNewPassword(password)) {
            return res.status(400).json({ message: "A valid invitation and a password of at least 12 characters and no more than 72 UTF-8 bytes are required." });
        }
        let client;
        let verified = false;
        try {
            client = createAnonClient();
            const { data, error } = await client.auth.verifyOtp({ token_hash, type: "invite" });
            if (error || !data?.session || !data?.user) {
                return res.status(400).json({ message: "This invitation is invalid or expired. Contact your administrator." });
            }
            verified = true;
            const { data: profile, error: profileError } = await createUserClient(data.session.access_token)
                .from("profiles").select("id,role,department_id,manager_scope")
                .eq("id", data.user.id).maybeSingle();
            if (profileError || !profile ||
                !(profile.role === "staff" && profile.department_id ||
                  profile.role === "manager" && (profile.manager_scope === "company" ||
                    profile.manager_scope === "department" && profile.department_id))) {
                return res.status(403).json({ message: "Your employee access is not configured. Contact your administrator." });
            }
            const { error: updateError } = await client.auth.updateUser({ password });
            if (updateError) {
                return res.status(400).json({ message: "Password setup failed. Contact your administrator for account recovery." });
            }
            const recorded = recordActivation ? await recordActivation(data.user.id) : false;
            return res.json({ message: recorded ? "Account activated. Sign in with your new password." : "Account activated, but the access alert could not be recorded. Contact your administrator.", access_alert_recorded: recorded });
        } catch {
            return res.status(503).json({ message: "Activation could not be completed. Contact your administrator if the link was consumed." });
        } finally {
            if (verified) {
                try { await client.auth.signOut({ scope: "local" }); } catch { /* No session is exposed. */ }
            }
        }
    };
}
module.exports = { invitationRedirect, createInvitationHandler };
