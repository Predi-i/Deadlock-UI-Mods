# Deadlock UI/UX & QoL Mods

A collection of custom User Interface modifications and Quality of Life scripts for Valve's
**Deadlock** (Source 2).

These mods are built using the Panorama API (XML/CSS/JS) to improve overall player experience.

Native resource synchronization and offline HUD lookup checks are documented in
[tools/UPDATING.md](tools/UPDATING.md).

## 🛠️ Included Mods

### Published on GameBanana and included in this repository

| Source folder | Mod | What it does |
| --- | --- | --- |
| `Lets-Take-A-Look-Lash` | [Let's Take a Look Lash Ult](https://gamebanana.com/mods/743623) | Replaces Lash's ultimate lock-on progress ring with eyes. |
| `Active-Stats` | [Active Stats](https://gamebanana.com/mods/718536) | Mirrors active hero combat buffs and debuffs beside the crosshair. |
| `Anti-Toxic-Chat` | [Anti-Toxicity Chat Filter](https://gamebanana.com/mods/714753) | Rewrites in-game chat messages through a Cloudflare Worker before submitting. |
| `Good-Game-After-Death` | [Auto "Good Game!" On Death](https://gamebanana.com/mods/713505) | Sends a chat line when the player dies. |
| `Well-Played-On-Kill` | [Auto "Well Played!" On Kill](https://gamebanana.com/mods/708585) | Sends a chat line when landing a kill. |
| `DL-Arcade-Cloudflare` | [DL Arcade](https://gamebanana.com/mods/699538) | Online mini-games in Deadlock's pause menu: board games, cards, Pixel Battle, Wordle and GeoGuesser. |
| `Old-Minimap-Player-Icon` | [Old Minimap Player Icon](https://gamebanana.com/mods/684302) | Restores the previous player icon on the minimap. |
| `Parry-Cooldown` | [Parry Cooldown Timer](https://gamebanana.com/mods/682538) | Displays the parry cooldown. |
| `Match-History-Cards-Redesign` | [Match History Cards Redesign](https://gamebanana.com/mods/674856) | A cleaner redesign of the match-history cards. Collaborative project. |
| `Commend-Everyone-Button` | [Commend Everyone Button](https://gamebanana.com/mods/670840) | Adds a button that commends all eligible players after a match. |
| `Old-Progress-Bars` | [Old Abilities Progress Bars](https://gamebanana.com/mods/658996) | Restores the classic ability-progress UI. |
| `Show-Nicknames-In-TopBar` | [Show Nicknames in Top Bar](https://gamebanana.com/mods/656390) | Shows player nicknames in the top HUD bar. |
| `Show-Nicknames-Above-Heroes` | [Show Nicknames Above Heroes](https://gamebanana.com/mods/656352) | Obsolete; retained as source history and excluded from release and GameBanana publication automation. |
| `No-Incoming-Damage` | [Remove Incoming Damage From HUD](https://gamebanana.com/mods/648923) | Removes incoming-damage notifications from the HUD. |
| `Smaller-Commend-Box` | [Smaller Commend Notification](https://gamebanana.com/mods/648719) | Reduces the commend notification footprint. |
| `Bridge-Buff-Reminder` | [Bridge Buff Reminder](https://gamebanana.com/mods/645941) | Alerts shortly before the bridge buff spawns. |

### Included in this repository, but not published on GameBanana

- [Djinn-Mark-In-TopBar](Djinn-Mark-In-TopBar/README.md) — shows observed Djinn's Mark stacks beneath the matching enemy topbar portrait; included in individual GitHub Releases.
- [Invite-Everyone-Button](Invite-Everyone-Button/README.md) — adds Invite to Esc, activates eligible playtest invitation cards with bounded parallel requests and closes native result dialogs, with no idle polling.
- [HUD-Dumper](HUD-Dumper/README.md) — incremental diagnostic HUD captures with label text
  and a Windows receiver that validates packet completeness; full class enumeration is unresolved.
- `Minimap-Cheat` — press **M** to send two waves of minimap pings over every visible enemy marker.
- `Rem-Bug-Abuse` — a local proof of concept that automates the cast, Tier 1 upgrade and undo
  sequence for Rem's third ability. It is intentionally not published.

### Published on GameBanana, but source is not in this repository

- [Blind Draft for Street Brawl](https://gamebanana.com/mods/677142)
- [Bloody Mina Gloat Icon](https://gamebanana.com/mods/655050)
- [Meowl Soul Container](https://gamebanana.com/mods/652905)

The submissions above are on [GameBanana](https://gamebanana.com/members/5107678).
Catalog mods have separate [GitHub Releases](https://github.com/Predi-i/Deadlock-UI-Mods/releases),
named for each mod. Native updates first arrive in a review PR; merging changed
mod sources into `main` builds their individual releases. The GameBanana
publisher supports reviewed updates and automatic publication of eligible
native base CSS releases, including through a signed-in local browser profile.
Setup and publication checkpoints are described in
[tools/UPDATING.md](tools/UPDATING.md).

## ⚙️ Build & Installation

This repository contains source code. Build a mod into a `.vpk` before installing it.

### Prerequisite

Install [Reduced CSDK 12](https://deadlockmodding.pages.dev/modding-tools/csdk-12) to
`C:\Reduced_CSDK_12`.

### Build

1. Clone or download this repository.
2. Run `tools\build_mod.bat`.
3. Enter the mod's number or name. A partial name or typo works when it
   uniquely identifies a mod. For example, `match histroy v2` selects
   `Match-History-Cards-Redesign_V2`. Add `-f` for a full rebuild.
4. Choose `1` to build in `tools\builds`, `2` to install in the game addons
   folder, or `3` to cancel and return to the mod list.

The builder is based on Deadlock-Mod-Compiler. Keep
`build_mod_helpers.ps1` beside `build_mod.ps1` when copying the tool.
MP3 files under `sounds` are converted automatically to 16-bit PCM WAV in the
temporary content directory before compilation to `.vsnd_c`. FFmpeg must be on
PATH. The source MP3, sample rate and channel count are preserved; unchanged
inputs reuse the generated WAV. Refer to the sound's `.vsnd` path in
`soundevents/*.vsndevts`. Missing FFmpeg, conversion failures and an MP3/WAV pair
with the same path and stem stop the build before packing.
TTF and OTF fonts and supported precompiled resources are staged directly.
Unsupported formats are reported. HTML/JSON/TXT are excluded from the build.
Changed or removed PNG/TGA files requeue texture descriptors, including custom
ones. The builder removes stale staged outputs and checks that every planned
asset exists before packing. Staging is isolated by source checkout.
Packing uses a temporary directory and replacement backups; a failed replacement
attempts rollback. Split-file replacement is not crash-atomic.
Addon installs reuse a slot when the installed index and data archives match
the fingerprints saved at the last successful install. Otherwise the builder
uses the first free slot from `pak01` to `pak99`, including when it encounters
an old name-only assignment. If a slot changes during the build, installation
stops. Remove any older copy of the same mod once you have identified its files.

Offline checks (no compiler, packer or VPK filesystem operations):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/tests/build_mod_regression.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tools/tests/mp3_regression.ps1
```

For a public release build with source comments removed, use `tools\build_mod_strip_comments.bat`
instead. It creates a temporary `*-stripped` folder and leaves the source tree unchanged.

### Build a model mod

Use [Reduced CSDK 13](https://deadlockmodding.pages.dev/modding-tools/csdk-13)
with `tools\build_model.bat`. Select a mod by number or name, then choose
`1` to write `tools\builds\<mod>.vpk`, `2` to install the VPK in the game
addons folder, or `3` to return to the mod list. Use Settings (`0`) to change
the SDK path or save a preferred destination.

Keep the assets at their game-relative paths under `models`, `materials`,
`textures`, `animation`, `animgraphs`, or `particles`. The builder stages
raw dependencies such as DMX and PNG files and keeps resources generated by
the compiler, including textures referenced by materials.

The model builder does a full rebuild each time. If the CSDK 13 installation
lacks `CSDKCfgVPK.exe`, it uses the standalone VPK packer from the CSDK 12
installation configured for `build_mod`.

### Install

Add the resulting `.vpk` to [Deadlock Mod Manager](https://gamebanana.com/tools/20646) or
[Grimoire Mod Manager](https://gamebanana.com/tools/22583), then enable it.

### Package GameBanana releases

Run `tools\package_releases.bat` (Python 3.11+ and the configured CSDK are required).
Enter a date to build published mods with asset changes since that date, or `all`
to build every published mod whose sources are in this repository. Pressing Enter
uses the first day of the current month. Tracked local edits and untracked assets
are included; documentation changes alone do not select a mod. The two top-bar
nickname variants are selected together.

```text
python tools/package_releases.py --since 2026-10-01 --plan
python tools/package_releases.py --since 2026-10-01
python tools/package_releases.py --mods Bridge-Buff-Reminder Parry-Cooldown
```

Each run creates a new folder under `tools/releases` containing individual ZIPs,
VPKs, compiler logs and `release-report.json`. Each ZIP contains a single VPK at
its root. Bridge Buff Reminder is built in five variants: 4:50, 4:45, 4:40, 4:35
and 4:30, using temporary source copies. The original alert setting is preserved.
Batch builds use a full rebuild and the existing compiler's CSDK path; they do
not change its saved settings, install into game addons, restart the game or upload.
A failed build stops the batch and records the failure. Completed archives from
that batch remain available; rerun the command to create a new batch.

## 📜 License & Usage

Unless a file says otherwise (for example, bundled third-party assets), this repository is licensed
under the [Apache License 2.0](LICENSE).
