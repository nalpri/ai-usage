# Future Work

Global backlog for known follow-ups that should survive individual refactor logs.

## Report Data Architecture

- Preserve the delivered compatibility split: the served app reads exact immutable revisions through focused Overview, Breakdown, bounded-support, Session page, campaign, and neighbor queries, while compatible CLI consumers retain the complete `UsageReportPayload` path.
- Continue deepening served report surfaces into bounded, destination-specific queries with canonical request fingerprints; do not make the full compatibility payload the live refresh protocol again.
- Keep quota refresh on the usage-engine command seam and quota reads/rendering on the read-only durable-observation seam; do not restore a report-data one-shot port.

## Report UI Models

- Keep adding pure model tests when dashboard or overview calculations change.

## Manual Transfer

- Improve `/sync` file import review with clearer bundle identity, generated-at, row-count, and conflict summaries before the user confirms a bounded import.
- Consider a documented encrypted-file workflow for users whose existing file-transfer tools do not already protect merge bundles at rest.
- Keep transfer explicit and file-based. Machine discovery, non-loopback listeners, and background publication stay excluded; the connected platform and its outbound Device replication were removed (plan 120, ADR 0084).

## Skill Management

- Add safe adoption/import flows for unmanaged target skills once the core source scan, diagnostics, and reconciliation flows have settled.
- Add a git-diff view for the `SKILL.md` editor after the bounded editor flow has real use.
- Add editing for non-`SKILL.md` skill files only after there is a clear safety model for reference files and scripts.
- Add per-target reconcile actions if operators need more granular control than skill-level reconcile.
- Revisit disabled default target locations for Cursor and GitHub Copilot after real local use verifies their system skill paths.

## Design System

- Defer Drawer/Tabs out of the Sessions initial preload only after Popover (or its Ark focus-trap dependency) is no longer shared with Drawer on the table path. Plan 071 measured a +2.13 KiB initial gzip regression for a naive split; see `docs/performance/web-session-optimization.md`.

## Web Session Performance

- Keyset pagination for session pages needs a separate ADR: Plan 071 removed CTE rebuild cost via exact-revision projection materialization; further OFFSET elimination would change the public cursor contract.
- Revisit direct Sessions/Breakdown SSR shells only with fresh traces showing ≥10% usable-render gain without growing Overview initial gzip by more than 5 KiB.

## Tooling And Generated Files

- Revisit direct `bun --filter @ai-usage/design-system build` calls in `apps/web` scripts if all local workflows move through `turbo run`.
- Keep `docs/generated-tooling-ownership.md` updated when Panda, SvelteKit, Vite, the Bun adapter, or Turbo generated outputs change.

## Dashboard And Product

Ideas captured during product brainstorming. Guiding constraints: the dashboard
already shows many numbers, so hierarchize ruthlessly and prefer inductive /
on-hover explanation over adding always-visible figures; sources are
heterogeneous, so carry data limitations per-metric, never as a single global
"data quality" flag. The leverage metric is the emotional hook but is imprecise
(ignores subscription cost, mixes pro/perso usage, has lossy data) — do not
over-emphasize it or build ROI/break-even features on top of it.

- "Wrapped"-style shareable report: a celebratory PNG/PDF recap of a period.
  The app's thesis is "if I had to pay API rates, how impossible would it be" —
  frame the recap around that, not ROI optimization.
