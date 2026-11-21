"use strict";

const fs = require("node:fs");
const path = require("node:path");

// Preserve source offsets for include diagnostics.
function stripXmlComments(xml) {
    return xml.replace(/<!--[\s\S]*?-->/g, (match) => match.replace(/[^\n]/g, " "));
}

/** s2r://panorama/scripts/foo/bar.vjs_c  ->  <mod>/panorama/scripts/foo/bar.js */
function resolveScriptSrc(src, root = process.cwd()) {
    const cleaned = String(src).replace(/^s2r:\/\//, "");
    if (!cleaned.startsWith("panorama/scripts/")) return null;
    const asSource = cleaned.replace(/\.vjs(?:_c)?$/, ".js");
    return path.join(root, asSource.split("/").join(path.sep));
}

/**
 * Ordered list of script paths from a layout's <scripts> block.
 * Returns { scripts: [{src, absPath, line, exists}], missing: [...] }.
 *
 * Missing files are reported rather than thrown so the caller decides — a
 * layout referencing a deleted script is a real bug we want surfaced loudly,
 * but the caller may want the rest of the list anyway for diagnostics.
 */
function parseLayoutScriptSource(raw, layoutPath, { root = process.cwd(), existsAt = fs.existsSync, requireScripts = false } = {}) {
    const stripped = stripXmlComments(raw);

    // Narrow to the <scripts> block so a <styles> include can never leak in.
    const blockMatch = /<scripts\b[^>]*>([\s\S]*?)<\/scripts\s*>/i.exec(stripped);
    if (!blockMatch) {
        if (requireScripts) throw new Error(`[layout] no <scripts> block in ${layoutPath}`);
        return { scripts: [], missing: [], layoutPath };
    }
    const blockStart = blockMatch.index + blockMatch[0].indexOf(">") + 1;
    const block = blockMatch[1];

    const scripts = [];
    const missing = [];
    const includeRe = /<include\b[^>]*?\s+src\s*=\s*(["'])([^"']+)\1[^>]*>/gi;
    let m;
    while ((m = includeRe.exec(block)) !== null) {
        const absPath = resolveScriptSrc(m[2], root);
        if (!absPath) continue;
        const line = stripped.slice(0, blockStart + m.index).split("\n").length;
        const exists = existsAt(absPath);
        const entry = { src: m[2], absPath, line, exists };
        scripts.push(entry);
        if (!exists) missing.push(entry);
    }

    return { scripts, missing, layoutPath };
}

module.exports = { stripXmlComments, resolveScriptSrc, parseLayoutScriptSource };
