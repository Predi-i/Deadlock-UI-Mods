(function() {
    'use strict';

    var CTX = $.GetContextPanel();

    var CONFIG = {
        FIRST_ALERT: 290, // 4:50
        INTERVAL: 300, // 5 min
        ALERT_WINDOW: 3,
        POLL_RATE: 0.1,
        POLL_RATE_IDLE: 1.0,
        SOUND_NAME: "BuffReminder.Alarm"
    };

    var State = {
        rootPanel: null,
        clockPanel: null,
        clockGroup: null,
        topBar: null,
        hudCore: null,
        lastAlertTime: -1
    };
    let lastClockText;
    let lastClockSeconds = null;

    function isValidPanel(panel) {
        return !!(panel && panel.IsValid && panel.IsValid());
    }

    function getRoot() {
        // base_hud.xml loads this script on the HUD's window owner.
        return CTX.id === "Hud" ? CTX : CTX.FindChild("Hud");
    }

    function belongsTo(panel, owner) {
        return isValidPanel(panel) && isValidPanel(owner) && panel.GetParent() === owner;
    }

    function isModeIgnored(root) {
        if (!root || !root.BHasClass) return false;

        if (root.BHasClass("connectedToHideout") || root.BHasClass("InHideout") || root.BHasClass("connectedToHeroTesting")) return true;
        if (root.BHasClass("gamemode_streetbrawl")) return true;

        return false;
    }

    function getCurrentTime(root) {
        if (!isValidPanel(root)) return null;
        if (!belongsTo(State.hudCore, root) || !belongsTo(State.topBar, State.hudCore) ||
            !belongsTo(State.clockGroup, State.topBar) || !belongsTo(State.clockPanel, State.clockGroup)) {
            State.hudCore = root.Children().find(panel => panel.BHasClass("HudCore"));
            State.topBar = State.hudCore?.FindChild("TopBar");
            State.clockGroup = State.topBar?.Children().find(panel => panel.BHasClass("GameClock"));
            State.clockPanel = State.clockGroup?.FindChild("GameTime");
            if (!isValidPanel(State.clockPanel)) return null;
        }

        var text = State.clockPanel.text;
        if (!text) return null;
        if (text !== lastClockText) {
            lastClockSeconds = parseClock(text);
            lastClockText = text;
        }
        return lastClockSeconds;
    }

    function parseClock(text) {
        const parts = text.split(':');
        const isNegative = text.charAt(0) === '-';

        let hours = 0, mins, secs;

        if (parts.length === 3) {
            hours = Math.abs(parseInt(parts[0], 10));
            mins = parseInt(parts[1], 10);
            secs = parseInt(parts[2], 10);
        } else if (parts.length === 2) {
            mins = Math.abs(parseInt(parts[0], 10));
            secs = parseInt(parts[1], 10);
        } else {
            return null;
        }

        if (isNaN(hours) || isNaN(mins) || isNaN(secs)) return null;

        const totalSeconds = (hours * 3600) + (mins * 60) + secs;
        return isNegative ? -totalSeconds : totalSeconds;
    }

    function loop() {
        if (!CTX || !CTX.IsValid()) return;

        const root = getRoot();
        if (root !== State.rootPanel) {
            State.rootPanel = root;
            State.lastAlertTime = -1;
        }

        if (isModeIgnored(root)) {
            State.lastAlertTime = -1;
            $.Schedule(CONFIG.POLL_RATE_IDLE, loop);
            return;
        }

        var currentTime = getCurrentTime(root);

        if (currentTime === null) {
             $.Schedule(CONFIG.POLL_RATE_IDLE, loop);
             return;
        }

        if (currentTime < State.lastAlertTime) {
            State.lastAlertTime = -1;
        }

        if (currentTime >= CONFIG.FIRST_ALERT) {
            var cycle = Math.floor((currentTime - CONFIG.FIRST_ALERT) / CONFIG.INTERVAL);
            var targetTime = CONFIG.FIRST_ALERT + (cycle * CONFIG.INTERVAL);

            if (currentTime >= targetTime && currentTime < (targetTime + CONFIG.ALERT_WINDOW)) {
                if (State.lastAlertTime < targetTime) {
                    $.DispatchEvent("PlaySoundEffect", CONFIG.SOUND_NAME);
                    State.lastAlertTime = targetTime;
                }
            }
        }

        $.Schedule(CONFIG.POLL_RATE, loop);
    }

    $.Schedule(1.0, loop);
})();
