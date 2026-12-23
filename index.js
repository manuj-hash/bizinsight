"use strict";

// Vercel's Express builder requires a direct Express import in the entrypoint.
// The root dependency is installed for framework detection; the existing
// backend application continues to load its own backend dependencies.
const express = require("express");
const app = require("./backend/server");

if (typeof express !== "function") {
    throw new TypeError("Express dependency is unavailable");
}
if (typeof app !== "function" || typeof app.listen !== "function") {
    throw new TypeError("BizInsight server did not export an Express application");
}

module.exports = app;
