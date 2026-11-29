
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../panorama/scripts/match_cards_v2.js'), 'utf8');
let writes = 0;
let lookups = 0;

class Panel {
    constructor(id, classes = []) {
        this.id = id;
        this.classes = new Set(classes);
        this.children = [];
        this.valid = true;
        this.style = new Proxy({}, {
            set(target, key, value) {
                writes++;
                target[key] = value;
                return true;
            }
        });
    }
    IsValid() { return this.valid; }
    GetParent() { return this.parent; }
    GetChild(index) { return this.children[index]; }
    FindChild(id) {
        lookups++;
        return this.children.find(child => child.id === id);
    }
    BHasClass(name) { return this.classes.has(name); }
    SetHasClass(name, on) {
        writes++;
        if (on) this.classes.add(name);
        else this.classes.delete(name);
    }
    SetImage(url) {
        writes++;
        this.imageSrc = url;
    }
    add(child) {
        child.parent = this;
        this.children.push(child);
        return child;
    }
    remove(child) {
        this.children = this.children.filter(item => item !== child);
        child.parent = null;
    }
}

function makeCard(mini = false) {
    const card = new Panel('', ['matchBlock', 'MCV2Card', mini ? 'MCV2Mini' : 'MCV2Large']);
    card.add(new Panel('MCV2HeroID')).text = '6';
    card.add(new Panel('HeroImage'));
    card.add(new Panel('MCV2HeroArt'));
    if (!mini) card.add(new Panel('MCV2HeroLogo'));
    return card;
}

function run(panel) {
    const pending = [];
    const $ = {
        GetContextPanel: () => panel,
        Schedule(delay, callback) {
            assert.equal(delay, scheduled ? 0.25 : 0);
            pending.push(callback);
            scheduled = true;
        }
    };
    let scheduled = false;
    const context = vm.createContext({ $ });
    const load = () => vm.runInContext(source, context);
    const tick = () => {
        assert.equal(pending.length, 1);
        pending.shift()();
    };
    load();
    return { pending, load, tick };
}

const listing = new Panel('MatchListing');
const large = listing.add(makeCard());
const observer = run(large);
observer.tick();
assert.match(large.FindChild('MCV2HeroArt').imageSrc, /heroes\/abrams\.vtex$/);
assert.match(large.FindChild('MCV2HeroLogo').imageSrc, /signs\/abrams\.vtex$/);

const stableWrites = writes;
const stableLookups = lookups;
for (let i = 0; i < 100; i++) observer.tick();
assert.equal(writes - stableWrites, 0);
assert.equal(lookups - stableLookups, 300, 'stable large card reads only its hero binding and two art targets');

const binding = large.FindChild('MCV2HeroID');
binding.text = '31';
observer.tick();
assert.match(large.FindChild('MCV2HeroArt').imageSrc, /heroes\/lash\.vtex$/);
const previousArt = large.FindChild('MCV2HeroArt');
large.remove(previousArt);
observer.tick();
assert.equal(large.BHasClass('MCV2HasArt'), false, 'missing artwork restores the native fallback');
const art = large.add(new Panel('MCV2HeroArt'));
observer.tick();
assert.match(art.imageSrc, /heroes\/lash\.vtex$/, 'a new target gets the same hero');
assert.equal(large.BHasClass('MCV2HasArt'), true);
const previousSign = large.FindChild('MCV2HeroLogo');
large.remove(previousSign);
const sign = large.add(new Panel('MCV2HeroLogo'));
observer.tick();
assert.match(sign.imageSrc, /signs\/lash\.vtex$/);
const portrait = large.FindChild('HeroImage');
portrait.imageSrc = 'file://{images}/heroes/shiv_card.psd';
binding.text = '999';
observer.tick();
assert.equal(large.BHasClass('MCV2HasArt'), false, 'unknown numeric ID must not use a potentially stale portrait');
binding.text = '{d:hero_id}';
observer.tick();
assert.match(sign.imageSrc, /signs\/shiv\.vtex$/);
observer.load();
assert.equal(observer.pending.length, 1);
large.valid = false;
observer.tick();
assert.equal(observer.pending.length, 0);

