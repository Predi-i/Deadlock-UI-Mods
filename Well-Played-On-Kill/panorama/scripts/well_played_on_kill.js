// Well Played On Kill
// Auto-sends a chat line when the damage-impact HUD flags a kill (not a kill assist).
//
// Kill detection: hud_damage_impact.css distinguishes .killed (KILL) from .assist (KILL ASSIST)
// on each .damageImpactInstance panel inside #damageImpactInfo.

(() => {
    'use strict';

    const CONFIG = {
        MESSAGE: 'Well Played!',

        // 10 Hz (100ms) keeps reaction well within the 2-3s kill banner lifetime and 3s cooldown.
        POLL_RATE: 0.1,
        // Poll rate while #damageImpactInfo cannot be resolved or the match HUD is hidden.
        POLL_RATE_IDLE: 1.0,
        // Recheck rare HUD suspension flags (hideout/escape/post-game) at 2 Hz instead of every tick.
        HUD_CHECK_MS: 500,

        // Confirmed in DumpSource2/commands.txt (`say_chat` opens ALL chat).
        OPEN_COMMAND: 'say_chat',

        // Delays before each submit attempt, in seconds. First one is next-frame.
        RETRY_DELAYS: [0, 0.016, 0.033, 0.05, 0.1, 0.2],
        // Extra ticks the chat target must stay ready before we submit.
        CONFIRM_TICKS: 1,

        // Refuse to submit unless the chat target is ALL.
        REQUIRE_ALL_TARGET: true,

        // Kills within this window send one message at most.
        COOLDOWN_MS: 3000,

        DEBUG: false,
    };

    const IDS = {
        info: 'damageImpactInfo',
        chat: 'Chat',
        chatControls: 'ChatControls',
        chatInput: 'ChatInput',
        chatTargetLabel: 'ChatTargetLabel',
    };

    const FIRED_FLAG = '__wellPlayedFired';
    const STORE_KEY = 'WellPlayedOnKill';

    const CTX = $.GetContextPanel();

    const State = {
        core: null,
        hud: null,
        info: null,
        chat: null,
        controls: null,
        chatInput: null,
        chatTargetLabel: null,
        nextHudCheckMs: 0,
        suspended: false,
        primed: false,
        sending: false,
        lastAcceptedMs: 0,
        attempt: 0,
        readyStreak: 0,
    };

    function log(message) {
        if (!CONFIG.DEBUG) return;
        try {
            $.Msg('[WellPlayed] ' + message);
        } catch (e) {}
    }

    function isValid(panel) {
        return !!(panel && (!panel.IsValid || panel.IsValid()));
    }

    function isDirectChild(panel, parent) {
        if (!isValid(panel) || !isValid(parent)) return false;
        try {
            return panel.GetParent() === parent;
        } catch (e) {
            return false;
        }
    }

    function hasClass(panel, className) {
        if (!isValid(panel) || typeof panel.BHasClass !== 'function') return false;
        try {
            return panel.BHasClass(className);
        } catch (e) {
            return false;
        }
    }

    function directChild(parent, id) {
        if (!isValid(parent)) return null;
        const child = parent.FindChild(id);
        return isValid(child) ? child : null;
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

    function resolveCore() {
        if (isDirectChild(CTX, State.core) && hasClass(State.core, 'HudCore')) return State.core;
        const parent = isValid(CTX) ? CTX.GetParent() : null;
        State.core = hasClass(parent, 'HudCore') ? parent : null;
        State.hud = isValid(State.core) ? State.core.GetParent() : null;
        State.chat = null;
        State.controls = null;
        State.chatInput = null;
        State.chatTargetLabel = null;
        return State.core;
    }

    function resolveChatPanels() {
        const core = resolveCore();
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
        try {
            $.DispatchEvent('CitadelConCommand', CONFIG.OPEN_COMMAND);
        } catch (e) {}
        log('open chat via ' + CONFIG.OPEN_COMMAND);
    }

    function closeChat(input) {
        try {
            $.DispatchEvent('CitadelChatInputBlur', input);
        } catch (e) {}
        try {
            $.DispatchEvent('DropInputFocus', input);
        } catch (e) {}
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
            // Seen ready once; give the input the extra tick it needs before submitting.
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

    function onKill() {
        const now = Date.now();
        if (State.lastAcceptedMs && now - State.lastAcceptedMs < CONFIG.COOLDOWN_MS) {
            log('kill within ' + CONFIG.COOLDOWN_MS + 'ms cooldown, ignored');
            return;
        }
        if (State.sending) {
            log('send in flight, kill ignored');
            return;
        }

        State.lastAcceptedMs = now;
        log('kill detected, sending');
        beginSend();
    }

    // ---------------------------------------------------------------- kill detection

    function resolveInfo() {
        if (!isDirectChild(State.info, CTX)) {
            State.info = directChild(CTX, IDS.info);
        }
        return State.info;
    }

    function isHudSuspended(now) {
        if (CTX.visible === false) {
            State.suspended = true;
            return true;
        }
        if (!State.suspended && now < State.nextHudCheckMs) return false;
        State.nextHudCheckMs = now + CONFIG.HUD_CHECK_MS;

        resolveCore();
        const hud = State.hud;
        if (!isValid(hud)) {
            State.suspended = false;
            return false;
        }
        State.suspended = hud.visible === false || hasClass(hud, 'InHideout') ||
            hasClass(hud, 'HudHiddenPanel') || hasClass(hud, 'ShowEscapeMenu') ||
            hasClass(hud, 'HudTakeoverEnabled') || hasClass(hud, 'inPostGame') ||
            hasClass(hud, 'GameStatePostGame');
        return State.suspended;
    }

    function scan() {
        if (isRetired()) {
            log('retired, stopping poll loop');
            return;
        }

        if (isHudSuspended(Date.now())) {
            $.Schedule(CONFIG.POLL_RATE_IDLE, scan);
            return;
        }

        const info = resolveInfo();
        if (!info) {
            State.info = null;
            $.Schedule(CONFIG.POLL_RATE_IDLE, scan);
            return;
        }

        let count = 0;
        try {
            count = info.GetChildCount() || 0;
        } catch (e) {
            State.info = null;
            $.Schedule(CONFIG.POLL_RATE_IDLE, scan);
            return;
        }

        for (let i = 0; i < count; i += 1) {
            let panel = null;
            try {
                panel = info.GetChild(i);
            } catch (e) {}
            if (!isValid(panel)) continue;

            if (!hasClass(panel, 'killed') || hasClass(panel, 'assist')) {
                // Pooled damage instances clear .killed on reuse.
                panel[FIRED_FLAG] = false;
                continue;
            }
            if (panel[FIRED_FLAG]) continue;

            panel[FIRED_FLAG] = true;
            // First scan may see kills that landed before the script started (HUD reload).
            if (State.primed) onKill();
        }

        State.primed = true;
        $.Schedule(CONFIG.POLL_RATE, scan);
    }

    log('loaded (generation ' + GENERATION + ')');
    scan();
})();
