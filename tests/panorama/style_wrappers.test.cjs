"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { checkStyleWrappers } = require("../../tools/panorama/style_wrappers.cjs");

const wrapper = "widget/card.css";
const baseline = "base/widget/card.css";
const feature = "features/card.css";
const imported = name => `@import url("s2r://panorama/styles/${name.replace(/\.css$/, "")}.vcss_c");`;

function check(t, source, options, overrides = {}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "panorama-style-wrappers-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const files = Object.entries({
        [wrapper]: source,
        [baseline]: "Panel {}",
        [feature]: ".Custom { opacity: 1; }",
        "defines.css": "@define textColor: white;",
        ...overrides
    }).filter(([, contents]) => contents !== null).map(([relative, contents]) => {
        const file = path.join(directory, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, contents);
        return file;
    });
    return checkStyleWrappers(directory, files, options);
}

test("native wrappers import their baseline before feature rules and may import tokens first", t => {
    const source = ["/* keep the baseline local */", imported("defines.css"), imported(baseline), imported(feature)].join("\n");
    assert.deepEqual(check(t, source), []);
    assert.deepEqual(check(t, imported(baseline)), []);
});

test("native wrappers reject inline rules, commented-out imports and duplicate baselines", t => {
    const source = "/* " + imported(baseline) + " */\nPanel {}\n" + imported(feature);
    const issues = check(t, source);
    assert.equal(issues.length, 2);
    assert.ok(issues.every(issue => issue.file === wrapper));
    assert.match(issues[0].message, /only Panorama stylesheet @imports/);
    assert.match(issues[1].message, /matching native baseline exactly once/);
    assert.match(check(t, imported(baseline).repeat(2))[0].message, /exactly once/);
});

test("native wrappers catch missing sources, reordered feature imports and a reloaded baseline", t => {
    assert.match(check(t, imported(baseline) + imported(feature), {}, { [feature]: null })[0].message, /source is missing/);
    assert.match(check(t, imported(feature) + imported(baseline))[0].message, /precede feature/);
    assert.match(check(t, imported(baseline) + imported(feature), {}, { [feature]: imported(baseline) })[0].message, /must not reload/);
});

test("standalone styles and explicit full native replacements can own their own rules", t => {
    assert.deepEqual(check(t, "Panel {}", { fullReplacements: [wrapper] }), []);
    assert.deepEqual(check(t, "Panel {}", {}, { [baseline]: null }), []);
    assert.deepEqual(check(t, imported(baseline), {}, { [wrapper]: null }), []);
    const options = { expectedWrappers: [wrapper] };
    assert.match(check(t, "Panel {}", options, { [baseline]: null })[1].message, /matching native baseline/);
    assert.match(check(t, "", options, { [wrapper]: null })[0].message, /wrapper is missing/);
});
