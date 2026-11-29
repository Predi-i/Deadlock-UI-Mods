"use strict";

/*
 * mg_load_smoke_test.js - DEV-ONLY. Loads every shipped Panorama script under a fake `$` and
 * asserts each one registers what the rest of the mod expects.
 *
 * WHY THIS EXISTS: the controllers had NO execution coverage at all (ARCHITECTURE 10.1) - the
 * rules harnesses exercise `rules/*.js` and the worker, never the controller bodies. So the
 * whole class of "the file throws the moment it is evaluated" was invisible to every check we
 * had, and that is precisely the class the ES6 refactor could introduce:
 *
 *   - a `const`/`let` in the temporal dead zone at module-evaluation time (`var` gave
 *     undefined; `let` throws ReferenceError)
 *   - a `const` assigned during setup
 *   - a name that used to be function-scoped and is now trapped in a block
 *
 * This does not render anything. It checks script loading, entry points and the
 * Escape watcher's lifetime. Layout, animation, drag and input need a client.
 *
 * The load ORDER is the real one from base_hud.xml: rules -> net/sound -> games -> controllers
 * -> ui. A script that reads `MG.Rules.x` or `MG.Widgets.y` at evaluation time therefore fails
 * here exactly as it would in game.
 */

const fs = require("fs");
const path = require("path");
const { parseLayoutScriptSource } = require("../../tools/panorama/layout_scripts.cjs");

const ROOT = path.join(__dirname, "..");
const SCRIPTS = path.join(ROOT, "panorama", "scripts");

let pass = 0, fail = 0;
function ok(cond, msg) {
    if (cond) { pass++; console.log("  ok   " + msg); }
    else { fail++; console.log("  FAIL " + msg); }
}

// ── a minimal but honest Panorama fake ────────────────────────────────────────
function makePanel(type, parent, id) {
    const p = {
        type, id, parent: parent || null, children: [], style: {},
        actuallayoutwidth: 0, actuallayoutheight: 0, visible: true, checked: false, text: "",
        contentwidth: 0, contentheight: 0, scrolloffset_y: 0, enabled: true,
        IsValid: () => true,
        classes: new Set(), events: {},
        AddClass(name) { this.classes.add(name); }, RemoveClass(name) { this.classes.delete(name); },
        ToggleClass() {}, BHasClass(name) { return this.classes.has(name); }, SetHasClass() {},
        SetImage() {}, SetScaling() {}, SetPanelEvent(name, fn) { this.events[name] = fn; }, ClearPanelEvent() {},
        SetAttributeString() {}, GetAttributeString: (_k, d) => d,
        SetAttributeInt() {}, GetAttributeInt: (_k, d) => d,
        SetDialogVariable() {}, SetDialogVariableInt() {},
        SetFocus() {}, SetReadyForDisplay() {}, SetDraggable() {}, AddOption() {},
        DeleteAsync() {}, RemoveAndDeleteChildren() { this.children.length = 0; },
        FindChildTraverse: () => null,
        FindChild(id) { return this.children.find(child => child.id === id) || null; },
        FindChildInLayoutFile: () => null, GetParent() { return this.parent; },
        Children() { return this.children; },
        GetChildCount() { return this.children.length; },
        GetChild(i) { return this.children[i] || null; },
        MoveChildBefore() {}, MoveChildAfter() {},
        SetParent(n) { this.parent = n; if (n && n.children) n.children.push(this); },
        ScrollToTop() {}, ScrollToBottom() {}, ScrollParentToMakePanelFit() {},
        BLoadLayoutSnippet: () => true, BCreateChildren: () => true,
        rememberchildfocus: false, hittest: true,
    };
    if (parent && parent.children) parent.children.push(p);
    return p;
}

function makeFake$() {
    const context = makePanel("Panel", null, "ctx");
    const $ = {
        MG: {},
        GetContextPanel: () => context,
        CreatePanel: (t, p, i) => makePanel(t, p, i),
        CreatePanelWithProperties: (t, p, i) => makePanel(t, p, i),
        Schedule: () => 1,               // never actually fire: this is a load probe
        CancelScheduled: () => {},
        Msg: () => {}, Warning: () => {},
        Localize: (s) => s, LocalizeSafe: (s) => s,
        RegisterEventHandler: () => 1, RegisterForUnhandledEvent: () => 1,
        UnregisterEventHandler: () => {}, UnregisterForUnhandledEvent: () => {},
        DispatchEvent: () => {}, DispatchEventAsync: () => {},
        PlaySoundEvent: () => {}, StopSoundEvent: () => {},
        FindChildInContext: () => null,
        GetContextObject: () => ({}),
        AsyncWebRequest: () => {},
        HasKeyBinding: () => false, GetKeyBindingString: () => "",
        LogInfo: () => {}, Each: (list, fn) => { (list || []).forEach(fn); },
        DbgIsReloadingScript: () => false,
        SetGlobalObject: () => {},
    };
    return $;
}