const profile = new Panel('CitadelProfilePage', ['DashboardPage', 'PageVisible']);
const history = profile.add(new Panel('', ['AsyncMatchHistory']));
const area = history.add(new Panel('MatchHistoryArea'));
const list = area.add(new Panel('MatchHistoryList'));
const big = list.add(new Panel('MatchBlockBigContainer'));
const minis = list.add(new Panel('MatchBlockMiniContainer'));
minis.actuallayoutwidth = 415;

const first = big.add(makeCard());
const second = big.add(makeCard());
const one = run(first);
const two = run(second);
const mini = minis.add(makeCard(true));
const miniBinding = mini.FindChild('MCV2HeroID');
const miniPortrait = mini.FindChild('HeroImage');
const miniArt = mini.FindChild('MCV2HeroArt');
miniBinding.text = '';
miniPortrait.imageSrc = 'file://{images}/heroes/bookworm_card.psd';
const small = run(mini);
small.tick();
assert.match(miniArt.imageSrc, /mini\/paige\.vtex$/, 'profile mini resolves its own portrait without a large observer');

const miniWrites = writes;
const miniLookups = lookups;
one.tick();
assert.equal(lookups - miniLookups, 4, 'profile geometry checks its container without enumerating mini cards');
assert.equal(writes - miniWrites, 8, 'first big card writes its own art/class plus five viewport properties');
assert.equal(list.style.height, '136px');
assert.equal(history.style.height, 'fit-children');
assert.equal(minis.style.width, undefined);
assert.equal(minis.style.overflow, 'clip noclip');
assert.equal(minis.style.clip, 'rect(0%, 100.0000%, 100%, 0%)');

minis.actuallayoutwidth = 360;
big.remove(first);
first.valid = false;
one.tick();
two.tick();
assert.equal(minis.style.clip, 'rect(0%, 95.8333%, 100%, 0%)', 'the next big card maintains the viewport');

miniPortrait.imageSrc = 'file://{images}/heroes/kali_card.psd';
two.tick();
assert.match(miniArt.imageSrc, /mini\/paige\.vtex$/, 'large observer never writes a mini card');
small.tick();
assert.equal(mini.BHasClass('MCV2HasArt'), false, 'shared native texture is ambiguous');
miniBinding.text = '58';
small.tick();
assert.match(miniArt.imageSrc, /mini\/vyper\.vtex$/);
miniBinding.text = '21';
small.tick();
assert.equal(mini.BHasClass('MCV2HasArt'), false);

miniBinding.text = '';
miniPortrait.imageSrc = 's2r://panorama/images/heroes/nurse_harrow_vertical_png.vtex';
small.tick();
assert.match(miniArt.imageSrc, /mini\/nurse_harrow\.vtex$/);
miniPortrait.GetAttributeInt = (key, fallback) => key === 'heroid' ? 11 : fallback;
small.tick();
assert.match(miniArt.imageSrc, /mini\/dynamo\.vtex$/);

profile.SetHasClass('PageVisible', false);
miniBinding.text = '78';
const hiddenWrites = writes;
const hiddenLookups = lookups;
two.tick();
small.tick();
assert.equal(writes, hiddenWrites);
assert.equal(lookups, hiddenLookups);
profile.SetHasClass('PageVisible', true);
small.tick();
assert.match(miniArt.imageSrc, /mini\/danny\.vtex$/);

const hiddenPage = new Panel('OtherProfile', ['DashboardPage']);
profile.remove(history);
hiddenPage.add(history);
for (let i = 0; i < 4; i++) small.tick();
miniBinding.text = '1';
const movedWrites = writes;
small.tick();
assert.equal(writes, movedWrites, 'a valid old page cannot keep a moved card active');
hiddenPage.SetHasClass('PageVisible', true);
small.tick();
assert.match(miniArt.imageSrc, /mini\/infernus\.vtex$/);

console.log('PASS: per-card art, native aliases, unknown heroes, reuse, replacement, profile viewport and hidden pages.');
console.log('100 stable large-card updates: 300 direct child lookups, zero writes.');
