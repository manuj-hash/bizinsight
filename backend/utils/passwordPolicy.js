"use strict";
function validNewPassword(password) {
    return typeof password === "string" && password.length >= 12 && Buffer.byteLength(password, "utf8") <= 72;
}
module.exports = { validNewPassword };
