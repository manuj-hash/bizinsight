"use strict";
const params = new URLSearchParams(location.search);
let token = params.get("type") === "invite" ? params.get("token_hash") : null;
// Remove the one-time secret before the employee interacts with the page.
history.replaceState(null, "", location.pathname);
const form = document.getElementById("activation");
const statusText = document.getElementById("status");
const submit = document.getElementById("submit");
if (token && /^[a-zA-Z0-9_-]{32,256}$/.test(token)) {
    document.getElementById("intro").textContent = "Choose a password of at least 12 characters to activate your employee account.";
    form.hidden = false;
}
form.addEventListener("submit", async event => {
    event.preventDefault();
    const password = document.getElementById("password").value;
    if (password !== document.getElementById("confirm").value) {
        statusText.textContent = "Passwords do not match.";
        return;
    }
    if (new TextEncoder().encode(password).length > 72) {
        statusText.textContent = "Password must be at most 72 bytes.";
        return;
    }
    submit.disabled = true;
    statusText.textContent = "Activating your account…";
    try {
        const response = await fetch("/api/auth/accept-invitation", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token_hash: token, password }), cache: "no-store"
        });
        const result = await response.json();
        statusText.textContent = result.message || "Activation could not be completed.";
        if (response.ok || response.status === 403) {
            token = null;
            form.reset();
            form.hidden = true;
            if (response.ok) document.getElementById("heading").textContent = "Account activated";
        }
    } catch {
        statusText.textContent = "Connection interrupted. Try signing in or contact your administrator.";
    } finally { submit.disabled = false; }
});
