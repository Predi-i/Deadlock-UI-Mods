(() => {
    'use strict';
    const card = $.GetContextPanel();
    const alive = panel => panel && panel.IsValid();
    if (!alive(card) || !card.BHasClass('MCV2Card') || card._mcv2Observer) return;
    card._mcv2Observer = true;
    const heroes = {
        1: 'infernus', 2: 'seven', 3: 'vindicta', 4: 'lady_geist', 6: 'abrams',
        7: 'wraith', 8: 'mcginnis', 10: 'paradox', 11: 'dynamo', 12: 'kelvin',
        13: 'haze', 14: 'holliday', 15: 'bebop', 16: 'calico', 17: 'grey_talon',
        18: 'mo_krill', 19: 'shiv', 20: 'ivy', 25: 'warden',
        27: 'yamato', 31: 'lash', 35: 'viscous', 50: 'pocket', 52: 'mirage',
        58: 'vyper', 60: 'sinclair', 63: 'mina', 64: 'drifter', 65: 'venator',
        66: 'victor', 67: 'paige', 69: 'doorman', 72: 'billy', 76: 'graves',
        77: 'apollo', 78: 'danny', 79: 'rem', 80: 'silver', 81: 'celeste',
        84: 'rat_king', 85: 'solomon', 86: 'violet', 87: 'nurse_harrow', 88: 'baba'
    };

    const portraitAliases = {
        inferno: 'infernus', gigawatt: 'seven', hornet: 'vindicta', spectre: 'lady_geist',
        bull: 'abrams', engineer: 'mcginnis', chrono: 'paradox', sumo: 'dynamo',
        astro: 'holliday', archer: 'grey_talon', digger: 'mo_krill', tengu: 'ivy',
        synth: 'pocket', magician: 'sinclair', vampirebat: 'mina', priest: 'venator',
        frank: 'victor', bookworm: 'paige', punkgoat: 'billy', necro: 'graves',
        fencer: 'apollo', deadpack: 'danny', familiar: 'rem', werewolf: 'silver',
        unicorn: 'celeste', ratking: 'rat_king', chessmaster: 'solomon',
        artist: 'violet', nurse: 'nurse_harrow'
    };
    const mini = card.BHasClass('MCV2Mini');
    const assetRoot = 's2r://panorama/images/match_cards_v2/';
    let lastPortraitSource, portraitHero;

    function resolveHero() {
        const id = Number(card.FindChild('MCV2HeroID')?.text);
        if (id > 0) return heroes[id];

        const portrait = card.FindChild('HeroImage');
        if (!alive(portrait)) return;
        const nativeID = portrait.GetAttributeInt?.('heroid', 0) || Number(portrait.heroid) || Number(portrait.hero_id);
        if (nativeID > 0) return heroes[nativeID];

        const source = portrait.imageSrc;
        if (source !== lastPortraitSource) {
            const stem = source?.match(/\/heroes\/([a-z_]+)_(?:card|vertical)(?:_psd|_png)?\.(?:psd|vtex)$/)?.[1];
            const name = portraitAliases[stem] ?? stem;
            portraitHero = name && Object.values(heroes).includes(name) ? name : undefined;
            lastPortraitSource = source;
        }
        return portraitHero;
    }

    function setArt(image, folder, hero) {
        if (image._mcv2Hero === hero) return;
        image.SetImage(assetRoot + folder + '/' + hero + '.vtex');
        image._mcv2Hero = hero;
    }

    function updateArt() {
        const art = card.FindChild('MCV2HeroArt');
        const sign = mini ? null : card.FindChild('MCV2HeroLogo');
        const hero = resolveHero();
        const ready = Boolean(hero && alive(art) && (mini || alive(sign)));
        if (ready) {
            setArt(art, mini ? 'mini' : 'heroes', hero);
            if (sign) setArt(sign, 'signs', hero);
        }
        if (card.BHasClass('MCV2HasArt') !== ready) card.SetHasClass('MCV2HasArt', ready);
    }

    function fitProfileHistory(big) {
        if (big?.id !== 'MatchBlockBigContainer' || big.GetChild(0) !== card) return;
        const list = big.GetParent();
        const area = list?.GetParent();
        const history = area?.GetParent();
        if (list?.id !== 'MatchHistoryList' || area?.id !== 'MatchHistoryArea' ||
            !history?.BHasClass('AsyncMatchHistory')) return;

        if (list._mcv2History !== history || list._mcv2Area !== area) {
            list.style.height = '136px';
            area.style.height = 'fit-children';
            history.style.height = 'fit-children';
            list._mcv2History = history;
            list._mcv2Area = area;
        }
        const minis = list.FindChild('MatchBlockMiniContainer');
        if (!alive(minis)) return;
        if (!minis._mcv2Viewport) {
            minis.style.overflow = 'clip noclip';
            minis._mcv2Viewport = true;
        }
        const width = minis.actuallayoutwidth;
        if (!(width > 0) || minis._mcv2ClipWidth === width) return;

        const edge = Math.max(0, Math.floor((width + 5) / 70) * 70 - 5);
        minis.style.clip = 'rect(0%, ' + (Math.min(width, edge) / width * 100).toFixed(4) + '%, 100%, 0%)';
        minis._mcv2ClipWidth = width;
    }

    let parent, page;
    let ticksUntilPageCheck = 0;
    function tick() {
        if (!alive(card)) return;
        const currentParent = card.GetParent();
        if (--ticksUntilPageCheck <= 0 || parent !== currentParent || (page && !alive(page))) {
            ticksUntilPageCheck = 4;
            parent = currentParent;
            page = null;
            for (let panel = parent, depth = 0; alive(panel) && depth < 16; panel = panel.GetParent(), depth++) {
                if (panel.BHasClass('DashboardPage')) {
                    page = panel;
                    break;
                }
            }
        }
        if (!page || page.BHasClass('PageVisible')) {
            updateArt();
            if (!mini) fitProfileHistory(parent);
        }
        $.Schedule(0.25, tick);
    }

    $.Schedule(0, tick);
})();
