// One controller per post-game page. MVP loads this file too, but only
// forwards the button action to the page controller; it starts no extra loop.
(() => {
    'use strict';
    const context = $.GetContextPanel();
    const valid = panel => !!(panel && panel.IsValid());
    const has = (panel, name) => valid(panel) && panel.BHasClass(name);
    const child = (panel, id) => valid(panel) ? panel.Children().find(node => node.id === id) : null;
    const isNonCommendableRow = player => has(player, 'IsLocalPlayer') || has(player, 'localplayer') ||
        has(player, 'botplayer') || has(player, 'TotalsRow');
    const isButtonClickable = button => valid(button) && button.enabled !== false && button.visible !== false;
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
    let pendingAckMatch = '';
    let pendingAckUntil = 0;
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
        pendingAckMatch = '';
        pendingAckUntil = 0;
    }
    function scoreboardPlayers(currentScreens = screens()) {
        const screen = currentScreens.find(node => node.id === 'ScoreboardScreen');
        const scoreboard = child(screen, 'Scoreboard');
        return valid(scoreboard) ? scoreboard.FindChildrenWithClassTraverse('Player') : [];
    }
    function reconcileCompletion(currentScreens = screens()) {
        if (!matchId || has(page, 'AutoCommendCompleted')) return true;
        const players = scoreboardPlayers(currentScreens);
        if (!players.length) return false;
        const allAcknowledged = players.every(player => isNonCommendableRow(player) ||
            has(player, 'CommendedPlayer') || !isButtonClickable(commendButton(player)));
        if (!allAcknowledged) return false;
        page.AddClass('AutoCommendCompleted');
        pendingAckMatch = '';
        pendingAckUntil = 0;
        return true;
    }
    function sync(currentScreens = screens(), current = selected()) {
        const complete = has(page, 'AutoCommendCompleted');
        const waitingAck = pendingAckMatch === matchId && Date.now() < pendingAckUntil;
        const canCommend = !busy && !waitingAck && !complete && has(page, 'CanCommendPlayers');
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
        let waitingAck = false;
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
            if (!busy && pendingAckMatch === matchId && !has(page, 'AutoCommendCompleted')) {
                reconcileCompletion(currentScreens);
            }
            waitingAck = !busy && pendingAckMatch === matchId && Date.now() < pendingAckUntil &&
                !has(page, 'AutoCommendCompleted');
            sync(currentScreens, current);
        } else if (busy || pendingAckMatch) cancelClicks();
        // Hidden pages do one validity/class check, no descendant searches.
        job = $.Schedule(visible ? (waitingAck ? 0.1 : 0.25) : 1, tick);
    }
    function commend() {
        if (stopped || busy || !shown() || !has(page, 'CanCommendPlayers')) return;
        const currentScreens = screens();
        const players = scoreboardPlayers(currentScreens);
        const targets = players.filter(player => !isNonCommendableRow(player) && !has(player, 'CommendedPlayer'))
            .map(player => ({ player, button: commendButton(player) }))
            .filter(({ button }) => isButtonClickable(button));
        if (!targets.length) {
            if (reconcileCompletion(currentScreens)) sync(currentScreens);
            else $.Msg('[AutoCommend] No eligible native scoreboard buttons. Open Scoreboard and retry.');
            return;
        }
        busy = true;
        const operationMatch = matchId;
        pendingAckMatch = '';
        pendingAckUntil = 0;
        targets.forEach(({ player, button }, index) => {
            const handle = $.Schedule(index * 0.05, () => {
                clicks.delete(handle);
                if (stopped || !shown() || matchId !== operationMatch || !valid(button) ||
                    !has(page, 'CanCommendPlayers')) return;
                if (commendButton(player) === button && !has(player, 'CommendedPlayer') &&
                    !isNonCommendableRow(player) && isButtonClickable(button)) {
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
                    pendingAckMatch = operationMatch;
                    pendingAckUntil = Date.now() + 1500;
                    // Native CommendedPlayer arrives asynchronously after GC response;
                    // keep waiting briefly and let tick() finalize once acknowledged.
                    reconcileCompletion();
                    sync();
                }
            });
            clicks.add(handle);
        });
        sync(currentScreens);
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
