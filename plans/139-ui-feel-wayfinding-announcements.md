# Plan 139: Give the web a pressed state, steady timing, one name per destination, reachable provenance and announced updates

> **Executor instructions**: This plan is six independent packets (A–F). Execute
> one packet per branch, in an order allowed by "Packet status" below. Run every
> verification command and confirm the expected result before moving on. If a
> STOP condition occurs, stop and report; do not improvise. When a packet is
> done, update this plan's status row in `plans/README.md` (unless a reviewer
> dispatched you and told you they maintain the index).
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/design-system/src apps/web/src/lib/features/shell apps/web/src/lib/features/sessions/table apps/web/src/lib/features/report apps/web/src/lib/features/work apps/web/src/lib/features/skills/management apps/web/src/lib/features/sync apps/web/src/lib/features/delegation/save-notice.svelte apps/web/src/lib/features/campaigns/campaigns-page.svelte apps/web/src/lib/features/observatory/observatory-page.svelte apps/web/src/lib/foundation apps/web/src/routes apps/web/e2e docs/adr`
> Plans 137 and 138 are expected to change some of these paths before packet E
> runs (see "Depends on"). For every packet, re-locate each excerpt below by
> symbol name; if the code a step rewrites no longer matches the excerpt, STOP.

## Status

- **Priority**: P3
- **Effort**: M overall (A: S, B: M, C: M, D: M, E: M, F: S)
- **Risk**: LOW–MED (no data, store or contract change; visible copy and
  timing change; one Operator decision on Work naming)
- **Depends on**: none for A, B, D, F. Packet C: none, but its Work naming step
  waits for the Operator decision below. Packet E: plans
  `137-work-read-one-snapshot-one-seam.md` (Work RPC failure channels, DEBT-02,
  rework `work-thread-detail.svelte`) and `138-web-states-tell-the-truth.md`
  (Retry, `createMutation` and freshness rework in Sync, Delegation, Skills and
  `report-freshness.svelte`) must be merged first, because E rewrites the same
  notice and freshness markup. Plan 138's own order is its packets A–G, then
  plan 137, then its packets E4, H and K; E runs after all of them. Step C6
  runs after plan 138's packet F.
- **Category**: UX (feel, wayfinding, accessibility)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The web report is fast, but several cheap signals are missing or contradict
each other. No control shows that it was pressed; the top progress bar flashes
on 120–210 ms requests that the neighbouring dimming deliberately ignores;
selecting a session title to copy it opens the drawer; the report filter
navigates and refetches on every keystroke; each arrow key on a range brush
writes a history entry and reloads the report. Every destination except three
is titled "ai-usage report" in the tab, the breadcrumb says "Workspace" for half
of them, the rail's "Work" opens a page titled "My work" while "Work" is another
page, Observatory wears the Overview icon in the icon rail used daily between
768 and 1279 px, and `↗` means four different things. API-value provenance
("lower bound", "unknown price") on Overview and Analysis sits in native
`title=` attributes that keyboard and touch users never reach. Three notice
implementations behave differently, focus is dropped after a machine rename, and
an in-place report update changes the "Data as of" time silently. Work also
carries a second style system nobody decided on. Each fix is small; together
they make the app say the same thing everywhere.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| P12, K33 (1) | No pressed (`:active`) state on any control | A1 | re-read; confirmed: zero `:active`/`_active` rules in `apps/web/src` and `packages/design-system/src` (the only matches are `:active-view-transition-type` in `apps/web/src/index.css:91,94`) |
| P12, K33 (2) | Top progress bar has no entry delay | A2 | re-read; confirmed `report-progress.svelte:8-10` renders on `pending` at once while `report-region.svelte:20` delays the dimming 180 ms |
| P12, K33 (3) | A session row opens the drawer on any click, including a text selection | B1 | re-read; confirmed `session-table.svelte:624` |
| K33 (4) | The report filter navigates and refetches per keystroke | B2 | re-read; confirmed `filter-bar.svelte:56-59,95` |
| K33 (5) | Each brush arrow key commits a range (history entry + reload) | B3 | re-read; confirmed in the shared state machine `time-range-control-state.ts:321-324`, which affects three brushes, not one |
| K34 + SF | Shared document title; "Workspace" breadcrumb fallback | C1, C2 | re-read; confirmed `routes/+layout.svelte:19-21`, `app-shell.svelte:72-78` |
| K38 (handed over by plan 138) | Sessions and Analysis empty states do not name the active period | C6 | re-read; a formatter exists (`report-range-model.ts:108`), reused |
| K34 | "Work" in the rail vs "My work" page title | C3 (Operator decision 1) | re-read; confirmed `work-threads-page.svelte:480,550`, `work-page.svelte:278,284` |
| K34 | Observatory reuses the Overview icon | C4 | re-read; confirmed `app-navigation.svelte:546`, `navigation.ts:109` |
| K34 | The arrow glyph `↗` has several meanings | C5 | re-read; corrected: four meanings, not three (drawer, day jump, in-app link, external link) |
| K35 | Provenance in native `title=` attributes (~165) | D1 | re-read; corrected: 165 is every `title=` in `.svelte` files; the provenance ones are the API-value explanations on Overview and Analysis, listed in D1 |
| K35 | Work coverage line shows every qualifier | D2 | re-read; confirmed `work-coverage-line.svelte:43-118` |
| K36 | Three unrelated notice implementations | E1 | re-read; corrected: the design system already exports `banner`/`bannerOk`/`bannerError` class names (`packages/design-system/src/components/status.ts:44-60`) but no notice component |
| K36 | Focus lost after a machine rename | E2 | re-read; confirmed `machine-label-editor.svelte:41-43,47-53` |
| K36 | In-place report updates are not announced | E3 | re-read; confirmed `report-freshness.svelte:34-37` (no live region on the time) |
| DEBT-11 | Work has a second style system with no written decision | F | re-read; confirmed 6 stylesheets, 3,965 lines, 19 of 39 Work components (fixtures included) use `wt-*` classes. The second-pass report numbers this item DEBT-12 |

## Packet status

| Packet | What | Status |
|---|---|---|
| A | Pressed state in the button recipes; entry delay on the progress bar | MERGED to main as #163 (`7aafe056`, 2026-12-07) |
| B | Interaction timing: selection guard, debounced report filter, one commit per brush keyboard series | MERGED to main as #163 (`7aafe056`, 2026-12-07), with a follow-up as #178 (`190282c6`, 2026-12-07) |
| C | One destination table for tab title and breadcrumb; Work naming; Observatory icon; one meaning per arrow glyph | MERGED to main (shell part) as #163 (`7aafe056`, 2026-12-07), (Work part) as #189 (`ac54b215`, 2026-12-07) and (later part) as #217 (`9443de49`, 2026-12-10) |
| D | API-value provenance through the existing marker; fold the Work coverage line | MERGED to main as #163 (`7aafe056`, 2026-12-07) |
| E | One notice primitive; focus after rename; announce in-place report updates | MERGED to main (part a) as #207 (`6fd9d934`, 2026-12-10) and (part b) as #226 (`710efe47`, 2026-12-10) |
| F | ADR recording the Work stylesheet exception | MERGED to main as #163 (`7aafe056`, 2026-12-07) |

Parallelism and shared files:

- A, B and F touch disjoint files and may run in parallel with anything.
- C and D both edit `apps/web/src/lib/features/report/overview/records.svelte`
  (C: glyph, D: `title=`). Run them one after the other (C first).
- C and E both edit `apps/web/src/lib/features/work/threads/work-thread-detail.svelte`
  (C: external-link glyph, E: toast). Run C before E.
- B edits `apps/web/src/lib/features/work/attention/work-attention-board.svelte`;
  no other packet does. B also edits `session-table.svelte` (row `onclick`,
  around `:624`), which plan 138 edits elsewhere (empty-state block around
  `:486-495`); whichever lands second re-locates by symbol, no ordering needed.

## Constraints that apply to every packet

- Contract-first browser boundary (ADR 0076): no packet adds a server import to
  browser code or a new RPC. Everything here is presentation.
- Keyboard/AT equivalence is an accepted decision (ADR 0013, "shared
  navigation, contrast, narrow layouts and reduced motion follow one
  accessibility contract, so mouse, touch, keyboard and assistive-technology
  users reach equivalent behaviour"). axe runs in e2e; a new axe violation is a
  failure, not a waiver.
- Product thesis and presentation rules (`CONTEXT.md`, accepted Atelier
  direction): `$` is an estimated API-equivalent value, never a bill;
  provenance is per metric, never a global data-quality flag; hierarchise, do
  not drown. Never show unknown as zero.
- Biome caps cognitive complexity at 20 and non-test files at 1,000 lines. Do
  not add a `legacy, plan 127` suppression. `apps/web/src/lib/features/work/work-attention-model.ts`
  is already 1,036 lines: add nothing to it.
- Extend before adding. Every new module or export below states why no
  existing one fits.
- The design-system export checker (`tools/check-design-export-consumers.ts`,
  run by `bun run lint`) fails when a semantic style export loses its last
  consumer: delete an export you leave unused.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Format and autofix before committing | `bun x ultracite fix` | exit 0 |
| Fast static check | `bun run check` | exit 0 |
| Lint (Biome restrictions, boundary and design-export checkers) | `bun run lint` | exit 0 |
| Typecheck (svelte-check + native tsc) | `bun run typecheck` | exit 0 |
| All unit tests | `bun run test` | exit 0 |
| Build | `bun run build` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |
| Prepare the web package once (generated Panda output) | `bun --filter @ai-usage/design-system build && bun run --cwd apps/web dev:prepare` | exit 0 |
| One web unit test file (after the prepare step) | `cd apps/web && bun test src/lib/<path>.test.ts` | pass |
| One design-system test file | `bun --filter @ai-usage/design-system build && cd packages/design-system && bun test src/<path>.test.ts` | pass |
| Design-system browser fixtures | `bun run --cwd packages/design-system test:browser` | exit 0 |
| One e2e spec (default config, dev server on fixed port 4174; after the prepare step) | `cd apps/web && bun --bun playwright test e2e/<spec>.ts` | pass |
| Whole default e2e suite | `bun run test:e2e` | pass |
| Production-build scale spec used by packet E3 | `bun run build && cd apps/web && bun --bun playwright test --config playwright.campaign-continuity.config.ts e2e/session-detail-integration.scale.ts` | pass |
| Client bundle guard | `bun run test:web-bundle` | pass |

Tooling pitfalls:

- Inside `.claude/worktrees/*`, `bun run check` reports success after checking 0
  files (until plan 140 lands). Run gates from the main checkout or a worktree
  outside `.claude/`.
- The e2e configs use fixed ports shared by every worktree. Run one Playwright
  invocation at a time on the machine.
- Agent shells may lack `node`; the repo expects Bun. If Playwright cannot find
  a browser, the configs read `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`.
- If `bun run test:web-bundle` fails on size after packet D or E, STOP and
  report the measured delta, unless plan 147 has landed; then follow its rule.

## Git workflow

- One branch per packet, from up-to-date `main`:
  A `fix/web-pressed-state-progress-delay`, B `fix/web-interaction-timing`,
  C `feat/web-destination-titles`, D `feat/web-provenance-markers`,
  E `feat/web-notices-and-announcements`, F `docs/work-stylesheet-adr`.
- Conventional commits in the log's style, for example
  `fix(web): commit one range per brush keyboard series` or
  `docs(adr): record the Work stylesheet exception`.
- Stage explicit paths only (never `git add -A`; parallel sessions share the
  worktree). Do not commit unless the operator asked; never push or open a PR.
  No AI or agent attribution anywhere.

---

## Packet A — Pressed state and progress-bar entry delay

### Current state

- `packages/design-system/src/components/button.ts` owns the shared button
  recipes: `commandButtonStyle` (`:12-41`, ink fill), `ghostButtonStyle`
  (`:44-68`), `themeToggleButton` (`:72-94`), `filterTextButton` (`:96-117`),
  `presetButton` (`:119-159`), `sortButton` (`:161-181`), `drawerClose`
  (`:183-214`), `topRow` (`:216-247`). Each has `_hover` and `_focusVisible`,
  none has a pressed rule. `presetButton` marks its selected state with an
  attribute:

  ```ts
  // packages/design-system/src/components/button.ts:144
  '&[data-active="true"], &[data-state=checked], &[data-state=on]': {
  ```

- Panda's built-in `_active` condition is
  `"&:is(:active, [data-active])"` (`node_modules/@pandacss/preset-base/dist/index.js`).
  It matches any element that carries a `data-active` attribute, including
  `data-active="false"`. Using `_active` would paint every non-selected preset
  as pressed.
- Semantic colours available (`packages/design-system/src/preset.ts:112-137`):
  `ink`, `inkHover`, `accent`, `accentSoft`, `accentTint`, `surfaceMuted`,
  `canvas`, `line`.
- The progress bar:

  ```svelte
  <!-- apps/web/src/lib/features/shell/report-progress.svelte:8-10 -->
  {#if pending}
    <div aria-hidden="true" class={[tone, 'report-progress']} data-report-progress></div>
  {/if}
  ```

  The neighbouring dimming waits 180 ms
  (`apps/web/src/lib/features/report/core/report-region.svelte:20`:
  `css({ opacity: 0.5, transitionDelay: '180ms' })`), and
  `apps/web/e2e/dashboard.spec.ts:149` asserts it
  (`toHaveCSS('transition-delay', '0.18s')`). The same test asserts the bar is
  visible during a blocked request (`:144`), stops animating under reduced
  motion (`:151-154`) and paints under forced colours (`:156-159`).

### Steps

**A1. Pressed state in the recipes.** Add a raw selector, not `_active`, to
`commandButtonStyle`, `ghostButtonStyle`, `themeToggleButton`, `presetButton`,
`drawerClose`, `sortButton`, `filterTextButton` and `topRow`:

```ts
'&:active:not(:disabled)': { /* colour only */ },
```

Colour only, no transform or scale (reduced motion needs no special case).
Values: `commandButtonStyle` → `bg: 'accent', borderColor: 'accent'` (its text
stays `canvas`); every other recipe → `bg: 'accentSoft'` (plus
`color: 'accent'` where the recipe's hover already uses `accent`). Place the
rule after `_hover` in each object so it wins on equal specificity. Do not touch
`_disabled`.

**Verify**: `bun --filter @ai-usage/design-system build && rg -n "&:active:not\(:disabled\)" packages/design-system/src/components/button.ts | wc -l` → `8`.

**A2. Entry delay on the progress bar.** In `report-progress.svelte`, keep the
`{#if pending}` mount (the e2e asserts presence), and make the element
invisible for its first 180 ms with a CSS animation on `.report-progress`
itself (not on `::after`, which reduced motion already stops):

```css
.report-progress { opacity: 0; animation: report-progress-reveal 0s linear 180ms forwards; }
@keyframes report-progress-reveal { to { opacity: 1; } }
```

The reduced-motion block keeps the delay (a delay is not motion). The
forced-colours block is unchanged.

**Verify**: see the tests below.

### Tests

- `apps/web/e2e/ui-craft.spec.ts` (model after its existing tests): new test
  "a pressed control changes colour while the pointer is down". Open `/`, take a
  `ghostButton` control (the "Open Analysis → Models" link in Overview's Top
  models section, `executive-overview.svelte:287`) and a non-selected
  `presetButton` among the Activity explorer's value options
  (`activity-explorer.svelte:481`, rendered with `data-active="false"`); for
  each, read `getComputedStyle(el).backgroundColor`, then `page.mouse.move` onto
  it and `page.mouse.down()`, read again, assert it differs, `page.mouse.up()`.
  Before pressing, assert the non-selected preset's resting background equals
  another non-selected preset's (guards the `_active` / `[data-active]` trap).
- `apps/web/e2e/dashboard.spec.ts` blocked-request test (`:131-180`): add
  `await expect(page.locator('[data-report-progress]')).toHaveCSS('animation-delay', '0.18s')`
  next to the existing `transition-delay` assertion, and the same assertion
  under `reducedMotion: 'reduce'`.

**Verify**: `cd apps/web && bun --bun playwright test e2e/ui-craft.spec.ts e2e/dashboard.spec.ts` → pass.

### Done criteria (A)

- [ ] Both e2e specs pass; `bun run check`, `bun run lint`, `bun run typecheck` exit 0.
- [ ] `rg -n "_active" packages/design-system/src apps/web/src` returns no match.

---

## Packet B — Interaction timing

### Current state

- Session rows (desktop table):

  ```svelte
  <!-- apps/web/src/lib/features/sessions/table/session-table.svelte:618-626 -->
  <tr
    ...
    onclick={() => onSelect(virtualRow.row.original)}
    onkeydown={(event) => onRowKeydown(event, virtualRow.row.original, virtualRow.index)}
    tabindex="0"
  >
  ```

  The title cell is plain text (`session-cell.svelte:77-83`), so a drag
  selection ends in a `click` on the row and opens the drawer. The mobile list
  opens through a `<button>` (`session-table.svelte:707-715`) and is out of
  scope. `apps/web/e2e/dashboard.spec.ts:786` relies on a plain click on the
  first cell opening the dialog.
- Report filter:

  ```ts
  // apps/web/src/lib/features/report/breakdown/filter-bar.svelte:56-62
  const setQuery = (value: string): void => {
    navigation.setQuery(value, editingQuery);
    editingQuery = true;
  };
  const commitQuery = (): void => {
    editingQuery = false;
  };
  ```

  `oninput` calls `setQuery` on every keystroke (`:95`); `onblur` and Enter call
  `commitQuery` (`:94,96-100`). `navigation.setQuery(q, replace)` updates the
  URL search (`breakdown/navigation.ts:98`), which refetches the report. The
  first write of an edit pushes a history entry, the rest replace it.
- Work already debounces its query, in the component:

  ```ts
  // apps/web/src/lib/features/work/attention/work-attention-board.svelte:56-60,96-103
  const QUERY_DEBOUNCE_MS = 150;
  let queryDraft = $state(untrack(() => search.query));
  let lastSubmittedQuery = untrack(() => search.query);
  let queryTimer: ReturnType<typeof setTimeout> | undefined;
  ...
  const submitQuery = (value: string): void => {
    queryDraft = value;
    clearTimeout(queryTimer);
    queryTimer = setTimeout(() => {
      lastSubmittedQuery = value.trim();
      onSearch({ query: value });
    }, QUERY_DEBOUNCE_MS);
  };
  ```

  The timer is never cleared on unmount, so a pending write can fire after the
  board is gone.
- Brush keyboard: three components share the state machine
  `apps/web/src/lib/foundation/time-range-control-state.ts` —
  `features/report/range/range-brush.svelte` (period control),
  `features/report/range/activity-explorer.svelte` (Overview activity chart) and
  `features/work/timeline/work-timeline-brush.svelte`. A key emits a commit at
  once:

  ```ts
  // apps/web/src/lib/foundation/time-range-control-state.ts:321-324
  return changed({ ...state, selectionIndexes }, [
    { indexes: selectionIndexes, type: 'setSelectionIndexes' },
    { type: 'commitReportRange' },
  ]);
  ```

  In `range-brush.svelte:143-163` and `activity-explorer.svelte:340-360`,
  `setSelectionIndexes` while `interaction.type === 'idle'` calls
  `commitSelection` (a navigation), then `commitReportRange` calls
  `editRun.commit()`, so the next key pushes a new history entry
  (`createSearchEditRun`, `foundation/navigation/svelte/dashboard-url.ts:101-125`).
  `work-timeline-brush.svelte:139-144` calls `onChange` whenever the commands
  contain `commitReportRange`. Pointer drags already defer: while
  `interaction.type !== 'idle'` the components keep `uncommittedPointerRange`
  and commit once on release; the Overview headline follows the drag through
  `draggedWindowApiValue` (`activity-explorer.svelte:238-249`), asserted by
  `apps/web/e2e/time-range.spec.ts:986-1028`.

### Design decisions (binding)

1. **Selection guard (B1)**: a row click is ignored when the document
   selection is non-collapsed, has non-blank text and intersects the row.
   Limitation accepted: a double- or triple-click still opens the drawer on its
   first click (the selection does not exist yet); drag selection, the copy
   gesture, is covered.
2. **One debounce helper for the three consumers (B2, B3)**: new module
   `apps/web/src/lib/foundation/navigation/debounced-commit.ts`. Reason: no
   module owns deferred commits today; the report filter, the Work query and the
   brush settle are three consumers. Framework-free, timers injectable:

   ```ts
   export interface DebounceTimers {
     readonly set: (callback: () => void, delayMs: number) => unknown;
     readonly clear: (handle: unknown) => void;
   }
   export interface DebouncedCommit<Value> {
     schedule(value: Value): void; // replaces any pending value, restarts the delay
     flush(): void;                // commits a pending value now, no-op when none
     cancel(): void;               // drops a pending value
     readonly pending: boolean;
   }
   export const createDebouncedCommit: <Value>(
     commit: (value: Value) => void,
     delayMs: number,
     timers?: DebounceTimers, // defaults to globalThis setTimeout/clearTimeout
   ) => DebouncedCommit<Value>;
   ```

3. **Report filter delay is 150 ms**, the value Work already uses. Enter and
   blur `flush()`; the component `cancel()`s on destroy. The input shows the
   draft immediately (a local `$state` draft, same "address is the source of
   truth except for our own pending write" rule as Work's `syncDraft`,
   `work-attention-board.svelte:72-81`). History semantics are unchanged: the
   first committed write of an edit pushes, later ones replace, Enter/blur end
   the edit. **An external change cancels the pending write**: Work's
   `syncDraft` (`:75-81`) replaces the draft but never clears the timer, and a
   navigation intent applies its update to whatever URL is current when it
   runs (`createDashboardSearchNavigation`,
   `foundation/navigation/svelte/dashboard-url.ts:78-80`). Typing then pressing
   Back inside the delay would let the old draft overwrite the URL Back
   restored. In both consumers, the branch of the sync rule that adopts an
   external value calls `commit.cancel()` first.
4. **Brush keyboard series in the state machine (B3)**: add an interaction
   `{ type: 'keyboard-run'; handle: TimeRangeHandle }` and an event
   `{ type: 'keyboardSettle' }`.
   - `keyboardMove` from `idle` or `keyboard-run` → state `keyboard-run`,
     commands `[setSelectionIndexes]` only (no `commitReportRange`).
   - `keyboardSettle` from `keyboard-run` → `idle`, commands
     `[commitReportRange]`; from any other interaction → unchanged.
   - `pointerStart` while `keyboard-run` stays refused by the existing guard;
     components settle first (below).
   Because the run is a non-idle interaction, the three components already
   treat its selection like a drag: no navigation until `commitReportRange`,
   one commit per series, the headline follows (activity explorer), and
   external synchronisation waits. Export
   `KEYBOARD_RANGE_SETTLE_MS = 600` from `time-range-control-state.ts`. Reason
   for 600 ms: the usual desktop key-repeat delay is about 500 ms, so a held
   arrow key is one series; the handles, `aria-valuenow` and the activity
   headline update on every key, only the URL commit and the report refetch
   wait.
5. In each brush component: after a handled `keyboardMove`, `schedule()` a
   settle; `flush()` it on the handle's `blur` and at the start of
   `beginHandle`/`beginPan` (before `pointerStart`); `cancel()` on destroy.
   Settling dispatches `applyTransition({ type: 'keyboardSettle' })`.

### Steps

**B1.** Add to `apps/web/src/lib/features/sessions/table/session-table-model.ts`
(the table's pure model, tested by `session-table-model.test.ts`):

```ts
export const isTextSelectionGesture = (
  selection: Pick<Selection, 'isCollapsed' | 'toString' | 'containsNode'> | null,
  row: Node,
): boolean =>
  selection !== null && !selection.isCollapsed && selection.toString().trim() !== '' && selection.containsNode(row, true);
```

In `session-table.svelte:624` use
`onclick={(event) => { if (!isTextSelectionGesture(window.getSelection(), event.currentTarget)) onSelect(virtualRow.row.original); }}`.
Keyboard activation (`onRowKeydown`) is unchanged.

**Verify**: `cd apps/web && bun test src/lib/features/sessions/table/session-table-model.test.ts` → pass.

**B2.** Create `debounced-commit.ts` and `debounced-commit.test.ts` beside it.
Switch `filter-bar.svelte` to a local draft plus
`createDebouncedCommit((value: string) => setQuery(value), 150)`; `oninput`
updates the draft and schedules; `commitQuery` flushes then ends the edit.
Switch `work-attention-board.svelte` to the same helper (delete `queryTimer` and
its `setTimeout`, keep `lastSubmittedQuery`/`syncDraft`), cancel in `syncDraft`
when it adopts an external value (decision 3), and cancel on destroy
(`$effect(() => () => commit.cancel())`). Same two cancels in `filter-bar.svelte`.

**Verify**: `cd apps/web && bun test src/lib/foundation/navigation/debounced-commit.test.ts` → pass.

**B3.** Implement decision 4 in `time-range-control-state.ts` (extend
`TimeRangeControlInteraction`, `TimeRangeControlEvent`, `transitionKeyboardMove`
and the `transitionTimeRangeControl` switch at `:406`). Then decision 5 in
`range-brush.svelte`, `activity-explorer.svelte` and
`work-timeline-brush.svelte`. Keep `data-dragging` tied to `selection-pan`
only.

**Verify**: `cd apps/web && bun test src/lib/foundation/time-range-control-state.test.ts` → pass.

### Tests

- `session-table-model.test.ts`: `isTextSelectionGesture` with a fake
  selection: collapsed → false; whitespace only → false; text outside the row
  (`containsNode` false) → false; text in the row → true; `null` → false.
- `apps/web/src/lib/foundation/navigation/debounced-commit.test.ts` (new; model
  after `foundation/navigation/svelte/dashboard-url.test.ts`), with a manual
  fake `DebounceTimers`: two schedules inside the delay commit once with the
  last value; `flush()` commits immediately and clears `pending`; `flush()`
  with nothing pending commits nothing; `cancel()` drops the value.
- `time-range-control-state.test.ts`: three `keyboardMove` events emit only
  `setSelectionIndexes` and leave `interaction.type === 'keyboard-run'`;
  `keyboardSettle` returns to `idle` with exactly `[commitReportRange]`;
  `keyboardSettle` from `idle` is unchanged; `pointerStart` during a run is
  refused. Update existing assertions that expected `commitReportRange` on a
  key (they encode the old behaviour; say so in the commit message).
- `apps/web/e2e/dashboard.spec.ts`: new test "selecting a session title does
  not open the detail": on `/?tab=sessions`, drag with `page.mouse` across the
  first row's title text, assert `window.getSelection().toString()` is
  non-empty and `getByRole('dialog')` has count 0; then a plain click on the
  same cell opens the dialog.
- `apps/web/e2e/filter-bar.spec.ts`: new test "typing a query commits once":
  count `/rpc/` report requests (pattern from the existing request listeners in
  `dashboard.spec.ts`) while `pressSequentially('abcd', { delay: 30 })`; assert
  one report request and one new history entry after the debounce, and that
  Enter commits a pending draft without waiting. Second test "history traversal
  before the deadline drops the draft": commit query `a` (Enter), type `b`, and
  call `page.goBack()` at once (well inside 150 ms); wait 400 ms; assert the URL
  is the pre-`a` URL, the input shows that URL's query, and no further
  navigation happened. Add the same traversal case for Work's query in
  `apps/web/e2e/work-lenses.spec.ts` or the spec that already types into the
  Work filter (`rg -ln "Filter" apps/web/e2e/work*.ts`).
- `apps/web/e2e/time-range.spec.ts`: new test beside `:579` "a keyboard series
  on a brush handle commits one range": with the `navigationEntryKey` /
  `nextNavigationEntryKey` helpers of that file, press `ArrowRight` three times
  quickly on the Activity explorer's Start date handle; assert `aria-valuenow`
  moved by 3 immediately, the URL is unchanged before 600 ms, then changes once,
  and `page.goBack()` returns to the range before the series. The existing
  keyboard step at `:649-652` keeps passing (its `expect.poll` waits).
- Work brush: `apps/web/e2e/work-lenses.spec.ts:148-160` presses `ArrowLeft` on
  the "Window start" slider and checks the window moved; it must keep passing
  (its expectations auto-wait past the 600 ms settle). In
  `work-timeline-brush.svelte`, `movingHandle` (`:120-125`) must return the
  run's `handle` while `interaction.type === 'keyboard-run'`, so
  `atLeastOneDay` keeps the moving edge on settle.

**Verify**: `cd apps/web && bun --bun playwright test e2e/dashboard.spec.ts e2e/filter-bar.spec.ts e2e/time-range.spec.ts e2e/work-lenses.spec.ts e2e/work.spec.ts` → pass.

### Done criteria (B)

- [ ] All unit and e2e tests above pass; `bun run check`, `bun run lint`, `bun run typecheck` exit 0.
- [ ] `rg -n "queryTimer|setTimeout" apps/web/src/lib/features/work/attention/work-attention-board.svelte` → no match.
- [ ] `rg -l "createDebouncedCommit" apps/web/src --glob '!*.test.ts' | wc -l` → `6` (the module, `filter-bar.svelte`, `work-attention-board.svelte`, `range-brush.svelte`, `activity-explorer.svelte`, `work-timeline-brush.svelte`).

---

## Packet C — One name per destination

### Current state

- One `<title>` for the whole app, in the root layout:

  ```svelte
  <!-- apps/web/src/routes/+layout.svelte:19-21 -->
  <svelte:head>
    <title>ai-usage report</title>
  </svelte:head>
  ```

  Pages that set their own: `campaigns-page.svelte:455` ("Campaigns · ai-usage"),
  `work-page.svelte:278` ("Work · ai-usage"), `work-threads-page.svelte:480`
  ("{thread title ?? 'My work'} · ai-usage"), `observatory-page.svelte:61`
  ("Observatory · AI Usage", different casing). Svelte 5 compiles a head
  `<title>` into an effect that assigns `document.title`
  (`node_modules/svelte/src/compiler/phases/3-transform/client/visitors/TitleElement.js`),
  so two components that both render one race: one owner per route is required.
- Breadcrumb:

  ```ts
  // apps/web/src/lib/features/shell/app-shell.svelte:72-78
  const destination = $derived(
    page.url.pathname === '/'
      ? reportDestinationHeading(activeReportTab(pageUrl))
      : (shellManagementDestinations.find(({ href }) => isActiveManagementDestination(page.url.pathname, href))
          ?.label ?? 'Workspace'),
  );
  ```

  `/work`, `/work/sessions`, `/campaigns`, `/observatory`, `/sessions/[rowId]`
  and `/campaigns/[campaignKey]` all fall to "Workspace".
- Destinations are declared in `apps/web/src/lib/features/shell/navigation.ts`:
  `workDestination` (`:29`), `reportTabs` (`:31-35`),
  `shellManagementDestinations` (`:43-48`). Campaigns and Observatory are
  inline literals twice: `app-navigation.svelte:534-548` and
  `navigation.ts:106-112`, both with `icon: 'overview'` for Observatory
  (`app-navigation.svelte:546`, `navigation.ts:109`). `ShellIconName`
  (`navigation.ts:18-27`) has no Observatory icon; `navigation-icon.svelte:20-24`
  draws Overview's four rectangles.
- Route trees and their owners: the report index and its detail routes render
  inside `apps/web/src/routes/(report)/+layout.svelte` (their `+page.svelte`
  files are empty markers); Skills inside `apps/web/src/routes/skills/+layout.svelte`;
  the other pages are `routes/{campaigns,delegation,observatory,sources,sync,work,work/sessions}/+page.svelte`;
  errors `routes/+error.svelte`.
- Work naming: rail "Work" → `/work` renders `WorkThreadsPage` with
  `<h1>My work</h1>` (`work-threads-page.svelte:550`); `/work/sessions` renders
  `WorkPage` with `heading="Work"`, `eyebrow="Resume"` (`work-page.svelte:283-284`).
  Every link to `/work/sessions` says "Session intake" or "Browse sessions"
  (`work-threads-page.svelte:556,572`, `work-timeline-board.svelte:344`,
  `work-thread-list.svelte:513`, `work-thread-pilot.svelte:350`). `CONTEXT.md`:
  "The Work view calls it a task" (Work thread entry).
- Arrow glyph `↗`, four meanings:
  - opens the session drawer: `records.svelte:110,124,186` (Top session,
    Longest session, Top sessions rows);
  - jumps to a day (period change): `records.svelte:137,150` (Busiest day,
    Streak);
  - in-app link: `work-threads-page.svelte:556-557,572-573`;
  - external link (`target="_blank"`): `work-jira-intake.svelte:95`,
    `work-thread-detail.svelte:497`, `work-combine-suggestions.svelte:126`,
    `work-thread-markers.svelte:189`, `work-thread-artifacts.svelte:41,63`.
  External links carry the glyph inside the accessible name (e.g. e2e
  `work-threads.spec.ts:288` "PR #1492 ↗").

### Design decisions (binding)

1. `navigation.ts` stays the single owner of destinations. Add
   `reportExtraDestinations` (Campaigns, Observatory) beside
   `shellManagementDestinations`, consumed by `app-navigation.svelte` and
   `mobileNavigationFor`, and one function:

   ```ts
   export interface ShellLocation { readonly breadcrumb: readonly string[]; readonly documentTitle: string }
   export const shellLocationFor: (url: URL) => ShellLocation;
   ```

   Titles are `<Destination> · ai-usage` using the rail label (Overview,
   Sessions, Analysis, Campaigns, Observatory, Work, Skills, Sync, Sources,
   Delegation). Detail routes: `/sessions/[rowId]` → breadcrumb
   `['Sessions', 'Session']`, title `Session · ai-usage`;
   `/campaigns/[campaignKey]` → `['Campaigns', 'Campaign']`,
   `Campaign · ai-usage`; `/work/sessions` → `['Work', <name from Operator
   decision 1>]`. An unknown path returns `['ai-usage']` and `ai-usage` — never
   "Workspace". The `h1` keeps `reportDestinationHeading` (its comment at
   `navigation.ts:59-62` explains why the Overview `h1` is "Usage overview").
2. One `<title>` owner per route tree: remove it from the root layout; add
   `<svelte:head><title>{shellLocationFor(page.url).documentTitle}</title></svelte:head>`
   to `(report)/+layout.svelte`, `skills/+layout.svelte`, the seven page routes
   and `+error.svelte` (error title `Not found · ai-usage` /
   `Error · ai-usage`). The three feature components lose their `<title>`;
   `work-threads-page.svelte` keeps the only feature-owned title (the selected
   thread title) and the `/work/+page.svelte` route therefore sets none.
3. Observatory gets its own icon name `'observatory'` in `ShellIconName` and a
   distinct line drawing in `navigation-icon.svelte` (stroke style of the
   others; e.g. a telescope or an eye). Overview keeps its rectangles.
4. Glyph rule: `↗` only for links that leave the app (`target="_blank"`); in
   those links the glyph is `<span aria-hidden="true">↗</span>` followed by a
   visually hidden " (opens in a new tab)" (reuse the existing `srOnly` style
   available to each component). Every in-app affordance (drawer, day jump,
   in-app link) uses `→`, `aria-hidden` where it is decorative.

### Operator decisions

1. **Work naming** (product intent: copy the operator reads daily).
   - (A, recommended) `/work` is "Work" everywhere: rail, `h1` ("Work"), tab
     ("Work · ai-usage" or the selected thread title), back links "← Work".
     `/work/sessions` becomes "Session intake" (`heading`, tab, breadcrumb),
     the name every link to it already uses; eyebrow "Resume" kept.
   - (B) Rail and back links become "My work"; `/work/sessions` becomes
     "Session intake".
   - (C) No rename; only titles and breadcrumb follow the current headings.
   Steps C1, C2, C4, C5 do not depend on the choice. Step C3 implements the
   chosen option; without an answer, implement A and record it in the report.

### Steps

**C1.** Add `reportExtraDestinations` and `shellLocationFor` to `navigation.ts`;
switch `app-navigation.svelte:534-548` and `mobileNavigationFor` to the table;
replace the `destination` derivation in `app-shell.svelte:72-78` with
`shellLocationFor(pageUrl).breadcrumb` (render the segments with the existing
`/` separator markup).

**Verify**: `cd apps/web && bun test src/lib/features/shell/navigation.test.ts` → pass.

**C2.** Move `<title>` ownership per decision 2. The removed string
`<title>ai-usage report</title>` is also the app-shell marker of
`tools/measure-usage-runtime-io.ts:51` (`APPLICATION_SHELL_MARKER`), checked
in `requestApplication` (`:1630-1639`) on `/` and other paths. Switch that
marker to a string every route renders regardless of title, e.g.
`data-app-shell-content` (`app-shell.svelte`), and keep the error message.
This adds `tools/measure-usage-runtime-io.ts` to packet C's scope; run
`bun x --no-install --package @typescript/native tsc -p tsconfig.tools.json --noEmit`
(part of `bun run typecheck`) and `bun run test:tools`.

**Verify**: `rg -n "<title>" apps/web/src/routes apps/web/src/lib/features --glob '*.svelte' | rg -v "token-flow|quota-history|session-shape"` → one line per owner listed in decision 2 plus `work-threads-page.svelte`.

**C3.** Apply Operator decision 1 in `work-threads-page.svelte`,
`work-page.svelte`, the back-link component(s) that render "← My work"
(`rg -n "← My work" apps/web/src`), and `shellLocationFor`.

**C4.** Observatory icon per decision 3.

**C5.** Glyph rule per decision 4 in the files listed under Current state.

**C6. Name the active period in the Sessions and Analysis empty states (K38,
handed over by plan 138; run after plan 138's packet F, which rebuilds those
empty states on `reportEmptyStateFor`).** A range formatter exists:
`reportRangeProjection(range, generatedDate, dateDomain).summary` in
`apps/web/src/lib/features/report/range/report-range-model.ts:108`
(`"May 20 → Jun 05, 2026 · 17 days"`), rendered today by
`report-period-control.svelte:295`. Pass that summary to the two empty states
and append it to their title ("No sessions match these filters · May 20 →
Jun 05, 2026 · 17 days"); do not write a second formatter. If `range`,
`generatedAt` or `dateDomain` cannot reach those empty states from the
destination component that already passes them to the period control, STOP and
report instead of threading new props through unrelated components. Test: the
render tests plan 138 adds for those empty states gain one assertion that the
period summary appears.

### Tests

- `apps/web/src/lib/features/shell/navigation.test.ts`: `shellLocationFor` for
  `/`, `/?tab=sessions`, `/?tab=breakdown`, `/sessions/abc`, `/campaigns`,
  `/campaigns/key`, `/observatory`, `/work`, `/work/sessions`, `/skills`,
  `/skills/global/x`, `/sync`, `/sources`, `/delegation`, `/unknown`; assert no
  result contains "Workspace". `mobileNavigationFor` gives Observatory
  `icon: 'observatory'`.
- `apps/web/e2e/svelte-shell.spec.ts`: add a `title` to each `shellRoutes`
  entry and replace `toHaveTitle('ai-usage report')` (`:103`) with
  `toHaveTitle(route.title)`; in the SSR loop assert the `<head>` section of the
  HTML (the text between `<head` and `</head>`) contains exactly one `<title>`.
  Do not count the whole document: SVG `<title>` elements are server-rendered in
  the body (e.g. each Session shape point, `session-shape.svelte:76`, rendered
  on `/` by `overview-page.svelte:139-140`). Add `/campaigns`, `/observatory`, `/work` and `/work/sessions`
  title checks (headings per Operator decision 1).
- `apps/web/e2e/navigation-layout.spec.ts` icon-rail test (`:135-160`): assert
  the Observatory and Overview rail icons differ (compare the SVG `innerHTML`
  of the two links).
- Update assertions that encode the old copy: "← My work"
  (`work-threads.spec.ts`, `work-lenses.spec.ts`, `work-pagination.spec.ts`,
  `work-threads-production.spec.ts`, `work-threads.ssr.test.ts:830`),
  `work-pilot.spec.ts:33,170`, `work-lenses.spec.ts:23`; external-link names
  (`work-threads.spec.ts:143,288,295,769,773`,
  `work-threads-production.spec.ts:390`); the Overview glyph assertions
  (`dashboard.spec.ts:799` expects `↗`, `overview-components.test.ts:19,260`
  `RECORD_DISCLOSURE_PATTERN`) now expect `→`.

**Verify**: `cd apps/web && bun --bun playwright test e2e/svelte-shell.spec.ts e2e/navigation-layout.spec.ts e2e/work-threads.spec.ts e2e/work-lenses.spec.ts e2e/work-pilot.spec.ts e2e/dashboard.spec.ts && bun --bun playwright test --config playwright.work-pagination.config.ts` → pass; `bun run test` → exit 0.

### Done criteria (C)

- [ ] `rg -n "'Workspace'" apps/web/src/lib/features/shell/app-shell.svelte` → no match.
- [ ] `rg -n "ai-usage report" apps/web/src apps/web/e2e tools` → no match.
- [ ] `rg -n "icon=\"overview\"" apps/web/src/lib/features/shell/app-navigation.svelte` → no match.
- [ ] `rg -n "↗" apps/web/src --glob '*.svelte'` → only lines inside `target="_blank"` links.
- [ ] Gates `check`, `lint`, `typecheck`, `test` exit 0; the e2e specs above pass with axe clean.

---

## Packet D — Provenance where everyone can reach it

### Current state

- The marker exists and is keyboard reachable:
  `packages/design-system/src/svelte/overlays/provenance-marker.svelte:16-31`
  renders a `<button aria-label={title}>` with an `i`/`!` glyph inside a
  `Tooltip`; exported as `ProvenanceMarker` (`packages/design-system/src/svelte.ts:141`);
  used by the Sessions table (`session-cell.svelte:86`) and Work attention
  detail (`work-attention-detail.svelte:348`).
- API-value presentation (`apps/web/src/lib/foundation/presentation/report-value.ts`):
  `apiValuePresentation(row)` (`:35-47`) and
  `aggregateApiValuePresentation(measurement)` (`:49-62`) return
  `{ label, status: 'exact' | 'lower-bound' | 'unknown', title }`;
  `aggregateApiPriceProvenance(measurement)` (`:64-71`) already returns a
  marker-shaped fact (`label: PARTIALLY_MEASURED_LABEL`, `severity: 'warning'`)
  or `null`. Row-level facts come from
  `provenanceForMetric(row, 'api-value')` in
  `packages/report-core/src/provenance.ts:292` ("Partial API value" /
  "Unknown API price", `:249-266`).
- Provenance carried by `title=` only, on Overview and Analysis:
  - `executive-overview.svelte:211` (hero value), `:276` (per harness), `:294`
    (per model);
  - `records.svelte:112` (Top session value) and `:185` (Top sessions rows) —
    both inside a `<button>`;
  - `activity-timeline.svelte:390` (range total), `:554`, `:556`, `:564`, `:584`
    (readout);
  - `project-summary.svelte:144`, `:199`; `breakdown-row.svelte:121`.
  The other ~150 `title=` attributes are labels, truncation hints and filter
  names, not provenance, and stay.
- Work coverage line (`apps/web/src/lib/features/work/attention/work-coverage-line.svelte:43-118`):
  one paragraph listing Claude Desktop registry, Codex, "Other harnesses: not
  read here", Pull requests, Checkouts, Jira and the hidden-roots window, every
  time. e2e reads its parts by `data-work-harness-coverage`,
  `data-work-jira-coverage`, `data-work-window` (`work-e2e-fixture.spec.ts:139-147,355-360`,
  `work-production.spec.ts:249-261`, `work.spec.ts:75-76`).

### Design decisions (binding)

1. A non-exact API value gets a `ProvenanceMarker` beside it; an exact value
   gets neither a marker nor a `title` (the section heading already says
   "Estimated API-equivalent value"). Facts: aggregates use
   `aggregateApiPriceProvenance`; rows use `provenanceForMetric(row, 'api-value')`.
   No new fact vocabulary.
2. Never nest the marker in a button (`records.svelte` cards and Top sessions
   rows are buttons). There the `title` is removed and the fact's description is
   appended to the button's existing visually hidden text; the visible `≥` or
   `—` keeps signalling it, and the drawer the button opens shows the hint
   (`session-drawer.svelte:591`).
3. Chart bars keep their native titles (`activity-timeline.svelte:463,493`):
   the readout, which is keyboard reachable, carries the marker instead. The
   readout is mounted only while `inspectedIndex !== null`
   (`activity-timeline.svelte:238-240,549`), and the hover layer's
   `onmouseleave` clears it (`:514`), so a pointer travelling to the marker
   would unmount it first. Keep the inspected index while the pointer or focus
   is inside the readout: clear it on leaving the hover layer only when the
   `relatedTarget` is not inside the readout, and clear it on the readout's own
   `mouseleave`/`focusout` when the new target is outside both the readout and
   the hover layer (and the marker's popover content).
5. **The marker opens on tap.** `ProvenanceMarker` is a Tooltip trigger
   (`packages/design-system/src/svelte/overlays/provenance-marker.svelte:16-31`)
   and Zag's tooltip ignores touch pointers
   (`node_modules/@zag-js/tooltip/dist/tooltip.connect.mjs:84,91`:
   `if (event.pointerType === "touch") return;`), while ADR 0013 requires
   touch equivalence. Rebuild `ProvenanceMarker` on the design system's
   `Popover` (already exported and used for the same purpose by
   `executive-overview.svelte:166-190` with `provenanceMarkerClass`): tap,
   click or Enter/Space opens, Escape closes and returns focus to the trigger;
   the trigger keeps its short accessible name (the fact labels) and the
   descriptions are the popover content. Its props (`facts`) do not change, so
   the Sessions table and Work attention detail inherit the fix. Touching
   `packages/design-system/src/svelte/overlays/provenance-marker.svelte` is in
   packet D's scope.
4. Work coverage line: a pure model in a new file
   `apps/web/src/lib/features/work/attention/work-coverage-model.ts` (reason:
   `work-attention-model.ts` is over the 1,000-line cap) returns ordered items
   `{ key, text, attention: boolean }`. `attention` is true for: not observed,
   any failure count > 0, unsupported > 0, a partial read (sessions read <
   stored, truncated listing, refused rows), and any disabled pull-request or
   Jira observation (pull-request coverage has no `reason` field:
   `packages/report-core/src/work-attention.ts:1462-1467`; the line already
   says "observation disabled", `work-coverage-line.svelte:71-72`). Attention items render inline; the rest render in a
   `<details>` whose `<summary>` reads "Coverage · N sources read normally".
   When no item needs attention, only the summary shows. Keep every existing
   `data-*` hook on its item so the e2e locators keep working (they find
   elements inside a closed `<details>` in the DOM; assertions on visible text
   need `open`).

### Steps

**D1.** Add, in `report-value.ts`, one exported helper
`apiValueMarkerFacts(...)` only if two or more call sites would otherwise
repeat the same `status`→facts mapping; otherwise call the existing functions
directly. Replace each `title=` listed above per decisions 1–3.

**D2.** Create `work-coverage-model.ts` (+ test) and rewrite
`work-coverage-line.svelte` to render from it.

### Tests

- `apps/web/src/lib/features/report/overview/overview-components.test.ts`
  (existing SSR render tests): a lower-bound hero renders a marker button whose
  accessible name contains "Partially measured"; an exact hero renders no
  marker and no `title=` on the value; a lower-bound Top session card has no
  nested `<button>` and its hidden text contains the explanation.
- An Analysis render test beside the breakdown components (find the existing
  `*.test.ts` that renders `breakdown-row.svelte` or `project-summary.svelte`
  with `rg -l "breakdown-row|project-summary" apps/web/src --glob '*.test.ts'`):
  same two assertions.
- `work-coverage-model.test.ts`: all nominal → zero attention items; one Jira
  failure → Jira is the only attention item; Desktop not observed → attention;
  partial Desktop read → attention; pull requests `disabled: true` (no reason)
  → attention; Jira disabled with and without a reason → attention.
- Design system `ProvenanceMarker` (extend
  `packages/design-system/src/svelte/overlays/overlays.browser.ts` and
  `overlay-fixture.svelte`): a touch tap (`pointerType: 'touch'`, e.g.
  Playwright `hasTouch` + `tap()`) opens the content; Enter opens it from the
  keyboard; Escape closes it and focus returns to the trigger. Update
  `overlay-components.test.ts` if it asserts the Tooltip markup.
- `apps/web/e2e/time-range.spec.ts` (Overview activity chart): hover a bar
  whose bucket is partially priced (pick one from the e2e fixture or STOP if
  none exists), move the pointer from the chart onto the readout's marker with
  `page.mouse.move(..., { steps: 5 })`, click it, assert the popover content
  is visible; then move the pointer outside both and assert the readout is
  gone.
- e2e: `apps/web/e2e/accessibility.spec.ts` keeps axe clean on Overview and
  Analysis; `work-e2e-fixture.spec.ts` and `work-production.spec.ts`: open the
  `<details>` before asserting nominal items' text; assert the Jira failure is
  visible without opening it (fixture at `:145` has "1 failed").

**Verify**: `cd apps/web && bun test src/lib/features/report src/lib/features/work/attention && bun --bun playwright test e2e/accessibility.spec.ts e2e/time-range.spec.ts e2e/work.spec.ts e2e/work-e2e-fixture.spec.ts` → pass; `bun run --cwd packages/design-system test:browser` → exit 0; `bun run test:e2e-production` is not required for D unless `work-production.spec.ts` is edited (then run `bun run build` and that spec under `playwright.production.config.ts`).

### Done criteria (D)

- [ ] `rg -n "title=\{(model\.primary\.value|harness\.value|modelGroup\.value|value|view\.valueTitle)|title=\{apiValuePresentation" apps/web/src/lib/features/report/overview/executive-overview.svelte apps/web/src/lib/features/report/overview/records.svelte apps/web/src/lib/features/report/breakdown/project-summary.svelte apps/web/src/lib/features/report/breakdown/breakdown-row.svelte` → no match (the API-value lines of D1 only; `title={lines.title}` at `project-summary.svelte:146,215` stays).
- [ ] `rg -n "Tooltip" packages/design-system/src/svelte/overlays/provenance-marker.svelte` → no match.
- [ ] `bun run test:web-bundle` passes (or STOP per the tooling note).
- [ ] Gates `check`, `lint`, `typecheck`, `test` exit 0.

---

## Packet E — Notices, focus and announcements (after plans 137 and 138)

### Current state (re-read after 137 and 138 merge; STOP if the shapes differ materially)

- Work toast, mounted conditionally, persistent, Undo, 3 px targets:
  `work-thread-detail.svelte:107` (`let toast = $state<string | null>(null)`),
  `:784-800` (`{#if toast}<div class="wt-toast" role="status">… Undo … ×`),
  styles `work-threads.css:1198-1221` (`.wt-toast button { padding: 3px; }`).
- Skills: `skills-health-slot.svelte:54-80` (5 s auto-dismiss,
  `SUCCESS_MESSAGE_DURATION_MS = 5000`), `:246-256` (`role="alert"` /
  `role="status"` paragraphs mounted conditionally);
  `skills-configuration.svelte:292-296` (same pattern). The 5 s dismissal of
  the passive "Skills refreshed." notice is asserted by
  `apps/web/e2e/skills.spec.ts:469-482`.
- Delegation: `delegation/save-notice.svelte:46-80` (banner classes from the
  design system, conditional `role` paragraphs, action buttons in the alert).
- Sync: `sync-root.svelte:77` (`role="status"` panel),
  `manual-transfer.svelte:281-283` (alert/status panels).
- Design system: `banner`, `bannerError`, `bannerOk` class exports
  (`packages/design-system/src/components/status.ts:44-60`, re-exported at
  `svelte.ts:61-63`), no component.
- Machine rename: `machine-label-editor.svelte:36-44` sets
  `editor = machineLabelSaved()` after `onRename`; the `{#if editor.phase === 'view'}`
  branch (`:47-53`) replaces the focused Save button, and the live region
  (`:76-82`) unmounts with the editor, so neither focus nor the result is
  conveyed. Entering edit does not focus the input; Cancel drops focus too.
  The rename path is exercised with a routed RPC in
  `apps/web/e2e/dashboard.spec.ts:1295-1323`.
- Report freshness: `report-freshness.svelte:34-37` renders
  `Data as of <time>`; only the "New data is ready" branch has `aria-live`
  (`:40`). The in-place Overview update is exercised by
  `apps/web/e2e/session-detail-integration.scale.ts` test "updates Overview
  automatically and resumes after closing a preserved detail".

### Design decisions (binding)

1. New component `packages/design-system/src/svelte/passive/notice.svelte`,
   exported as `Notice` from `packages/design-system/src/svelte.ts`. Reason: no
   component owns notices; four features re-implement one. Props:
   `message: string | null`, `tone: 'success' | 'info' | 'error'`,
   `action?: { label: string; onAction: () => void; disabled?: boolean }`,
   `onDismiss?: () => void`, `autoHideMs?: number`, `placement?: 'inline' | 'floating'`.
2. Live-region rule: the component keeps two empty containers mounted at all
   times (`role="status"` polite, `role="alert"`) and writes the message into
   the one matching `tone`; action and dismiss buttons sit outside the live
   containers. Consumers therefore mount `<Notice>` unconditionally and pass
   `message={null}` when there is nothing to say (a live region inserted
   together with its text is announced unreliably).
3. Persistence rule: a notice with an `action` persists until dismissed or
   replaced; `autoHideMs` is accepted only without an action (type it so that
   both cannot be passed) — this keeps the Skills passive 5 s confirmation and
   the Work Undo toast under one rule. Action and dismiss targets are at least
   24 × 24 px. Styles reuse `banner`/`bannerOk`/`bannerError`.
4. Machine rename: entering edit focuses the input; Save success and Cancel
   return focus to "Rename" (after `tick()`); a failure keeps focus in the
   input. A live region placed outside the `{#if}` announces "Machine renamed
   to <label>" on success.
5. Freshness announcement: a visually hidden polite live region, always
   mounted in `report-freshness.svelte`, receives
   "Report updated · data as of <time>" when `displayedRevision` changes after
   the first render. Nothing on first render; no visual flash, no animated
   counter.

### Steps

**E1.** Build `Notice` with a fixture and SSR test in the design system
(model after `packages/design-system/src/svelte/overlays/overlay-components.test.ts`
and `overlay-fixture.svelte`), then replace the four implementations above.
Delete `.wt-toast` rules from `work-threads.css`, the Skills
`dismissTimer`/`SUCCESS_MESSAGE_DURATION_MS` code (moved into `autoHideMs`) and
any Skills `operationNotice`/`passiveOperationNotice` style left without a
consumer.

**E2.** Machine rename focus and announcement per decision 4.

**E3.** Freshness announcement per decision 5.

### Tests

- Design system: SSR test that `Notice` with `message={null}` renders both live
  containers empty; with `tone: 'error'` the text is inside `role="alert"`; the
  action button is not inside a live container. Browser fixture (extend
  `packages/design-system/src/svelte/controls/controls.browser.ts` or the
  overlays one, per ADR 0006's design-system exception): `autoHideMs` hides the
  message; an action notice does not auto-hide; buttons measure ≥ 24 px.
- `apps/web/e2e/work-threads.spec.ts` Undo tests (`:157-280`) keep passing;
  add a size assertion on the Undo button (≥ 24 px).
- `apps/web/e2e/skills.spec.ts:469-482` keeps passing unchanged.
- `apps/web/e2e/dashboard.spec.ts` rename flow (`:1320-1323`): after Save,
  `await expect(page.getByRole('button', { name: 'Rename' })).toBeFocused()`
  and the live region contains "Machine renamed to Renamed Machine"; add a
  Cancel case asserting focus on Rename; after clicking Rename the
  "Machine label" textbox is focused.
- `apps/web/e2e/session-detail-integration.scale.ts` "updates Overview
  automatically…": after the revision changes, assert the freshness live region
  (`[data-report-update-announcement]`) contains "Report updated"; on initial
  load it is empty. `apps/web/src/lib/features/report/core/report-components.test.ts`:
  first render has an empty announcement region.

**Verify**: `bun run --cwd packages/design-system test:browser` → exit 0;
`cd apps/web && bun --bun playwright test e2e/work-threads.spec.ts e2e/skills.spec.ts e2e/dashboard.spec.ts e2e/delegation.spec.ts` → pass;
the production-build scale spec command from the table → pass.

### Done criteria (E)

- [ ] `rg -n "wt-toast|SUCCESS_MESSAGE_DURATION_MS" apps/web/src` → no match.
- [ ] `rg -n "role=\"status\"|role=\"alert\"" apps/web/src/lib/features/skills/management apps/web/src/lib/features/delegation/save-notice.svelte apps/web/src/lib/features/sync/sync-root.svelte apps/web/src/lib/features/sync/manual-transfer.svelte` → no match (they come from `Notice`), except regions unrelated to operation notices, each named in the report.
- [ ] `bun run lint` exits 0 (design-export checker included); `bun run test:web-bundle` passes or STOP per the tooling note.

---

## Packet F — Record the Work stylesheet exception

### Current state

- Six plain stylesheets under `apps/web/src/lib/features/work`
  (`threads/work-threads.css` 1,846 lines, `timeline/work-timeline.css` 790,
  `threads/work-thread-pilot.css` 500, `threads/work-session-cascade.css` 391,
  `disk/work-disk.css` 307, `threads/work-task-pane.css` 131; 3,965 total),
  imported by `work-threads-page.svelte:54-56`, `work-timeline-view.svelte:23`,
  `work-thread-pilot.svelte:30`, `work-session-cascade.svelte:23`,
  `work-disk-table.svelte:7`. About 190 distinct `.wt-*` selectors; 19 of 39
  Work components (fixtures included) use them.
- Theme bridge: `threads/work-thread-styles.ts:3-24` (`threadSurface` sets
  `--wt-*` custom properties from Panda tokens so the route-only stylesheets
  read the pruned palette); allowlisted in
  `apps/web/theme-token-references.test.ts:45-70`.
- Everything else uses Panda `css()` through the design system
  (`docs/architecture.md:668-673`). No ADR mentions the exception
  (`rg -i "wt-|work-threads.css" docs` → nothing).

### Steps

**F1.** Write `docs/adr/NNNN-work-route-stylesheets.md` with the next free
number in `docs/adr/` at execution time (0093 is the last on main at planning
time, so 0094 unless another plan took it first). Follow
the format of a recent ADR (e.g. `docs/adr/0093-typescript-7-native-type-check.md`).
Decision text:
- The six Work stylesheets are an accepted, bounded exception to Panda
  styling. They read theme values only through the `--wt-*` aliases set by
  `threadSurface`.
- No new plain stylesheet and no new `wt-*` class outside
  `apps/web/src/lib/features/work`; new Work components use Panda `css()`.
- A Work view migrates to Panda only when it is reworked for another reason;
  no standalone migration. Deleting a stylesheet removes its imports and any
  `--wt-*` alias left without a reader (and its allowlist entry).
- Rejected alternatives: a big-bang migration (L effort, visual-regression
  risk, no user benefit); status quo without a record (agents keep extending
  `wt-*`).
Add its row to `docs/adr/README.md`'s table.

**Verify**: `rg -n "work-route-stylesheets" docs/adr/README.md` → one match;
`git diff --stat` shows only the new ADR and the README.

### Done criteria (F)

- [ ] ADR file and index row exist; `bun run check` exits 0. Documentation
  only: no code change.

---

## Design decisions (binding on the executor) — summary

Each packet lists its own; in short: raw `:active` selector, never Panda
`_active` (A); 180 ms progress entry delay in CSS (A); one injectable
debounce helper, 150 ms for queries, 600 ms keyboard settle in the shared
state machine (B); `navigation.ts` owns titles and breadcrumbs, one `<title>`
owner per route tree, `↗` only for external links (C); per-metric marker only
for non-exact values, never nested in a button, opening on tap as a Popover,
readout kept mounted while the pointer or focus is in it (D); an external
history change cancels a pending query write (B); one `Notice` with stable
live containers and an action-or-auto-hide rule (E); the Work stylesheet
exception recorded, convergence only on rework (F).

## Findings re-checked and dropped

- Review lead "`executiveMetricButton` overrides the pressed background through
  `cx()` ordering": rejected. It is `css({ minH: '44px' })`
  (`apps/web/src/lib/features/report/range/activity-explorer.svelte:57`),
  combined at `:480` as `cx(presetButton, executiveMetricButton)`; it sets no
  background, so no atom conflicts with the new `&:active` rule. Any other
  `cx()` combination with a recipe that sets `bg` would resolve by stylesheet
  order, not call order: packet A's e2e test is the guard.

- "Skeletons" and a minimum display time for waiting indicators (audit
  "hitstop"/"perceived latency" notes): the audit itself recommends not doing
  them; nothing to plan.
- The 32 × 18 px skill toggle and the Work timeline's missing `aria-busy` are
  audit notes outside the assigned findings (not in K33–K36); not planned here.

## Test plan (all packets)

Every behaviour change above has a test through a model (`session-table-model`,
`debounced-commit`, `time-range-control-state`, `navigation`,
`work-coverage-model`), an SSR render (`overview-components`, design-system
`Notice`, `report-components`) or the browser (Playwright specs named per
packet). No test reads a source file to match its text. No `.only`/`.skip`.
Browser regressions stay in the single Playwright stack (ADR 0006); the
design-system browser fixture is its accepted exception.

## STOP conditions

- An excerpt above no longer matches the code at its symbol (drift), in
  particular after plans 137/138 for packet E.
- Panda emits the `'&:active:not(:disabled)'` rule with lower specificity than
  a recipe's attribute state so that a selected preset looks pressed at rest
  (A test fails twice).
- Removing a page's `<title>` leaves any route without a title, or two titles
  appear in SSR HTML, and the cause is outside the owners named in C.
- The keyboard-run interaction breaks an existing pointer-drag test in
  `time-range.spec.ts` or `work-threads.spec.ts` after one fix attempt.
- `bun run test:web-bundle` fails on size (see tooling note).
- A step would need a server import in browser code, a new RPC, or a change to
  `packages/web-contract`.
- axe reports a new violation you cannot fix inside the packet's files.

## Maintenance notes

- `range-brush.svelte` and `activity-explorer.svelte` duplicate most of their
  brush plumbing; B touches both identically. Merging them is out of scope here
  and would make the next timing change a one-file edit.
- After packet D, `ProvenanceMarker` and the executive overview's
  `explanationMarker` both open a Popover. Merging the two into one
  design-system marker is a later cleanup, not part of this plan.
- New destinations must be added to `navigation.ts` only; the title and
  breadcrumb follow. A reviewer should reject a page-level `<title>` outside
  the owners listed in packet C.
- New operation feedback should use `Notice`; a reviewer should reject a new
  conditional `role="status"` paragraph.
- Reviewers of B should check that no brush can leave a pending settle after
  unmount (cancel on destroy) and that blur flushes.

## Execution notes

- 2026-12-07, packet B follow-up (after pull request #163): the navigation
  heading and the two range brushes now order navigations by when they started,
  never by comparing addresses, which removes the two known limits #163
  declared. The heading recognises the router navigation that was on its way
  when it sent its own target by that navigation's target object (SvelteKit
  makes one per navigation it starts: link, `goto`, history traversal), so a
  Back to an entry whose address equals that older navigation is the heading
  (`navigation.test.ts`, `navigation-owner-context.test.ts`). A brush that drops
  its pending ranges during a gesture now holds the range that landed, so a
  range sent at the release is waited for alone and the address range is not
  drawn in between (`time-range.spec.ts`, the traversal rows "… sends the range
  it ends on", period and Activity; the link variant never had the redraw). The
  Back sequence stays at the model seam: holding a traversal on its way in the
  browser needs control over when the report's prefetch resolves.

## Execution note — packet C, Work part (2026-12-07)

Done on top of `7aafe056` (the shell part of packet C, merged by #163), with
Operator decision 1 = A.

- Titles (decision 2): `/work/sessions` takes its tab title from
  `shellLocationFor` in `routes/work/sessions/+page.svelte` ("Session intake ·
  ai-usage"); `work-page.svelte` no longer writes one. `/work` keeps the only
  feature-owned title in `work-threads-page.svelte`: the selected task's title,
  or "Work · ai-usage".
- Names (C3): the Pilot `h1` and the lanes eyebrow read "Work", the task's
  page crumb and the leave-task link read "← Work", the Disk eyebrow reads
  "Work · Disk", the `/work/sessions` heading reads "Session intake" (eyebrow
  "Resume" kept), and `docs/delegation.md` says "Work → Delegation results".
- Glyphs (C5, decision 4): the two in-app link pairs on the Work heads end in
  `&nbsp;<span aria-hidden="true">→</span>`; the six links that open GitHub
  or Jira in a new tab (Jira intake, combination preview, PR and ticket
  artifacts, GitHub marker, the task's "Open PR on GitHub") end in
  ` <span aria-hidden="true">↗</span><span class="wt-sr">(opens in a new tab)</span>`.
  The space before the arrow separates the label from the announced suffix
  (Svelte trims a leading space inside the `.wt-sr` span).
- Tests: `work-threads.ssr.test.ts` checks every new-tab link of the list and
  of each fixture task for the hidden arrow and the announced suffix, one
  arrow per such link and none elsewhere, and the "← Work" page crumb;
  `work-disk.ssr.test.ts` renders the Disk view head. The e2e assertions that
  encoded the old copy changed only their names: "← My work" → "← Work", the
  Pilot heading "My work" → "Work", the `/work/sessions` heading "Work" →
  "Session intake", "Delegation results ↗" → "Delegation results" (the arrow
  is hidden), external link names "X ↗" → "X (opens in a new tab)", and
  `svelte-shell.spec.ts` now expects the exact titles "Work · ai-usage" and
  "Session intake · ai-usage" instead of any "· ai-usage" title.
- `compact-review.spec.ts` ("Work mobile utility links and filters stay
  usable") counted the client boxes of each head link to prove it sits on one
  line; the hidden arrow is a box of its own (in a fallback font a little
  higher), so it now counts lines: a box less than half over the previous ones
  starts a new line. Checked separately: one line gives 1, a wrapped link gives
  more, also with `line-height: 1`.
- Not covered by a unit render: the Pilot `h1`, the lanes eyebrow and the
  in-app `→` links live in `work-threads-page.svelte`, which needs the routed
  page state to render. `work-pilot.spec.ts` holds them in the browser: the
  lanes eyebrow "Work", both head link pairs (exact names "Session intake" and
  "Delegation results", visible text ending in a hidden `→`) in the lanes and
  Pilot views, and the tab title ("Work · ai-usage", the open task's title on
  its full page, "Work · ai-usage" again after "← Work").
- Left for the items that own those lines: two in-app links still show a
  visible `→` that a screen reader reads as part of the name, "Open “…” →" on a
  task combined into another (`threads/work-thread-detail.svelte`, combined
  banner) and "Open task for this day →" (`threads/work-thread-list.svelte`).
  Neither line was in this item's scope.

## Execution note — packet C, later part (2026-12-09)

The later packet recorded when the plan 139 wave was reviewed, and the known
limit #163 declared ("an address whose path is written with percent-encoded
letters that the router still matches gets the product-only name"), are done.
The limit is gone.

- Rule: the identity of the page on screen (the destination that owns it, and
  the session or campaign panel it opens) is read once, from SvelteKit's match
  (`route.id` and `params`), by `shellPageFor` in
  `features/shell/navigation.ts`. The tab title (`shellLocationFor(page)` in
  every route title call), the breadcrumb (`app-shell.svelte`), the desktop
  rail and the mobile navigation (`isActiveShellDestination`,
  `isActiveReportTab`, `mobileNavigationFor(page, …)`), the detail panel and
  its focus restore (`report-destination-owner.svelte`, `routedReportDetail`)
  and the report layout loads (`(report)/+layout.server.ts`, `+layout.ts`) take
  it from there. The regex copy of the Skills routes and
  `isActiveManagementDestination` are deleted; an exhaustive table over
  SvelteKit's generated `RouteId` names each route's owner, so a new route
  fails the type check until it is given one.
- Decision 2 holds unchanged (one name per page); this packet makes every
  reader take it from one place. The reverted fix `1d4ca360` decoded the
  pathname in the title only; this one re-implements no decoding.
- Behaviour that changes, only on unusual addresses: `/skills/%67lobal…`,
  `/%73essions/<id>`, `/w%6Frk/sessions` and `/%6Fbservatory` are named,
  marked and opened as the page the router renders; a not-found address below a
  destination (`/skills/a/b/c/d`, `/skills/global%2Fx`, `/sync/x`) no longer
  marks that destination in the rail. Canonical addresses are unchanged.
- Loads: the report layouts read `route.id` and the panel's param inside
  `untrack`, so neither a filter change nor opening a detail re-runs them; the
  server prefetches the detail the router matched (`ReportRoutePage` in
  `report-bootstrap.ts`). `route-load-dependencies.test.ts` now records
  `route.id` and `params.<key>` reads as tracked or untracked.
- The report builds on the canonical address of the panel the router opened
  (`routedPageUrl` in `navigation.ts`, used by the shell heading and the
  report destination owner), so closing a direct detail typed with an encoded
  letter replaces its history entry as on the canonical address, and a filter
  change keeps the heading.
- Both ends of a navigation are read from SvelteKit's match of that end
  (`navigation.from` and `navigation.to` carry `route.id` and `params`):
  report scroll keeping (`shouldPreserveReportScroll`) and the view
  transition decision and direction (`view-transitions.ts`). The first report
  move on a direct detail typed with an encoded letter (closing the panel,
  j/k, a filter change) keeps the report scroll and plays no
  cross-destination transition, as on the canonical address; going back to
  such an address from inside the report does the same; from another
  destination it plays the same transition as its canonical form. An end with no match (a not-found address)
  keeps its address reading as a non-report page, and leaving the app is
  unchanged. `to` is read through its match too: SvelteKit hands it over,
  and a Back can return to an address typed with encoded letters.
- Target readers keep their URL readings: `report-intent.ts`,
  `report-navigation.ts` (its current address reaches it canonical through
  `routedPageUrl`), `report-tab-target.ts` and the rail's link-click prefetch
  read addresses the app builds canonically (`sessionRoutePathname`).
  `staysOnPage` also sees a Back target, which on an entry typed with encoded
  letters reads as leaving the report until the traversal lands (transient,
  and already so before this change).
- Tests: `navigation.test.ts` reads the route id and params of every address
  of the table from SvelteKit's own matcher (the client route table
  `svelte-kit sync` generates, with Kit's `decode_pathname` and `find_route`),
  and checks that the panel opened from the matched params equals
  `sessionRouteFor` for the canonical addresses, `%2F` and `%25` included.
  `svelte-shell.spec.ts` gains five rows (Skills address with an encoded
  letter, session address with an encoded letter, closing that session's
  panel replaces its entry, closing it starts no view transition, not-found
  address below Skills); the not-found row reads the server-rendered
  document, because the browser failure gate refuses an unannounced document
  404. The SvelteKit matcher the tests use is one fixture
  (`shell/kit-router.fixture.ts`), shared by the navigation, view transition
  and motion tests.
- Left out: the Skills page body still selects its drawer from the raw
  pathname, so `/skills/%67lobal/alpha-skill` shows the Skills worktable
  without the drawer (unchanged); the demo route policy in
  `hooks.server.ts` also reads the raw pathname; the Campaigns page's focus
  restoration after a panel closes compares the typed path with
  `/campaigns` (unchanged since before this packet). All three are outside
  this packet.

## Execution note — packet E, part a (2026-12-07)

Done on `plan-139-e-a-notices-rename-focus-freshness`, base `c6e3590b`:

- **E1 (Skills, Delegation, Sync)**: `Notice` in
  `packages/design-system/src/svelte/passive/notice.svelte` (props typed in
  `notice.ts`, exported as `Notice` from `svelte.ts`). Both live containers are
  always mounted and only the text goes inside them; action, dismiss
  ("Dismiss notification") and an optional `details` snippet sit outside them.
  `details` was added to decision 1 because Delegation's conflict notice has two
  buttons and its invalid and re-apply notices carry a list. The box is drawn
  on the live container that holds the text when the notice has no controls
  (so `skills.spec.ts` "refreshes the skills snapshot…" passes unchanged) and on
  the notice element when it has some; an empty notice takes no space. Consumers:
  `skills-health-slot.svelte` (floating; the timer and
  `SUCCESS_MESSAGE_DURATION_MS` became `autoHideMs={5000}` on the passive
  refresh confirmation only), `skills-configuration.svelte`,
  `delegation/save-notice.svelte` (every branch),
  `sync/sync-root.svelte` (the engine-availability panel) and
  `sync/manual-transfer.svelte` (the operation notice; the merge preview panel
  is not an operation notice and keeps its own `role="status"`). The Skills
  `notice`/`errorNotice`/`operationNotice`/`passiveOperationNotice` styles and
  the Sync `operationPanel`/`errorPanel` styles lost their consumers and are
  deleted.
- **E2**: Rename focuses the label field; Save success and Cancel return focus
  to Rename; a failed save keeps it in the field; "Machine renamed to <label>."
  goes into a visually hidden polite region outside the view/edit branches.
- **E3**: `report-freshness.svelte` keeps a visually hidden `aria-live="polite"`
  region (no `role="status"`), `data-report-update-announcement`, filled with
  "Report updated · data as of <time>." when the displayed revision changes
  after the first render.
- Tests: design-system `passive/notice.test.ts` (SSR) and new rows in
  `controls/controls.browser.ts`; `e2e/dashboard.spec.ts` rename focus test;
  `report-components.test.ts` and `e2e/session-detail-integration.scale.ts`
  announcement assertions; one `e2e/skills.spec.ts` row (two refreshes each
  confirm). Existing assertions changed only to locate the same role inside a
  marked notice (`delegation.spec.ts`) or inside the drawer (`skills.spec.ts`).

Left for part b: the Work toast in `work-thread-detail.svelte` (`.wt-toast` in
`work-threads.css`) moves to `Notice` (`placement: 'floating'`, `action`,
`onDismiss`), with the Undo size assertion in `work-threads.spec.ts`. Until
then the done-criterion `rg -n "wt-toast" apps/web/src` still matches.

## Execution note — packet E, part b (2026-12-10)

Done on `plan-139-e-b-work-toast-notice`, base main `6fd9d934`, main `4a0c6060` merged before the final gates:

- **E1 (Work toast)**: the Work task detail's confirmation ("Follow-up ended", "Session detached · history
  stays", "Resume note saved", …) is one `Notice` (`placement="floating"`, `tone="info"`, marker
  `data-work-toast`) mounted unconditionally in `threads/work-thread-detail.svelte`; Undo is its `action`
  (disabled while the pane is busy), "Dismiss notification" its `onDismiss`, and it has no `autoHideMs`, so
  every confirmation stays until dismissed or replaced, as before. Words unchanged. `.wt-toast` and
  `.wt-toast button` are deleted from `threads/work-threads.css`; no `--wt-*` alias lost its readers.
- **Notice, amended for a notice with both controls**: the toast was the first `Notice` with an action
  and a dismiss. The `banner` grid has two columns, so the dismiss wrapped, stretched, onto a second row.
  The action and the dismiss now sit in one flex control group, the box's second column; the `banner`
  recipe is unchanged. A notice with neither control keeps its markup; a notice with only an action or
  only a dismiss now has its button inside the group (no page mounts that shape except the Work
  confirmation after Undo, which has only a dismiss).
- **Floating placement**: below `sm` the box is placed with 12 px insets instead of
  `w: calc(100vw - 24px)`. `100vw` counts a classic scrollbar: where one takes width (the root keeps a
  stable gutter, 15 px in headless Chrome) the box started 3 px left of the screen; a phone with overlay
  scrollbars was not affected. An automatic left margin keeps the box 12 px from the right once it
  reaches its 420 px cap (445–639 px), where the two insets cannot both hold: without it the box fell to
  the bottom left in that band. Positions from 640 px are unchanged. The box overlaps neither the mobile
  bar (320, 375 px) nor the dock (768, 1024, 1440 px), on main or after, so its bottom offset is unchanged.
- Tests: `work-threads.ssr.test.ts` (the notice is mounted before any action, empty, without controls);
  design-system `passive/notice.test.ts` (action and dismiss in one group); `e2e/work-threads.spec.ts`
  (the status container exists empty before the action; Undo and dismiss at least 24 × 24 px; axe with the
  notice shown; at 375 px Undo and dismiss share a row, the dismiss is no wider than on a dismiss-only
  notice, and the box spans the area a fixed element can use, 12 px from each side; at 600 px the box
  keeps 12 px from the right at its 420 px cap). Existing browser locators changed only to find the Undo
  inside the marked notice, or to count every alert except the notice's own empty region.
- The done criterion `rg -n "wt-toast|SUCCESS_MESSAGE_DURATION_MS" apps/web/src` → no match now holds.

Left open (limits, none changed by a test of this item unless said):
- At 320 px the notice covers the "Reopen" button of the "What's left" card; at 375 px it can touch it
  (its position depends on the title's length). After Undo at 375 px it covers the thread toolbar.
- In the side view at 1600 px it covers the "Resume note, if needed" summary at rest: the box moved from
  bottom centre to bottom right.
- A confirmation shown while a drawer is open sits under it (notice z-index 50, drawer backdrop 59,
  drawer 60; the old pill was 60).
- Focus falls to the page body after Undo and after Dismiss, on main and here alike.
- Whether Undo is disabled while the pane is busy is pinned by no test, on main and here alike.
- The design-system overlay browser fixture fails on main and here at the same assertion ("mobile Drawer
  spans the viewport"), so the overlay checks after it ran on neither.
- No Sync spec ran (the Atelier management spec opens `/sync`); the rest of the production browser suite
  and the full browser suite were not run locally.

2026-12-11, on main at `045d0c65`, packet E's three done criteria, run as written: `rg -n "wt-toast|SUCCESS_MESSAGE_DURATION_MS" apps/web/src` gives no match (exit 1); the `role="status"|role="alert"` search gives one match, `apps/web/src/lib/features/sync/manual-transfer.svelte:334`, the merge preview panel, which the packet E part a note (2026-12-07) names as not an operation notice; `bun run lint` exits 0, and `bun run test:web-bundle` passes (38 tests) after `bun run build`.
