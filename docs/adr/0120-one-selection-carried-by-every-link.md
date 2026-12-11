# ADR 0120: One selection, carried by every link

- **Status**: Accepted
- **Date**: 2026-12-11

## Context

The period and the filters a reader chose lived in the address of the report
only. The dock's Work and Manage links were bare paths, so a detour through
Work or Skills came back to the default thirty days. The Campaigns and
Observatory links appended the whole query of the page on screen, so one
view's own parameters (`tab`, `sort`, `view`, a view's own `q`) reached pages
where the same name means something else.

The operator asked on 2026-12-11 for one selection, the period first and then
the other filters, that belongs to no single view, crosses every view and
lives in the address. Later stages give Work a time filter, move the period
control into the shell and recompute the scene from the selection; this record
covers the links only.

## Decision

- The selection is four keys of the dashboard search, in their existing forms
  (ADR 0019): `range`, `harness`, `origin`, `machine`. No parameter is renamed
  or added.
- One function, `destinationUrl` in the shell's navigation module, writes
  every link that crosses to another view or to another page of its own view.
  It reads the selection through the dashboard codec and writes it canonically
  on the destination: a default leaves no parameter, a legacy form is
  rewritten. The destination keeps its own query and fragment.
- A view with no use for a key ignores it and keeps it: its own address
  changes are built on its current address or through the same function.
- The views that read the report filters through the dashboard codec (the
  report, Campaigns, Observatory) also hand each other `q`, `filters` and
  `timeCell`, which mean the same thing on each of them. Nothing else crosses
  a view. A switch between the three report views stays what it was: one page,
  whose whole address is kept.
- The session intake (`/work/sessions`) filters on `harness` and `machine`
  parameters of its own: registry keys and machine ids in a comma-separated
  list, where the selection holds the report's labels in the JSON list the
  codec writes. Both stay in its address under the one name, told apart by
  their form. The intake skips the codec's list when it reads its filter and
  keeps it when it writes one; a link leaving the intake carries the codec's
  list only.

## Consequences

- A link's address states the selection, so opening it in a new tab or
  sharing it keeps the period.
- Campaigns and Observatory links no longer carry `tab`, `sort`, `cols` or a
  foreign parameter; coming back to the report from them opens the view's
  default sub-tab and columns.
- The intake does not apply the carried harness or machine: the two
  vocabularies differ, and the Work dataset holds no machine label. Making it
  honour them belongs with Work's time filter.
- Links whose component does not know the page stay bare paths for now: the
  shortcut links to Sources and Sync, "Browse sessions" and "Open task" inside
  Work, the error page's return link, and the redirects of retired Skills
  addresses.

## Rejected alternative

Renaming the intake's two parameters would have kept one meaning per name, at
the price of a new URL form for an existing page and of a second harness
filter that the Work stage has to merge again. Dropping the two keys on the
intake was simpler and lost the selection on one page.

## Evidence

- [Link builder](../../apps/web/src/lib/features/shell/navigation.ts)
- [Selection keys and codec](../../apps/web/src/lib/foundation/navigation/svelte/dashboard-url.ts)
- [Intake filter](../../apps/web/src/lib/features/work/work-attention-model.ts)
- [Browser regression](../../apps/web/e2e/navigation-layout.spec.ts)
