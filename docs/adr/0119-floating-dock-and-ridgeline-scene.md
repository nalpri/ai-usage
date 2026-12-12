# ADR 0119: The shell navigates through a floating dock and, in the dark scheme, sits on a ridgeline scene

- **Status**: Accepted, amended by 0121 (section 3's "It is static" clause, section 4 and the motion half of "Open")
- **Date**: 2026-12-10

## Context

The operator's review of the refreshed interface (ADR 0115, PR #193) was that
it still read flat and monochrome. A throwaway prototype ran on real data over
four rounds and compared six backdrops and three navigation shapes on every
route. The verdicts were: depth and perspective are wanted; the edge-anchored
sidebar cancels them; a top navigation is not wanted; a perspective line grid
gives depth but reads cheap; the ridgeline scene behind a floating dock is the
direction.

Before this record the desktop navigation had two forms, a 56px icon band
between `md` and `xl` and a 216px labelled rail from `xl`, both opaque and
anchored to the left edge. Every surface was an opaque token, and the only
decoration was the contour atmosphere drawn inside the page header in both
schemes.

## Decision

### 1. One floating icon dock from `md`

From `md` (768px) the desktop navigation is a single form at every width: the
icon band, detached from the edge. It is 56px wide, 14px from the left edge,
vertically centred, with its own border, radius and shadow, and the page
shows around it. Content is offset by 84px. The 216px labelled rail is
retired. Destinations, landmark, accessible names, focus order, 44px targets
and the hover/focus labels are those of the former icon band; the rail that
ADR 0084 counts destinations for is this dock. The mobile bottom bar is
unchanged.

The dock adapts to short viewports in three tiers, chosen by height media
queries derived from its measured height: full; compact (brand mark visually
hidden, quota rings without their percentage text, values still in the
flyout and in the accessible names); and, only when the compact dock does
not fit either, in the document at the top of the page, where the page's own
scroll reaches all of it. An inner scrolling region was rejected because any
overflow container clips the hover labels and the quota flyout.

### 2. A night palette and glass panels in the dark scheme

The dark values of `canvas`, `surface`, `surfaceMuted`/`controlDefault`,
`track`, `line` and `shadows.card` move to a violet night. Light values are
unchanged and pinned by test.

`surface` stays opaque: popovers, menus, dialogs, drawers, sticky headers and
the mobile bar read it and need no special case. A separate token,
`surfaceGlass`, is the fill of panels (`panel`, `panelLg`, `groupPanel`,
`metricTile`, `recordCard`) in the dark scheme, with a backdrop blur and a
top sheen. Panels fall back to the opaque `surface` with no blur under
`prefers-reduced-transparency: reduce`, forced colours and print.

A component says "dark" only through the preset's `darkScheme` condition
(the operating system is dark and the theme is not pinned light, or the
theme is pinned dark). A bare `[data-theme=dark]` condition is wrong: the
theme controller removes the attribute when the chosen theme equals the
system's.

### 3. A ridgeline scene behind the shell, dark scheme only

In the dark scheme a decorative scene is mounted once at shell level, behind
the top bar and the page head, fading out below the head: rows of ridgelines
in perspective, each hiding the rows behind it, on a night glow with a faint
static grain. It replaces the contour atmosphere, which remains the light
scheme's decoration (this narrows the "ambient contour atmosphere" of
ADR 0115 to the light scheme).

- It is decoration: `aria-hidden`, out of the accessibility tree, inert to
  pointer events, not displayed in print or forced colours, and it does no
  canvas work while it is not displayed.
- It is static: painted on mount, navigation, resize, theme change and data
  change. There is no animation loop.
- Its colours come from semantic tokens (`canvas`, `scene.line`,
  `scene.crest`, `scene.range`, `scene.glow`) read as computed styles of the
  scene element. Source code names no theme variable and no raw colour.
- Text stays legible by construction and by test: ridgelines are erased
  around every text run and control that sits straight on the scene (all
  ancestors transparent up to the shell content). Automated contrast rules
  cannot evaluate text over a canvas, so the browser suite measures the
  worst-case contrast of head and top-bar text against the painted pixels.
- The scene element carries a deterministic paint signal that tests wait on.

The scene lives in a pure model (projection, terrain, range, free-gap
detection, clearing boxes, seeded grain) with unit tests, and a component
that measures and paints.

### 4. The green range is the last thirty days of sessions

Where the page head has a free stretch of at least 220px, the nearest ridges
rise into a green range: one value per local day for the thirty days ending
on the day the current report revision was generated, each day as a share of
the busiest day. The measure is sessions per day, a plain count, so no
price-provenance qualifier applies (ADR 0015, ADR 0016).

The shell renders on every route, so the range has its own read,
`report.activityRange`: a GET with empty input on the current revision,
reusing the day aggregate the Overview is built from (ADR 0018), cached
under the `current-alias-swr` policy and invalidated on publication
(ADR 0076). The anchor day is taken from SQLite's clock, the one the day
aggregate groups by, never from the JavaScript clock. Failures stay typed in
the read; the shell draws no range when there is no data, the read fails or
the runtime is the demo, and shows no error region for it.

## Consequences

- The preset gains `surfaceGlass`, `scene.*`, and the `darkScheme` and
  `reducedTransparency` conditions; its hash is re-pinned, and contrast
  tests composite the glass fill over the canvas.
- Dark `track` and `line` sit closer to `surface` than before.
- Linux visual references that include the navigation, the dark scheme or
  the 1440px atmosphere crops change and are regenerated from CI artifacts
  (ADR 0006).
- The first load grows by the scene's code; the closure delta rule of
  ADR 0105 applies.

## Open

A scene for the light scheme, and any motion in the scene, are not decided.
Both need the operator's verdict on real captures first.

## Rejected alternatives

- **Top navigation, or keeping the edge-anchored rail.** Both were shown on
  real data and refused by the operator.
- **A perspective line grid, and the other scenes of the prototype.** The
  grid read cheap; the operator chose the ridgelines over the alternatives.
- **Making `surface` translucent.** Every floating layer reads `surface` and
  would have turned translucent with it.
- **Drawing the scene in the page header's decoration slot.** The scene
  extends above and below the header and behind the dock; an overflowing
  decoration would paint over the header's siblings.
- **Feeding the range from the Overview chart or from
  `report.focusedOverview`.** The first exists on one route only; the second
  needs a revision and the bootstrap, assembles the whole Overview, and
  would change the per-route request counts the browser suite pins.

## Evidence

- `packages/design-system/src/preset.test.ts`, `components/panel.test.ts`:
  light values pinned, glass contrast, panel fallbacks.
- `apps/web/e2e/shell-rail-geometry.spec.ts`,
  `shell-dock-short-viewport.spec.ts`, `navigation-layout.spec.ts`: dock
  geometry, tiers, targets and labels.
- `apps/web/src/lib/features/shell/ridgeline-scene.test.ts`,
  `apps/web/e2e/shell-scene.spec.ts`: scene model, guards, paint signal and
  measured legibility.
- `packages/usage-store/src/served-report-activity-range.test.ts`,
  `packages/web-contract/src/report.test.ts`,
  `apps/web/src/lib/query/options/activity-range.test.ts`: the read, its
  contract and its policy.
