"use strict";

const fs = require("node:fs");
const path = require("node:path");

const repositoryRoot = path.resolve(__dirname, "..");
const sourceDirectory = path.join(repositoryRoot, "front-end");
const outputDirectory = path.join(repositoryRoot, "public");

if (!fs.existsSync(sourceDirectory) || !fs.statSync(sourceDirectory).isDirectory()) {
    throw new Error("BizInsight frontend source directory is missing");
}

// Vercel serves files in /public through its static CDN. Express static
// middleware alone is not a reliable way to publish these files on Vercel.
// Keep the source of truth in /front-end and generate /public during builds.
fs.rmSync(outputDirectory, { recursive: true, force: true });
fs.cpSync(sourceDirectory, outputDirectory, {
    recursive: true,
    errorOnExist: true,
    force: false
});

const sourceFiles = [];
function collectFiles(directory, prefix = "") {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const relative = path.posix.join(prefix, entry.name);
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) collectFiles(absolute, relative);
        else if (entry.isFile()) sourceFiles.push(relative);
        else throw new Error("Unsupported frontend asset type: " + relative);
    }
}
collectFiles(sourceDirectory);
for (const relative of sourceFiles) {
    const target = path.join(outputDirectory, relative);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        throw new Error("Vercel frontend asset was not copied: " + relative);
    }
}

process.stdout.write("Prepared " + sourceFiles.length + " BizInsight frontend assets for Vercel.\n");
