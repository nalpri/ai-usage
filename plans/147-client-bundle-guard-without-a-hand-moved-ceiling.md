# Plan 147: Replace the Hand-Moved Client Bundle Ceiling With a Delta Against the Base

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report; do not improvise. Do not start Step 1 before the operator has
> answered "Operator decisions" D1: the steps below are written for the
> recommended option (B) and say exactly what changes under A, C or D. When
> done, update the status row for this plan in `plans/README.md`, unless a
> reviewer dispatched you and told you they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- apps/web/bundle apps/web/e2e/session-scroll-benchmark-closure.ts apps/web/e2e/session-scroll-benchmark.scale.ts apps/web/package.json .github/workflows/pr-checks.yml docs/adr/0020-bundle-ceiling-and-drift-guard.md docs/adr/README.md`
> If any of these files changed, compare the "Current state" excerpts with the
> live code before proceeding. A moved `RECORDED_GZIP_CLOSURE_BYTES` value is
> not a stop by itself (it is the number this plan deletes); a new budget
> constant, a new size assertion or a rewritten CI job is.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: LOW (test and CI code only; no product code, no store, no browser behaviour changes)
- **Depends on**: none. Shares `.github/workflows/pr-checks.yml` with plan 140 (TOOL-09 pins actions, PERF-08 splits browser jobs, TOOL-02 adds the post-build checks to `verify`); whichever lands second rebases. Plan 148 step 0 uses the measurement command this plan adds.
- **Category**: dx
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477), and an operator statement of the same day: the ceiling is an arbitrary value, moving it by hand each time brings little, the guard should be revisited, and it must not become an argument against moving validation to Effect Schema (plan 148).

## Why this matters

`apps/web/bundle/client-bundle.test.ts` fails CI when the report's first load
(the gzip "initial closure") passes either of two numbers that people edit by
hand: a 315,000 B ceiling and a 309,001 B recorded measurement with a 2 %
band. In fifteen weeks the recorded number moved eleven times and the ceiling
twice. The band was exceeded at least three times, and each time the answer
was to re-record. It never found the eager dynamic import it was written to
catch. The ceiling sits 5,999 B above today's measurement, under the headroom
that ADR 0020 itself requires, so the next feature or the first Effect Schema
phase in the browser would turn into a ceiling debate.

After this plan, CI measures the first load of the change and of its base in
the same job and writes the delta and the chunks that moved to the job
summary. Under the recommended option it fails only on a jump large enough to
be a lazy chunk going eager, and a commit line can accept that jump. No
number has to follow the measurement upward.

## Findings covered

| Label | Statement | Resolved by | Verification |
| --- | --- | --- | --- |
| OP-147 | Operator, 2026-12-03: the hand-moved ceiling brings little; revisit the guard; it must not gate the Effect migration | Steps 1–6 | Not an audit finding. Re-read the file, its 18-commit history and ADR 0020 (below). |
| Effect-schema section, "the client bundle is the hard point" (5,999 B headroom) | The ceiling would gate plan 148's browser phases | Steps 2 and 6 (no absolute ceiling remains). Plan 148 owns the measurement it records | Audit: re-read. Confirmed: `client-bundle.test.ts:35` (315,000) and `:53` (309,001). |
| TOOL-02, bundle half | `verify` does not run `test:web-bundle`, so a budget failure shows up one push later | **Owned by plan 140.** Once this plan lands, that test has no size budget, so adding it to `verify` cannot fail on size | Re-read: `package.json:43` ends at `bun run build`; `.github/workflows/pr-checks.yml:98-99` runs both post-build checks. |

## Current state

### The guard file (`apps/web/bundle/client-bundle.test.ts`, 307 lines)

- `:11-17` read the emitted build; they never produce one. CI builds in the step
  just before (`.github/workflows/pr-checks.yml:97-99`).
- `:24-28` the closure's entry keys: the SvelteKit client entry, `app.js` and the
  report route's layout and page nodes (`reportRouteClientEntryKeys`).
- `:30-35` the ceiling:
  ```ts
  // apps/web/bundle/client-bundle.test.ts:31-35
   * A product decision, not an accounting of history: the report's first load stays under 315 KB
   * gzipped. Raising it is a deliberate choice about what the app costs to open, and the reason
   * belongs in the commit that raises it.
   */
  const INITIAL_GZIP_CLOSURE_CEILING_BYTES = 315_000;
  ```
- `:37-54` the recorded measurement and the band. The comment at `:45-52`
  records the history of the last two moves and says that the demo payload
  (`src/lib/foundation/report-data.ts`, about 1.3 KB gzip) still ships:
  ```ts
  // apps/web/bundle/client-bundle.test.ts:53-54
  const RECORDED_GZIP_CLOSURE_BYTES = 309_001;
  const GZIP_CLOSURE_DRIFT_TOLERANCE = 0.02;
  ```
- `:56-57` `REPORT_ENTRY_MAXIMUM_BYTES = 720_000` (uncompressed report page entry).
  This value has not changed since July 2026 (`git log -S'720000'`: last touched
  by `4e2cc48d`, carried over by `fb5b0048`). It is not a hand-moved number in
  practice.
- `:77-126` a private manifest walk (`readClientManifest`, `initialAssetPaths`,
  `readInitialAsset`, `readInitialStylesheet`) that duplicates
  `apps/web/e2e/session-scroll-benchmark-closure.ts:84-123`.
- `:163-168` `gzipClosureBytes`: gzip level 9 per asset, summed. This is the
  same algorithm as `measureInitialStaticClosureBytes` in
  `apps/web/e2e/session-scroll-benchmark-closure.ts:125-145`, which also gives
  raw and brotli totals.
- `:170-188` `budgetFailures` (the ceiling message and the drift message, which
  says "update RECORDED_GZIP_CLOSURE_BYTES in this file").
- Tests:
  - `:191-208` served Panda CSS has resolved tokens: **keep**.
  - `:210-224` no `token(` left in any emitted or theme stylesheet: **keep**.
  - `:226-246` responsive breakpoints the quota rail depends on: **keep**
    (`docs/generated-tooling-ownership.md:72` cites these assertions).
  - `:248-277` exactly the theme tokens and keyframes used: **keep**.
  - `:279-288` report entry under 720,000 B: **keep**.
  - `:290-300` e2e fixture keys absent from production scripts: **keep**.
  - `:302-306` `keeps the report first load within its gzip budget`:
    **this is what the plan replaces**.

### The shared measurement module (`apps/web/e2e/session-scroll-benchmark-closure.ts`, 145 lines)

- `:17-44` `reportRouteClientEntryKeys(appDir)` reads
  `.svelte-kit/build/output/server/manifest-full.js` through `createRequire`.
  The guard and the benchmark both import it.
- `:84-115` private `initialAssetPaths(appDir)`, `:117-123` private
  `readInitialAsset`, `:125-145` exported `measureInitialStaticClosureBytes(appDir)`
  returning `{ assetCount, brotliBytes, gzipBytes, rawBytes }`.
- Consumers: `apps/web/bundle/client-bundle.test.ts:5` and
  `apps/web/e2e/session-scroll-benchmark.scale.ts:7,567`. The benchmark writes
  the closure into its JSON output (diagnostic only; the `≤ 276,757 B` figure in
  `docs/session-scroll-benchmark.md:34` is a historical plan 031 condition that
  nothing enforces).

### Scripts and CI

- `apps/web/package.json:21` `test`: `bun --filter @ai-usage/design-system build && bun run dev:prepare && bun test src ./*.test.ts`
  (does not include `bundle/`). `:22` `test:bundle`: `bun test bundle`.
- `package.json:37` `test:web-bundle`: `bun run --cwd apps/web test:bundle`. `:43`
  `verify` does not run it.
- `.github/workflows/pr-checks.yml:82-99` job `unit-build` ("Unit, Build, Client
  Boundary"): checkout with `fetch-depth: 0`, install, `bun run test`,
  `bun run build`, `bun run test:web-client-manifest`, `bun run test:web-bundle`.
- `.github/workflows/pr-checks.yml:23-65` job `changes`: for a pull request the
  checkout is the merge commit, so `HEAD^1` is the base branch tip (comment at
  `:34-37`). `browser` is `false` only when every changed file is
  documentation or `apps/cli/*`.
- `permissions: contents: read` (`:14-15`). The job summary
  (`$GITHUB_STEP_SUMMARY`) needs no further permission.

### The decision record

- `docs/adr/0020-bundle-ceiling-and-drift-guard.md` is the decision. Its
  "Decision" section (`:20-31`) still says "a round **305 000 B ceiling**". The
  2026-11-08 amendment (`:62-79`) raised it to 315,000 B, but the header
  (`:4-6`) lists only the 2026-10-24 amendment. The "headroom expectation"
  (`:46-53`) says the recording should sit at least one drift tolerance (2 %)
  under the ceiling. It has not since 2026-10-24: 535 B, then 2,138 B, then
  5,999 B against the 6,180 B required today. ADR 0020 also carries two rules
  this plan keeps: no per-feature byte ledger (`:83`), and no per-component
  `import()` splitting of the design system to cut weight (`:33-36`).
- `docs/adr/README.md:3-5`: a superseded record is never rewritten beyond its
  status header, and the superseding record names the exact clauses it
  replaces. `:30-33` define Superseded, Retired and amended. Row `:58` is
  ADR 0020's.
- `docs/adr/0076-browser-boundary-orpc-contract-and-tanstack-query.md:14,134`
  cites ADR 0020 for "adds no schema bytes to the initial closure". That stays
  true; leave ADR 0076 alone (plans 141 and 148 own its amendments).

### What the history shows (all 18 commits that touched the file)

Values are the recorded number after each commit, read with
`git show <sha> -- apps/web/bundle/client-bundle.test.ts`, plus the commit
bodies.

| Commit | Date | Recorded (B) | Delta | What happened |
| --- | --- | ---: | ---: | --- |
| `fb5b0048` #41 | 08-23 | 284,579 | n/a | Guard created; 300,000 ceiling; it replaced a 21-line ledger that "never refused anything" |
| `6ea7c5c4` #53 | 09-08 | 290,372 | +5,793 (+2.04 %) | Over the band in one commit; re-recorded, no discussion |
| `6523d6aa` #58 | 10-04 | 296,243 | +5,871 (+2.02 %) | CI: "64 B over the historical drift guard"; growth judged legitimate; re-recorded |
| `feff2229` #63 | 10-20 | 301,473 | +5,230 | **Ceiling exceeded on main; answered by raising it to 305,000** |
| `ac877591` | 10-24 | 299,795 | re-baseline | Panda 2 measured on another tree |
| `2f0213ee` | 10-24 | 304,465 | +4,670 | SvelteKit 3 + Panda 2 |
| `39c34d32` | 10-24 | 300,373 | −4,092 | **Ceiling exceeded at 305,058; answered by a real reduction** (Panda unused tokens and keyframes: stylesheet 23,768 → 19,082 B) |
| `421b4078` | 10-24 | 300,502 | +129 | |
| `4088634a` #67 | 10-25 | 304,220 | +3,718 | Work destination in the shell |
| `fbb8c50b` #74 | 10-26 | 304,123 | −97 | Narrow parser |
| `84eff89d` #95 | 11-09 | 312,862 | +8,739 (+2.87 %) | **Ceiling raised to 315,000** and band re-recorded in the same commit |
| `5fc468ea` #102 | 11-18 | 309,001 | −3,861 | **Ceiling exceeded at 315,717; answered by a real reduction**: synthetic report destination and e2e fixtures compiled out of production (−6,716 B) |
| `14bef4dc`, `9e5916d2`, `2827f78c`, `b93f2f6d`, `73606226`, `ff7309b9` | | n/a | n/a | No change to either number |

What the guard did and did not catch:
- **The drift band** (the recorded number) was exceeded at least three times
  (#53, #58, #95). Each time the answer was to re-record. In none of these
  cases did it identify an eager import. Every catch it made was ceremony.
- **The ceiling** was exceeded four times. Twice the answer was to raise it
  (+5,000 B and +10,000 B). Twice the answer was a real reduction (−4,685 B and
  −6,716 B, about 11.4 KB in total). Both real reductions undid weight that had
  built up over several commits, not one jump.
- Lazy chunks are the candidates for "a dynamic import goes eager". They were
  read from the stale local build of 2026-11-08 (`.svelte-kit/build/output`,
  gzip level 9, own chunk only), so treat them as an order of magnitude:
  - Route nodes: 6.9–58 KB.
  - `session-detail-members-query-slot.svelte`: 23.1 KB.
  - `session-table.svelte`: 19.7 KB.
  - `dashboard-breakdown.svelte`: 12.9 KB.
  - `quota-history-panel.svelte`: 4.8 KB.
  - `campaign-replay.svelte`: 4.3 KB.

## Operator decisions

### D1: What replaces the two hand-maintained numbers

All options except C keep the six structural tests listed above, keep
`REPORT_ENTRY_MAXIMUM_BYTES`, and move the measurement code to one module
(Step 1).

- **(A) Report only.** Delete the ceiling, the recorded number and the budget
  test. A new CI job builds the base (decision 4: `HEAD^1`, or the previous tip of `main` on a push) and the change, and writes the
  totals, the delta and the chunks that moved to the job summary. It never
  fails on size; it fails only if it cannot measure.
  - Removes: both numbers, the budget test, the ADR 0020 headroom rule.
  - Loses: any failing check on size. Neither of the historical real
    reductions would have been forced: someone would have had to read a
    summary.
- **(B) Report plus one automatic tripwire (recommended).** Same as A. In
  addition the job fails when the change grows the closure by more than
  10,000 B gzip against its own base, unless a commit message in the change
  carries a line `Bundle-Growth: <reason>`.
  - Removes: both hand-moved numbers.
  - Adds: one fixed policy constant. It does not follow the measurement and
    changes only if the policy changes.
  - Would have tripped zero times in the history above (largest legitimate
    single-commit growth: +8,739 B). It catches a route node or one of the
    larger lazy chunks going eager.
  - Misses: small lazy chunks (4–5 KB), slow creep, and both historical real
    reductions, which were accumulations.
- **(C) Status quo.** Close the plan as REJECTED. Fix nothing, not even ADR
  0020's stale "305 000 B" sentence: that is plan 141's area (docs in phase),
  so report it there.
- **(D) Drop the recorded number only, keep the ceiling.** Delete the drift
  band and the recorded number, the half that only ever produced ceremony.
  Keep the 315,000 B ceiling, the half that twice forced a real reduction.
  Amend ADR 0020 in place instead of superseding it. Add the summary job of
  option A.
  - Keeps: the one number with a record of catches.
  - Conflicts with: the operator's statement, and with plan 148. With 5,999 B
    of headroom, the ceiling remains a gate on browser-side Effect Schema.

**Recommendation: B.** It meets the operator's goal (no number follows the
measurement, plan 148 is not gated) and keeps a failing check for the
regression class the guard was written for. The summary keeps creep visible
on every PR. D is the option the catch record favours most; it is listed
because the plan should not hide that record.

What each option changes in the steps:
- A: skip the tripwire parts of Steps 3 and 4 (`CLOSURE_JUMP_TRIPWIRE_GZIP_BYTES`,
  `acceptedGrowthReason`, `--commit-messages`); the CLI exits 0 whenever both
  builds are measured. The new ADR says "reported, never fails".
- C: do nothing.
- D: Step 2 deletes only `RECORDED_GZIP_CLOSURE_BYTES`, `GZIP_CLOSURE_DRIFT_TOLERANCE`,
  the drift half of `budgetFailures` and the `:37-52` comment. Steps 3–5 as
  for A. Step 6 writes a dated amendment in ADR 0020 instead of a new ADR.

## Design decisions (binding on the executor)

1. **One measurement module, owned by `apps/web/bundle/`.** Move
   `apps/web/e2e/session-scroll-benchmark-closure.ts` to
   `apps/web/bundle/initial-closure.ts` with `git mv`.
   - Why: it already owns the closure walk and the per-asset gzip sum the guard
     duplicates. The guard is its owner; the benchmark is a consumer.
   - It stays inside `apps/web`: `tools/check-workspace-relative-paths.ts:17`
     refuses `../apps/` imports from `tools/`, so a `tools/` script could not
     reuse it.
   - `apps/web/tsconfig.json:16` already includes `bundle/**/*.ts`.
   - No new module except the delta CLI (decision 3).
2. **Same algorithm as today.** gzip level 9 per asset, summed, over the same
   entry keys (`client-bundle.test.ts:24-28`, `session-scroll-benchmark-closure.ts:91-95`).
   The delta reports gzip; raw and brotli totals go in the summary for
   information.
3. **The delta lives in `apps/web/bundle/closure-delta.ts`.** Pure functions,
   plus an `import.meta.main` CLI in the style of
   `tools/check-web-client-manifest.ts:215-244`. The head build's code measures
   both builds, so one algorithm judges both. The CLI never builds; the CI job
   builds.
4. **The base depends on the event.** The same base is used for the base build
   and for the commit-message range `<base>..HEAD`.
   - `pull_request`: `HEAD^1`. The checkout is the merge commit, so `HEAD^1` is
     the base branch tip (`pr-checks.yml:34-37`).
   - `workflow_dispatch`: `HEAD^1`, the parent commit.
   - `push` to `main` (`pr-checks.yml:10-11`): `${{ github.event.before }}`, the
     previous tip of `main`. A push can carry several commits, for example a
     local fast-forward. With `HEAD^1`, earlier commits would get past the
     tripwire and their `Bundle-Growth:` lines would never be read.
   - Edge cases on `push`. In each case the base falls back to `HEAD^1`, and the
     summary says why in one line, so the fallback is visible, not silent:
     - `before` is all zeros (first push of the branch);
     - `before` is not in the fetched history (`git cat-file -e "$before^{commit}"`
       fails);
     - `before` is not an ancestor of `HEAD` (force push:
       `git merge-base --is-ancestor "$before" HEAD` fails).
   - A squash merge pushed alone gives the range `before..HEAD` = that one
     commit, so a `Bundle-Growth:` line in its body is read. Decision 6
     matches the line anywhere in that body.
   - The choice is a pure, tested function, `chooseComparisonBase` (Step 3). The
     workflow only gathers the git facts and passes them to it (Step 5).
5. **Chunk attribution.** Group each asset by its manifest key, or by its CSS
   file path, with the 8-character content hash removed (pattern
   `/\.[\w-]{8}(?=\.(?:js|css)$)/`). Sum collisions. Report groups added,
   removed and changed, sorted by absolute delta, top 10.
   - Why: hashed file names differ between two builds, so a per-file diff
     would show everything as changed.
6. **Tripwire (B only): `CLOSURE_JUMP_TRIPWIRE_GZIP_BYTES = 10_000`**, absolute
   bytes, a growth strictly above it trips.
   - Why 10,000: above the largest legitimate single-commit growth on record
     (+8,739 B, #95), below the larger lazy chunks and route nodes.
   - Acceptance: a line matching `/^Bundle-Growth: \S.*$/m` anywhere in
     `git log --format=%B <base>..HEAD`, with the base of decision 4. Matching anywhere, not as a git
     trailer, is deliberate: GitHub squash messages concatenate the PR's
     commit bodies, so a trailer does not stay last.
   - The accepted reason is printed in the summary.
7. **No silent fallback.**
   - A base build that cannot be measured fails the job with a typed message
     that names the missing file. Example: a framework upgrade that moves
     `manifest-full.js`, which already happened once with SvelteKit 3, see the
     comment at `session-scroll-benchmark-closure.ts:24`. A
     `Bundle-Growth:` line accepts that case too, and the summary says "base
     not measured".
   - The CLI never treats a missing base as zero.
8. **Keep `REPORT_ENTRY_MAXIMUM_BYTES` and all six structural tests.** None of
   them was moved by hand in the history above.
9. **The new job is separate from `unit-build`.** It runs in parallel and does
   not lengthen the job that gates unit tests. It is gated on
   `needs.changes.outputs.browser == 'true'` (a CLI-only or docs-only change
   cannot move the web closure). Its result goes to `$GITHUB_STEP_SUMMARY`
   only: no PR comment, no new permission.

## Commands you will need

| Purpose | Command (from the repo root unless noted) | Expected on success |
| --- | --- | --- |
| Pure tests of this plan | `cd apps/web && bun test bundle/closure-delta.test.ts bundle/initial-closure.test.ts` | all pass |
| Web unit tests (now including the two files above) | `bun run --cwd apps/web test` | exit 0 |
| Build | `bun run build` | exit 0 |
| Structural bundle tests (after a build) | `bun run test:web-bundle` | exit 0. `bun test bundle` also runs the two new pure suites; every bundle suite passes, `client-bundle.test.ts` included with its six structural cases (seven under D) |
| Measure the head build | `bun run --cwd apps/web bundle:closure` | prints the totals (gzip, brotli, raw, asset count), exit 0 |
| Workflow parses | `bun -e "Bun.YAML.parse(await Bun.file('.github/workflows/pr-checks.yml').text())"` | exit 0 |
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast static gate | `bun run check` | exit 0 |
| Lint | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |

Run gates from the main checkout or from a worktree outside `.claude/`:
inside `.claude/worktrees/*`, `bun run check` inspects 0 files and still
reports success (until plan 140 lands). If `node` is missing in the shell,
put a `bun` symlink named `node` on `PATH`; do not skip hooks.

## Scope

**In scope**:
- `apps/web/e2e/session-scroll-benchmark-closure.ts` → `apps/web/bundle/initial-closure.ts` (move, then extend)
- `apps/web/bundle/initial-closure.test.ts` (create)
- `apps/web/bundle/closure-delta.ts` (create)
- `apps/web/bundle/closure-delta.test.ts` (create)
- `apps/web/bundle/client-bundle.test.ts`
- `apps/web/e2e/session-scroll-benchmark.scale.ts` (import path only)
- `apps/web/package.json` (`test` script, new `bundle:closure` script)
- `.github/workflows/pr-checks.yml` (one new job)
- `docs/adr/NNNN-client-closure-delta-against-the-base.md` (create; NNNN = the next free number in `docs/adr/` at execution time; 0093 is the last on main; do not use 0086–0088, they collide with an unmerged branch)
- `docs/adr/0020-bundle-ceiling-and-drift-guard.md` (status header only)
- `docs/adr/README.md` (ADR 0020's row and the new row)

**Out of scope**:
- Root `package.json` `verify` and the other post-build checks: plan 140.
- Root `package.json` in general: no new root script is needed.
- `docs/adr/0076-*.md`: plans 141 and 148 own its amendments.
- Any attempt to shrink the bundle (for example the demo payload the comment
  at `client-bundle.test.ts:49-51` mentions): a product change, not this plan.
- `docs/session-scroll-benchmark.md`: a historical measurement record.
- Per-component `import()` splitting: forbidden by ADR 0020 (`:33-36`), and
  that rule stays.

## Git workflow

- Branch: `test/client-bundle-delta-against-base`.
- Commits in the log's style, for example:
  - `test(web): measure the report first load in one module`
  - `test(web): report the first-load delta against the base instead of a hand-moved ceiling`
  - `ci: compare the report first load with the base branch`
  - `docs(adr): supersede the bundle ceiling and drift guard`
- Stage explicit paths only; never `git add -A` (parallel sessions share this
  worktree). No commit unless the operator asked; no push, no PR; no AI or
  tool attribution anywhere.

## Steps

### Step 1: Move the measurement into `apps/web/bundle/initial-closure.ts` and give it per-asset detail

1. `git mv apps/web/e2e/session-scroll-benchmark-closure.ts apps/web/bundle/initial-closure.ts`.
2. Update the two importers:
   - `apps/web/e2e/session-scroll-benchmark.scale.ts:7` → `'../bundle/initial-closure'`.
   - `apps/web/bundle/client-bundle.test.ts:5` → `'./initial-closure'`.
3. In `initial-closure.ts`, export:
   - `initialClosureAssetPaths(appDir: string): string[]`: today's private
     `initialAssetPaths`, unchanged.
   - `readClosureAsset(appDir: string, assetPath: string): Buffer`: today's
     `readInitialAsset`, with the public directory derived from `appDir`.
   - `measureInitialClosure(appDir: string): InitialClosureMeasurement`, where:
     ```ts
     export interface InitialClosureAsset {
       readonly brotliBytes: number;
       readonly file: string;
       readonly group: string; // manifest key or CSS path, content hash removed (decision 5)
       readonly gzipBytes: number;
       readonly rawBytes: number;
     }
     export interface InitialClosureMeasurement extends InitialStaticClosureBytes {
       readonly assets: readonly InitialClosureAsset[];
     }
     ```
   - Keep `measureInitialStaticClosureBytes(appDir)` with its current return
     shape, derived from `measureInitialClosure`, so the benchmark's JSON
     output does not change.
   - Missing files keep throwing `Error` with the path, as today: the module is
     test and CI tooling, not Effect code.
4. In `client-bundle.test.ts`, delete the duplicate walk (`readClientManifest`,
   `initialAssetPaths`, `readInitialAsset`, `:77-118`). Use the exports instead.
   - Keep `readClientManifest` only if a test still needs whole-manifest access
     (`:215` reads every CSS entry). If so, export a manifest reader from
     `initial-closure.ts` rather than keeping a second parser.
5. Create `apps/web/bundle/initial-closure.test.ts`. It writes a synthetic build
   into a temporary directory and measures it:
   - `.svelte-kit/build/output/client/.vite/manifest.json`;
   - `.svelte-kit/build/output/server/manifest-full.js` exporting
     `manifest = { routes: [{ id: '/', page: { layouts: [0], leaf: 2 } }] }`;
   - three assets under `.output-build/sveltekit/client/_app/immutable/`.
   Model the temp-directory handling after `tools/check-web-client-manifest.test.ts:1-16`.

**Verify**: `cd apps/web && bun test bundle/initial-closure.test.ts` → all pass;
`bun run build && bun run test:web-bundle` → every suite under `bundle/` passes (`bun test bundle` also runs the new `initial-closure.test.ts`); `client-bundle.test.ts` shows its 7 cases (budget test still
present at this step).

### Step 2: Delete the hand-maintained numbers from the guard

In `apps/web/bundle/client-bundle.test.ts`, delete:
- `INITIAL_GZIP_CLOSURE_CEILING_BYTES` and its comment (`:30-35`);
- `RECORDED_GZIP_CLOSURE_BYTES`, `GZIP_CLOSURE_DRIFT_TOLERANCE` and their
  comments (`:37-54`);
- `gzipClosureBytes` (`:162-168`);
- `budgetFailures` (`:170-188`);
- the test `keeps the report first load within its gzip budget` (`:302-306`);
- the `gzipSync` import.

Keep `REPORT_ENTRY_MAXIMUM_BYTES` and the six other tests unchanged. Add one
sentence above `REPORT_ENTRY_MAXIMUM_BYTES`: the first-load size is reported
by `closure-delta.ts` in CI (ADR NNNN), not asserted here.

**Verify**:
- `bun run test:web-bundle` → every bundle suite passes, and
  `client-bundle.test.ts` shows 6 cases (7 under D: the budget test stays
  there, with the ceiling check only).
- A and B: `rg -n "CEILING_BYTES|RECORDED_GZIP|DRIFT_TOLERANCE|budgetFailures" apps/web`
  → no match.
- D: `rg -n "RECORDED_GZIP|DRIFT_TOLERANCE" apps/web` → no match, and
  `rg -n "INITIAL_GZIP_CLOSURE_CEILING_BYTES" apps/web/bundle/client-bundle.test.ts`
  → still matches.

### Step 3: Write the pure delta functions and their tests

Create `apps/web/bundle/closure-delta.ts` exporting:

- `compareInitialClosures(base: InitialClosureMeasurement | BaseNotMeasured, head: InitialClosureMeasurement, acceptance: string | undefined): ClosureDelta`.
  - `BaseNotMeasured` is `{ readonly _tag: 'BaseNotMeasured'; readonly reason: string }`.
  - `ClosureDelta` carries:
    - `deltaGzipBytes` (absent when the base was not measured);
    - the base and head totals;
    - `groups`: the top 10 by absolute delta, each `{ group, baseGzipBytes, headGzipBytes, deltaGzipBytes }`
      with 0 for the side where the group is absent;
    - `verdict`: one of `'reported'`, `'accepted'`, `'tripped'`,
      `'base-not-measured'`.
  - (B) `tripped` when `deltaGzipBytes > CLOSURE_JUMP_TRIPWIRE_GZIP_BYTES` and
    there is no acceptance; `accepted` when it is over and a reason is given.
    `base-not-measured` fails unless accepted.
- `acceptedGrowthReason(commitMessages: string): string | undefined` (B only):
  the first `Bundle-Growth:` line's text, trimmed. An empty reason does not count.
- `renderClosureDeltaSummary(delta: ClosureDelta): string`: Markdown with:
  - a heading `Report first load`;
  - a one-line verdict;
  - a totals table (gzip, brotli, raw, assets; base, head, delta);
  - the groups table;
  - under B, one line stating the tripwire and how to accept a jump.
- `closureDeltaExitCode(delta: ClosureDelta): 0 | 1`.

Create `apps/web/bundle/closure-delta.test.ts`, with synthetic measurements
built by a local helper. Cases:
1. Equal builds: delta 0, verdict `reported`, exit 0.
2. Growth of exactly 10,000 B: `reported`. Growth of 10,001 B: (B) `tripped`,
   exit 1; (A) `reported`, exit 0.
3. Growth of 10,001 B with a `Bundle-Growth: lazy chart joins the overview`
   line inside a multi-commit squash body: `accepted`, exit 0, and the summary
   contains the reason.
4. `Bundle-Growth:` with nothing after it is not an acceptance.
5. A group present only in head appears with base 0. A hash-only rename
   (`_index.AbCd1234.js` vs `_index.ZyXw9876.js`) is the same group with delta 0.
6. A shrinking change reports a negative delta and exit 0.
7. Base not measured: verdict `base-not-measured`, exit 1 unless accepted, and
   the summary names the reason.
8. `chooseComparisonBase` (decision 4), one case per row:
   - `pull_request` → the parent, no note;
   - `workflow_dispatch` → the parent, no note;
   - `push` with a known ancestor `before` → `before`, no note;
   - `push` with a 40-zero `before` → the parent, note "first push";
   - `push` with an unknown `before` → the parent, note "previous tip not
     fetched";
   - `push` with a non-ancestor `before` → the parent, note "force push";
   - an event outside these three → typed refusal (exit 2 from the CLI),
     never a guess.
9. A push range of three commits, where only the first carries
   `Bundle-Growth:`, is accepted. This pins the multi-commit case: the messages
   come from the whole `before..HEAD` range.

`chooseComparisonBase` signature:

```ts
chooseComparisonBase(input: {
  readonly event: string;
  readonly before: string | undefined;
  readonly parent: string;
  readonly beforeKnown: boolean;
  readonly beforeIsAncestor: boolean;
}): { readonly base: string; readonly note: string | undefined }
```

It throws a typed `UnsupportedComparisonEvent` error for any other event. The
note, when present, is rendered as one line under the verdict by
`renderClosureDeltaSummary` (pass it through `ClosureDelta`).

**Verify**: `cd apps/web && bun test bundle/closure-delta.test.ts` → all pass.

### Step 4: Add the CLI entry and the package scripts

1. In `closure-delta.ts`, add `if (import.meta.main)`:
   - Arguments:
     - `--head <appDir>` (required);
     - `--base <appDir>` (optional; without it, print the head totals and
       exit 0);
     - `--commit-messages <file>` (B only, optional);
     - `--summary <file>` (optional): append the Markdown, and always print it
       to stdout as well;
     - `--base-note <text>` (optional): passed into the summary.
   - A second mode, `choose-base --event <name> --before <sha|""> --parent <sha> --before-known <true|false> --before-ancestor <true|false>`,
     prints `base=<sha>` and, when there is one, `note=<text>`, one per line, in
     the `$GITHUB_OUTPUT` format. It calls `chooseComparisonBase` and nothing
     else.
   - Measuring the base: catch the thrown `Error` and turn it into
     `BaseNotMeasured` with its message. Never treat a missing base as zero.
   - Set `process.exitCode` from `closureDeltaExitCode`.
   - Resolve `--head` and `--base` with `path.resolve()` before any use.
     `reportRouteClientEntryKeys` passes `path.join(appDir, …)` to a
     `createRequire` require (`session-scroll-benchmark-closure.ts:19-23`), and a
     relative path without `./` (for example `apps/web/...`) is resolved as a bare
     module name and fails, even though the `existsSync` check before it passes.
     As a second guard, `initial-closure.ts` resolves `appDir` itself.
   - Add a CLI test to `closure-delta.test.ts`. It spawns
     `bun bundle/closure-delta.ts --head <relative path to the synthetic fixture of Step 1>`
     with `Bun.spawnSync` and `cwd` set to the fixture's parent directory, then
     expects exit 0 and the gzip total on stdout.
   - Unknown or missing arguments: print usage and exit 2.
   - Keep cognitive complexity under 20 (Biome); split argument parsing into its
     own function.
2. `apps/web/package.json`:
   - `test`: append the two pure test files so `bun run test`, and with it
     `verify`, runs them:
     `... && bun test src ./*.test.ts bundle/initial-closure.test.ts bundle/closure-delta.test.ts`
   - Add `"bundle:closure": "bun bundle/closure-delta.ts --head ."`.

**Verify**:
- `bun run --cwd apps/web test` → exit 0, and the output lists both new files.
- After `bun run build`: `bun run --cwd apps/web bundle:closure` → prints a gzip
  total within a few hundred bytes of 309,001 B (the value recorded at
  `bd020477`), exit 0. A larger gap is not a failure by itself if the tree has
  moved; note the figure.
- Local same-tree delta:
  ```sh
  base="$(mktemp -d)/base"
  git worktree add --detach "$base" HEAD
  (cd "$base" && bun install --frozen-lockfile && bun run build)
  bun apps/web/bundle/closure-delta.ts --base "$base/apps/web" --head apps/web
  git worktree remove --force "$base"
  ```
  → delta within ±200 B, verdict `reported`, exit 0. Your uncommitted edits are
  test-only, so the two closures match.

### Step 5: Add the CI job

In `.github/workflows/pr-checks.yml`, add after `unit-build` (leave
`unit-build`'s `test:web-bundle` step in place: it now runs only the
structural tests):

```yaml
  bundle-delta:
    name: Report First Load
    needs: changes
    if: needs.changes.outputs.browser == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v7
        with:
          # Full history: HEAD^1 and github.event.before must both be resolvable.
          fetch-depth: 0
      - uses: oven-sh/setup-bun@v2
      - run: bun install --frozen-lockfile
      - run: bun run build
      - name: Choose the comparison base
        id: base
        env:
          EVENT: ${{ github.event_name }}
          BEFORE: ${{ github.event.before }}
        run: |
          known=false; ancestor=false
          if [ -n "$BEFORE" ] && git cat-file -e "$BEFORE^{commit}" 2>/dev/null; then
            known=true
            git merge-base --is-ancestor "$BEFORE" HEAD && ancestor=true
          fi
          bun apps/web/bundle/closure-delta.ts choose-base --event "$EVENT" \
            --before "$BEFORE" --parent "$(git rev-parse HEAD^1)" \
            --before-known "$known" --before-ancestor "$ancestor" >> "$GITHUB_OUTPUT"
      - name: Build the base
        run: |
          git worktree add --detach "$RUNNER_TEMP/base" "${{ steps.base.outputs.base }}"
          cd "$RUNNER_TEMP/base"
          bun install --frozen-lockfile
          bun run build
      - name: Compare the report first load with the base
        env:
          BASE: ${{ steps.base.outputs.base }}
          BASE_NOTE: ${{ steps.base.outputs.note }}
        run: |
          git log --format=%B "$BASE..HEAD" > "$RUNNER_TEMP/commit-messages.txt"
          bun apps/web/bundle/closure-delta.ts \
            --base "$RUNNER_TEMP/base/apps/web" --head apps/web \
            --commit-messages "$RUNNER_TEMP/commit-messages.txt" \
            --base-note "$BASE_NOTE" \
            --summary "$GITHUB_STEP_SUMMARY"
```

- `github.event.before` is empty on `pull_request` and `workflow_dispatch`.
  It is 40 zeros on a first push. `chooseComparisonBase` handles both
  (decision 4); the shell only gathers facts.
- Under A, drop the `git log` line and `--commit-messages`. Keep the base
  choice: the reported delta must cover the whole push too.
- If plan 140 has already pinned actions to commit SHAs, use the same pinned
  references as the neighbouring jobs.
- A failed base build fails the "Build the base" step. That is visible and
  intended (decision 7). Do not add `continue-on-error`.

**Verify**:
- `bun -e "Bun.YAML.parse(await Bun.file('.github/workflows/pr-checks.yml').text())"` → exit 0.
- If `actionlint` is on `PATH`, `actionlint .github/workflows/pr-checks.yml` →
  no error. If it is not, say so in the report; do not install it.
- Do not try to simulate a GitHub runner locally. The first PR run is the
  evidence (see Done criteria).

### Step 6: Record the decision

1. Create `docs/adr/NNNN-client-closure-delta-against-the-base.md`, following
   the format in `docs/adr/README.md` and the header style of
   `docs/adr/0093-typescript-7-native-type-check.md`:
   - Status Accepted, today's date.
   - **Supersedes** in ADR 0020, by exact clause:
     - both bullets of "Decision" (`:22-27`);
     - "Growth stays deliberate: it moves one number, and the reasoning lives
       in the commit that moves it." (`:29-30`);
     - the 2026-10-24 amendment (`:38-60`);
     - the 2026-11-08 amendment (`:62-79`);
     - the consequence "The drift baseline updates only alongside the change
       that moves it." (`:84`).
   - **Preserves**:
     - no per-feature ledger (`:83`);
     - no per-component `import()` splitting of the design system (`:33-36`);
     - "the guard reads the CI build output" for the structural tests.
   - Context: the history table of this plan, reduced to the counts: 11
     recorded moves, 2 ceiling raises, band exceeded 3 times (all
     re-recorded), ceiling exceeded 4 times (2 raised, 2 real reductions
     totalling about 11.4 KB). State plainly what the new guard no longer
     catches (creep, small lazy chunks).
   - Decision: options as executed (B: report on every change, trip above
     10,000 B growth against the base of decision 4, accept with a `Bundle-Growth:` line).
   - Consequences: creep is visible on every PR summary and no longer bounded
     by a failing check; plan 148's browser phases report their cost like any
     change.
2. `docs/adr/0020-bundle-ceiling-and-drift-guard.md`: change only the status
   header to `Accepted; guard clauses superseded by NNNN (date)`. Also list the
   missing 2026-11-08 amendment in the date line. Leave the body as is
   (`docs/adr/README.md:3-5`).
3. `docs/adr/README.md`:
   - row `:58` → `Accepted; guard clauses superseded by NNNN`;
   - add the NNNN row in order.
   - Under D instead: add a dated amendment to ADR 0020 and update its row; no
     new file.

**Verify**:
- `rg -n "NNNN" docs/adr` → no literal placeholder left.
- `rg -n "0020" docs/adr/README.md` → the row says superseded.
- Every relative link in the new ADR resolves:
  `rg -o "\]\(([^)]+)\)" -r '$1' docs/adr/NNNN-*.md`, then `ls` each path from
  `docs/adr/`.

### Step 7: Gates

`bun x ultracite fix`, then `bun run verify` → exit 0. Then `bun run build &&
bun run test:web-client-manifest && bun run test:web-bundle` → exit 0 (CI's
post-build checks, which `verify` does not run yet).

## Test plan

- `apps/web/bundle/initial-closure.test.ts` (new): the synthetic build fixture
  is measured end to end through the module's public function. It covers:
  - the expected asset set;
  - per-asset and total gzip equal to `gzipSync(level 9)` of the fixture bytes;
  - a missing manifest throws with its path.
- `apps/web/bundle/closure-delta.test.ts` (new): the nine cases of Step 3,
  through the pure functions. The summary is asserted on substrings that carry
  meaning (verdict word, the reason, a group name), not on the full Markdown.
- `apps/web/bundle/client-bundle.test.ts`: six existing structural tests,
  unchanged in behaviour, now on the shared walk.
- Structural model: `tools/check-web-client-manifest.test.ts` (temp directory,
  pure parse/scan functions, CLI kept thin).
- No source-text assertion. No `.only` or `.skip`.

## Done criteria

- [ ] A and B: `rg -n "CEILING_BYTES|RECORDED_GZIP|DRIFT_TOLERANCE|budgetFailures" apps/web` → no match.
- [ ] D: `rg -n "RECORDED_GZIP|DRIFT_TOLERANCE" apps/web` → no match, and the ceiling constant and its check remain.
- [ ] `test -e apps/web/e2e/session-scroll-benchmark-closure.ts` fails, and `apps/web/bundle/initial-closure.ts` exists
- [ ] `rg -n "session-scroll-benchmark-closure" apps tools` → no match
- [ ] `cd apps/web && bun test bundle/closure-delta.test.ts bundle/initial-closure.test.ts` → all pass (15+ and 3+ tests: case 8 has seven rows)
- [ ] `bun run verify` → exit 0
- [ ] `bun run build && bun run test:web-client-manifest && bun run test:web-bundle` → exit 0. Every bundle suite passes, including the six structural cases of `client-bundle.test.ts` (seven cases under D).
- [ ] The local same-tree delta of Step 4 → verdict `reported`, exit 0
- [ ] `bun -e "Bun.YAML.parse(...)"` on the workflow → exit 0
- [ ] ADR NNNN exists; ADR 0020's header and README row say superseded (or amended, under D)
- [ ] `git status --short` lists only the in-scope paths
- [ ] Operator step, after the first push: the `Report First Load` job of the first PR run shows a summary with base, head and delta, and passes. Record the run's figures in the PR body.

## STOP conditions

- The operator has not answered D1, or chose C.
- `measureInitialClosure` on the real build gives a gzip total that differs
  from the old `gzipClosureBytes` on the same build. Run the old test's
  function once before deleting it in Step 2 and compare. Any difference means
  the walk or the algorithm changed.
- The same-tree delta of Step 4 is larger than ±200 B. That means the build is
  not deterministic enough for a byte delta; report the figures instead of
  widening anything.
- A structural test of `client-bundle.test.ts` fails after the move. Step 1
  must not change what they assert.
- `tools/check-package-boundaries.ts`, `tools/check-typescript-coverage.ts` or
  `tools/check-workspace-relative-paths.ts` refuses the moved module or the
  e2e → bundle import, and the fix would need a new boundary rule.
- Plan 140 has already rewritten the `unit-build` job or the trigger
  structure in a way the job sketch in Step 5 does not fit.
- Any step seems to need a change to product code under `apps/web/src`.

## Maintenance notes

- The tripwire constant changes only when the policy changes (for example,
  if lazy chunks become much smaller and 10,000 B stops covering them). Such a
  change goes into an ADR amendment, never into a routine commit.
- A framework upgrade that moves `manifest-full.js` or the client manifest
  fails the base measurement once (decision 7). Accept it with a
  `Bundle-Growth:` line that names the upgrade, and update
  `reportRouteClientEntryKeys` in the same change.
- **Plan 148 (Effect Schema)** schedules its phases that reach the browser
  after this plan.
  - Its step 0 measures with `bun run --cwd apps/web bundle:closure` (Step 4)
    before and after its pilot. If 148 runs first, that script does not exist
    yet.
  - Its PRs show the cost in the summary. Nothing gates them unless one change
    grows the closure by more than 10,000 B, and then a `Bundle-Growth:` line
    with the measured cost accepts it.
- **Plan 140 packet B** adds `test:web-bundle` to `verify`.
  - After this plan, that test runs only the six structural tests and has no
    size budget, so `verify` never fails on size.
  - The delta stays CI-only, because it needs a base build.
  - If packet B lands first, `verify` temporarily includes the old budget test
    until Step 2 removes it.
- Reviewers should check four things:
  - the hash-stripping pattern on a real manifest (shared chunks keep readable
    names);
  - that the job never reports "0" for an unmeasured base;
  - that `unit-build` still runs the six structural tests;
  - that the new job is gated on `browser`, not on `code`.
- Not verified while writing this plan:
  - that the demo payload (`src/lib/foundation/report-data.ts`, about 1.3 KB)
    still ships in the first load;
  - the current lazy-chunk sizes. The only local build was from 2026-11-08,
    before #95 and #102.
  - The CI duration of the new job. It runs in parallel with the browser jobs,
    which are the critical path. If its duration exceeds theirs, report it; do
    not reduce its work.
