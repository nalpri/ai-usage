# ADR 0114: The Work route stylesheets are a bounded exception to Panda styling

- **Status**: Guidance in [development](../development.md#implementation-choices) (2026-12-12)
- **Date**: 2026-12-07

## Context

The web app styles its components with Panda `css()`, through the design
system's primitives and recipes; `removeUnusedTokens` prunes every theme token
no extracted style reads, and `tools/check-theme-token-references.ts` (run by
`bun run check` in `apps/web`) refuses a runtime source that reaches a theme
token any other way.

The Work route is the one exception, and nothing recorded it. Six plain
stylesheets live under `apps/web/src/lib/features/work`, 3,965 lines on
2026-12-07:

| Stylesheet | Lines | Imported by |
|---|---:|---|
| `threads/work-threads.css` | 1,846 | `work-threads-page.svelte` |
| `timeline/work-timeline.css` | 790 | `timeline/work-timeline-view.svelte` |
| `threads/work-thread-pilot.css` | 500 | `work-threads-page.svelte`, `threads/work-thread-pilot.svelte` |
| `threads/work-session-cascade.css` | 391 | `threads/work-session-cascade.svelte` |
| `disk/work-disk.css` | 307 | `disk/work-disk-table.svelte` |
| `threads/work-task-pane.css` | 131 | `work-threads-page.svelte` |

They declare 214 distinct class selectors with the `wt-` and `wtl-` prefixes,
used by 21 of the 39 Svelte components under `features/work` (fixtures
included) and by no component outside it. They read the theme only through
`--wt-*` custom properties that the extracted `threadSurface` style
(`threads/work-thread-styles.ts`) sets from Panda tokens, so the pruned
palette stays the one source of colour; the aliases are declared as
app-local custom properties in `tools/check-theme-token-references.ts`.

Without a written rule, each change to Work had to guess whether to extend the
`wt-*` classes or write Panda styles, and the exception could spread to other
routes one class at a time.

## Decision

1. **The six Work stylesheets are an accepted, bounded exception to Panda
   styling.** They read theme values only through the `--wt-*` aliases set by
   `threadSurface`; a stylesheet never names a theme token or a raw colour
   that a token already owns.
2. **The exception does not grow.** No new plain stylesheet, and no new `wt-*`
   or `wtl-*` class outside `apps/web/src/lib/features/work`. A new Work
   component is styled with Panda `css()`.
3. **Convergence happens only on rework.** A Work view moves to Panda when it
   is reworked for another reason; there is no standalone migration. Deleting
   a stylesheet also deletes its imports, every `--wt-*` alias left without a
   reader in `threadSurface`, and that alias's entry in
   `tools/check-theme-token-references.ts`.

## Rejected alternatives

- **A big-bang migration to Panda.** Large effort and a visual-regression risk
  across every Work view, with no benefit a reader of Work would notice.
- **The status quo without a record.** Agents and contributors keep extending
  `wt-*` because nothing says not to.

## Consequences

- A reviewer rejects a new plain stylesheet, or a new `wt-*`/`wtl-*` class
  outside `features/work`, by pointing at this record.
- The 3,965 lines shrink only as Work views are reworked; this record names
  no deadline.
