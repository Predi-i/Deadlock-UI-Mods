'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { parseLayoutScriptSource } = require('../panorama/layout_scripts.cjs');
const root = path.resolve(__dirname, '../..');
class Panel {
    constructor(id = '', classes = [], type = 'Panel') {
        this.id = id; this.classes = new Set(classes); this.paneltype = type;
        this.children = []; this.style = {}; this.alive = true; this.enabled = true; this.text = '';
    }
    add(panel) { panel.parent = this; this.children.push(panel); return panel; }
    Children() { return this.children.filter(p => p.alive); }
    GetChildCount() { return this.Children().length; }
    GetChild(index) { return this.Children()[index] || null; }
    GetParent() { return this.parent || null; }
    SetParent(parent) {
        if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
        if (parent) parent.add(this);
        else this.parent = null;
    }
    IsValid() { return this.alive; }
    BHasClass(name) { return this.classes.has(name); }
    AddClass(name) { this.classes.add(name); }
    RemoveClass(name) { this.classes.delete(name); }
    FindChild(id) { return this.children.find(child => child.alive && child.id === id) || null; }
    SetAttributeString() {}
    DeleteAsync() { this.alive = false; }
    FindChildTraverse(id) {
        for (const child of this.Children()) {
            if (child.id === id) return child;
            const found = child.FindChildTraverse(id); if (found) return found;
        }
        return null;
    }
    FindChildrenWithClassTraverse(name) {
        return this.Children().flatMap(child => [ ...(child.BHasClass(name) ? [child] : []), ...child.FindChildrenWithClassTraverse(name)]);
    }
}
function runtime(context, extra = {}) {
    let next = 0;
    const jobs = new Map();
    const events = [];
    const $ = {
        GetContextPanel: () => context,
        Schedule: (delay, fn) => { const id = ++next; jobs.set(id, {delay, fn}); return id; },
        CancelScheduled: id => jobs.delete(id),
        CreatePanel: (type, parent, id) => parent.add(new Panel(id, [], type)),
        DispatchEvent: (...args) => events.push(args), Msg() {}, ...extra
    };
    const sandbox = vm.createContext({$, console});
    const run = file => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox);
    const runLayout = relative => {
        const layout = path.join(root, relative);
        const modRoot = path.join(root, relative.split('/')[0]);
        const includes = parseLayoutScriptSource(fs.readFileSync(layout, 'utf8'), layout,
            { root: modRoot, requireScripts: true });
        assert.deepEqual(includes.missing, []);
        for (const { absPath } of includes.scripts) run(path.relative(root, absPath));
    };
    const advance = () => { const [id, job] = jobs.entries().next().value; jobs.delete(id); job.fn(); return job.delay; };
    return {$, jobs, events, sandbox, run, runLayout, advance};
}
// Parry starts halfway through a native cooldown; it must not invent a new one.
{
    const core = new Panel('', ['HudCore']);
    const gameplay = core.add(new Panel('gameplay_hud')).add(new Panel('gameplay_hud_alive'));
    const context = gameplay.add(new Panel('crosshair')).add(new Panel('element_gun'));
    const gun = context.add(new Panel('gun_data'));
    const holder = gun.add(new Panel('parry_unavailable'));
    const image = holder.add(new Panel('ParryImage'));
    const border = holder.add(new Panel('ParryCooldownBorder'));
    const inventory = core.add(new Panel('StatsAndModsContainer'));
    const buffs = gameplay.add(new Panel('status_bars')).add(new Panel('hud_modifiers')).add(new Panel('BuffModifiers'));
    let inventoryReads = 0;
    const findItems = inventory.FindChildrenWithClassTraverse.bind(inventory);
    inventory.FindChildrenWithClassTraverse = name => { inventoryReads++; return findItems(name); };
    const r = runtime(context);
    let now = 0; r.sandbox.Date = {now: () => now};
    context.AddClass('parry_on_cooldown'); border.style.clip = 'radial(50% 50%, 0deg, -180deg)';
    // Included scripts execute before the layout is ready. Startup must defer
    // the first validity check instead of silently exiting forever.
    context.alive = false;
    r.runLayout('Parry-Cooldown/panorama/layout/ability_hud_elements/element_gun.xml');
    assert.equal(r.jobs.size, 1);
    assert.equal(holder.FindChildTraverse('CustomParryTimerText'), null);
    context.alive = true; r.advance();
    const label = gun.FindChildTraverse('CustomParryTimerText');
    assert.equal(label.parent, gun, 'label must be outside the animated/wash-colored icon container');
    assert.equal(label.style.textAlign, 'center');
    assert.equal(holder.style.height, undefined); assert.equal(holder.style.y, undefined);
    assert.equal(image.style.height, undefined); assert.equal(border.style.height, undefined);
    assert.equal(label.style.color, '#e75b5b', 'preserve the original label color');
    assert.equal(label.style.x, '60%'); assert.equal(label.style.width, '40px');
    assert.equal(-24 / 2 + parseFloat(label.style.y), -40 / 2 + 55 + 40 + 2,
        'label must begin 2px below the native icon');
    assert.equal(label.style.height, '24px');
    assert.equal(label.text, '2.3');
    // Several JS ticks see the same native clip. They must not shorten the
    // measured elapsed time when the next native angle finally arrives.
    now = 900; r.advance(); now = 970; r.advance();
    now = 1000; border.style.clip = '  radial(50% 50%, 0deg, -100deg) '; r.advance();
    assert.equal(label.text, '1.3');
    assert.equal(inventoryReads, 1, 'inventory is read once per cooldown, not per tick');
    border.style.clip = 'radial(50% 50%, 0deg, -359.999deg)'; r.advance();
    assert.equal(label.text, '4.5');
    let visibilityWrites = 0, textWrites = 0;
    let visibility = label.style.visibility, displayed = label.text;
    Object.defineProperty(label.style, 'visibility', {
        get: () => visibility, set: value => { visibility = value; visibilityWrites++; }, configurable: true
    });
    Object.defineProperty(label, 'text', {
        get: () => displayed, set: value => { displayed = value; textWrites++; }, configurable: true
    });
    // Reproduce delayed first clip changes and wall-clock jumps. A tiny
    // movement after a long stall must never generate a huge initial number.
    for (let i = 0; i < 60; i++) {
        now += 10000;
        border.style.clip = `radial(50% 50%, 0deg, -${359.998 - i * 0.001}deg)`;
        r.advance(); assert.ok(Number(label.text) <= 4.5); assert.equal(label.text, '4.5');
    }
    assert.equal(inventoryReads, 2, 'sixty ticks must not rescan inventory');
    assert.equal(visibilityWrites, 0, 'unchanged visibility must not be written every tick');
    assert.equal(textWrites, 0, 'unchanged displayed text must not be written every tick');
    context.RemoveClass('parry_on_cooldown'); r.advance();
    const item = inventory.add(new Panel('item', ['isTier1']));
    item.add(new Panel('rebuttal', ['parryRebuttal']));
    context.AddClass('parry_on_cooldown');
    border.style.clip = 'radial(50% 50%, 0deg, -360deg)'; r.advance();
    assert.equal(label.text, '2.8', 'Rebuttal full ring is 2.75s');
    border.style.clip = 'radial(50% 50%, 0deg, -180deg)'; r.advance();
    assert.equal(label.text, '1.4', 'Rebuttal half ring is half its own duration');
    border.style.clip = 'radial(50% 50%, 0deg, -450deg)'; r.advance();
    assert.ok(Number(label.text) <= 2.8, 'out-of-range native clip is clamped to a full ring');
    context.RemoveClass('parry_on_cooldown'); r.advance();
    item.RemoveClass('isTier1'); item.AddClass('isTier3');
    context.AddClass('parry_on_cooldown');
    border.style.clip = 'radial(50% 50%, 0deg, -360deg)'; r.advance();
    assert.equal(label.text, '4.5', 'Counterspell must not use the Rebuttal reduction');
    border.style.clip = ''; r.advance(); assert.equal(label.style.visibility, 'collapse');
    border.GetAttributeString = () => 'clip: radial(50% 50%, 0deg, -100deg);';
    r.advance(); assert.equal(label.style.visibility, 'visible', 'native style attribute fallback');
    r.run('Parry-Cooldown/panorama/scripts/parry_cooldooown.js'); assert.equal(r.jobs.size, 1);
    const errors = [];
    r.$.Msg = message => errors.push(message);
    Object.defineProperty(border.style, 'clip', {get() { throw new Error('native clip getter failed'); }, configurable: true});
    r.advance(); r.advance();
    const failures = errors.filter(message => message.includes('Runtime failure'));
    assert.equal(failures.length, 1, 'a repeated native exception must report its phase without log spam');
    assert.match(failures[0], /read native cooldown class and radial clip/);
    context.alive = false; r.advance(); assert.equal(r.jobs.size, 0);
}
// The clock value is sampled throughout the match, even when the text is stable.
{
    const context = new Panel('BaseHud');
    const hud = context.add(new Panel('Hud'));
    const core = hud.add(new Panel('', ['HudCore']));
    const bar = core.add(new Panel('TopBar'));
    const group = bar.add(new Panel('', ['GameClock']));
    let clock = group.add(new Panel('GameTime')); clock.text = '4:49';
    const r = runtime(context);
    r.runLayout('Bridge-Buff-Reminder/panorama/layout/base_hud.xml');
    r.advance();
    assert.equal(r.events.length, 0);
    clock.text = '4:50';
    for (let i = 0; i < 10; i++) r.advance();
    assert.deepEqual(r.events, [['PlaySoundEffect', 'BuffReminder.Alarm']]);
    clock.text = '-0:01';
    r.advance();
    bar.SetParent(new Panel('RetiredTopBar'));
    clock.text = '4:50';
    clock = core.add(new Panel('TopBar')).add(new Panel('', ['GameClock'])).add(new Panel('GameTime'));
    r.advance();
    assert.equal(r.events.length, 1, 'a living clock under the previous top bar is ignored');
    clock.text = '1:04:50';
    r.advance();
    assert.equal(r.events.length, 2, 'a replacement clock preserves valid hour-format alerts');
    hud.AddClass('connectedToHideout');
    r.advance();
    hud.RemoveClass('connectedToHideout');
    r.advance();
    assert.equal(r.events.length, 3, 'a mode transition resets the alert latch even with identical clock text');
    context.alive = false;
    r.advance();
    assert.equal(r.jobs.size, 0);
}
// Both chat automations must follow the active controls rather than a living,
// detached set of controls captured on an earlier retry.
for (const [layout, kind, message] of [
    ['Good-Game-After-Death/panorama/layout/hud_modifiers.xml', 'death', 'Good Game!'],
    ['Well-Played-On-Kill/panorama/layout/hud_damage_impact.xml', 'kill', 'Well Played!']
]) {
    const hud = new Panel('Hud'), core = hud.add(new Panel('', ['HudCore']));
    const chat = core.add(new Panel('Chat', ['ChatTarget_GameAll']));
    const addControls = () => {
        const controls = chat.add(new Panel('ChatControls'));
        const input = controls.add(new Panel('ChatInput'));
        controls.add(new Panel('ChatTargetLabel'));
        return { controls, input };
    };
    const previous = addControls();
    const context = core.add(new Panel(kind === 'death' ? 'hud_modifiers' : 'damage_impact'));
    const trigger = kind === 'death'
        ? hud.add(new Panel('gameplay_hud_dead')).add(new Panel('respawn_timer')).add(new Panel('', ['respawn_number']))
        : context.add(new Panel('damageImpactInfo')).add(new Panel('', ['damageImpactInstance']));
    const submissions = [];
    const r = runtime(context, { DispatchEvent: (event, panel) => {
        if (event === 'CitadelChatInputSubmitted') submissions.push([panel, panel.text]);
    } });
    r.runLayout(layout);
    if (kind === 'death') { trigger.text = '12'; trigger.visible = true; }
    else trigger.AddClass('killed');
    r.advance();
    r.advance();
    previous.controls.SetParent(new Panel('RetiredControls'));
    const current = addControls();
    r.advance();
    r.advance();
    assert.deepEqual(submissions, [[current.input, message]], kind + ' must address the current native input');
    assert.equal(previous.input.IsValid(), true);
}
// The MVP include must not start a second poller or reset match completion.
{
    const page = new Panel('CitadelPostGameNew', ['PageVisible', 'CanCommendPlayers', 'SelectedScreen_Scoreboard'], 'CitadelPostGameNew');
    const carousel = page.add(new Panel('ScreensCarousel'));
    const screen = carousel.add(new Panel('ScoreboardScreen'));
    const match = screen.add(new Panel('MatchID')); match.text = 'Match 123';
    const scoreboard = screen.add(new Panel('Scoreboard'));
    const team = scoreboard.add(new Panel('TeamPlayers'));
    const addCommendButton = row => row.add(new Panel('', ['CommendContainer']))
        .add(new Panel('CommendPlayerButton'));
    const player = team.add(new Panel('', ['Player']));
    const button = addCommendButton(player);
    const legacy = team.add(new Panel('', ['Player']));
    const legacyButton = legacy.add(new Panel('CommendPlayerButton'));
    addCommendButton(team.add(new Panel('', ['Player', 'IsLocalPlayer'])));
    addCommendButton(team.add(new Panel('', ['Player', 'CommendedPlayer'])));
    addCommendButton(team.add(new Panel('', ['Player', 'TotalsRow'])));
    screen.add(new Panel('AutoCommendScoreboard', ['AutoCommendStyle']));
    page.add(new Panel('PlayAgainButton'));
    const r = runtime(page);
    r.$.DispatchEvent = (name, panel, source) => {
        assert.equal(name, 'Activated', 'only the confirmed native activation event is accepted');
        assert.equal(source, 'mouse', 'paneleventsource is required');
        r.events.push([name, panel, source]);
        if (panel === legacyButton) legacy.AddClass('CommendedPlayer');
    };
    const file = 'Commend-Everyone-Button/panorama/scripts/auto_commend.js';
    r.run(file); assert.equal(r.jobs.size, 1);
    const mvp = carousel.add(new Panel('MVPScreen', [], 'CitadelPostGameProgressMVP'));
    r.$.GetContextPanel = () => mvp; r.run(file); assert.equal(r.jobs.size, 1);
    r.sandbox.CommendAll();
    // Tick first, then the pending native activations for both row layouts.
    r.advance(); r.advance(); r.advance();
    assert.equal(r.events.length, 2, 'activate only the eligible rows in both layouts');
    assert.ok(r.events[0][1] === button, 'activate the button inside CommendContainer');
    assert.ok(r.events[1][1] === legacyButton, 'activate the button directly under the legacy row');
    assert.equal(page.BHasClass('AutoCommendCompleted'), false, 'the nested row still needs native acknowledgement');
    r.sandbox.CommendAll();
    player.AddClass('CommendedPlayer');
    r.advance(); r.advance();
    assert.equal(r.events.length, 2, 'skip a nested button if its row was commended while queued');
    assert.equal(page.BHasClass('AutoCommendCompleted'), true, 'complete after the native rows acknowledge');
    page.RemoveClass('PageVisible');
    let searches = 0; const search = page.FindChildTraverse.bind(page);
    page.FindChildTraverse = id => { searches++; return search(id); };
    r.advance(); assert.equal(searches, 0, 'hidden page must not search descendants');
    r.$.GetContextPanel = () => page; r.run(file); assert.equal(r.jobs.size, 1);
    page.alive = false; r.advance(); assert.equal(r.jobs.size, 0);
}
// Async GC acknowledgement completes on tick without flickering the button, and bot rows are ignored.
{
    const page = new Panel('CitadelPostGameNew', ['PageVisible', 'CanCommendPlayers', 'SelectedScreen_MVP'], 'CitadelPostGameNew');
    const carousel = page.add(new Panel('ScreensCarousel'));
    const mvp = carousel.add(new Panel('MVPScreen', [], 'CitadelPostGameProgressMVP'));
    mvp.add(new Panel('MatchID')).text = 'Match 456';
    const autoBtn = mvp.add(new Panel('AutoCommendMVP', ['AutoCommendStyle']));
    const screen = carousel.add(new Panel('ScoreboardScreen'));
    const scoreboard = screen.add(new Panel('Scoreboard'));
    const team = scoreboard.add(new Panel('TeamPlayers'));
    const addCommendButton = row => row.add(new Panel('', ['CommendContainer'])).add(new Panel('CommendPlayerButton'));
    const ally = team.add(new Panel('', ['Player']));
    addCommendButton(ally);
    const bot = team.add(new Panel('', ['Player', 'botplayer']));
    addCommendButton(bot);
    const playAgain = page.add(new Panel('PlayAgainButton'));
    const r = runtime(page);
    r.run('Commend-Everyone-Button/panorama/scripts/auto_commend.js');
    assert.equal(autoBtn.style.visibility, 'visible');
    r.sandbox.CommendAll();
    assert.equal(autoBtn.style.visibility, 'collapse', 'button hides while activations run');
    r.advance(); r.advance();
    assert.equal(r.events.length, 1, 'bot rows must not be activated');
    assert.equal(page.BHasClass('AutoCommendCompleted'), false, 'still waiting for async CommendedPlayer');
    assert.equal(autoBtn.style.visibility, 'collapse', 'button stays hidden during GC acknowledgement window');
    ally.AddClass('CommendedPlayer');
    r.advance();
    assert.equal(page.BHasClass('AutoCommendCompleted'), true, 'tick finalizes once async CommendedPlayer arrives');
    assert.equal(autoBtn.style.visibility, 'collapse');
    assert.equal(playAgain.style.visibility, 'visible', 'PlayAgainButton returns once completed');
}
// Good Game and Well Played avoid broad tree walks and suspend while hidden.
{
    const hud = new Panel('Hud'), core = hud.add(new Panel('', ['HudCore']));
    const deadHud = core.add(new Panel('gameplay_hud_dead'));
    deadHud.visible = false;
    deadHud.add(new Panel('respawn_timer')).add(new Panel('', ['respawn_number']));
    const context = core.add(new Panel('hud_modifiers'));
    let broadClassWalks = 0;
    const origWalk = hud.FindChildrenWithClassTraverse.bind(hud);
    hud.FindChildrenWithClassTraverse = name => { broadClassWalks++; return origWalk(name); };
    const r = runtime(context);
    r.runLayout('Good-Game-After-Death/panorama/layout/hud_modifiers.xml');
    for (let i = 0; i < 5; i++) r.advance();
    assert.equal(broadClassWalks, 0, 'Good Game must never traverse Hud for RespawnTimer while alive');
    context.alive = false; r.advance();
}
{
    const hud = new Panel('Hud', ['InHideout']), core = hud.add(new Panel('', ['HudCore']));
    const context = core.add(new Panel('damage_impact'));
    const info = context.add(new Panel('damageImpactInfo'));
    let childChecks = 0;
    info.GetChildCount = () => { childChecks++; return 0; };
    const r = runtime(context);
    r.runLayout('Well-Played-On-Kill/panorama/layout/hud_damage_impact.xml');
    assert.equal(r.advance(), 1.0, 'Well Played idles at 1.0s while in hideout');
    assert.equal(childChecks, 0, 'Well Played skips damageImpactInfo reads while suspended');
    hud.RemoveClass('InHideout');
    assert.equal(r.advance(), 1.0, 'idle timer wakes up once before switching to 20Hz');
    assert.equal(childChecks, 1);
    assert.equal(r.advance(), 0.05, 'Well Played polls at 20Hz during active combat');
    assert.equal(childChecks, 2);
    context.alive = false; r.advance();
}
async function bridgeTest() {
    const source = fs.readFileSync(path.join(root, 'Anti-Toxic-Chat/worker/src/bridge.js'), 'utf8');
    const module = vm.createContext({}); vm.runInContext(source.replace('export const BRIDGE_HTML', 'globalThis.html'), module);
    const script = module.html.match(/<script>([\s\S]*)<\/script>/)[1];
    const titles = []; let hashChange; let requests = 0;
    const location = {href: 'https://example.test/bridge', hash: '#' + encodeURIComponent(JSON.stringify({op: 'hello', id: 0, session: 's'}))};
    const document = {}; Object.defineProperty(document, 'title', {set: text => titles.push(JSON.parse(text.slice(4)))});
    const browser = vm.createContext({location, document, AbortController, setTimeout, clearTimeout,
        window: {addEventListener: (event, fn) => { hashChange = fn; }},
        fetch: async (url, options) => { requests++; assert.equal(url, '/api/transform'); assert.equal(JSON.parse(options.body).text, 'тест'); return {ok: true, json: async () => ({text: 'ответ'})}; }});
    vm.runInContext(script, browser);
    assert.equal(titles[0].op, 'ready'); assert.equal(titles[0].version, 2);
    location.hash = '#' + encodeURIComponent(JSON.stringify({op: 'transform', id: 1, session: 's', text: 'тест'}));
    await hashChange(); await hashChange();
    assert.equal(requests, 1); assert.equal(titles[1].text, 'ответ');
}
// Panorama handshakes before sending; concurrent submissions are serialized and
// a reply cannot choose a different chat channel from the recorded request.
{
    const chat = new Panel('Chat', ['ChatTarget_GameAll']);
    const controls = chat.add(new Panel('ChatControls'));
    const input = controls.add(new Panel('ChatInput'));
    controls.add(new Panel('ChatTargetLabel'));
    const navigations = []; let onTitle;
    const r = runtime(chat, {
        RegisterEventHandler: (event, panel, fn) => { onTitle = fn; },
        CreatePanel: (type, parent, id) => {
            const panel = parent.add(new Panel(id, [], type));
            panel.SetURL = url => { assert.ok(url.startsWith('https://')); navigations.push(url); };
            return panel;
        }
    });
    r.runLayout('Anti-Toxic-Chat/panorama/layout/chat.xml');
    const parse = url => JSON.parse(decodeURIComponent(url.slice(url.indexOf('#') + 1)));
    const hello = parse(navigations[0]);
    input.text = 'one'; r.sandbox.OnAntiToxicSubmit();
    input.text = 'two'; r.sandbox.OnAntiToxicSubmit();
    assert.equal(navigations.length, 1, 'must wait for ready');
    onTitle('AT2:' + JSON.stringify({op: 'ready', id: 0, session: hello.session, version: 2, href: navigations[0].split('#')[0]}));
    assert.equal(navigations.length, 2); assert.equal(parse(navigations[1]).text, 'one');
    onTitle('AT2:' + JSON.stringify({op: 'result', id: 1, session: 'wrong', text: 'ignored'}));
    assert.equal(navigations.length, 2);
    onTitle('AT2:' + JSON.stringify({op: 'result', id: 1, session: hello.session, text: 'reply'}));
    assert.equal(navigations.length, 3); assert.equal(parse(navigations[2]).text, 'two');
}
bridgeTest().then(() => console.log('PASS: Parry panel routes, Bridge clock, chat ownership, Commend lifecycle and HTTPS bridge.'))
    .catch(error => { console.error(error); process.exitCode = 1; });
