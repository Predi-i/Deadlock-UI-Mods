"use strict";

const { stripXmlComments } = require("./layout_scripts.cjs");

function canonicalStyleResource(resource) {
    const match = /^s2r:\/\/panorama\/styles\/(.+)\.vcss(?:_c)?$/.exec(resource || "");
    return match ? match[1].replace(/\\/g, "/") : null;
}

function parseCssImports(source) {
    const uncommented = String(source || "").replace(/\/\*[\s\S]*?\*\//g, "");
    const imports = [];
    const pattern = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s;)]+))\s*\)?\s*;?/g;
    let match;
    while ((match = pattern.exec(uncommented))) {
        imports.push(match[1] || match[2] || match[3]);
    }
    return imports;
}

function parseHudStyleIncludes(xml) {
    const uncommented = stripXmlComments(String(xml || ""));
    const stylesBlock = /<styles\b[^>]*>([\s\S]*?)<\/styles\s*>/i.exec(uncommented);
    if (!stylesBlock) return [];
    const includes = [];
    const pattern = /<include\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
    let match;
    while ((match = pattern.exec(stylesBlock[1]))) includes.push(match[1]);
    return includes;
}

function findDuplicateImports(nativeResources, localImports) {
    const native = new Set(nativeResources.map(canonicalStyleResource).filter(Boolean));
    return localImports.filter(item => {
        const canonical = canonicalStyleResource(item.resource);
        return canonical !== null && native.has(canonical);
    });
}

// Keep offsets intact, including comments that resemble imports or selectors.
function withoutComments(source) {
    return source.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//g,
        token => token.startsWith("/*") ? token.replace(/[^\n]/g, " ") : token);
}

// Split only at the outer level. Quoted resources/functions may contain ; or {}.
function sections(source) {
    const result = [];
    let start = 0, opening = -1, depth = 0, parentheses = 0, brackets = 0, quote = null;
    for (let index = 0; index < source.length; index++) {
        const token = source[index];
        if (token === "\\") { index++; continue; }
        if (quote) { if (token === quote) quote = null; continue; }
        if (token === "\"" || token === "'") { quote = token; continue; }
        if (token === "(") parentheses++;
        if (token === ")") parentheses--;
        if (token === "[") brackets++;
        if (token === "]") brackets--;
        if (parentheses || brackets) continue;
        if (token === "{") { if (!depth++) opening = index; }
        else if (token === "}") {
            if (!--depth) {
                result.push({ start, header: source.slice(start, opening), body: source.slice(opening + 1, index), bodyStart: opening + 1 });
                start = index + 1;
            }
        } else if (token === ";" && !depth) {
            result.push({ start, header: source.slice(start, index + 1), body: null });
            start = index + 1;
        }
    }
    if (source.slice(start).trim()) result.push({ start, header: source.slice(start), body: null });
    return result;
}

module.exports = { stripXmlComments, canonicalStyleResource, parseCssImports, parseHudStyleIncludes, findDuplicateImports, withoutComments, sections };
