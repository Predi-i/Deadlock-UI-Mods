# Update relevance markers

`mg_ui.js` checks the marker for its embedded version directly from the `main` branch on
`raw.githubusercontent.com`.

- A square PNG means that version is still current. Relevant markers are 64x64.
- To retire a version, replace its marker with `outdated-template.png` (64x8), keeping the
  marker's filename unchanged.
- For a new release, bump `MG_VERSION` and add a square marker with the matching version to
  `main`. Retire the outgoing marker after the new archive is available on GameBanana.

The installed version's marker controls the popup. For example, replacing
`is-1-3-relevant.png` with the wide template prompts players on 1.3 to update.

`mg_update_marker_test.js` also asserts that the marker for the current `MG_VERSION` exists and
classifies as current, so a bump cannot ship without its marker.

The client compares aspect ratio rather than literal dimensions because Panorama UI scaling can
multiply the reported width and height or swap them. Only the deliberately distant square and
very-wide ratio bands are accepted; intermediate shapes are treated as a failed check rather than
as an available update, which prevents malformed or unexpected images from causing a false popup.

`node tools/mg_update_marker_test.js` verifies both templates across simulated UI scales from
50% to 400%, every independent width/height measurement error from -2px to +2px, and swapped
dimensions. It also verifies that an ambiguous 2:1 image is rejected.
