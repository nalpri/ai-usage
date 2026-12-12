# Plan 142: Hermetic Gates, Frozen Identities, Faithful Harness Samples

> **Executor instructions**: This plan is a program of seven packets. Execute
> one packet per agent, in its own branch, inside the packet's file scope.
> Run every verification command and confirm the expected result before the
> next step. If a STOP condition occurs, stop and report; do not improvise.
> Packet A is a prerequisite of plans 129, 138 (packet K), 143 (packet E) and
> 155 (packet B): land it first. When done,
> update this plan's status row in `plans/README.md`, unless a reviewer
> dispatched you and told you they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/report-core/src/merge-bundle.ts packages/report-core/src/session-query.ts packages/report-core/src/focused-report-query.ts packages/report-core/src/session-detail-request.ts packages/usage-store/src/report-rows.ts packages/usage-store/src/provider-quota-store.ts packages/usage-store/src/session-query-sqlite.ts packages/usage-engine-runtime/src/source-adapters.ts packages/usage-engine-runtime/src/source-control-state.ts packages/local-machine/src/claude-session-analysis.ts packages/local-machine/src/testing apps/cli/src/test-support/run-cli.ts apps/usage-engine/src/process-child.test.ts apps/usage-engine/src/process-child-stores.test.ts packages/local-collectors/src/executor-observations.test.ts tools/check-web-production-start.ts apps/web/package.json apps/web/e2e/production-server.ts apps/web/e2e/accessibility.spec.ts apps/web/server-state-ownership.test.ts apps/web/theme-token-references.test.ts apps/web/src/lib/features/sources/first-run.test.ts apps/web/src/lib/features/sessions/detail package.json`
> If an in-scope file changed, compare the "Current state" excerpts of the
> packet you execute against the live code. A mismatch in that packet's
> excerpts is a STOP for that packet only.

## Status

- **Priority**: P2
- **Effort**: L overall (A: S, B: S–M, C: S, D: M, E: S–M, F: M, G: M)
- **Risk**: LOW for A, C, E (tests only); LOW–MED for B and D (test environments and CI minutes); MED for F (may expose real crash-recovery defects) and G (privacy of the shape samples)
- **Depends on**: none for A–E and G1; F depends on packet B; G2/G3 depend on the operator decision below
- **Category**: tests
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The unit gate is not the same gate on the operator's machine and in CI:
engine and CLI tests forward the host `PATH`, so a real engine detects and
runs the installed `codex`, `claude`, `opencode`, `gh` and `acli`, and one test
probes the real Codex account. That is the likely reason the CLI test "keeps
stored outputs byte-identical … under concurrency" fails locally and passes in
CI. Second, the row identity and content hash that every stored usage row
carries are asserted only by length: a change to canonical JSON or to the
identity parts would re-hash every row of existing stores with all tests
green, and the report would drop or duplicate every row. Third, several gates
that look present do not run (the simulated Codex review journey) or do not
reach the real server (Skills, Delegation and merge in the production browser
suite), several dangerous paths have no test (quota retention across streams,
Claude sub-agent sidecars, a kill during a write, a full disk), and every
harness parser is tested only against its authors' own idea of the format.

## Findings covered

| Label | Statement | Packet | Audit verification / what this plan confirmed |
|---|---|---|---|
| TEST-02 | Row identity, source fingerprint and content hash are asserted only by length; "legacy" rows in migration tests are built with today's code | A | re-read. Confirmed `merge-bundle.test.ts:43,434-435` (length only), `migration-outcomes.test.ts:887-907` (legacy row built with `toSerializedMergeRow`). Also confirmed four copies of the FNV-1a fingerprint with no golden value (plan 143 PERF-06 needs them frozen). |
| TEST-01 | Engine and CLI tests launch the operator's real CLIs; git fixtures read the operator's global git config | B | re-read. Confirmed `run-cli.ts:63-66` forwards only `PATH`, `source-adapters.ts:2378-2424` bare `Bun.which`, `process-child.test.ts:80` `PATH: process.env.PATH`, `executor-observations.test.ts:622-640` runs installed CLIs, 12 test files spread `...process.env` into git commands, no test sets `GIT_CONFIG_GLOBAL`. Not reproduced (no test was run). |
| TEST-05 | Quota retention is tested on one provider, machine, account and source only | C | re-read. Confirmed GROUP BY at `provider-quota-store.ts:1021-1026`, single-stream fixture at `provider-quota-retention.test.ts:19-41`; the batch loop (`:1036-1043`) never iterates twice in a test. |
| TEST-10 (a) | 25–50 ms wall-clock deadlines in engine tests that run with `--parallel` | C | re-read. Confirmed `live.test.ts:455,779`, `runtime.test.ts:819,952`, `process.test.ts:438,481,527`, `control-server.test.ts:759`; each is a "must settle" bound. |
| TEST-10 (b) | The Claude sub-agent sidecar reader is tested on no file | C | re-read. Confirmed `claude-session-analysis.ts:153-218`; no test writes an `agent-*.meta.json`. |
| TEST-03 | The simulated Codex review journey runs in no gate | D | re-read. Confirmed `playwright.work-codex.config.ts:8` is the only config matching `work-codex-production.spec.ts` (369 lines, last change 2026-10-26); `apps/web/package.json:25` never invokes it. |
| TEST-08 | No production browser test saves a skill, saves delegation settings or confirms a merge through the real server | D | re-read. Confirmed the dev suite swaps services for fixtures (`delegation.server.ts:478-481`, `sync-upload.server.ts:19-21`, `rpc/context.server.ts:186-188`); no production spec visits `/skills`, `/delegation` or uploads a bundle. |
| TEST-10 (c) | Work gets a restricted axe run in one colour mode while the report gets six | D | re-read. Confirmed `accessibility.spec.ts:57-61,340-385`, `work.spec.ts:34`. |
| TEST-09 | The last tests that read source text | E | re-read. Confirmed four, not two: `server-state-ownership.test.ts`, `theme-token-references.test.ts`, `sessions/detail/composition.test.ts`, `sources/first-run.test.ts` (README). Plan 128 left all four with a reason; this plan removes them from the test suites. |
| K09 | No property-based tests, no randomised kill, SIGKILL mid-transaction and disk full untested | F | re-read. Confirmed the only real SIGKILL test kills an idle engine (`process-child.test.ts:186-212`); no property test exists. Not reproduced. |
| TEST-07 | No shape-faithful sample of any harness's real records | G | re-read. Confirmed the only committed sample says "Synthetic streaming fixture" (`packages/local-machine/src/test-fixtures/claude-streamed-usage.jsonl:1`) and `testing/opencode-v2-database.ts:13` says every value is invented. |

## Packet status

| Packet | What | Status |
|---|---|---|
| A | Freeze row identity, content hash, canonical JSON and report-core fingerprints on literal values | MERGED to main as #118 (`cd3e6c45`, 2026-12-05) |
| B | Engine and CLI tests see a curated `PATH`; git fixtures ignore global config; installed-CLI smoke is opt-in | MERGED to main as #118 (`cd3e6c45`, 2026-12-05) |
| C | Quota retention across streams; settle bounds in seconds; Claude sidecar reader on files | MERGED to main as #118 (`cd3e6c45`, 2026-12-05) |
| D | Codex review journey in `test:e2e-production`; one production Manage spec; Work in the axe media loop | MERGED to main as #118 (`cd3e6c45`, 2026-12-05) |
| E | Move the source scans to `tools/check-*` under `lint`; remove the README and phase-key text tests | MERGED to main as #118 (`cd3e6c45`, 2026-12-05) |
| F | Seeded random walk over source-control transitions; randomised SIGKILL and file-size-limit crash tests | MERGED to main as #118 (`cd3e6c45`, 2026-12-05) |
| G | Harness record-shape tool (G1), operator run (G2), shape-sample tests (G3) | MERGED to main (G1) as #118 (`cd3e6c45`, 2026-12-05); G3, with the G2 samples the operator reviewed, as #124 (`fe3dfec1`, 2026-12-06) |

Parallelism: A, B, C, E and G1 touch disjoint files and may run in parallel.
D and E both live under `apps/web` but share no file. F starts after B is
merged (it reuses B's curated `PATH` helper). Shared with other plans:
root `package.json` (`lint` script, packet E) is also edited by plan 140;
`apps/web/package.json` (`test:e2e-production`, packet D; `check`, packet E)
and `tools/check-typescript-coverage.test.ts` (packet E, one pinned array)
are also touched by plan 140 (gates, CI split PERF-08). Rebase on whichever
lands first and keep both changes.

## Operator decisions

### OD-1 (packet G): where faithful harness shapes come from

Faithful samples need the shape of real records; the executor may never open
real data (`$HOME/.claude`, `$HOME/.codex`, …).

- **(A, recommended)** The executor builds a record-shape tool (G1) that keeps
  keys, JSON types and a closed allowlist of discriminator values, and
  replaces every other value with a synthetic one. The operator runs it on
  their own history (G2), reads the output, and hands the files over. The
  executor then commits them with tests (G3). Changes: G1, G2, G3 all run.
- **(B)** No tool. The executor hand-writes one sample per harness era from
  the parsers' code. Changes: G1 and G2 dropped; G3 runs on hand-written
  samples. Low value: the samples repeat the parsers' own model of the format,
  which is the defect TEST-07 names.
- **(C)** Drop TEST-07. Changes: packet G is not executed; record it as
  REJECTED in this plan's status row.

Human input is required because option A moves (scrubbed) structure of the
operator's private history into the repository, and only the operator can
review that output.

## Design decisions (binding on the executor)

1. **Absence, not stand-ins (B).** Engine and CLI test processes get a
   curated `PATH`: one directory of symlinks to the host's `bun`, `git`, `sh`
   and `ps`, and nothing else. `claude`, `codex`, `opencode`, `cursor`, `gh`
   and `acli` are then absent, exactly as on a CI runner (where `gh` is
   present today, so CI also becomes stricter). Shadowing stand-ins (the
   pattern of `apps/web/e2e/production-server.ts:109-124`) would make every
   source read as detected-and-failing, which neither machine sees today. A
   test that needs a harness CLI writes its own fake into its own bin
   directory and prepends it, as `process-child-stores.test.ts:116-121` does.
   `ps` is in the list because `usage-engine-runtime/src/review-attempts-process.ts:131`
   spawns it.
2. **The helper lives in `@ai-usage/local-machine/testing`** (the existing
   home of shared test fixtures, `packages/local-machine/package.json:32-36`),
   as `./testing/curated-path` → `src/testing/curated-path.ts`. No existing
   module owns test process environments; `harness-home.ts` owns seeded
   history, not executables. `apps/cli` may not import `local-machine`
   outside `testing/harness-home` from test-only files
   (`tools/check-package-boundaries.ts:262-279`) and does not depend on it, so
   `apps/cli/src/test-support/run-cli.ts` builds the same curated directory
   with its own 15-line function and a comment naming the canonical module.
   Do not change the boundary rule for this.
3. **Golden values are literals, recorded once (A).** Each golden test holds
   literal inputs and literal expected outputs; nothing in the test calls the
   implementation to compute an expectation. Record the expected values once
   by running the current implementation from a scratch script outside the
   repository, paste them, and delete the script. A future change that moves a
   golden value changes the identity of rows already stored: the test comment
   says so and names `docs/local-store-upgrade.md` and ADR 0089 (collector-
   declared row retirement) as the decision points. Plan 129 owns any
   intentional identity change.
4. **No new dependency for property tests (F).** A seeded walk with a small
   inline PRNG (mulberry32, 10 lines) and the seed printed in the failure
   message. One consumer, short sequences, no shrinking needed. `fast-check`
   exists under `node_modules` but not in `bun.lock` (a stale leftover): do
   not import it.
5. **Settle bounds become seconds, not a test clock (C).** Each 25/50 ms race
   becomes a named file-level constant `SETTLE_BOUND_MS = 5_000`. Every one of
   these races asserts that something settles; a blocked operation never
   settles, so a 5 s bound still fails it, and a slow shared runner no longer
   does. Effect's `TestClock` would need clock injection into the runtime.
6. **Disk full is simulated with `RLIMIT_FSIZE` (F).** The engine is started
   through `sh -c "trap '' XFSZ; ulimit -f <blocks>; exec …"`. The ignored
   `SIGXFSZ` is inherited across `exec`, so writes past the limit fail with
   `EFBIG`, which SQLite reports as a full or I/O error. No production seam,
   no privilege, POSIX on Linux and macOS.
7. **Source scans become checkers (E).** A whole-tree scan that enforces an
   architecture rule is a checker, not a test: it moves to `tools/check-*.ts`
   with its own fixture tests in `tools/*.test.ts`. This is plan 128's option
   (c). Where each checker runs depends on what it reads:
   - the server-state checker reads only `apps/web/src`: the root `lint`
     script runs it, like `tools/check-svelte-style-shadowing.ts`;
   - the theme-token checker also reads the design system's generated
     `styled-system`. CI's "Static and Types" job runs `lint` straight after
     `bun install` with no design-system build
     (`.github/workflows/pr-checks.yml:79-82`), so in `lint` it would fail in
     CI. It runs at the end of the `apps/web` `check` script instead
     (`apps/web/package.json:12`, which already builds the design system
     first). `bun run typecheck` reaches that script through
     `turbo run check`, in CI and in `verify`.
8. **The README assertion is deleted, not moved (E).** CI skips runs whose
   changed files are all `*.md` (`.github/workflows/pr-checks.yml:58`), so any
   check that reads `README.md` can turn `main` red with no run on the PR. The
   panel copy (`sessionHistoryLocations`) is the source of truth and its
   catalogue coverage stays asserted. README drift is a documentation concern.
9. **The installed-CLI smoke becomes opt-in (B).** It stays, gated by
   `describe.skipIf(process.env.AI_USAGE_INSTALLED_CLI_SMOKE !== '1' || installed.length === 0)`.
   This is the existing `skipIf` made explicit, not a new `.skip`.

## Findings re-checked and dropped

- `tools/check-typescript-coverage.test.ts:132-142,188-198` and
  `tools/start-production.test.ts` pin root script strings (audit TEST-09
  third item). They read `package.json` manifests, not source, and plan 140
  changes exactly those scripts (`check`, `verify`, hooks). Left to plan 140,
  except the one array element packet E adds to `:188-198` so the pin keeps
  matching the `apps/web` `check` script.
- Audit claim "the only 64-hex literal in tests is `design-system/src/preset.test.ts:268`":
  wrong. `packages/report-core/src/report-capture-fingerprint.test.ts:91-108`
  already freezes capture fingerprints and `migration-outcomes.test.ts:1091`
  freezes the fresh schema digest. Packet A models after the first.
- Disk-full on the event file sink (part of K09): the sink disabling itself
  silently is plan 131's (K12). Packet F covers the store and the config write
  only through the process-level limit.
- Claude sidecars never reaching the collection parser (A3) is plan 146's.
  Packet C tests only the detail reader that exists today.
- TEST-04 (CSRF fallbacks) is plan 135's; TEST-06 (Codex quota backfill and
  `.jsonl.zst`) is plan 130's.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Format and autofix before committing | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0 |
| Lint (Biome restriction + repository checkers) | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| All unit tests | `bun run test` | exit 0 |
| Build | `bun run build` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |
| One report-core test | `cd packages/report-core && bun test src/<file>.test.ts` | pass |
| One usage-store test | `cd packages/usage-store && bun test src/<file>.test.ts` | pass |
| One usage-engine-runtime test | `cd packages/usage-engine-runtime && bun test src/<file>.test.ts` | pass |
| One local-collectors test | `cd packages/local-collectors && bun test src/<file>.test.ts` | pass |
| One local-machine test | `cd packages/local-machine && bun test src/<file>.test.ts` | pass |
| One engine test | `cd apps/usage-engine && bun test src/<file>.test.ts` | pass |
| One CLI test | `cd apps/cli && bun test src/<file>.test.ts` | pass |
| One web unit test | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun test <path>` | pass |
| One tools test | `bun test tools/<file>.test.ts` | pass |
| Dev browser suite | `bun run test:e2e` | exit 0 |
| One dev browser spec | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun --bun playwright test e2e/<spec>.ts` | pass |
| Production browser suite | `bun run build && bun run test:e2e-production` | exit 0 |
| One production config | `bun run build && cd apps/web && bun --bun playwright test --config <config>.ts` | pass |

Package `test` scripts: `bun test --parallel` in `packages/usage-engine-runtime`,
`apps/usage-engine`, `packages/local-collectors`; plain `bun test` in
`report-core`, `usage-store`, `local-machine`, `apps/cli`.

Tooling pitfalls: inside `.claude/worktrees/*`, `bun run check` inspects zero
files and still exits 0 (until plan 140 lands): run gates from the main
checkout or a worktree outside `.claude/`. The browser suites use fixed ports
shared by every worktree: never run two browser suites at once. Agent shells
may lack `node`; the repository expects Bun.

## Git workflow

- One branch per packet, from up-to-date `main`: `test/frozen-row-identities`
  (A), `test/hermetic-engine-and-cli-tests` (B), `test/store-and-runtime-nets`
  (C), `test/production-browser-gates` (D), `test/source-scans-to-checkers` (E),
  `test/crash-and-property-nets` (F), `test/harness-record-shapes` (G).
- Conventional commits like the log, e.g.
  `test(report-core): freeze merge row identity and content hash on literal values`.
- Stage explicit paths only; never `git add -A`. Commit only if the operator
  asked; no push, no PR, no attribution trailers.

## Constraints every packet respects

- Two planes (ADR 0009): only `apps/usage-engine` opens the usage store
  read-write. Tests that inspect a store after an engine run use the reader
  exports of `@ai-usage/usage-store/reader` (`queryReportRows`,
  `queryCurrentServedReportRevision`) or a read-only `bun:sqlite` handle in a
  test file, as `apps/usage-engine/src/process-child-stores.test.ts` does.
- Disposable fixtures only. Nothing opens `$HOME/.config/ai-usage` or any
  harness history. A green fixture test is never a claim about the real store.
- No production behaviour change in any packet. The only production files
  allowed to change are those named in a packet's scope (packet C's optional
  retention batch size, packet E's extraction of three pure functions).
- No `.only`/`.skip`; no new `legacy, plan 127` suppression; non-test files
  stay under 1,000 lines and cognitive complexity 20.
- Tests assert through a model, store, HTTP or browser seam, never by reading
  a source file and matching its text.

---

## Packet A: Freeze row identity, content hash and fingerprints

### Current state

- `packages/report-core/src/merge-bundle.ts` — portable row identity. Bundle
  versions `:21-23` (`1`, `2`, current `3`). Canonical JSON `:60-81`
  (`normalizeJsonValue`: sorted keys, `undefined` dropped, non-finite numbers
  → `null`). Hash `:83-84`:
  ```ts
  export const usageContentHash = (value: unknown): UsageRowContentHash =>
    createHash('sha256').update(stableUsageJson(value)).digest('hex');
  ```
  Identity `:130-137`:
  ```ts
  const sourceFingerprint = usageContentHash(identityParts(row, source));
  const sourceId = source.sourceSessionId ?? usageContentHash(stableIdentityParts(row, source));
  return { sourceFingerprint, rowKey: ['v1', source.machineId, source.harnessKey, sourceId].join(':') };
  ```
  `identityParts` `:86-99` (with `vcs`), `legacyIdentityParts` `:101-113`
  (v1/v2, no `vcs`), `stableIdentityParts` `:119-128` (sessionless key).
  Validation recomputes identity and hash `:214-222`; legacy rows are migrated
  to v3 by `migrateLegacyMergeRow` `:228-237`; `parseUsageMergeBundle` `:319-323`.
- `packages/usage-store/src/report-rows.ts:142-148` — a stored row that fails
  `isSerializedMergeRow` is counted `skipped` and left out of the report.
- `packages/report-core/src/merge-bundle.test.ts:43` asserts
  `contentHash` `toHaveLength(64)`; `:434-435` asserts the fallback key only by
  prefix and length.
- `packages/usage-store/src/migration-outcomes.test.ts:885-909` builds the
  "pre-VCS" stored row with today's `toSerializedMergeRow` and
  `usageContentHash`, then writes it with
  `UPDATE usage_rows SET source_fingerprint = ?, content_hash = ?, row_json = ? WHERE row_key = ?` (`:926`).
- Four FNV-1a 64 copies with no golden value:
  `report-core/src/session-query.ts:598-607`, `focused-report-query.ts:506-514`,
  `session-detail-request.ts:32-40`, `usage-store/src/session-query-sqlite.ts:~200-212`.
  Public users: `sessionRowIdentity` (`session-query.ts:1062`, the session
  `rowId` of every Sessions row), `sessionQueryFingerprint`,
  `sessionCampaignChildrenFingerprint`, `sessionNeighborFingerprint`,
  `sessionLookupFingerprint` (`:628-646`), `focusedOverviewFingerprint`,
  `focusedAdvancedAnalysisFingerprint`, `focusedBreakdownFingerprint`,
  `focusedRevisionFingerprint` (`focused-report-query.ts:519-533`),
  `sessionDetailRequestFingerprint` (`session-detail-request.ts:43-45`), and the
  `sq1.` page cursor (`session-query-sqlite.ts:211-215`).
- Pattern to follow: `packages/report-core/src/report-capture-fingerprint.test.ts:89-109`
  ("Recorded from the implementation … stored revisions carry these digests,
  so they must not move").
- Report-core test fixtures are named `*.test-fixture.ts`
  (`local-time-row.test-fixture.ts`).

### Scope

- Create `packages/report-core/src/merge-row-identity.test.ts`.
- Create `packages/report-core/src/merge-row-identity.test-fixture.ts` (literal bundle texts).
- Create `packages/report-core/src/report-fingerprints.test.ts`.
- Edit `packages/usage-store/src/migration-outcomes.test.ts` (add one literal golden case; do not delete existing cases).
- Create `packages/usage-store/src/session-cursor.test.ts` only if the cursor cannot be reached from an existing `session-query-sqlite.test.ts` case; otherwise add the case there.
- Out of scope: any change to `merge-bundle.ts`, the FNV copies, or row keys (plans 129, 143, 144).

### Steps

1. **Canonical JSON golden.** In `merge-row-identity.test.ts`, assert
   `stableUsageJson` of one literal input with unsorted keys, a nested object,
   an `undefined` field, `NaN`, `Infinity` and an array of objects equals one
   literal string. **Verify**: `cd packages/report-core && bun test src/merge-row-identity.test.ts` → pass.
2. **Identity goldens.** One literal `SerializedUsageRow` input with every
   identity field set (`activeDate`, `date`, `endDate`, `harness`, `model`,
   two `models`, `name`, `project`, `provider`, `tokenTotal`) and a source
   with `sourceSessionId`, `sourcePath` and `vcs`. Assert `mergeRowIdentity`
   returns a literal `rowKey` and a literal 64-hex `sourceFingerprint`, and
   `toSerializedMergeRow(...).contentHash` is a literal. Repeat with
   `sourceSessionId: null` (literal fallback `rowKey`) and with `artifactPath`
   but no `sourcePath`. Record values per Design decision 3.
3. **Bundle goldens per version.** In `merge-row-identity.test-fixture.ts`,
   export three literal JSON texts: a v1 bundle, a v2 bundle (both without
   `source.vcs` and, for v1, without `modelSegments`) and a v3 bundle, each
   with one row carrying literal `rowKey`, `sourceFingerprint` and
   `contentHash`. Build the v1/v2 rows' fingerprint over the
   `legacyIdentityParts` field set. Test: `parseUsageMergeBundle(text)`
   succeeds for each, and the returned (migrated) row has literal v3
   `sourceFingerprint` and `contentHash`; a copy of the v3 text with one
   `tokenTotal` changed and the old hashes is rejected.
   **Verify**: same command → pass; then temporarily change `.sort()` to
   `.sort().reverse()` in `normalizeJsonValue`, rerun, confirm failures in
   steps 1–3, and revert (`git diff packages/report-core/src/merge-bundle.ts` → empty).
4. **Fingerprint goldens.** In `report-fingerprints.test.ts`, one literal input
   per public function listed in Current state; assert each output equals a
   literal string. Include one input with a non-BMP character (for example
   `"\u{1F600}"`) so a reimplementation that iterates UTF-16 code units instead
   of code points is caught. **Verify**: `cd packages/report-core && bun test src/report-fingerprints.test.ts` → pass.
5. **Page cursor golden.** Assert that the first-page cursor returned by the
   SQLite session query for a fixed revision and request fingerprint equals a
   literal `sq1.<16 hex>.<offset>` string, through the public query function
   `session-query-sqlite.test.ts` already exercises. **Verify**:
   `cd packages/usage-store && bun test src/session-query-sqlite.test.ts` → pass.
6. **Stored-row golden.** In `migration-outcomes.test.ts`, add one case next
   to the pre-VCS case: write a literal pre-VCS `row_json`, literal
   `source_fingerprint` and literal `content_hash` into a disposable store with
   the same `UPDATE` statement, run the migration the existing case runs, and
   assert the migrated row's literal v3 `source_fingerprint`/`content_hash`
   and that `queryReportRows` returns it with `skipped === 0`. Also write a
   literal current (v3) `row_json` and assert it is read with `skipped === 0`
   without migration. **Verify**: `cd packages/usage-store && bun test src/migration-outcomes.test.ts` → pass.

### Done criteria

- [ ] The three new or extended report-core test files and the usage-store cases pass with the commands above.
- [ ] `rg -n "toHaveLength\(64\)" packages/report-core/src/merge-row-identity.test.ts packages/report-core/src/report-fingerprints.test.ts` → no match (literals only).
- [ ] The mutation in step 3 was observed to fail the tests and was reverted.
- [ ] `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.
- [ ] `git status --short` lists only Packet A scope files.

---

## Packet B: Hermetic engine and CLI tests

### Current state

- `apps/cli/src/test-support/run-cli.ts:63-66` forwards only `PATH` from the host:
  ```ts
  const names = process.platform === 'win32' ? ['ComSpec', 'PATH', 'PATHEXT', 'SystemRoot'] : ['PATH'];
  return Object.fromEntries(names.flatMap((name) => (process.env[name] ? [[name, process.env[name]!]] : [])));
  ```
  `withCliSandbox` spreads it into the CLI environment (`:83`) and spawns
  `bun` by name (`:106`). `apps/cli/src/main.integration.test.ts:258` starts a
  real `serve` daemon with that environment (test titled
  "keeps stored outputs byte-identical and fresh daemon/foreground rows
  identical under concurrency", `:247`).
- `packages/usage-engine-runtime/src/source-adapters.ts:2378-2424` detects
  sources with bare `Bun.which('codex' | 'claude' | 'opencode' | 'git' | 'gh' | 'acli')`.
- `apps/usage-engine/src/process-child.test.ts:80` sets `PATH: process.env.PATH`.
  `apps/usage-engine/src/process-child-stores.test.ts:116-121` names the
  hazard and stubs only `gh` and `acli`, prepended to the host `PATH` (`:139`).
- `packages/local-collectors/src/executor-observations.test.ts:622-640` runs
  `observeExecutors` against the installed `claude`/`codex`, which by default
  probes the Codex account (`executor-observations.ts:484-489`).
- Git fixtures that spread the host environment into `git` (so the operator's
  `$HOME/.gitconfig` applies): `packages/local-collectors/src/{checkout-status,claude-review-launcher,claude-review-scope,delegation-checkout,review-worker-contract}.test.ts`
  and `packages/usage-engine-runtime/src/{delegation,delegation-account-change,delegation-frozen-scope,delegation-remote-facts,review-attempts,review-policy-common,review-policy-integration}.test.ts`.
  Re-derive with `rg -l "\.\.\.process\.env" packages/local-collectors/src packages/usage-engine-runtime/src -g '*.test.ts'`.
  No test sets `GIT_CONFIG_GLOBAL` (`rg -n GIT_CONFIG_GLOBAL` → no match).
- `tools/check-web-production-start.ts:611` (the `test:web-production` gate)
  starts the full production stack with `PATH: process.env.PATH ?? ''`.
- Already hermetic, leave alone: `apps/web/e2e/production-server.ts:109-124`
  masks every harness CLI with fakes and disables the quota sources.

### Scope

- Create `packages/local-machine/src/testing/curated-path.ts` and `packages/local-machine/src/testing/curated-path.test.ts`; add `"./testing/curated-path": "./src/testing/curated-path.ts"` to `packages/local-machine/package.json` `exports`.
- Edit `apps/cli/src/test-support/run-cli.ts`; add a test case to `apps/cli/src/command-surface.test.ts` or a new `apps/cli/src/test-support/run-cli.test.ts`.
- Edit `apps/usage-engine/src/process-child.test.ts`, `apps/usage-engine/src/process-child-stores.test.ts`.
- Edit `tools/check-web-production-start.ts` (environment only).
- Edit `packages/local-collectors/src/executor-observations.test.ts` and the twelve git fixture files above (environment only).
- Out of scope: `source-adapters.ts` and any production detection code.

### Steps

1. **Helper.** `curated-path.ts` exports
   `CURATED_HOST_COMMANDS = ['bun', 'git', 'sh', 'ps'] as const`,
   `createCuratedPath(root: string): Promise<string>` (creates
   `<root>/curated-bin` mode 0700, symlinks each command to
   `Bun.which(command)` resolved on the host `PATH`, returns the directory as
   the whole `PATH` value; throws an `Error` naming the missing command when a
   host command is absent), and
   `FIXTURE_GIT_ENVIRONMENT = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } as const`.
   Test: after `createCuratedPath`, `Bun.which('git', { PATH })` resolves inside
   the directory and `Bun.which(name, { PATH })` is `null` for `claude`,
   `codex`, `opencode`, `cursor`, `gh`, `acli`.
   **Verify**: `cd packages/local-machine && bun test src/testing/curated-path.test.ts` → pass.
2. **Engine tests.** In `process-child.test.ts` and `process-child-stores.test.ts`,
   set `PATH` to the curated path (`process-child-stores` keeps its `gh`/`acli`
   fakes, prepended to the curated path instead of the host `PATH`) and add
   `FIXTURE_GIT_ENVIRONMENT`. **Verify**: `cd apps/usage-engine && bun test src/process-child.test.ts src/process-child-stores.test.ts` → pass.
3. **CLI sandbox.** In `run-cli.ts`, replace the host `PATH` with a curated
   directory built the same way (inline function, comment naming
   `@ai-usage/local-machine/testing/curated-path` as the canonical list) and
   add the two git variables. Add a test asserting, through `withCliSandbox`,
   that `Bun.which('codex', { PATH: environment.PATH })` and the five other
   names are `null` and `bun` resolves. **Verify**:
   `cd apps/cli && bun test src/main.integration.test.ts` → pass, including
   the byte-identical test, on the operator's machine where the real CLIs are
   installed.
4. **Production smoke.** In `tools/check-web-production-start.ts`, use
   `createCuratedPath` for the engine and web environment. **Verify**:
   `bun test tools/check-web-production-start.test.ts` → pass; then
   `bun run build && bun run test:web-production` → exit 0.
5. **Installed-CLI smoke opt-in** (Design decision 9) in
   `executor-observations.test.ts`. **Verify**:
   `cd packages/local-collectors && bun test src/executor-observations.test.ts`
   → pass with the smoke reported skipped.
6. **Git fixtures.** Spread `FIXTURE_GIT_ENVIRONMENT` after `...process.env`
   in each of the twelve files. **Verify**: `bun run test` → exit 0.

### Done criteria

- [ ] `rg -n "PATH: process.env.PATH" apps/usage-engine/src apps/cli/src tools/check-web-production-start.ts` → no match.
- [ ] Every file listed by `rg -l "\.\.\.process\.env" packages/local-collectors/src packages/usage-engine-runtime/src -g '*.test.ts'` that runs `git` also contains `FIXTURE_GIT_ENVIRONMENT`.
- [ ] `bun run verify` → exit 0 on the operator's machine (real CLIs installed); report the byte-identical test result explicitly.
- [ ] `git status --short` lists only Packet B scope files.

---

## Packet C: Store and runtime nets

### Current state

- `packages/usage-store/src/provider-quota-store.ts:1015-1043` — retention
  keeps `MIN(id)` per
  `provider_key, machine_id, COALESCE(account_scope, ''), source_key, bucket`
  and deletes in batches of `PROVIDER_QUOTA_RETENTION_BATCH_SIZE = 20_000`
  (`:131`). `RetainProviderQuotaObservationsInput` `:41-48` has no batch option.
  The file is 1,055 lines.
- `packages/usage-store/src/provider-quota-retention.test.ts:19-41` — every
  observation uses `accountScope: 'account-a'`, `machineId: 'machine-a'`,
  `providerKey: 'codex'`, `source.key: 'source-a'`.
- Settle races: `packages/usage-engine-runtime/src/live.test.ts:455`
  (`Bun.sleep(25)`), `:779` (`Bun.sleep(50)`);
  `packages/usage-engine-runtime/src/runtime.test.ts:819` (50), `:952` (25);
  `apps/usage-engine/src/process.test.ts:438,481,527` (50);
  `apps/usage-engine/src/control-server.test.ts:759` (50).
- `packages/local-machine/src/claude-session-analysis.ts:153-218` —
  `readClaudeAgentMetas` (internal) reads `subagents/agent-<id>.meta.json`
  with a budget of 512 files (`:130`), 64 KiB per file (`:132`), unsafe id
  rejection, and one nested level `workflows/<run>/` capped at 64 runs
  (`:131`). It is reached only through the exported
  `readClaudeSessionAnalysis(sourceSessionId)` (`:88-127`), which looks for
  `<transcript dir>/<sessionId>/subagents`. Unreadable sidecars surface as the
  coverage reason `child-metadata-unreadable` (`claude-session-facts.ts:1754-1760`).
  Storage double: `TestMemoryStorage.writeText` (`testing/memory-storage.ts:46-58`).

### Scope

- Edit `packages/usage-store/src/provider-quota-retention.test.ts`; optionally `provider-quota-store.ts` (step 2 only).
- Edit the four settle-race test files listed above.
- Create `packages/local-machine/src/claude-session-analysis.test.ts`.

### Steps

1. **Multi-stream retention.** Add a case with, in the same stale hour bucket,
   observations from: two accounts (`'account-a'` and `null`), two sources,
   two machines and two providers (one stream each, two observations per
   stream). Assert that after `retainProviderQuotaObservations` exactly one
   observation per stream survives (plus the latest heads), by listing
   `(providerKey, machineId, accountScope, source.key)` of the survivors.
   **Verify**: `cd packages/usage-store && bun test src/provider-quota-retention.test.ts` → pass.
   Then temporarily delete `COALESCE(account_scope, ''),` from the GROUP BY,
   rerun, confirm the new case fails, revert.
2. **Batch loop (conditional).** Add `batchSize?: number` to
   `RetainProviderQuotaObservationsInput` (validated as a positive safe
   integer with the other options, defaulting to the constant) and a case with
   `batchSize: 2` that deletes more than two rows. Keep this step only if
   `bun run lint` stays green with the added lines; if the 1,000-line cap
   fails, revert step 2 and record "batch loop untested: file at the line
   cap" in the report.
3. **Settle bounds** (Design decision 5): replace each literal with
   `SETTLE_BOUND_MS` declared once per file with a comment: "a bound on
   settling, not a performance target; a blocked operation never settles".
   **Verify**: `cd packages/usage-engine-runtime && bun test src/live.test.ts src/runtime.test.ts`
   and `cd apps/usage-engine && bun test src/process.test.ts src/control-server.test.ts` → pass;
   `rg -n "Bun\.sleep\((25|50)\)" packages/usage-engine-runtime/src apps/usage-engine/src -g '*.test.ts'` → no match.
4. **Sidecar reader.** In `claude-session-analysis.test.ts`, seed a
   `TestMemoryStorage` with one Claude transcript (model the records after
   `packages/local-machine/src/test-fixtures/claude-streamed-usage.jsonl`)
   that launches sub-agents, plus under `<sessionId>/subagents/`: one valid
   sidecar, one malformed JSON, one oversized (> 64 KiB), one with an unsafe
   id in its file name, and one valid sidecar under `workflows/<run>/`. Assert
   through `readClaudeSessionAnalysis` that the valid sidecars' agent types
   and descriptions reach the detail and that the coverage carries
   `child-metadata-unreadable` with the count of the three rejected files.
   **Verify**: `cd packages/local-machine && bun test src/claude-session-analysis.test.ts` → pass.

### Done criteria

- [ ] The commands in steps 1, 3 and 4 pass; the step 1 mutation was observed failing and reverted.
- [ ] `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.
- [ ] `git status --short` lists only Packet C scope files.

---

## Packet D: Production browser gates

### Current state

- `apps/web/playwright.work-codex.config.ts:1-18` — production config on port
  43187, `AI_USAGE_WORK_ATTEMPT_E2E=1 AI_USAGE_CODEX_JOURNEY_E2E=1`.
  `apps/web/package.json:25` (`test:e2e-production`) never runs it; the
  default and production configs ignore the spec
  (`playwright.config.ts:25`, `playwright.production.config.ts:20`).
  `work-codex-native` needs a real CLI by design: leave it manual.
- The production suite runs only the files `test:e2e-production` names. The
  default production profile seeds a disposable home in
  `apps/web/e2e/production-server.ts` (Claude and Codex history, masked CLIs,
  fake `gh`). In the dev suite, Skills (`rpc/context.server.ts:186-188`),
  Delegation settings (`delegation.server.ts:478-481`) and merge upload
  staging (`sync-upload.server.ts:19-21`) are fixtures.
- Dev-suite flows to model after: Skills save (`apps/web/e2e/skills.spec.ts:280-310`),
  Delegation route-context save (`apps/web/e2e/delegation.spec.ts:212-268`),
  merge upload and preview (`apps/web/e2e/dashboard.spec.ts:1210-1240`).
- Axe: `apps/web/e2e/accessibility.spec.ts:57-61` (`ACCESSIBILITY_MEDIA`: light
  and dark × default, forced colours, more contrast), `:158-175`
  (`expectNoAxeViolations`, unrestricted axe), `:340-385` (report and Skills
  loops). Work uses `withTags(['wcag2a','wcag2aa','wcag21aa'])` in default
  media only (`work.spec.ts:34`). The dev suite reaches Work at
  `/work/sessions` (`work.spec.ts:48`).

### Scope

- Edit `apps/web/package.json` (`test:e2e-production` only).
- Edit `apps/web/e2e/work-codex-production.spec.ts` only if step 1 shows selector or copy drift.
- Create `apps/web/e2e/manage-production.spec.ts`; edit `apps/web/e2e/production-server.ts` (seed one managed skill in the default profile); edit `apps/web/playwright.config.ts` and `apps/web/playwright.config.test.ts` (ignore the new spec in the dev suite).
- Edit `apps/web/e2e/accessibility.spec.ts`.

### Steps

1. **Run the Codex journey as it is.** `bun run build && cd apps/web && bun --bun playwright test --config playwright.work-codex.config.ts`.
   If both journeys pass, go to step 2. If a failure is a locator or visible
   copy that moved (the element exists under a new name), update the spec and
   rerun. If a failure is behaviour (a command not sent, a wrong state), STOP.
2. **Wire it.** Append
   `&& bun --bun playwright test --config playwright.work-codex.config.ts` to
   `test:e2e-production`. **Verify**: `bun run build && bun run test:e2e-production` → exit 0.
3. **Manage production spec.** In `manage-production.spec.ts`, against the
   default production profile, three tests, each asserting a fact that crossed
   the real server: (a) open the seeded managed skill, edit `SKILL.md`, save,
   reload, the edited text is shown (and the file in the disposable home
   holds it, read through Node in the test); (b) on `/delegation`, save one
   route context, reload, it is shown; (c) on `/sync`, upload a bundle built
   in the test with `createUsageMergeBundle` from
   `@ai-usage/report-core/merge-bundle` for a second synthetic machine,
   preview, confirm, and the report then lists that machine. Seed the skill in
   `production-server.ts` the way `packages/skills/src/*.test.ts` creates a
   managed skill (`rg -n "SKILL.md" packages/skills/src -g '*.test.ts'`).
   Append the spec to `test:e2e-production` with
   `playwright.production.config.ts`, and add it to the dev suite's
   `testIgnore`. **Verify**: `bun run build && cd apps/web && bun --bun playwright test --config playwright.production.config.ts e2e/manage-production.spec.ts` → 3 passed.
4. **Work in the axe media loop.** Add a loop over `ACCESSIBILITY_MEDIA` for
   `/work` and `/work/sessions`, waiting for the page's first rendered Work
   row, then `expectNoAxeViolations`. **Verify**: `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun --bun playwright test e2e/accessibility.spec.ts` → pass.
   If violations appear: fix them only when the fix is an attribute or a
   colour token inside `apps/web/src/lib/features/work/**` and under 30
   changed lines in total; otherwise STOP and report the violation list
   (Work's style system is plan 139's).

### Done criteria

- [ ] `bun run build && bun run test:e2e-production` → exit 0, and its output shows the Codex journey and `manage-production.spec.ts` ran.
- [ ] `bun run test:e2e` → exit 0.
- [ ] `git status --short` lists only Packet D scope files.

---

## Packet E: Source scans to checkers

### Current state

- `apps/web/server-state-ownership.test.ts` (204 lines) — regex scan of every
  `apps/web/src` file for imperative TanStack Query calls outside allowed
  modules (`:96-110`) and for `new QueryClient(` outside the client factory
  (`:194-200`). Its own limits are listed at `:42-47`. Rule source: ADR 0076.
- `apps/web/theme-token-references.test.ts` (294 lines) — scan of
  `apps/web/src` and the design-system source for theme-token variable names
  (`:243-268`); a Biome `noRestrictedImports` rule covers the `token()` import
  half (`biome.json`, second pattern).
- `apps/web/src/lib/features/sessions/detail/composition.test.ts:11-21` —
  text match on `session-analysis.svelte` for `phaseRenderKey(phase, index)`
  and wall-clock track classes. The functions live inside the component:
  ```ts
  const phaseKey = (phase: SessionDetailPhase): string => `${phase.model}\0${phase.effortKind}\0${phase.effort ?? ''}`;
  const phaseRenderKey = (phase: SessionDetailPhase, index: number): string =>
    `${phaseKey(phase)}\0${phase.startAt}\0${phase.endAt}\0${index}`;
  ```
  (`session-analysis.svelte:310-314`, with `phaseToneIndex`); the module that
  owns the timeline model is `apps/web/src/lib/foundation/session/session-analysis-model.ts`.
- `apps/web/src/lib/features/sources/first-run.test.ts:37-62,134-141` — reads
  `README.md` and compares its table to `sessionHistoryLocations`.
- Root `lint` script (`package.json:23`) already chains
  `bun tools/check-svelte-style-shadowing.ts` and
  `bun tools/check-design-export-consumers.ts`; model after those files and
  their `tools/*.test.ts`.

### Scope

- Create `tools/check-server-state-ownership.ts`, `tools/check-server-state-ownership.test.ts`, `tools/check-theme-token-references.ts`, `tools/check-theme-token-references.test.ts`; delete `apps/web/server-state-ownership.test.ts` and `apps/web/theme-token-references.test.ts` after the move.
- Edit root `package.json` (`lint` script only: the server-state checker).
- Edit `apps/web/package.json` (`check` script only: append the theme-token checker) and the assertion that pins that script, `tools/check-typescript-coverage.test.ts:188-198` (one array element added; nothing else in that file).
- Edit `apps/web/src/lib/features/sessions/detail/session-analysis.svelte` (import the three functions), `apps/web/src/lib/foundation/session/session-analysis-model.ts` (receive them), the test file that already imports that module (`rg -l "session-analysis-model" apps/web/src -g '*.test.ts'`); delete `composition.test.ts`.
- Edit `apps/web/src/lib/features/sources/first-run.test.ts`.

### Steps

1. **Server-state checker.** Move the scan and its helper unit tests
   unchanged in behaviour: the checker takes a root directory, prints
   `path:method` findings and exits 1 on any. Its test runs it on a fixture
   tree written to a temporary directory (one allowed module, one violation,
   one destructured method, one comment mention). Add it to `lint`.
   **Verify**: `bun test tools/check-server-state-ownership.test.ts` → pass;
   `bun tools/check-server-state-ownership.ts` → exit 0 on the real tree.
2. **Theme-token checker.** Same treatment. It still needs the design
   system's generated `styled-system`: the checker fails with a message naming
   `bun --filter @ai-usage/design-system build` when it is missing, never
   passes silently. Append `&& bun ../../tools/check-theme-token-references.ts`
   to the `apps/web` `check` script (Design decision 7), not to root `lint`,
   and add that element to the array pinned in
   `tools/check-typescript-coverage.test.ts:188-198`. **Verify**:
   `bun test tools/check-theme-token-references.test.ts tools/check-typescript-coverage.test.ts` → pass;
   `bun run typecheck` → exit 0 and its output shows the checker ran.
3. **Phase keys.** Move `phaseKey`, `phaseRenderKey`, `phaseToneIndex` into
   `session-analysis-model.ts` and import them in the component. Unit-test:
   two phases with identical model, effort and times at different indexes get
   distinct render keys; two phases with the same model and effort share a
   tone index. Delete `composition.test.ts`; its wall-clock track assertion is
   dropped and listed in the report (no browser fixture session carries
   phased rows; Playwright coverage of the scale toggle would need one).
   **Verify**: `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun test src/lib/foundation/session` → pass.
4. **README assertion.** Delete `readmeSessionRows`, the README patterns and
   the test at `:134-141` (Design decision 8). Keep "covers every session
   source in the catalogue". **Verify**: `cd apps/web && bun test src/lib/features/sources/first-run.test.ts` → pass.

### Done criteria

- [ ] `ls apps/web/server-state-ownership.test.ts apps/web/theme-token-references.test.ts apps/web/src/lib/features/sessions/detail/composition.test.ts` → all three "No such file".
- [ ] `rg -l "README\.md|SOURCE_ROOT" apps/web -g '*.test.ts' -g '!node_modules'` → no match. (Do not search for `session-analysis.svelte`: `apps/web/src/lib/features/sessions/detail/components.ssr.test.ts:48` loads that component through `ssrLoadModule` on purpose, which is a render, not a text read.)
- [ ] `bun run lint` runs the server-state checker and exits 0; `bun run typecheck` runs the theme-token checker and exits 0; `bun run test` → exit 0.
- [ ] `git status --short` lists only Packet E scope files.

---

## Packet F: Crash and property nets (after B)

### Current state

- `packages/usage-engine-runtime/src/source-control-state.ts` (787 lines) —
  pure transitions returning `StateTransition<Decision>` (`:122-125`):
  `requestPublicationTransition` `:442`, `scheduleSourceTransition` `:464`,
  `applyDetectionTransition` `:486`, `startSourceJobTransition` `:515`,
  `cancelQueuedSourceJobTransition` `:567`, `updateSourceProgressTransition`
  `:587`, `finishSourceJobTransition` `:604`, `startPublicationJobTransition`
  `:688`, `finishPublicationJobTransition` `:722`, `setSourcePolicyTransition`
  `:759`; `initialSourceControlState` `:242`; `sourceControlView` `:299`.
  Publication state fields `:42-59`. `parseSourceControlSnapshot` validates a
  view (`packages/report-core/src/source-control.ts:724`). Existing example
  usage: `source-control-state.test.ts:1-40`.
- `CONTEXT.md`, "Source publication": "Requests advance monotonic demand even
  while publication is queued or running; only a successful attempt
  acknowledges the generations it captured."
- Engine foreground mode: `once <command-request-json>`
  (`apps/usage-engine/src/process-arguments.ts:50-55`), e.g.
  `once '{"command":"run-all-enabled"}'`. The SIGKILL pattern and the spawn
  helper to copy: `apps/usage-engine/src/process-child.test.ts:70-100,186-212`.
  Seeded history: `seedHarnessHome` from `@ai-usage/local-machine/testing/harness-home`.

### Scope

- Create `packages/usage-engine-runtime/src/source-control-state.walk.test.ts`.
- Create `apps/usage-engine/src/process-crash-recovery.test.ts`.
- No production file.

### Steps

1. **Seeded walk.** For seeds 1..200, start from `initialSourceControlState`,
   apply 200 transitions chosen by the PRNG among the ten above with
   PRNG-chosen valid arguments (a source id from the catalogue, a completion
   from the three `SourceExecutionCompletion` tags, a publication success or
   failure), skipping a transition whose precondition the existing tests
   show it rejects. After every step assert: `parseSourceControlSnapshot(sourceControlView(state))`
   does not throw; `publication.requestedGeneration` and
   `publication.publishedGeneration` never decrease;
   `acknowledgedRequestGeneration <= requestedGeneration`;
   `acknowledgedRequestGeneration` changes only on a successful
   `finishPublicationJobTransition`; `queueDepth >= 0`. Failure messages carry
   the seed and step. Run the walk once before committing. An invariant that
   fails on the current code is not fixed here: remove it from the test and
   report it with the seed (candidate defect for plan 132 or 145).
   **Verify**: `cd packages/usage-engine-runtime && bun test src/source-control-state.walk.test.ts` → pass in under 10 s.
2. **Randomised SIGKILL.** Seed a disposable home with `seedHarnessHome`
   (Codex and Claude, enough sessions that one `once run-all-enabled` takes
   noticeably longer than a second; measure once and record). Curated `PATH`
   from Packet B. Eight times, with seeded delays spread over that measured
   duration: spawn `once '{"command":"run-all-enabled"}'`, `SIGKILL` after
   the delay. Then run it once to completion. In a second disposable copy of
   the same home, run it once uninterrupted. Assert: the final run exits 0;
   `queryReportRows` on both stores returns the same row keys with
   `skipped === 0`; `queryCurrentServedReportRevision` returns a revision;
   `PRAGMA integrity_check` on a read-only handle returns `ok`. Give the test
   an explicit timeout (≤ 120 s).
3. **File-size limit.** Same seeded home; run `once run-all-enabled` once to
   completion and record the served revision and the sizes of the store file
   and its `-wal` file (the writer runs in WAL mode,
   `packages/usage-store/src/connections.ts:94`; `RLIMIT_FSIZE` caps each file
   separately, so the write that must fail is usually a WAL append). Grow the
   history by enough sessions that the next import writes at least four times
   the margin below into the WAL, then run it under Design decision 6 with a
   limit of `max(store size, wal size)` plus a 64 KiB margin, rounded up to
   1 KiB blocks. **The limit must be hit**: assert the limited run exits
   non-zero within 60 s. If it exits 0, the test fails with a message saying
   the limit was not crossed (grow the history further); the recovery
   assertions below count only after a non-zero exit. Then assert: the store
   reopens with `integrity_check` `ok`; the served revision is the recorded
   one or a newer complete one; a rerun without the limit exits 0 and serves a
   revision containing the added sessions.
   **Verify**: `cd apps/usage-engine && bun test src/process-crash-recovery.test.ts` → pass; run it three times in a row → pass each time.

### Done criteria

- [ ] Both new test files pass, the crash test three runs in a row.
- [ ] `bun run test` → exit 0 and the added wall time of `apps/usage-engine` tests is reported.
- [ ] Every invariant removed in step 1 and every crash-test assertion that failed is listed in the report with its seed.

---

## Packet G: Faithful harness samples (OD-1)

### Current state

- The only committed harness sample:
  `packages/local-machine/src/test-fixtures/claude-streamed-usage.jsonl`
  (first line: a user record whose content is "Synthetic streaming fixture"),
  used by `claude-session-facts.test.ts:15-31`, which asserts
  `facts?.report.rejectedMetricRecords` is `0`.
- Parsers: Claude (`packages/local-machine/src/claude-session-facts.ts`,
  collection `packages/local-collectors/src/collectors/claude.ts`), Codex
  (`packages/local-machine/src/codex-session-analysis.ts`,
  `packages/local-collectors/src/codex-history.ts`). OpenCode and Cursor are
  SQLite stores and are out of this first slice.

### Scope

- G1: create `tools/harness-record-shapes.ts` and `tools/harness-record-shapes.test.ts`.
- G3: create `packages/local-machine/src/test-fixtures/shapes/<harness>-<yyyy-mm>.jsonl` (one per harness era the operator supplies) and `packages/local-machine/src/harness-record-shapes.test.ts`.

### Steps

1. **G1 tool.** `bun tools/harness-record-shapes.ts --harness claude|codex <file.jsonl>`
   reads one plain JSONL file (the operator decompresses `.jsonl.zst` with
   `zstd -dc` first) and prints **every record of the session, in order**,
   scrubbed by three closed allowlists. No sampling: Codex attributes a token
   snapshot, and a cumulative reset, to the latest open task
   (`internal/codex-history.ts:867-873,1191-1196`), which exists only if that
   task's start and `turn_context` records were kept (`:1380-1390`); Claude
   dedupes streamed records across lines. Dropping any record can turn valid
   metrics into rejected ones. The operator chooses a short session instead
   (G2). Keys are data too: a Claude record may hold objects keyed by a file
   path or another free value, and tool calls carry arbitrary `input` objects
   (`claude-session-facts.ts:1499`).
   - **Key allowlist**: the field names the parsers read, collected by hand
     from `packages/local-machine/src/claude-session-facts.ts`,
     `packages/local-machine/src/internal/codex-history.ts` and
     `packages/local-machine/src/codex-session-analysis.ts` and written as
     one literal list per harness in the tool. A key that is not on the list
     is replaced by the placeholder key `k<n>` (numbered in order of
     appearance) and its value is scrubbed as an unknown value. The tool
     never prints a key that is not on the list.
     Keys are matched by **path**, not by name: a known name under an object
     the parsers do not read field by field (for example a tool call's
     `input`) is scrubbed like an unknown key.
   - **Kept values**: only at enumerated schema paths, and only when the
     value is in an enumerated list written in the tool. Discriminators:
     Claude top-level `type`, `message.role`, `message.content[].type`,
     `message.stop_reason`; Codex top-level `type`, `payload.type`,
     `payload.role`. The value lists are the literals the parsers compare
     against (collect them with `rg -n "=== '"` over the three parser files);
     any other value at those paths becomes `"s<n>"`. Model (Claude
     `message.model`, Codex `turn_context` `payload.model`): kept only when
     `priceFor(model).known` from `@ai-usage/report-core/pricing`
     (`packages/report-core/src/pricing.ts:341`) is true, i.e. a public model
     of the repository's price catalogue; otherwise `"model-<n>"`. Token
     counters keep their value unchanged (Claude `usage.input_tokens`, `output_tokens`,
     `cache_read_input_tokens`, `cache_creation_input_tokens`; Codex
     `input_tokens`, `cached_input_tokens`, `output_tokens`,
     `reasoning_output_tokens`, `total_tokens`). Counts are not private, and
     the Codex parser rejects a snapshot whose `cached_input_tokens` exceed
     `input_tokens` (`internal/codex-history.ts:995`) and cumulative totals
     that decrease (`:1209-1230`): scrubbing counters independently would make
     the parser reject records for reasons the tool created.
   - **Everything else**: strings → `"s<n>"`; ISO timestamps → synthetic
     timestamps preserving order and gaps' sign; other numbers → small
     integers preserving zero vs non-zero; booleans and `null` kept; array
     lengths kept (a parser may count elements).
   The tool reads only the path given and writes only to stdout. Tests on
   synthetic input: (a) an email, a path under `$HOME` both as a value and as
   an object key, a prompt, a token-looking string, a tool call whose `input`
   holds `type: "free text"` and `model: "my-private-alias"`, and a
   `message.model` not in the price catalogue: none survives; (b) a Codex
   session of three tasks, each with its start and `turn_context` records,
   with a cumulative reset in the third task: after scrubbing, the Codex
   parser reports the same token totals and `rejectedMetricRecords` as on the
   input. **Verify**: `bun test tools/harness-record-shapes.test.ts` → pass.
2. **G2 operator step** (not the executor): run the tool on one short recent
   session per harness era and read every output line. The review checks that no
   value and no key carries private text: placeholder keys (`k<n>`) mark
   fields the parsers do not read, and any non-placeholder key or string
   value that is not a discriminator is a tool defect to report, not to
   hand-edit. Hand the files over.
3. **G3 tests.** Commit the supplied files unchanged. For each: parse it with
   the harness parser (`parseClaudeSessionFacts`; for Codex the parser
   `codex-session-analysis.ts` exposes) and assert `rejectedMetricRecords === 0`
   where the parser reports it, at least one usage row, and the parsed token
   totals (input, output, cache read, cache write) equal literal values the
   executor computes by hand from the committed file and writes into the test,
   with the derivation as a comment table (one row per counted record):
   for Claude, the sum of the `usage` counters of the counted assistant
   records; for Codex, the sum of the per-snapshot deltas the parser defines
   (`internal/codex-history.ts:1001-1007`, `detailDelta`): each
   `total_token_usage` minus the previous one, with input counted **excluding**
   cached input (`input − cached_input`), and on a recovered reset the
   snapshot's `last_token_usage` added as its delta (`:1214-1235`). The last
   cumulative total is not the expected value whenever a reset occurred or
   cached input is non-zero. **Verify**: `cd packages/local-machine && bun test src/harness-record-shapes.test.ts` → pass.

### Done criteria

- [ ] G1: tool test passes; `bun run lint && bun run typecheck` → exit 0.
- [ ] G3: shape tests pass; `rg -n '@|/home/|/Users/|[A-Za-z0-9_-]{32,}' packages/local-machine/src/test-fixtures/shapes` → no match (no email, no home path, no token-like string).

---

## Test plan (summary)

| Packet | New or changed tests | Model after |
|---|---|---|
| A | `merge-row-identity.test.ts`, `report-fingerprints.test.ts`, cases in `migration-outcomes.test.ts`, `session-query-sqlite.test.ts` | `report-core/src/report-capture-fingerprint.test.ts` |
| B | `curated-path.test.ts`, CLI sandbox case | `apps/usage-engine/src/process-child-stores.test.ts` |
| C | retention cases, `claude-session-analysis.test.ts` | `provider-quota-retention.test.ts`, `opencode-session-analysis.test.ts` |
| D | `manage-production.spec.ts`, Work axe loop | `work-production.spec.ts`, `accessibility.spec.ts` |
| E | `tools/check-*.test.ts`, phase-key unit tests | `tools/check-svelte-style-shadowing.test.ts` |
| F | `source-control-state.walk.test.ts`, `process-crash-recovery.test.ts` | `source-control-state.test.ts`, `process-child.test.ts` |
| G | `tools/harness-record-shapes.test.ts`, `harness-record-shapes.test.ts` | `claude-session-facts.test.ts` |

## Done criteria (plan)

- [ ] Every executed packet's done criteria hold.
- [ ] `bun run verify` → exit 0 after the last packet, run on the operator's machine.
- [ ] `bun run build && bun run test:e2e-production` → exit 0 after packet D.
- [ ] `plans/README.md` status row updated (packet G may be REJECTED per OD-1).

## STOP conditions

- A golden value recorded in packet A differs between two runs of the same
  input (non-determinism in identity): STOP, it is a defect for plan 129.
- Packet B: a test fails only because a source is now "not detected" and its
  expectation depends on a real CLI being installed: STOP and report the test;
  do not re-add the host `PATH`.
- Packet B: a curated `PATH` needs a command other than `bun`, `git`, `sh`,
  `ps`: add it only if it is a POSIX base utility and say so; a harness or
  provider CLI needed by a test means that test needs its own fake: STOP if
  more than one test needs that.
- Packet D step 1: the Codex journey fails on behaviour, not on a locator.
- Packet D step 4: Work axe violations beyond the 30-line rule.
- Packet F: the crash test finds a duplicated row, a skipped row, a failed
  `integrity_check` or a missing served revision. Do not fix: report with the
  seed (plan 133 owns durable writes).
- Any step requires changing production behaviour, a schema version, or an
  out-of-scope file.

## Maintenance notes

- Packet A's goldens are the guard for: plan 129 (row keys), plan 138
  packet K (session detail re-resolved by source identity), plan 143 packet E
  (PERF-06 rehash, which must stay bit-identical on these values), plan 148
  (Effect Schema on stored rows) and plan 155 packet B (Desktop titles change
  `rowId` on purpose and must update the `sessionRowIdentity` golden in the
  same PR). A plan that changes a golden on purpose states which stored rows
  or session ids change identity and how existing stores are migrated or
  retired.
- The curated command list exists twice (`local-machine/testing/curated-path.ts`
  and `apps/cli/src/test-support/run-cli.ts`) because of the CLI's boundary;
  change both together.
- Packet F's walk is a net for plan 132 (ARCH-08 changes
  `requestPublicationTransition`) and plan 145 (K07 reshapes
  `InternalSourceState`): an intended semantic change updates the invariant
  in the same PR.
- Deferred: OpenCode and Cursor shape samples (SQLite schema plus scrubbed
  JSON columns); Playwright coverage of the wall-clock scale toggle; disk-full
  on the event sink (plan 131).