- Filter-aware period-over-period comparison exists for the API value and
  processed tokens: the same aggregation over the previous equal-length window
  under the *current* filter set (`dashboard-model.ts`), with a typed reason
  whenever no percentage can be shown. Whether the previous window was recorded
  is judged from the revision's unfiltered history (the bootstrap support's date
  domain), or from the filtered harness's own history under a harness filter
  alone; the first match of any other filter never reads as unrecorded history.
  Still open, each needing the Overview contract (the report-core projection and
  its SQLite twin) rather than a browser workaround: a harness whose history
  starts after the previous window is not detected, because the contract carries
  no per-harness first recorded activity; the comparison models no such outcome
  today, and a harness filter combined with another filter falls back to the
  history of every harness. Token metrics cannot carry a partial-counter caveat
  until the summary counts those sessions (`processedTokensReading` is always
  complete). A machine whose history starts late has the same blind spot as a
  harness. The previous window is the selection's span in milliseconds moved
  back, as the server defines it, and is labelled with local dates; across a
  daylight-saving change a day is not 24 hours, so the label can straddle two
  local days (Today's previous window can read e.g. "Oct 23 – Oct 24"). Fixing it
  means calendar-day windows in the projection and the browser alike, not a
  browser relabel. Sparklines were left out: the Activity timeline already shows
  the trend. Keep surfacing a delta only where it changes a decision, with the
  full explanation on demand.
- Universal drill-down: clicking a Rhythm day, a Model-migration band, or a
  Session-shape point applies the corresponding filter and scrolls to the session
  list. The filter bar already supports title/project/model.
- Outlier sessions framed as *ambitious work*, not "runaway": the top-right of the
  Session-shape scatter (long + expensive) usually means planning-heavy /
  orchestrator-driven efforts. Highlight them as a positive signal worth inspecting.
- Per-metric provenance/limitations: instead of a global completeness badge, let
  individual columns/cards carry their own caveats (partial Cursor counters,
  ambiguous reconciliation, usage-unavailable sessions) where they apply.
- The Project → Campaign → Session timeline uses bounded full-campaign chronology
  summaries on existing Session pages and loads the selected hierarchy on demand.
  If historical interval-overlap discovery becomes necessary, add an explicit
  query contract rather than changing the report's shared recorded-activity
  period semantics implicitly.
- Campaign outcomes: surface recorded repository/branch/commit/PR facts without
  interpreting a mentioned commit as produced work or a recorded PR as merged.
- Timeline charts now collapse additive tails beyond 12 categories into a
  non-filterable `Other` series while retaining its member keys in the UI model.
  Add an explicit expand/drill-down interaction only if users need to inspect
  those members directly; do not turn `Other` into an exact dimension filter.
- Add saved dashboard views only if URL-backed state is insufficient in real
  use. A saved view needs naming, overwrite/delete behavior, schema migration,
  and a clear distinction from a shareable URL before local persistence is
  justified.
- Further split the root report bundle only when HTTP route loading remains
  well-covered; Plan 007 intentionally splits server-only Skills and `/sync`
  file-transfer components and keeps `/` intact.

## Session Linking And Titles

- Codex parent-link propagation now exists through `parentSourceSessionId` on
  `UsageRow.source`, and report normalization derives `rootSourceSessionId` via
  `packages/report-core/src/session-lineage.ts`. `/campaigns` now displays the
  canonical grouping with nested chronology and session drill-down, including
  paged campaigns, standalone sessions, and unresolved parent links.
- Claude Code remains harness-asymmetric: use parent metadata when observed;
  the in-file `isSidechain` flag and `agent-*` convention alone do not establish
  a parent. The Agent Map identifies unavailable or undeclared parents locally.
- Titles are already extracted per harness (Claude `ai-title` event, Codex
  `threads.title`, OpenCode `session.title`, Cursor `composerData.name`) and
  shown in Top Sessions. Campaigns reuses these published labels and existing
  local campaign names, and gives generic child labels explicit parent context.
  No new `firstPrompt` field is propagated into revisions or portable exports.

## MCP

- OpenCode registration into configurations it refuses today.
  Problem: the `opencode` mode of `apps/mcp/src/register.ts` rewrites strict
  JSON only. It refuses a document with comments or trailing commas, and a
  symlinked file is refused before it is read.
  Impact: those operators merge the printed `mcp.servers` entry by hand, and a
  declaratively managed (symlinked) configuration that already holds the entry
  is still answered with a refusal instead of `unchanged`.
  Acceptance: a comment-preserving edit of JSONC documents, and a read-only
  answer for symlinked targets, under the same lock, identity and
  unmanaged-entry refusal rules.
