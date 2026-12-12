# ADR 0115: The preset owns closed design-token scales

- **Status**: Accepted
- **Date**: 2026-12-08

The [current token check](../../tools/check-design-token-usage.ts) derives scales
from the preset. The hash described below belonged to the original rollout.

## Context

The audit of 2026-12-08 found the colour system mature (semantic dual-scheme
tokens, no raw hex in the web app) but every other dimension unowned: the
preset declared only fonts, three radii and two shadows, and spacing,
font sizes, weights, breakpoints and stacking came from Panda's preset
defaults in silence. Call sites wrote raw pixel strings, producing 82
distinct spacing values, 16 font sizes and 10 font weights across the app
and the design system itself, with two competing page-header recipes and
per-feature button, pill and card variants. The result read as locally
reasonable and globally unfinished.

## Decision

The preset (`packages/design-system/src/preset.ts`) owns closed scales:

- **Spacing**: Panda's numeric scale (0.25rem steps) redeclared explicitly.
  Utilities reference step keys; raw pixel strings are migration debt.
- **Type**: named `fontSizes` (micro → display), a closed `fontWeights` set
  (400/500/550/600/700), and `textStyles` for the recurring roles
  (`display`, `sectionTitle`, `bodySm`, `caption` added to `eyebrow`,
  `label`, `numeric`). The page heading is the measured 30px/42px at
  weight 450 recipe every route already renders; weight 450 exists only
  there. The earlier 36px `title` recipe in `components/layout.ts` is
  superseded by `display` and is retired when the page header moves into
  the design system.
- **Radii**: a closed scale `xs 4px, sm 8px, md 12px, lg 16px, xl 24px,
  full`. Data-visualisation cells use `xs`; a dedicated token is created
  only with capture evidence, never an ad-hoc pixel.
- **Elevation and stacking**: `card`, `overlay`, `popover`, `modal`
  shadows and a named z-index scale (`content` → `toast`).
- **Breakpoints**: declared in the preset (`sm` 640px → `2xl` 1536px) with
  the mobile-first usage rule recorded in the package README. The screen
  scoping for print is unchanged.

`tools/check-design-token-usage.ts` measures raw authored values per
category. It runs in report mode in `bun run lint` (failing only on raw hex
colours in the web app, of which there are none) while usages migrate to
the scales; `--strict` fails on every off-scale value and becomes the
default once the migration completes. Values derived from data at runtime
(`calc()`, `env()`, percentages, CSS variables) are not drift and are
exempt; new exceptions are named in this record, not added silently.

Containment follows the rule already stated in `components/panel.ts`: a
shadowed card is for surfaces the operator acts on (interactive charts,
tables, forms, alerts, overlays); reading sections are flat hairline
sections. The per-route classification is recorded with the migration.

## Consequences

New visual values must extend a scale (with the preset hash re-pinned) or
be recorded here as exceptions. Features stop redefining button, pill,
card and header recipes locally; the design system components that replace
them land on these scales. Existing rendered values are preserved by the
first step: the scales encode the dominant current values before any
migration changes a pixel.

## Rejected alternative

Leaving the scales inherited from Panda's presets and fixing drift by
convention was rejected: an audit can measure drift but cannot prevent it,
and the inherited radii/breakpoints were already being mistaken for
design-system choices.

## Evidence

`packages/design-system/src/preset.ts` and `preset.test.ts` (hash-pinned),
`tools/check-design-token-usage.ts`, ADR 0013 (compact-visual geometry this
record does not change), ADR 0114 (the Work stylesheets exception, which
keeps reading theme tokens only through its aliases).

## Implementation note (2026-12-08)

The harmonisation lots that followed this record also retired the
`./report` entrypoint into `./svelte` (one public Svelte surface), and
deliberately did **not** migrate the session/skill detail drawers onto the
Ark-based DS Drawer: both are feature-managed panels with their own
tested focus and Escape choreography (including nesting over the discard
alertdialogs), so they keep their controllers and consume the token
scales (`overlay` shadow, semantic colours) instead. The two discard
dialogs likewise keep their controllers; their raw shadows and magic
z-index moved to the `modal` tokens. The Work threads lanes header also
moved onto the shared workspace header on 2026-12-08, ambient contour
atmosphere included (the decision keeps the atmosphere on `/work`, as
`/work/sessions` already had it); report progress stays absent there.
