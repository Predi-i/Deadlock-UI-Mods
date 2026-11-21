"use strict";

const path = require("node:path");
const manifest = require("./upstream.json");
const { runCli } = require("./panorama/validate_styles.cjs");
const { checkStyleWrappers } = require("./panorama/style_wrappers.cjs");

const files = process.argv.slice(2);
runCli(files);
if (process.exitCode) return;

const byDirectory = new Map();
const styleDirectory = file => file.split("/").slice(0, 3).join("/");
for (const file of files) {
    const directory = styleDirectory(file);
    if (!byDirectory.has(directory)) byDirectory.set(directory, []);
    byDirectory.get(directory).push(file);
}
const extensions = manifest.files.filter(entry => entry.mode === "extension");
for (const { path: file } of extensions) {
    const directory = styleDirectory(file);
    if (!byDirectory.has(directory)) byDirectory.set(directory, []);
}

let issueCount = 0;
for (const [directory, styles] of byDirectory) {
    const entries = manifest.files.filter(entry => entry.path.startsWith(directory + "/"));
    const relative = entry => path.posix.relative(directory, entry.path);
    const fullReplacements = entries.filter(entry => ["owned", "merge"].includes(entry.mode)).map(relative);
    const expectedWrappers = entries.filter(entry => entry.mode === "extension").map(relative);
    const issues = checkStyleWrappers(directory, styles, { fullReplacements, expectedWrappers });
    for (const { file, message } of issues) console.error(directory + "/" + file + ": " + message);
    issueCount += issues.length;
}
console.log(`[StyleWrappers] ${byDirectory.size} mod style roots; ${issueCount} wrapper errors.`);
if (issueCount) process.exitCode = 1;