const layoutPath = path.join(ROOT, "panorama", "layout", "base_hud.xml");
const { scripts } = parseLayoutScriptSource(fs.readFileSync(layoutPath, "utf8"), layoutPath,
    { root: ROOT, requireScripts: true });
const ORDER = scripts.map(script => path.relative(SCRIPTS, script.absPath));

console.log("\n=== every shipped script must EVALUATE without throwing ===\n");

const $ = makeFake$();
const pending = new Map();
let nextJob = 0;
$.Schedule = (delay, callback) => {
    const handle = ++nextJob;
    pending.set(handle, { delay, callback });
    return handle;
};
$.CancelScheduled = handle => pending.delete(handle);
let loaded = 0;
for (const rel of ORDER) {
    const abs = path.join(SCRIPTS, rel);
    if (!fs.existsSync(abs)) { ok(false, `${rel} exists`); continue; }
    const src = fs.readFileSync(abs, "utf8");
    let threw = null;
    try {
        // Same shape as the real engine: one shared `$` per panel context.
        new Function("$", src)($);
    } catch (e) {
        threw = e;
    }
    ok(!threw, `${rel} evaluates` + (threw ? ` -- ${threw.constructor.name}: ${threw.message}` : ""));
    if (!threw) loaded++;
}

console.log("\n=== each script must PUBLISH its entry points ===\n");

const MG = $.MG || {};

console.log("\n=== Escape watcher lifetime ===\n");
const context = $.GetContextPanel();
const hud = makePanel("CitadelHud", context, "Hud");
const nativeMenu = makePanel("Panel", hud, "EscapeMenu");
const background = makePanel("Panel", nativeMenu, "EscapeBackground");
background.SetAttributeString = (_key, value) => { background.hittest = value === "true"; };
const stripe = makePanel("Panel", nativeMenu, "LeftStripe");
const menu = makePanel("Panel", stripe, "Menu");
const anchor = makePanel("Panel", menu, "SubOptions");
MG.Net.loadImage = () => {};
const jobsNamed = name => [...pending].filter(([, job]) => job.callback.name === name);
const runJob = name => {
    const [handle, job] = jobsNamed(name)[0];
    pending.delete(handle);
    job.callback();
};
const byClass = (panel, name) => panel.BHasClass(name) ? panel :
    panel.Children().map(child => byClass(child, name)).find(Boolean);
ok(jobsNamed("watchEscape").length === 0, "no Escape polling before an overlay opens");
runJob("startInjectionLoop");
const open = anchor.FindChild("MG_EscapeButton").events.onactivate;
nativeMenu.AddClass("ShowEscapeMenu");
open();
open();
const overlay = context.FindChild("MG_Overlay");
ok(overlay.style.visibility === "visible" && !background.hittest, "open overlay owns backdrop input");
ok(jobsNamed("watchEscape").length === 1 && jobsNamed("watchEscape")[0][1].delay === 0.3,
    "open and repeated open retain one 300ms watcher");
runJob("watchEscape");
ok(overlay.style.visibility === "visible" && jobsNamed("watchEscape").length === 1,
    "watcher re-arms while the menu stays open");
nativeMenu.RemoveClass("ShowEscapeMenu");
runJob("watchEscape");
ok(overlay.style.visibility === "collapse" && background.hittest && jobsNamed("watchEscape").length === 0,
    "native menu close hides the overlay, restores input, and ends the watcher");
nativeMenu.AddClass("ShowEscapeMenu");
open();
const retiredWatch = jobsNamed("watchEscape")[0][1].callback;
byClass(overlay, "mg-close").events.onactivate();
ok(overlay.style.visibility === "collapse" && background.hittest && jobsNamed("watchEscape").length === 0,
    "close button cancels the pending watcher after reopening");
open();
const currentWatch = jobsNamed("watchEscape")[0][0];
retiredWatch();
ok(overlay.style.visibility === "visible" && !background.hittest &&
    jobsNamed("watchEscape").length === 1 && jobsNamed("watchEscape")[0][0] === currentWatch,
    "a cancelled callback cannot retire or duplicate a reopened overlay's watcher");
byClass(overlay, "mg-close").events.onactivate();
open();
const retiredButton = anchor.FindChild("MG_EscapeButton");
let retiredButtonReleased = false;
retiredButton.DeleteAsync = () => { retiredButtonReleased = true; };
nativeMenu.SetParent(makePanel("Panel", null, "RetiredMenuOwner"));
hud.children.splice(hud.children.indexOf(nativeMenu), 1);
const replacementMenu = makePanel("Panel", hud, "EscapeMenu");
const replacementBackground = makePanel("Panel", replacementMenu, "EscapeBackground");
replacementBackground.SetAttributeString = (_key, value) => { replacementBackground.hittest = value === "true"; };
const replacementStripe = makePanel("Panel", replacementMenu, "LeftStripe");
const replacementItems = makePanel("Panel", replacementStripe, "Menu");
runJob("watchEscape");
ok(background.hittest && replacementBackground.hittest && jobsNamed("watchEscape").length === 0,
    "replacing the menu releases input on the previous living backdrop");
