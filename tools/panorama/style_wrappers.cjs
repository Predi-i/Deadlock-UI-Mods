"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { canonicalStyleResource, sections, withoutComments } = require("./style_resources.cjs");

function styleImports(source) {
    const directive = /^@import\s+url\(\s*(["'])([^"']+)\1\s*\)\s*;$/;
    return sections(withoutComments(source)).map(part => {
        if (part.body !== null) return null;
        const match = directive.exec(part.header.trim());
        const resource = match && canonicalStyleResource(match[2]);
        return resource && resource + ".css";
    });
}

function checkStyleWrappers(directory, files, { fullReplacements = [], expectedWrappers = [] } = {}) {
    const available = new Set(files.map(file => path.relative(directory, file).split(path.sep).join("/")));
    const replacements = new Set(fullReplacements);
    const readImports = file => styleImports(fs.readFileSync(path.join(directory, file), "utf8"));
    const issues = [];
    for (const file of expectedWrappers) {
        if (!available.has(file)) issues.push({ file, message: "Expected native stylesheet wrapper is missing." });
    }
    for (const file of available) {
        if (file.startsWith("base/") || file.startsWith("features/") || replacements.has(file)) continue;
        const baseline = "base/" + file;
        const imports = readImports(file);
        if (!available.has(baseline) && !expectedWrappers.includes(file)
            && !imports.some(resource => resource?.startsWith("base/"))) continue;

        const issue = message => issues.push({ file, message });
        if (imports.includes(null)) issue("A native stylesheet wrapper may contain only Panorama stylesheet @imports.");
        if (imports.filter(resource => resource === baseline).length !== 1) {
            issue("Import the matching native baseline exactly once: " + baseline);
        }
        const baselineIndex = imports.indexOf(baseline);
        for (const [index, resource] of imports.entries()) {
            if (!resource) continue;
            if (!available.has(resource)) {
                issue("Imported stylesheet source is missing: " + resource);
            } else if (resource.startsWith("features/")) {
                if (index < baselineIndex) issue("Native baseline must precede feature stylesheet: " + resource);
                if (readImports(resource).includes(baseline)) {
                    issue("Feature stylesheet must not reload its native baseline: " + resource);
                }
            }
        }
    }
    return issues;
}

module.exports = { checkStyleWrappers };
