"use strict";

// Vercel detects this root Express entrypoint and runs the existing
// application as one Node.js function. Express is loaded by backend/server.js
// from backend/node_modules, where the backend dependencies are installed.
// Local development continues to use backend/server.js directly.
const app = require("./backend/server");

if (typeof app !== "function" || typeof app.listen !== "function") {
    throw new TypeError("BizInsight server did not export an Express application");
}

module.exports = app;
