"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { parseLayoutScriptSource } = require("../../tools/panorama/layout_scripts.cjs");

test("a layout uses its own ordered includes and reports missing sources", () => {
    const xml = '<root>\n<styles><include src="s2r://panorama/scripts/style.vjs_c"/></styles>\n<scripts>\n<!-- <include src="s2r://panorama/scripts/retired.vjs_c"/> -->\n<include src="s2r://panorama/scripts/old.vjs_c"/>\n<include src="s2r://panorama/scripts/new.vjs_c"/>\n</scripts></root>';
    const result = parseLayoutScriptSource(xml, "historical.xml", { existsAt: file => path.basename(file) === "old.js" });
    assert.deepEqual(result.scripts.map(s => [path.basename(s.absPath), s.line]), [["old.js", 5], ["new.js", 6]]);
    assert.equal(result.missing[0].absPath, result.scripts[1].absPath);
});

test("the script include reader accepts source and compiled resource notation", () => {
    const xml = `<root><scripts>
    <include src='s2r://panorama/scripts/core/start.vjs' />
    <include src="s2r://panorama/scripts/initialize.vjs_c" />
    </scripts></root>`;
    const root = path.resolve("isolated-mod");
    const result = parseLayoutScriptSource(xml, "widget.xml", { root, existsAt: () => true });
    assert.deepEqual(result.scripts.map(script => script.absPath), [
        path.join(root, "panorama", "scripts", "core", "start.js"),
        path.join(root, "panorama", "scripts", "initialize.js")
    ]);
    assert.deepEqual(result.missing, []);
});

test("layouts without script includes can be read when scripts are optional", () => {
    assert.deepEqual(parseLayoutScriptSource("<root/>", "style-only.xml").scripts, []);
    assert.throws(() => parseLayoutScriptSource("<root/>", "required.xml", { requireScripts: true }),
        /no <scripts> block in required\.xml/);
});
