# Match History Cards Redesign V2

Redesigns the profile's large/mini history cards and the full history cards using 44 hero sets. Use this folder as a separate mod; V1 and V2 replace the same native layouts, so install one of them.

## Replacing artwork

For an existing hero, replace the PNG with the same filename. For Abrams:

| Artwork | File | Canvas |
| --- | --- | --- |
| Large hero | `panorama/images/match_cards_v2/heroes/abrams.png` | 550 Р“вЂ” 272 |
| Mini hero | `panorama/images/match_cards_v2/mini/abrams.png` | 120 Р“вЂ” 264 |
| Name graphic | `panorama/images/match_cards_v2/signs/abrams.png` | 550 Р“вЂ” 272 |

Keep the full transparent canvas: its margins determine positioning. No per-hero JS switches, result variants or suffixes are needed. Shared backgrounds and plaques are in `panorama/images/match_cards_v2/ui`; each file also retains its full canvas. Recompile/repack through your normal mod compiler after replacing PNGs.

Only adding a previously unsupported hero needs a new numeric ID entry in the `heroes` table in `panorama/scripts/match_cards_v2.js`, alongside its three PNGs. Ordinary art replacements do not change that table. An unsupported ID keeps the native portrait/name.

## Layout and updating

The native footprint stays 275 Р“вЂ” 136 for large cards and 60 Р“вЂ” 132 for mini cards. Art and supplied text measurements are at 2Р“вЂ” resolution; CSS positions and font sizes are half those measurements. Mini result text therefore has a native 60 Р“вЂ” 18.5 area at y=22.5, Radiance Bold 18, equivalent to the requested 120 Р“вЂ” 37 area at y=45 and size 36.

Native classes and dialog bindings own outcome, mode, duration, date, net worth and Street Brawl score. `WIN`, `LOSS`, `NOT SCORED` / mini `NS` are deliberately English. Street Brawl uses team score and average round duration; other modes use net worth and match duration.

Both profile sizes and the full history use the large/small match-history layouts. Each card reads its own `hero_id`, falling back to its own native portrait when the numeric binding is unavailable. Native card texture names can differ from artwork filenames, for example `bookworm_card` maps to Paige. Shared native textures require a numeric ID. An unsupported hero keeps the native portrait and, on large cards, its name.

The script schedules an immediate first pass and checks the card every 0.25 seconds while its page is visible, covering late hero data and card reuse. Only the hero art and large-card name graphic use `SetImage`. CSS chooses backgrounds and plaques from the native outcome and Street Brawl classes. Hero art uses full-canvas Images with aspect-preserving scaling.

The profile reserves 136px for the history row. Its first large card also clips the mini viewport to complete 60px frames, using the native width that controls population. The clip ends at 415px on the default viewport and 345px on the 360px 16:10 viewport. Each mini updates through its own layout script.

Text areas preserve intrinsic label height and use horizontal centering. Mini result labels use the bundled RadianceCards font with a 2px WIN offset.

## Offline checks

Run from this folder:

```powershell
node tests/runtime.cjs
python tests/layout.py
python tools/verify_layout.py --output "$env:TEMP/match-cards-v2-preview"
```

The tools require Python and Pillow. The pixel comparison also requires installed `radiance-bold.otf`, `radiance-semibold.otf`, `valveoracle-semibold.ttf`. Use `--fonts PATH` for a different font directory. `tests/layout.py` also rejects replacing the profile page and unsafe squishing/cropping rules.

It reads the shipped CSS and native shared-style snapshot, checks exact geometry/colors/fonts, XML and asset coverage, and exports:

- `comparison.png`: supplied reference on the left, offline rendering on the right;
- per-card renders, rectangle overlays and amplified pixel differences;
- `report.json`: field coordinates, text ink bounds/center differences and RGB error measurements.

To compare an actual 2Р“вЂ” card screenshot:

```powershell
python tools/verify_layout.py --output "$env:TEMP/match-cards-check" --case large_loss_nurse_harrow --screenshot screenshot.png
```

For a source-resolution screenshot, add `--crop X,Y,550,272` (mini: `X,Y,120,264`). Fixture text/data must match for a meaningful text diff. Overlong fixture text is rejected; the offline renderer never reduces its font size to conceal overflow.

For an actual game card at any UI scale, use the capture tool with its real crop dimensions and displayed values:

```powershell
python tools/compare_capture.py --screenshot screenshot.png --crop 23,54,275,132 --hero warden --state win --brawl --duration "2:56 AVG" --score "3-0" --date "7/11/2026 00:49" --output "$env:TEMP/match-cards-capture"
```

It scales uniformly by width, reports a height error, and marks missing rows in magenta. A 275Г—132 capture stays 550Г—264; it is never stretched into the expected 550Г—272. Use `--mini` for mini cards. The expected fonts are still an offline approximation, not a rendering guarantee.

To audit actual native geometry without a screenshot:

```powershell
python tools/compare_capture.py --native-log console.log --output "$env:TEMP/match-cards-native"
```

It reads the latest `[MCV2_NATIVE_LAYOUT]` capture and rejects it if incomplete, checks large text-area bounds, intrinsic Label centers and visible mini frames, and writes `native_report.json`. A missing capture, full-width outcome Label or compressed/partial mini fails the check. This measures panel bounds only: selected font, glyph alignment and rendered pixels still require the native screenshot/inspector. `tests/reference/native_layout_before.jsonl` preserves the relevant measurements from the failing capture; the auditor must reject it.

The written text specifications take precedence where the illustrations differ in color. Two supplied large illustrations combine Street Brawl labels with a souls plaque; the fixture renderer reproduces that illustrative combination, while runtime follows the actual mode. Mini examples use Solomon, Nurse Harrow and Rat King. The desktop mini art has measurable color differences from the reference exports; the supplied assets are retained unchanged.

This is a limited CSS geometry reader and Pillow renderer, not the Panorama engine. `PASS` means source assertions passed; pixel residuals are reported, not silently accepted as an exact match. Native glyph metrics, rasterization, UI scale, data delivery and FPS require an in-game check after compilation/repack. The runtime check exercises reuse, delayed binding, replacement, unknown IDs and observation costs; it does not establish native event delivery or frame time.

Native templates and portrait aliases were checked against GameTracking-Deadlock commit `8e7a86aa`. The profile and full-history routes were confirmed in Panorama Debugger.
