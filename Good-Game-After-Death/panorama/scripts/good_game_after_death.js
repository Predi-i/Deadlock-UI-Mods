// Good Game After Death
// Auto-sends a chat line when the player dies, detected via the respawn timer.
// Ported from Well-Played-On-Kill logic.

(() => {
    'use strict';

    const CONFIG = {
        MESSAGE: 'Good Game!',

        // How often we check for death while in an active match.
        POLL_RATE: 0.3,
        // Slower poll rate while in hideout/menus or before HUD panels attach.
        POLL_RATE_IDLE: 1.0,

        // Console commands that open the ALL chat, tried in order until one produces an ALL target.
        OPEN_COMMANDS: ['say_chat', 'say_chat_all', 'chat_all'],

        // Delays before each submit attempt, in seconds. First one is next-frame.
        RETRY_DELAYS: [0, 0.016, 0.033, 0.05, 0.1, 0.2],
        // Extra ticks the chat target must stay ready before we submit.
        CONFIRM_TICKS: 1,

        // Refuse to submit unless the chat target really is ALL.
        REQUIRE_ALL_TARGET: true,

        // Cooldown between messages to prevent spam if death logic flakes.
        COOLDOWN_MS: 3000,

        DEBUG: false,
    };

    const IDS = {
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
        chatInput: null,
        chatTargetLabel: null,
        sending: false,
        lastAcceptedMs: 0,
        attempt: 0,
        readyStreak: 0,
        cmdIndex: 0,
        cmdLocked: false,
        wasDead: false,
    };

    function log(message) {
        if (!CONFIG.DEBUG) return;
        try { $.Msg('[GoodGame] ' + message); } catch (e) {}
    }

    function isValid(panel) {
        return !!(panel && (!panel.IsValid || panel.IsValid()));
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
            if (panel.id === "Hud") return panel;
            panel = panel.GetParent();
        }
        return null;
    }

    function getRoot() {
        let cursor = CTX;
        let guard = 0;
        while (cursor && cursor.GetParent && cursor.GetParent() && guard < 50) {
            cursor = cursor.GetParent();
            guard += 1;
        }
        return cursor || CTX;
    }

    // ---------------------------------------------------------------- instance guard

    function getStore() {
        try { if (typeof GameUI !== 'undefined' && GameUI.CustomUIConfig) return GameUI.CustomUIConfig(); } catch (e) {}
        try {
            const root = getRoot();
            if (root) {
                root.__GoodGameFallbackStore = root.__GoodGameFallbackStore || {};
                return root.__GoodGameFallbackStore;
            }
        } catch (e) {}
        
        try {
            globalThis.__GoodGameFallbackStore = globalThis.__GoodGameFallbackStore || {};
            return globalThis.__GoodGameFallbackStore;
        } catch (e) { return {}; }
    }

    const store = getStore();
    const previous = store[STORE_KEY];
    const GENERATION = ((previous && previous.generation) || 0) + 1;
    store[STORE_KEY] = { generation: GENERATION };

    function isRetired() {
        if (!isValid(CTX)) return true;
        const current = store[STORE_KEY];
        return !current || current.generation !== GENERATION;
    }

    // ---------------------------------------------------------------- chat sending

    function resolveChatPanels() {
        const hud = findHud();
        const core = hud?.Children().find(panel => hasClass(panel, "HudCore"));
        const controls = directChild(directChild(core, "Chat"), "ChatControls");
        State.chatInput = directChild(controls, IDS.chatInput);
        State.chatTargetLabel = directChild(controls, IDS.chatTargetLabel);
        return !!(State.chatInput && State.chatTargetLabel);
    }

    function isAllChatTarget() {
        if (!CONFIG.REQUIRE_ALL_TARGET) return true;
        if (!isValid(State.chatTargetLabel)) return false;

        let cursor = State.chatTargetLabel;
        let guard = 0;
        while (cursor && guard < 20) {
            if (hasClass(cursor, 'ChatTarget_GameAll')) return true;
            if (hasClass(cursor, 'ChatTarget_Team') || hasClass(cursor, 'ChatTarget_Party')) return false;
            try {
                if (typeof cursor.GetParent === 'function') cursor = cursor.GetParent();
                else break;
            } catch (e) { break; }
            guard += 1;
        }

        let text = '';
        try { text = String(State.chatTargetLabel.text || '').trim(); } catch (e) { return false; }
        if (!text) return false;

        return text === '#citadel_chat_placeholder' || text.indexOf('(ALL)') !== -1 || text.indexOf('[ALL]') !== -1;
    }

    function openChat() {
        const command = CONFIG.OPEN_COMMANDS[State.cmdIndex];
        try { $.DispatchEvent('CitadelConCommand', command); } catch (e) {}
        log('open chat via ' + command);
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
        State.cmdLocked = true;
        log('sent "' + CONFIG.MESSAGE + '" via ' + CONFIG.OPEN_COMMANDS[State.cmdIndex]);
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

        if (!State.cmdLocked && State.cmdIndex < CONFIG.OPEN_COMMANDS.length - 1) {
            State.cmdIndex += 1;
            State.attempt = 0;
            State.readyStreak = 0;
            openChat();
            $.Schedule(CONFIG.RETRY_DELAYS[0], trySubmit);
            return;
        }

        log('gave up: no usable ALL chat target');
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

    function isDirectChild(panel, parent) {
        if (!isValid(panel) || !isValid(parent)) return false;
        try { return panel.GetParent() === parent; } catch (e) { return false; }
    }

    function isUnderAncestor(panel, ancestor) {
        for (let cur = panel, steps = 0; steps < 8 && isValid(cur); steps++) {
            if (cur === ancestor) return true;
            try { cur = cur.GetParent(); } catch (e) { return false; }
        }
        return false;
    }

    function resolveHudCached() {
        if (isValid(State.hud)) return State.hud;
        State.hud = findHud();
        return State.hud;
    }

    function isHudSuspended(hud) {
        if (!isValid(hud)) return true;
        return hud.visible === false || hasClass(hud, 'InHideout') || hasClass(hud, 'HudHiddenPanel') ||
            hasClass(hud, 'ShowEscapeMenu') || hasClass(hud, 'HudTakeoverEnabled') ||
            hasClass(hud, 'inPostGame') || hasClass(hud, 'GameStatePostGame');
    }

    function resolveTimerPanel(hud) {
        if (!isDirectChild(State.deadHud, State.core) && !isDirectChild(State.deadHud, hud)) {
            const now = Date.now();
            if (now < State.nextDiscoveryMs) return null;
            State.nextDiscoveryMs = now + DISCOVERY_RETRY_MS;
            if (!isDirectChild(State.core, hud)) {
                State.core = hud?.Children().find(panel => hasClass(panel, 'HudCore')) || null;
            }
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

    function getRespawnTimerSeconds(hud) {
        const timerPanel = resolveTimerPanel(hud);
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

        const hud = resolveHudCached();
        if (isHudSuspended(hud)) {
            State.wasDead = false;
            $.Schedule(CONFIG.POLL_RATE_IDLE, scan);
            return;
        }

        const timerSeconds = getRespawnTimerSeconds(hud);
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
