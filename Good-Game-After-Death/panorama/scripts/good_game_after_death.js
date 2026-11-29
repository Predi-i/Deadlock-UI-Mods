// Good Game After Death
// Auto-sends a chat line when the player dies, detected via the respawn timer.

(() => {
    'use strict';

    const CONFIG = {
        MESSAGE: 'Good Game!',

        // Check death every 0.3s while in an active match.
        POLL_RATE: 0.3,
        // Slower poll rate while in hideout/menus or before HUD panels attach.
        POLL_RATE_IDLE: 1.0,
        // Recheck rare HUD suspension flags (hideout/escape/post-game) at 2 Hz.
        HUD_CHECK_MS: 500,

        // Confirmed in DumpSource2/commands.txt (`say_chat` opens ALL chat).
        OPEN_COMMAND: 'say_chat',

        // Delays before each submit attempt, in seconds. First one is next-frame.
        RETRY_DELAYS: [0, 0.016, 0.033, 0.05, 0.1, 0.2],
        // Extra ticks the chat target must stay ready before we submit.
        CONFIRM_TICKS: 1,

        // Refuse to submit unless the chat target is ALL.
        REQUIRE_ALL_TARGET: true,

        // Cooldown between messages to prevent spam if death logic flakes.
        COOLDOWN_MS: 3000,

        DEBUG: false,
    };

    const IDS = {
        chat: 'Chat',
        chatControls: 'ChatControls',
        chatInput: 'ChatInput',
        chatTargetLabel: 'ChatTargetLabel',
    };

    const DISCOVERY_RETRY_MS = 800;
    const STORE_KEY = 'GoodGameAfterDeath';
    const CTX = $.GetContextPanel();

    const State = {
        hud: null,
        core: null,
        deadHud: null,
        respawnRoot: null,
        timerPanel: null,
        nextDiscoveryMs: 0,
        nextHudCheckMs: 0,
        suspended: false,
        chat: null,
        controls: null,
        chatInput: null,
        chatTargetLabel: null,
        sending: false,
        lastAcceptedMs: 0,
        attempt: 0,
        readyStreak: 0,
        wasDead: false,
    };

    function log(message) {
        if (!CONFIG.DEBUG) return;
        try { $.Msg('[GoodGame] ' + message); } catch (e) {}
    }

    function isValid(panel) {
        return !!(panel && (!panel.IsValid || panel.IsValid()));
    }

    function isDirectChild(panel, parent) {
        if (!isValid(panel) || !isValid(parent)) return false;
        try { return panel.GetParent() === parent; } catch (e) { return false; }
    }

    function hasClass(panel, className) {
        if (!isValid(panel) || typeof panel.BHasClass !== 'function') return false;
        try { return panel.BHasClass(className); } catch (e) { return false; }
    }

    function directChild(parent, id) {
        if (!isValid(parent)) return null;
        const child = parent.FindChild(id);
        return isValid(child) ? child : null;
    }

    function findHud() {
        for (let panel = CTX, steps = 0; steps < 12 && isValid(panel); steps++) {
            if (panel.id === 'Hud') return panel;
            panel = panel.GetParent();
        }
        return null;
    }

    // ---------------------------------------------------------------- instance guard

    const store = (typeof GameUI !== 'undefined' && GameUI.CustomUIConfig)
        ? GameUI.CustomUIConfig()
        : globalThis;
    const previous = store[STORE_KEY];
    const GENERATION = ((previous && previous.generation) || 0) + 1;
    store[STORE_KEY] = { generation: GENERATION };

    function isRetired() {
        if (!isValid(CTX)) return true;
        const current = store[STORE_KEY];
        return !current || current.generation !== GENERATION;
    }

    // ---------------------------------------------------------------- chat sending

    function resolveHudAndCore() {
        if (!isValid(State.hud)) {
            State.hud = findHud();
            State.core = null;
            State.deadHud = null;
            State.respawnRoot = null;
            State.timerPanel = null;
            State.chat = null;
            State.controls = null;
            State.chatInput = null;
            State.chatTargetLabel = null;
        }
        if (isValid(State.hud) && !isDirectChild(State.core, State.hud)) {
            State.core = State.hud.Children().find(panel => hasClass(panel, 'HudCore')) || null;
        }
        return State.hud;
    }

    function resolveChatPanels() {
        resolveHudAndCore();
        const core = State.core;
        if (!core) return false;
        if (!isDirectChild(State.chat, core)) {
            State.chat = directChild(core, IDS.chat);
            State.controls = null;
            State.chatInput = null;
            State.chatTargetLabel = null;
        }
        if (!isDirectChild(State.controls, State.chat)) {
            State.controls = directChild(State.chat, IDS.chatControls);
            State.chatInput = null;
            State.chatTargetLabel = null;
        }
        if (!isDirectChild(State.chatInput, State.controls)) {
            State.chatInput = directChild(State.controls, IDS.chatInput);
        }
        if (!isDirectChild(State.chatTargetLabel, State.controls)) {
            State.chatTargetLabel = directChild(State.controls, IDS.chatTargetLabel);
        }
        return !!(State.chatInput && State.chatTargetLabel);
    }

    function isAllChatTarget() {
        if (!CONFIG.REQUIRE_ALL_TARGET) return true;
        return hasClass(State.chat, 'ChatTarget_GameAll');
    }

    function openChat() {
        try { $.DispatchEvent('CitadelConCommand', CONFIG.OPEN_COMMAND); } catch (e) {}
        log('open chat via ' + CONFIG.OPEN_COMMAND);
    }

    function closeChat(input) {
        try { $.DispatchEvent('CitadelChatInputBlur', input); } catch (e) {}
        try { $.DispatchEvent('DropInputFocus', input); } catch (e) {}
    }

    function submit(input) {
        try {
            input.text = CONFIG.MESSAGE;
            $.DispatchEvent('CitadelChatInputSubmitted', input);
            input.text = '';
        } catch (e) {
            log('submit threw, aborting');
            State.sending = false;
            return;
        }
        closeChat(input);
        log('sent "' + CONFIG.MESSAGE + '" via ' + CONFIG.OPEN_COMMAND);
        State.sending = false;
    }

    function trySubmit() {
        if (isRetired()) return;

        if (resolveChatPanels() && isAllChatTarget()) {
            if (State.readyStreak >= CONFIG.CONFIRM_TICKS) {
                submit(State.chatInput);
                return;
            }
            State.readyStreak += 1;
        } else {
            State.readyStreak = 0;
        }

        State.attempt += 1;
        if (State.attempt < CONFIG.RETRY_DELAYS.length) {
            $.Schedule(CONFIG.RETRY_DELAYS[State.attempt], trySubmit);
            return;
        }

        log('gave up: chat did not switch to ALL target');
        if (isValid(State.chatInput)) closeChat(State.chatInput);
        State.sending = false;
    }

    function beginSend() {
        State.sending = true;
        State.attempt = 0;
        State.readyStreak = 0;
        openChat();
        $.Schedule(CONFIG.RETRY_DELAYS[0], trySubmit);
    }

    function onDeath() {
        const now = Date.now();
        if (State.lastAcceptedMs && now - State.lastAcceptedMs < CONFIG.COOLDOWN_MS) {
            log('death within cooldown, ignored');
            return;
        }
        if (State.sending) {
            log('send in flight, ignored');
            return;
        }
        State.lastAcceptedMs = now;
        log('death detected, sending');
        beginSend();
    }

    // ---------------------------------------------------------------- death detection

    function isPanelVisible(panel) {
        try { return !!(panel && panel.visible !== false); } catch (e) { return false; }
    }

    function isUnderAncestor(panel, ancestor) {
        for (let cur = panel, steps = 0; steps < 8 && isValid(cur); steps++) {
            if (cur === ancestor) return true;
            try { cur = cur.GetParent(); } catch (e) { return false; }
        }
        return false;
    }

    function isHudSuspended(hud, now) {
        if (!isValid(hud)) {
            State.suspended = true;
            return true;
        }
        if (!State.suspended && now < State.nextHudCheckMs) return false;
        State.nextHudCheckMs = now + CONFIG.HUD_CHECK_MS;
        State.suspended = hud.visible === false || hasClass(hud, 'InHideout') ||
            hasClass(hud, 'HudHiddenPanel') || hasClass(hud, 'ShowEscapeMenu') ||
            hasClass(hud, 'HudTakeoverEnabled') || hasClass(hud, 'inPostGame') ||
            hasClass(hud, 'GameStatePostGame');
        return State.suspended;
    }

    function resolveTimerPanel(hud, now) {
        if (!isDirectChild(State.deadHud, State.core) && !isDirectChild(State.deadHud, hud)) {
            if (now < State.nextDiscoveryMs) return null;
            State.nextDiscoveryMs = now + DISCOVERY_RETRY_MS;
            resolveHudAndCore();
            State.deadHud = directChild(State.core, 'gameplay_hud_dead') || directChild(hud, 'gameplay_hud_dead');
            State.respawnRoot = null;
            State.timerPanel = null;
        }
        if (!isValid(State.deadHud) || !isPanelVisible(State.deadHud)) return null;

        if (!isDirectChild(State.respawnRoot, State.deadHud)) {
            State.respawnRoot = directChild(State.deadHud, 'respawn_timer');
            State.timerPanel = null;
        }
        if (!isValid(State.respawnRoot)) return null;

        if (isValid(State.timerPanel) && isUnderAncestor(State.timerPanel, State.respawnRoot)) {
            return State.timerPanel;
        }

        // Native layout: respawn_timer -> .respawn_timer_container -> .respawn_timer_col_right -> Label.respawn_number
        let candidates = [];
        try {
            if (State.respawnRoot.FindChildrenWithClassTraverse) {
                candidates = State.respawnRoot.FindChildrenWithClassTraverse('respawn_number') || [];
            }
        } catch (e) {}
        State.timerPanel = candidates.find(label => isValid(label)) || null;
        return State.timerPanel;
    }

    function getRespawnTimerSeconds(hud, now) {
        const timerPanel = resolveTimerPanel(hud, now);
        if (!isValid(timerPanel) || !isPanelVisible(timerPanel) || !timerPanel.visible) return -1;

        let text = '';
        try { text = String(timerPanel.text || ''); } catch (e) {}
        text = text.trim();
        if (!text) return -1;

        const match = text.match(/-?\d+(?:[.,]\d+)?/);
        if (!match || !match[0]) return -1;

        const parsed = Number(match[0].replace(',', '.'));
        return isFinite(parsed) ? parsed : -1;
    }

    function scan() {
        if (isRetired()) {
            log('retired, stopping poll loop');
            return;
        }

        const now = Date.now();
        const hud = resolveHudAndCore();
        if (isHudSuspended(hud, now)) {
            State.wasDead = false;
            $.Schedule(CONFIG.POLL_RATE_IDLE, scan);
            return;
        }

        const timerSeconds = getRespawnTimerSeconds(hud, now);
        const isDead = isFinite(timerSeconds) && timerSeconds > 0;

        if (isDead && !State.wasDead) {
            onDeath();
        }

        State.wasDead = isDead;

        $.Schedule(CONFIG.POLL_RATE, scan);
    }

    log('loaded (generation ' + GENERATION + ')');
    scan();
})();
