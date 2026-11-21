(function() {
    'use strict';

    var WAVE_COUNT = 2;
    var CLICK_DELAY = 3.0; 
    var WAVE_DELAY = 3.0;
    var TRIGGER_KEY = 'key_m';

    var State = {
        isPinging: false,
        rootPanel: null,
        minimapPanel: null
    };

    function IsPanelValid(panel) {
        return !!(panel && panel.IsValid && panel.IsValid());
    }

    function GetUIRoot() {
        if (IsPanelValid(State.rootPanel)) {
            return State.rootPanel;
        }

        const context = $.GetContextPanel();
        State.rootPanel = context.id === "Hud" ? context : context.FindChild("Hud");
        return State.rootPanel;
    }

    function GetMinimap(root) {
        if (IsPanelValid(State.minimapPanel)) {
            return State.minimapPanel;
        }
        if (root) {
            const core = root.Children().find(panel => panel.BHasClass("HudCore"));
            const gameplay = core?.FindChild("gameplay_hud");
            const mapOwner = gameplay?.Children().find(panel => panel.BHasClass("clamp_width"));
            const container = mapOwner?.FindChild("minimap_persp")?.FindChild("minimap_container");
            State.minimapPanel = container?.FindChild("HudMinimapContainer")?.FindChild("hud_minimap") || container;
        }
        return State.minimapPanel;
    }

    function PerformClick(btn, minimap) {
        var hoverPanel = btn ? (btn.FindChildTraverse('HoverPanel') || btn.FindChildTraverse('hover_panel') || btn) : null;

        if (!IsPanelValid(btn) || !IsPanelValid(hoverPanel)) {
            return;
        }

        if (IsPanelValid(minimap)) {
            minimap.AddClass('gScoreboardOpen');
        }
        btn.AddClass('gScoreboardOpen');

        try { if (IsPanelValid(minimap)) { minimap.hittest = true; minimap.hittestchildren = true; } } catch (e) {}
        try { btn.hittest = true; btn.hittestchildren = true; } catch (e) {}
        try { hoverPanel.hittest = true; hoverPanel.hittestchildren = true; } catch (e) {}
        try { $.DispatchEvent('Activated', hoverPanel, 'mouse'); } catch (e) {}

        $.Schedule(0.02, function() {
            if (IsPanelValid(minimap)) {
                minimap.RemoveClass('gScoreboardOpen');
            }
            if (IsPanelValid(btn)) {
                btn.RemoveClass('gScoreboardOpen');
            }
        });
    }

    function CollectEnemyButtons(root) {
        var enemies = [];
        if (!root || !root.FindChildrenWithClassTraverse) {
            return enemies;
        }

        var buttons = root.FindChildrenWithClassTraverse('map_button') || [];
        for (var i = 0; i < buttons.length; i++) {
            var btn = buttons[i];
            if (IsPanelValid(btn) && btn.BHasClass('enemy') && btn.BHasClass('player')) {
                enemies.push(btn);
            }
        }

        return enemies;
    }

    function FirePingWave(waveIndex) {
        if (waveIndex >= WAVE_COUNT) {
            State.isPinging = false;
            return;
        }

        var root = GetUIRoot();
        var enemies = CollectEnemyButtons(root);
        var minimap = GetMinimap(root);

        function ClickNextEnemy(enemyIndex) {
            if (enemyIndex >= enemies.length) {
                $.Schedule(WAVE_DELAY, function() {
                    FirePingWave(waveIndex + 1);
                });
                return;
            }

            var targetBtn = enemies[enemyIndex];
            if (IsPanelValid(targetBtn)) {
                PerformClick(targetBtn, minimap);
            }

            $.Schedule(CLICK_DELAY, function() {
                ClickNextEnemy(enemyIndex + 1);
            });
        }

        ClickNextEnemy(0);
    }

    function StartPingSequence() {
        if (State.isPinging) {
            return;
        }
        State.isPinging = true;
        FirePingWave(0);
    }

    $.RegisterKeyBind($.GetContextPanel(), TRIGGER_KEY, StartPingSequence);
    $.RegisterKeyBind('', TRIGGER_KEY, StartPingSequence);
})();