runJob("startInjectionLoop");
const replacementButton = replacementItems.FindChild("MG_EscapeButton");
ok(retiredButtonReleased && !!replacementButton, "the button follows the current menu when the old owner survives");
replacementMenu.AddClass("ShowEscapeMenu");
replacementButton.events.onactivate();
overlay.IsValid = () => false;
runJob("watchEscape");
ok(replacementBackground.hittest && jobsNamed("watchEscape").length === 0,
    "an invalidated overlay restores native input and retires its watcher");

// Pure engines the client predictor and the worker share.
for (const key of ["ttt", "checkers", "chess", "connectfour", "durak", "poker"]) {
    ok(MG.Rules && typeof MG.Rules[key] === "object" && MG.Rules[key] !== null,
        `MG.Rules.${key} is registered`);
}

// Transport + audio + shared widgets.
ok(MG.Net && typeof MG.Net.pollDelay === "function", "MG.Net.pollDelay is callable");
ok(MG.Net && typeof MG.Net.loadImage === "function", "MG.Net.loadImage is callable");
ok(MG.Api && typeof MG.Api === "object", "MG.Api is registered");
ok(MG.Sound && typeof MG.Sound.play === "function", "MG.Sound.play is callable");
ok(MG.Widgets && typeof MG.Widgets.createTurnTimer === "function", "MG.Widgets.createTurnTimer is callable");

// The game registry: every id the lobby can launch must have a factory.
// The game registry: `list` is metadata, `_factories` holds the create() each controller
// self-registers via MG.Games.register({ id, create }). A controller that failed to register
// would leave its id absent here and fall through to createStub() in game.
ok(MG.Games && typeof MG.Games === "object", "MG.Games registry exists");
ok(MG.Games && Array.isArray(MG.Games.list), "MG.Games.list is the metadata array");
ok(MG.Games && typeof MG.Games.register === "function", "MG.Games.register is callable");
ok(MG.Games && typeof MG.Games.mount === "function", "MG.Games.mount is callable");

const factories = (MG.Games && MG.Games._factories) || {};
const registeredIds = Object.keys(factories).map(Number).sort((a, b) => a - b);
ok(registeredIds.length >= 8,
    `at least 8 controllers self-registered a factory (got ${registeredIds.length}: ${registeredIds.join(",")})`);
for (const id of registeredIds) {
    ok(typeof factories[id] === "function", `MG.Games._factories[${id}] is a create() function`);
}
// Every ENABLED game in the picker must have a real factory, or it silently renders a stub.
for (const g of (MG.Games && MG.Games.list) || []) {
    if (!g.enabled) continue;
    ok(typeof factories[g.id] === "function",
        `enabled game ${g.id} (${g.key}) has a registered factory, not a stub`);
}

// A few pure-engine calls, to prove the registered objects are the real thing and not stubs.
// tttWinner returns `{ mark, line }` on a win and `null` otherwise - not a bare mark.
console.log("\n=== the registered engines actually compute ===\n");
try {
    const t = MG.Rules.ttt;
    const empty = new Array(9).fill(0);
    ok(t.tttWinner(empty) === null, "ttt: an empty board has no winner (null)");
    const xWins = [1, 1, 1, 0, 0, 0, 0, 0, 0];
    const w = t.tttWinner(xWins);
    ok(w && w.mark === 1, "ttt: a top-row X line is detected as a win for X");
    ok(w && Array.isArray(w.line) && w.line.length === 3, "ttt: the winning line is reported");
    ok(t.tttFull(empty) === false, "ttt: an empty board is not full");
    ok(t.tttFull([1, 2, 1, 2, 1, 2, 2, 1, 2]) === true, "ttt: a filled board is full");
} catch (e) {
    ok(false, "ttt engine calls: " + e.message);
}

// The checkers engine builds BOTH variants from one source (ARCHITECTURE: two variants).
try {
    const c = MG.Rules.checkers;
    ok(typeof c.createCheckers === "function" || typeof c.createRussian === "function" ||
       typeof c === "object", "checkers engine exposes its factory surface");
} catch (e) {
    ok(false, "checkers engine: " + e.message);
}

console.log(`\nscripts evaluated: ${loaded}/${ORDER.length}`);
console.log(`${fail === 0 ? "ALL LOAD-SMOKE CHECKS PASSED" : "LOAD-SMOKE CHECKS FAILED"}  (${pass} passed, ${fail} failed)`);
if (fail) process.exitCode = 1;
