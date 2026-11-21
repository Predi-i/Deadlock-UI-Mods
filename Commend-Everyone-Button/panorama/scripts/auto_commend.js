// One controller per post-game page. MVP loads this file too, but only
// forwards the button action to the page controller; it starts no extra loop.
(() => {
    'use strict';
    const context = $.GetContextPanel();
    const valid = panel => !!(panel && panel.IsValid());
    const has = (panel, name) => valid(panel) && panel.BHasClass(name);
    const child = (panel, id) => valid(panel) ? panel.Children().find(node => node.id === id) : null;
    const commendButton = player => {
        if (!valid(player)) return null;
        const container = player.Children().find(panel => has(panel, 'CommendContainer'));
        return child(container, 'CommendPlayerButton') || child(player, 'CommendPlayerButton');
    };
    const findPage = () => {
        let panel = context;
        for (let i = 0; valid(panel) && i < 50; i++, panel = panel.GetParent()) {
            if (panel.id === 'CitadelPostGameNew' || panel.paneltype === 'CitadelPostGameNew') return panel;
        }
        return null;
    };
    globalThis.CommendAll = () => {
        const page = findPage();
        if (page && page.__autoCommendController) page.__autoCommendController.commend();
    };
    const page = findPage();
    // A separate MVP script context must not reset the page's match state.
    if (!page || page !== context) return;
    if (page.__autoCommendController) page.__autoCommendController.dispose();
    let stopped = false;
    let job = null;
    const clicks = new Set();
    let carousel = null;
    let matchId = page.__autoCommendMatchId || '';
    let fresh = !!page.__autoCommendFresh;
    let busy = false;
    let playAgain = null;
    const getCarousel = () => {
        if (!valid(carousel)) carousel = page.FindChildTraverse('ScreensCarousel');
        return carousel;
    };
    const screens = () => {
        const current = getCarousel();
        return valid(current) ? current.Children() : [];
    };
    const selected = () => ['MVP', 'Team1', 'Team2', 'Scoreboard', 'Graphs']
        .find(name => has(page, 'SelectedScreen_' + name)) || '';
    const shown = () => valid(page) && has(page, 'PageVisible');
    const buttonScreen = button => button.id.replace('AutoCommend', '');
    function setVisible(panel, visible) {
        if (!valid(panel)) return;
        const desired = visible ? 'visible' : 'collapse';
        if (panel.style.visibility !== desired) panel.style.visibility = desired;
        panel.enabled = visible;
        panel.hittest = visible;
    }
    function cancelClicks() {
        for (const handle of clicks) $.CancelScheduled(handle);
        clicks.clear();
        busy = false;
    }
    function sync(currentScreens = screens(), current = selected()) {
        const complete = has(page, 'AutoCommendCompleted');
        const canCommend = !busy && !complete && has(page, 'CanCommendPlayers');
        for (const screen of currentScreens) {
            for (const button of screen.Children()) {
                if (!has(button, 'AutoCommendStyle')) continue;
                const name = buttonScreen(button);
                setVisible(button, canCommend && (fresh ? current === 'MVP' && name === 'MVP' : current === name));
            }
        }
        // The native requeue button remains controlled only within this page.
        if (!valid(playAgain)) playAgain = page.FindChildTraverse('PlayAgainButton');
        setVisible(playAgain, fresh && (complete || current !== 'MVP'));
    }
    function tick() {
        if (stopped || !valid(page)) return;
        const visible = shown();
        if (visible) {
            const currentScreens = screens();
            const current = selected();
            let label = null;
            for (const screen of currentScreens) {
                label = screen.FindChild('MatchID');
                if (valid(label)) break;
            }
            const nextId = valid(label) ? label.text : '';
            if (nextId && nextId !== matchId) {
                cancelClicks();
                matchId = nextId;
                fresh = current === 'MVP';
                page.__autoCommendMatchId = matchId;
                page.__autoCommendFresh = fresh;
                page.RemoveClass('AutoCommendCompleted');
            }
            sync(currentScreens, current);
        } else if (busy) cancelClicks();
        // Hidden pages do one validity/class check, no descendant searches.
        job = $.Schedule(visible ? 0.25 : 1, tick);
    }
    function commend() {
        if (stopped || busy || !shown() || !has(page, 'CanCommendPlayers')) return;
        const screen = child(getCarousel(), 'ScoreboardScreen');
        const scoreboard = child(screen, 'Scoreboard');
        const players = valid(scoreboard) ? scoreboard.FindChildrenWithClassTraverse('Player') : [];
        const targets = players.filter(player => !has(player, 'IsLocalPlayer') &&
            !has(player, 'CommendedPlayer') && !has(player, 'TotalsRow'))
            .map(player => ({ player, button: commendButton(player) }))
            .filter(({ button }) => valid(button) && button.enabled !== false);
        if (!targets.length) {
            $.Msg('[AutoCommend] No eligible native scoreboard buttons. Open Scoreboard and retry.');
            return;
        }
        busy = true;
        const operationMatch = matchId;
        targets.forEach(({ player, button }, index) => {
            const handle = $.Schedule(index * 0.05, () => {
                clicks.delete(handle);
                if (stopped || !shown() || matchId !== operationMatch || !valid(button) ||
                    !has(page, 'CanCommendPlayers')) return;
                if (commendButton(player) === button && !has(player, 'CommendedPlayer') &&
                    !has(player, 'IsLocalPlayer') && button.enabled !== false) {
                    try {
                        // Confirmed C++-bound activation contract used by
                        // SecondEye build_storage and QOLLOCK panel helpers.
                        $.DispatchEvent('Activated', button, 'mouse');
                        // Native CommendedPlayer is the acknowledgement; never
                        // synthesize success just because DispatchEvent returned.
                    } catch (error) { $.Msg('[AutoCommend] Activation failed: ' + error); }
                }
                if (index === targets.length - 1) {
                    busy = false;
                    // Do not falsely report completion if no native button activated.
                    const allAcknowledged = players.every(player => has(player, 'IsLocalPlayer') ||
                        has(player, 'TotalsRow') || has(player, 'CommendedPlayer') || !commendButton(player));
                    if (allAcknowledged) page.AddClass('AutoCommendCompleted');
                    sync();
                }
            });
            clicks.add(handle);
        });
        sync();
    }
    page.__autoCommendController = {
        commend,
        dispose() {
            stopped = true;
            if (job !== null) $.CancelScheduled(job);
            cancelClicks();
        }
    };
    tick();
})();
