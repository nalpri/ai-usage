# Plan 145: Deepen the engine and store seams

> **Executor instructions**: This plan is a program of six packets in three
> chains. Execute one packet at a time, in the order given in "Packet status".
> Every packet except E starts with an **interface proposal step that the
> operator must approve before any production code moves**: write the proposal
> to `.agent-memory/plan-145/<packet>-interface.md` (gitignored), stop, and
> wait. Stay inside the packet's write scope. If a STOP condition occurs, stop
> and report; do not improvise. When a packet is done, update this plan's
> status row in `plans/README.md` (unless a reviewer dispatched you and told
> you they maintain the index) and write the execution note to
> `.agent-memory/plan-145/<packet>-note.md`.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/usage-engine-runtime/src packages/usage-store/src packages/report-core/src/delegation-vocabulary.ts packages/report-core/src/work-attempts.ts packages/report-core/src/work-attempts-vocabulary.ts packages/usage-store/README.md`
> Plans 131 and 132 are expected to have changed `source-control.ts`,
> `source-control-state.ts`, `live.ts` and `delegation.ts` before this plan
> runs. Re-locate every cited symbol **by name**, not by line number. A symbol
> named in a "Current state" excerpt that no longer exists, or whose excerpted
> logic changed meaning, is a STOP.

## Status

- **Priority**: P2
- **Effort**: L overall (A: M, B: L, C: M, D: M, E: S, F: M for the first slice)
- **Risk**: MED. A changes when a publication is woken (intended: fewer
  spurious wakes). B is move-heavy in the hottest file. C, D and E are
  behaviour-preserving. F changes connection lifetime for one source run.
- **Depends on**: `plans/131-engine-events-carry-the-cause.md` and
  `plans/132-bounded-waits-and-retries.md` must land first (same files:
  `source-control.ts`, `source-control-state.ts`, `live.ts`, `delegation.ts`).
  Packet F additionally waits for `plans/137-work-read-one-snapshot-one-seam.md`
  and `plans/143-report-read-performance.md` (both touch `connections.ts` and
  `work-thread-rows.ts`). Packet B must not run concurrently with
  `plans/146-collection-seams.md` (its ARCH-13 packet edits the session half
  of `source-adapters.ts`).
- **Category**: tech-debt (architecture: module depth, seams, locality)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The usage engine's write side states the same knowledge in several places.
Whether a source run changed the report's inputs is decided by the store (it
advances a generation counter) and then re-derived by hand in 12 places of
`source-adapters.ts` with four techniques; one copy is wrong today and wakes a
publication the store then skips. `source-adapters.ts` holds 13 collection
sources of five unrelated families in 2,576 lines, each repeating the same
preamble. Delegation and review attempts each hand-write the same worker
lifecycle, and their state transitions are chosen by every caller. The store
opens one connection, replays the migration and opens one transaction per
exported function, so one pull-request run is six opens whose order the source
holds. Each packet below moves one rule to one place (locality) and lets
callers and tests cross one smaller interface (leverage).

Vocabulary used throughout (from the deep-module design vocabulary): a
**module** has an **interface** (everything a caller must know: types,
invariants, ordering, error modes) and an implementation; a **seam** is where
the interface lives; an **adapter** fills a seam. One adapter is a
hypothetical seam, two make it real. The **deletion test**: delete the module;
if complexity reappears in every caller it was earning its keep.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| ARCH-07 | The store already knows whether a source run changed the report's inputs (two generation counters); 12 `changed:` sites in the sources re-derive it with four techniques | Packet A | re-read; confirmed 12 sites (`source-adapters.ts:191, 809, 956, 1036, 1081, 1143, 1566, 1618, 1972, 2172, 2193, 2320`) and the four techniques |
| A6 | The Codex session source counts work observations in `changed`, but `codex-work-store.ts` never advances the generation: a needless RTK run and publication wake | Packet A | re-read (still present); confirmed `source-adapters.ts:815` and no generation update in `codex-work-store.ts` |
| ARCH-10 | 13 sources of five families in one file; 8 factories repeat the detection preamble; 42 failure mappings, 17 abort checks; Work fact run record written at 5 sites, none on failure; Jira sync state written by two modules | Packet B | re-read; confirmed 8 preambles (`:758, 867, 997, 1059, 1114, 1467, 1829, 2157`), 42 `sourceFailure(`, 17 `abortIfRequested(`, 5 `recordWorkFactRun(` |
| K07 | `InternalSourceState` encodes the job state twice (`lifecycle` and `queued`/`running`); delegation and review attempts have no transition table (callers pick `fromStates` and any target); `runtime-lifecycle.ts` is a handful of booleans | Packet C (first two items); third item dropped | re-read; confirmed `source-control-state.ts:21-40`, `delegation-store.ts:806-828`, `review-attempt-store.ts:542-559` |
| K06 | Worker lifecycle (runs map, starts set, stopping flag, `track`, `settle`, `shutdown`) duplicated between `delegation.ts` and `review-attempts.ts`; three unrelated queue mechanisms | Packet D (first half); second half dropped | re-read; confirmed `delegation.ts:468-470, 753-808, 1557-1588`, `review-attempts.ts:206-208, 306-360, 741-779` |
| K08 (item 1) | About 64 `Effect.runPromise` re-entries in the engine host | Dropped (assessed, see below) | re-read; confirmed 64 (live 23, delegation 21, review-attempts 16, writer-gate 2, routing-qualification 1, work-threads 1) |
| K08 (item 2) | `throw` inside `Effect.sync` becomes an untyped defect (`connections.ts`, `report-data/src/index.ts`) | Packet E (`connections.ts`); `report-data` half dropped | re-read; confirmed `connections.ts:394-398` and `report-data/src/index.ts:311-326` |
| ARCH-09 | The write interface is ~80 path-taking functions that each open a connection; 24 `BEGIN IMMEDIATE` blocks in 16 files; one pull-request run is six transactions | Packet F (interface + first slice) | re-read; confirmed 24 blocks in 16 files, 35 writer-open call sites, 41 reader-open call sites, six writes in `runPullRequestSource` (`source-adapters.ts:1898-1969`) |

Out of scope here and owned elsewhere: ARCH-08 (source control resolves a
request when terminal) and K02/K03/K05 are plan 132; failure causes on events
(K01) are plan 131; K14 (Work read snapshot) is plan 137; K15 (reader schema
assertions, migration replayed per writer open) is plan 143; property-based
tests (K09) are plan 142; collection-side seams (ARCH-12 to ARCH-15) are plan
146; this plan's K08 work is limited to `connections.ts` (packet E): the
`JSON.parse` throw in `readAiUsageConfig`
(`packages/local-machine/src/machine-config.ts:570`) is plan 131 packet C1
(startup failure visibility); the stale "seven engine-owned durable source adapters" line in
`docs/public-package-interfaces.md:250` is a docs-phase item (plan 141).

## Packet status

| Packet | What | Chain | Depends on | Status |
|---|---|---|---|---|
| A | The store answers whether a source run changed the report's inputs | 1 | 131, 132 | MERGED to main as #161 (`5d27e3fb`, 2026-12-07) |
| B | Collection sources grouped by family behind one run constructor | 1 | A | MERGED to main as #174 (`dbdcb0d5`, 2026-12-07) |
| E | `initializeUsageStore` fails with a typed reason | 1 | none (run before F) | MERGED to main as #151 (`52f9fd29`, 2026-12-07) |
| F | A store unit of work: interface and first slice (pull-request run) | 1 | B, E, 137, 143 | MERGED to main (the interface and the first slice) as #196 (`9e0767bf`, 2026-12-09) |
| C | One job field per source; transition tables for delegation and review attempts | 2 | 131, 132 | MERGED to main as #169 (`d147103e`, 2026-12-07) |
| D | One tracked-worker-runs module shared by delegation and review attempts | 2 | C | MERGED to main as #179 (`8d6aa164`, 2026-12-07) |

Chains 1 and 2 touch disjoint files and may run in parallel in separate
worktrees. Inside a chain, run packets in the order listed. Shared files:
A, B, F all edit `source-adapters.ts`; C and D both edit `delegation.ts` and
`review-attempts.ts`; E and F both edit `usage-store/src/connections.ts`.

## Current state (shared facts)

- Packages: `packages/usage-engine-runtime` (engine host: source control,
  sources, delegation, review attempts, publication), `packages/usage-store`
  (the SQLite store; only the engine opens it read-write, ADR 0009),
  `packages/report-core` (pure vocabularies shared by store and runtime).
- Two planes (ADR 0009): only `apps/usage-engine` (through
  `usage-engine-runtime`) opens the usage store read-write; web and CLI read
  through `query_only` connections; the control plane never carries report
  data. Nothing in this plan changes who opens what.
- Writer gate: every source job runs inside the engine's writer-gate permit
  (`source-control.ts:650-655`, `gate.withPermit(...)`) with `workerCount: 1`
  (`live.ts:146`). Commands, delegation and review attempts write through the
  same gate (`live.ts:1081-1110`, `runWithWriter: (operation, signal) =>
  writerGate.run(operation, signal)`). So while a source run executes, no other
  engine code writes the store.
- Effect 4: `Effect.runPromise` rejects with the typed failure itself, not a
  wrapper (ADR 0071 lines 16-17; implementation
  `node_modules/effect/dist/internal/effect.js:2535-2541`, `causeSquash`).
- Biome caps cognitive complexity at 20 and non-test files at 1,000 lines.
  `source-adapters.ts` carries `// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127`
  on line 1 plus three more `legacy, plan 127` suppressions. Never add a new
  `legacy, plan 127` suppression; remove one when its code is fixed.
- `CONTEXT.md` vocabulary is binding. Use **Collection source** (not "source
  adapter" or "harness" in prose), **Source publication**, **Served
  revision**, **Fact**, **Delegation job**; for the Work view's session review
  say **review attempt** (CONTEXT.md: Delegation job, _Avoid_: attempt).
  Do not call source policy a "lifecycle" (CONTEXT.md, Source policy,
  _Avoid_).
- The package export `@ai-usage/usage-engine-runtime/source-adapters` maps to
  `src/source-adapters.ts` and is imported by
  `apps/usage-engine/src/engine-events.test.ts:9` (`ScheduledSource`,
  `SourceRunError`). `tools/check-public-package-exports.ts` (run by
  `bun run lint`) checks the export maps.

## Commands you will need

| Purpose | Command (from the repository root unless noted) | Expected on success |
|---|---|---|
| Install in a fresh worktree | `bun install --frozen-lockfile --ignore-scripts` | exit 0 |
| Format and autofix before committing | `bun x ultracite fix` | exit 0 |
| Formatting and static checks | `bun run check` | exit 0 |
| Lint (Biome restrictions + boundary tools) | `bun run lint` | exit 0 |
| Type check | `bun run typecheck` | exit 0 |
| All package and tool tests | `bun run test` | exit 0 |
| Build | `bun run build` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |
| One engine-runtime test file | `cd packages/usage-engine-runtime && bun test src/<file>.test.ts` | all pass |
| All engine-runtime tests | `cd packages/usage-engine-runtime && bun test --parallel` | all pass |
| One usage-store test file | `cd packages/usage-store && bun test src/<file>.test.ts` | all pass |
| One report-core test file | `cd packages/report-core && bun test src/<file>.test.ts` | all pass |
| Engine app tests (B touches its import) | `cd apps/usage-engine && bun test src/engine-events.test.ts` | all pass |

Tooling pitfalls: inside `.claude/worktrees/*` `bun run check` inspects 0
files and reports success (until plan 140 lands), so run gates from the main
checkout or a worktree outside `.claude/`. `.claude/worktrees/` also holds
stale copies of the source tree: always scope `rg`/`grep` to `packages apps`,
never the repository root. Agent shells may lack `node`; the repository
expects Bun (put a `node` → `bun` symlink first on `PATH` if a hook needs it).
`bun test` plugins are process-global: when a run fails oddly, rerun only the
files under test.

## Git workflow

- One branch per packet, cut from up-to-date `main`:
  A `refactor/source-run-change-from-store`, B `refactor/collection-sources-by-family`,
  C `refactor/engine-state-transition-tables`, D `refactor/tracked-worker-runs`,
  E `fix/typed-store-initialization-failure`, F `refactor/usage-store-write-unit`.
- Conventional commits in the log's style, for example
  `refactor(usage-engine-runtime): take a source run's change from the store generations`
  or `fix(usage-store): type a failed store initialization as migration-failure`.
- Stage explicit paths only; never `git add -A` (parallel sessions share the
  worktree). Do not commit unless the operator asked; never push or open a PR.
  No AI or agent attribution anywhere.

---

## Packet A: The store answers whether a source run changed the report's inputs

### Current state

The store advances `usage_store_metadata.generation` only when the active
report projection changes, and `machine_fleet_generation` when the machine
fleet changes. Sites that advance `generation` (non-test):
`local-rows.ts:399, 549, 683`, `enrichment.ts:243` (active rows only),
`provider-quota-store.ts:432`, `skill-observation-store.ts:493`,
`migration.ts:526, 729`. `codex-work-store.ts`, `work-fact-store.ts`,
`claude-desktop-session-store.ts` and `executor-observation-store.ts` never
advance it, and say so in their module notes (for example
`work-fact-store.ts:148`: "Nothing here touches the store generation or the
publication"). The store README states the rule
(`packages/usage-store/README.md:40-41`): "Semantic generation advances only
when the active composed report projection changes."

A Source publication skips assembly when both generations and the config
fingerprint are unchanged (`served-report-store.ts:1344-1349`):

```ts
const unchangedByGenerations =
  current !== null &&
  input.unchangedConfigFingerprint !== undefined &&
  current.usage_store_generation === generations.usageStoreGeneration &&
  current.machine_fleet_generation === generations.machineFleetGeneration &&
```

Each source re-derives the answer by hand. Four techniques:

1. Import counts, Session sources (`source-adapters.ts:808-819`):
   ```ts
   changed:
     imported.inserted > 0 ||
     imported.updated > 0 ||
     retired.retired > 0 ||
     importedObservations.inserted > 0 ||
     importedObservations.updated > 0 ||
     importedWork.changed > 0 ||          // A6: never advances the generation
     importedObservations.stateChanged,
   ...
   servedProjectionChanged: imported.fleetChanged,
   ```
   and RTK (`:956`, `changed: imported.inserted > 0 || imported.updated > 0`,
   coarser than the store, which counts active rows only).
2. Generation before/after, provider quota sources (`:1117-1143`,
   `queryUsageStoreGeneration` twice, `changed: generationAfter !== generationBefore`).
3. A constant with a written justification: Claude Desktop (`:965-972`,
   `:1036`), executor capabilities (`:1081`), the three Work fact sources
   (`:1566, 1618, 1972, 2172, 2193, 2320`).
4. `servedProjectionChanged` (`:819`) from the import's `fleetChanged`.

Source control consumes the answer in `finishSourceJobTransition`
(`source-control-state.ts:620-633`):

```ts
const changed = result?.changed === true && !unavailable;
const servedProjectionChanged = (changed || result?.servedProjectionChanged === true) && !unavailable;
...
const needsRtk =
  changed && sourceNeedsRtk(job.sourceId) && rtkAvailable.enabled && rtkAvailable.availability === 'detected';
if (servedProjectionChanged) {
  dirtyGeneration++;
```

`changed` also feeds wide-event annotations (`source-control.ts:398, 434, 531, 541`).
`SourceRunResult` is a public type in `packages/report-core/src/source-control.ts:361-377`.

A test reads the metadata table with raw SQL to learn the truth
(`source-adapters.incremental.test.ts:56-84`, `dumpStore` and `generationOf`),
although `queryUsageStoreGenerations` is exported by
`@ai-usage/usage-store/writer` (`writer.ts:151`).

Existing characterization that must keep passing unchanged:
`source-adapters.test.ts:452-477` (first run `changed: true,
servedProjectionChanged: true`; immediate rerun both false; one hour later
`changed: false, servedProjectionChanged: true` because the hourly heartbeat
of ADR 0046 advances only `machine_fleet_generation`).

ADR 0050 (lines 28-30) already states for the Desktop family that an import
"never advances the store generation and the `claude.desktop-sessions` source
never reports a change": after this packet the second clause is a consequence
of the first, so no ADR amendment is needed.

### Files in scope

- `packages/usage-engine-runtime/src/source-adapters.ts`
- `packages/usage-engine-runtime/src/source-adapters.test.ts`
- `packages/usage-engine-runtime/src/source-adapters.incremental.test.ts`
- `packages/usage-store/README.md` (one sentence)

Out of scope: `source-control-state.ts` and `source-control.ts` (their seam
is untouched), `report-core/src/source-control.ts` (`SourceRunResult` keeps
its shape), every store family file.

### Steps

**A1. Interface proposal (operator approval required).** Write to
`.agent-memory/plan-145/A-interface.md` the recommended design below, the
alternative, and the measured cost; then STOP for approval.

Recommended design: one internal constructor in `source-adapters.ts` builds
every `ScheduledSource`. Sources supply a `collect` effect that returns
`SourceCollectionResult = Omit<SourceRunResult, 'changed' | 'servedProjectionChanged'>`.
The constructor reads `queryUsageStoreGenerations({ dbPath })` before
`collect` starts and after it succeeds, and sets
`changed = after.usageStoreGeneration !== before.usageStoreGeneration` and
adds `servedProjectionChanged: true` **only when**
`after.machineFleetGeneration !== before.machineFleetGeneration`; when the
fleet generation did not move, the key is absent, as today. Reason: the
field is optional in `SourceRunResult`, today's results omit it except in
the Session sources, and ten existing tests compare whole results with
`toEqual` (for example the unavailable result at
`source-adapters.test.ts:3313-3318`, built by `sourceUnavailableResult`,
`source-adapters.ts:190-196`). `ScheduledSource.run` keeps returning
`SourceRunResult`; source control sees no difference in shape. `createSessionSource` (exported for adapter-level
tests) goes through the same constructor.

Alternative (not recommended): every store write returns
`generationAdvanced`, and sources OR them. Rejected because it keeps the
answer in N sources and lets a new family forget it.

Cost to record: the constructor adds two reader opens per source run (the
quota sources already pay this today). Measure on a disposable store with the
existing perf spans (`AI_USAGE_PERF=1`, the pattern of the "reports nothing
and returns the same result when disabled" test near
`source-adapters.test.ts:3213`) and record wall time per run before and after.
If the added time is more than 5 % of a Claude session pass on the test
fixture, say so in the proposal; the operator decides.

**A2. Write the failing regression test first.** In
`source-adapters.test.ts`, inside `describe('source run branches (plan 127 characterization)')`
next to the test at `:3254` ("fails a Codex session pass whose request
observations the store rejects"), add: "a Codex pass that only changes work
observations wakes no publication". Inject a `HarnessAdapter` whose
collection returns no rows and one valid `CodexWorkObservation` (build it the
way the existing Codex work tests in this file or
`codex-work-chain.integration.test.ts` do); run the source twice with
different observations; assert the second result has `changed: false` and
`servedProjectionChanged: false`, and that `queryUsageStoreGenerations`
returns the same values before and after the run.
**Verify**: `cd packages/usage-engine-runtime && bun test src/source-adapters.test.ts`
→ exactly the new test fails, with `changed: true`.

**A3. Introduce the constructor and route every source through it.** Delete
every hand-written `changed`/`servedProjectionChanged` value listed in
"Current state" (including the one in `sourceUnavailableResult`, `:191`) and
the generation reads of `createProviderQuotaSource`. Keep the comments that
explain *why* a family stays outside the served revision, rewritten as "this
family's store never advances the generation" (the justification now belongs
to the store). Keep `wake` and `continueSoon` as source-supplied fields.
Take the "before" reading at the very start of `run` (the Codex session
source writes a `start` collection phase before detection, `:744-753`, and
must be inside the window). On failure, do not read "after": a failed
completion carries no result, which is today's behaviour.
**Verify**: `rg -n "^\s+(changed|servedProjectionChanged):" packages/usage-engine-runtime/src/source-adapters.ts`
→ only the constructor's two assignments (this pattern deliberately skips
`unchanged:` counters and the inline `{ changed: … }` objects of the Codex
work import at `:699` and `:718`, which are store counts, not change answers;
do not rename those fields); `rg -n "queryUsageStoreGeneration\b" packages/usage-engine-runtime/src`
→ no match outside the constructor.

**A4. Replace the raw-SQL generation reads in the incremental test.** In
`source-adapters.incremental.test.ts`, replace `generationOf` with
`queryUsageStoreGenerations` from `@ai-usage/usage-store/writer`. Keep
`dumpStore` only for the row and enrichment comparisons it also serves.
**Verify**: `cd packages/usage-engine-runtime && bun test src/source-adapters.incremental.test.ts` → all pass.

**A5. Update the store README.** After "Semantic generation advances only
when the active composed report projection changes." add one sentence: the
engine takes each Collection source run's `changed` and
`servedProjectionChanged` from the advance of `generation` and
`machine_fleet_generation` around the run, so a family that never advances
them never wakes a Source publication.
**Verify**: `git diff --stat -- packages/usage-store/README.md` → 1 file.

### Tests

- New: the A6 regression (A2).
- Existing assertions in `source-adapters.test.ts` that change value: only
  ones that encoded the A6 defect or the RTK "any insert or update" rule. For
  each changed expectation, write in the execution note the test name, the old
  value, the new value and why the store's answer is the right one. Any other
  changed expectation is a STOP.
- Model after `source-adapters.test.ts:452-477`.

### Done criteria

- [ ] `cd packages/usage-engine-runtime && bun test --parallel` exits 0; the A6 regression exists and passes.
- [ ] `rg -n "^\s+(changed|servedProjectionChanged):" packages/usage-engine-runtime/src/source-adapters.ts | wc -l` → at most 2, both in the constructor (at `bd020477` this command returns 13 lines: the 12 hand-written `changed:` result fields listed under "Findings covered" plus `servedProjectionChanged:` at `:819`).
- [ ] `rg -n "generationOf" packages/usage-engine-runtime/src` → no match.
- [ ] `bun run check`, `bun run lint`, `bun run typecheck` exit 0.
- [ ] `git status` lists only the files in scope.

---

## Packet B: Collection sources grouped by family behind one run constructor

### Current state

`source-adapters.ts` (2,576 lines) holds 13 Collection sources behind the
`ScheduledSource` seam (`:124-129`):

```ts
export interface ScheduledSource {
  readonly cadence: Duration.Duration;
  readonly detect: Effect.Effect<SourceDetectionResult>;
  readonly id: CollectionSourceId;
  readonly run: (context: SourceRunContext) => Effect.Effect<SourceRunResult, SourceRunError>;
}
```

Families and their factories: Session sources (`createSessionSource` `:830`,
`runSessionSource` `:741`, helpers `:216-838`), RTK enrichment
(`createRtkSource` `:848`), Claude Desktop sessions
(`createClaudeDesktopSessionSource` `:973`), executor capabilities
(`createExecutorCapabilitiesSource` `:1045`), provider quota
(`createProviderQuotaSource` `:1097`), Work facts (`candidateCheckoutPaths`
`:1159`, `createCheckoutStatusSource` `:1452`, `runPullRequestSource` `:1822`,
`createPullRequestSource` `:1987`, `runJiraIssueSource` `:2150`,
`createJiraIssueSource` `:2345`), and the registry
(`createScheduledSourceRegistry` `:2360`). Shared helpers: `:171-214`
(`detected`, `notDetected`, `misconfigured`, `sourceUnavailableResult`,
`sourceFailure`, `reportProgress`, `abortIfRequested`).

Eight factories repeat the same preamble (`:758, 867, 997, 1059, 1114, 1467,
1829, 2157`):

```ts
const availability = yield* input.detect;
if (availability.availability !== 'detected') {
  return sourceUnavailableResult();
}
```

There are 42 `sourceFailure(` mappings and 17 `abortIfRequested(` checks.
Work fact sources write their durable run record with `recordWorkFactRun`
at five sites (`:1555, 1607, 1960, 1999, 2303`), never when the run fails.
Jira sync state is written by two modules (`jira-sync.ts:127` and
`source-adapters.ts:2273`).

After packet A, every factory already goes through the A constructor.

### Files in scope

- `packages/usage-engine-runtime/src/source-adapters.ts` (stays: registry,
  constructor, shared types and re-exports)
- New modules in `packages/usage-engine-runtime/src/` (names to confirm in
  B1): `session-sources.ts`, `rtk-source.ts`, `provider-quota-sources.ts`,
  `executor-capabilities-source.ts`, `claude-desktop-session-source.ts`,
  `work-fact-sources.ts`
- `packages/usage-engine-runtime/src/jira-sync.ts` (only to give Jira sync
  state one writer)
- `packages/usage-engine-runtime/src/source-adapters.test.ts` (only if a
  preamble case moves to a single test)

Out of scope: the package `exports` map; `source-control*.ts`; every store
file; any collector package.

### Steps

**B1. Interface proposal (operator approval required).** Propose the module
list, what each exports (only the factory the registry needs, plus whatever
an existing test imports), and the constructor's final interface. Recommended
constructor input: `{ id, dbPath, detect, collect }`, where the constructor
owns, in this order: the generation "before" read, `reportProgress({ phase: 'reading' })`
where every source does it today, the detection re-check returning
`sourceUnavailableResult()`, failure mapping of untyped causes to
`SourceRunError` via `sourceFailure`, and the generation "after" read.
Keep family-specific progress phases and abort checks inside `collect` where
their position matters. Include in the proposal the answer to operator
decision OD-2 (failed Work fact runs). STOP for approval.

**B2. Move one family at a time, smallest first** (executor capabilities,
Claude Desktop, provider quota, RTK, Work facts, Session sources). Each move
is a cut-and-paste of the factory and the helpers only it uses, plus imports.
No logic change in the same commit. After each family:
**Verify**: `cd packages/usage-engine-runtime && bun test --parallel` → all pass;
`bun run typecheck` → exit 0.

**B3. Fold the eight preambles into the constructor.** Delete each
`availability !== 'detected'` block from the factories once the constructor
performs it. Keep the Codex session `start` phase and the Desktop "truncated
sweep" write *before* detection: they are deliberate (`:744-753`,
`:986-993`); the constructor must therefore call a source-supplied
`beforeDetection` effect or leave detection to those two sources. Choose in
B1; do not drop either write.
**Verify**: `rg -n "availability !== 'detected'" packages/usage-engine-runtime/src`
→ only the constructor (and, if B1 chose so, the two sources above).

**B4. One writer for Jira sync state.** Make the Jira sync state write
happen in one module (`jira-sync.ts` already owns `prepareJiraSync`); the
source calls it. Behaviour identical.
**Verify**: `rg -n "recordJiraSyncState\(" packages/usage-engine-runtime/src`
→ one non-test call site.

**B5. Remove the file-size suppression** on line 1 of `source-adapters.ts`
if the file is now under 1,000 lines; remove any other `legacy, plan 127`
suppression whose function was simplified below the cap. Every new module
must be under 1,000 lines without suppression.
**Verify**: `bun run lint` and `bun run check` → exit 0;
`wc -l packages/usage-engine-runtime/src/*source*.ts` → each non-test file < 1000.

### Tests

- All existing tests pass unchanged; this packet changes no behaviour.
- If B3 leaves the preamble in one place, add one test of the constructor
  through `ScheduledSource.run`: a source whose `detect` answers
  `not-detected` returns the `run-unavailable` result and its `collect` is
  never called. Model after the detection tests near `source-adapters.test.ts:430-450`.

### Done criteria

- [ ] `cd packages/usage-engine-runtime && bun test --parallel` exits 0.
- [ ] `cd apps/usage-engine && bun test src/engine-events.test.ts` exits 0 (the package export still provides `ScheduledSource`, `SourceRunError`).
- [ ] `wc -l packages/usage-engine-runtime/src/source-adapters.ts` < 1000 and its line 1 no longer carries the `noExcessiveLinesPerFile` suppression.
- [ ] `bun run verify` exits 0.
- [ ] `src/source-adapters.ts` and `src/source-adapters.test.ts` still exist (accepted ADRs 0037, 0046, 0051, 0052, 0054, 0078, 0079, 0088, 0089 link to them).

---

## Packet C: One job field per source; transition tables for delegation and review attempts

### Current state

`InternalSourceState` (`source-control-state.ts:21-40`) stores `lifecycle:
SourceLifecycle` (`'dormant' | 'scheduled' | 'queued' | 'running' | 'pausing'`,
`report-core/src/source-control.ts:319`) and the two booleans `queued` and
`running`. The booleans are mutually exclusive in every transition (queueing
requires `!source.queued && !source.running`, `:368`; starting a job sets
`queued: false, running: true`, `:551-555`). `lifecycle` is **not** a pure
function of the booleans: a queued source whose policy is disabled becomes
`dormant` while still `queued` (`lifecycleAfterPolicyChange`, `:184-188`),
and that stale job is later skipped with reason `stale-policy` (`:522-536`);
a queued source keeps `lifecycle: 'queued'` across a detection change
(`lifecycleAfterDetection`, `:139-140`). `source-control.ts` reads the
booleans at `:697, 708, 744`; the view projects `runningCount` from them
(`:322`). Illegal combinations (`queued && running`, `running` with
`lifecycle: 'scheduled'`) are representable.

Delegation transitions (`delegation-store.ts:806-828`) and review-attempt
transitions (`review-attempt-store.ts:542-559`) apply any patch, including any
target `state`, to a row whose state is in `fromStates` (default: the live
states). Callers choose `fromStates`
(`delegation.ts:1183`, `['requested']`). The states are closed lists
(`report-core/src/delegation-vocabulary.ts:42-65`;
`report-core/src/work-attempts-vocabulary.ts:8` and `work-attempts.ts:53`)
doubled by SQL `CHECK` constraints, and the documented machine is in ADR 0077
(lines 138-139): `requested → starting → running → finished | failed |
cancelled`, plus `refused`, `abstained` and `lost`; a lost job keeps its
reservations until evidence releases it (ADR 0055).

### Files in scope

- `packages/usage-engine-runtime/src/source-control-state.ts`, `source-control.ts`
  (only the reads of `queued`/`running` on source state), `source-control-state.test.ts`
- `packages/report-core/src/delegation-vocabulary.ts`, `work-attempts-vocabulary.ts`
  (or `work-attempts.ts`, wherever the states live at execution time) and their tests
- `packages/usage-store/src/delegation-store.ts`, `review-attempt-store.ts` and their tests
- `packages/usage-engine-runtime/src/delegation.ts`, `review-attempts.ts`
  (only their `transition` helpers)

Out of scope: publication state (`InternalPublicationState.queued/running`,
plan 132 territory), `runtime-lifecycle.ts`, any SQL schema or `CHECK`.

### Steps

**C1. Interface proposal (operator approval required).** Recommended:
(a) replace `queued` and `running` on `InternalSourceState` with one field
`job: 'none' | 'queued' | 'running'`; keep `lifecycle` as stored, because it
carries history the job field does not (the two cases above); (b) add
`DELEGATION_JOB_TRANSITIONS` and `REVIEW_ATTEMPT_TRANSITIONS` (a
`ReadonlyMap<State, readonly State[]>` or equivalent `as const` record) next
to the state lists in `report-core`, and make the stores derive `fromStates`
from the patch's target state when the patch sets one. STOP for approval.

**C2. Characterize the source state first.** In `source-control-state.test.ts`
add a test helper `expectCoherent(state)` asserting, for every source:
`job === 'running'` ⇔ `lifecycle ∈ {running, pausing}`; `job === 'none'` ⇒
`lifecycle ∈ {scheduled, dormant}`; `job === 'queued'` ⇒
`lifecycle ∈ {queued, dormant}`. Write it against the current booleans first
(`running` / `queued`), call it after every transition in the existing 19
tests, and run.
**Verify**: `cd packages/usage-engine-runtime && bun test src/source-control-state.test.ts`
→ all pass. If any existing transition breaks the invariant, STOP and report
the transition: that is a live defect, not a refactor.

**C3. Replace the booleans with `job`.** Update every read and write in
`source-control-state.ts` and `source-control.ts`; switch the helper to
`job`.
**Verify**: `rg -n "\.queued|\.running|queued:|running:" packages/usage-engine-runtime/src/source-control-state.ts packages/usage-engine-runtime/src/source-control.ts`
→ only publication-state fields remain; `cd packages/usage-engine-runtime && bun test src/source-control-state.test.ts src/source-control.test.ts` → all pass.

**C4. Write the transition tables from today's behaviour, not from the
ideal.** For each `transition(...)` call in `delegation.ts` and
`review-attempts.ts` (`delegation.ts:772, 858, 863, 1160, 1183, 1185`;
`review-attempts.ts:316, 383, 388, 402, 628, 648, 650, 855`), list the
target state and the effective `fromStates` (explicit or the live default).
The table is the union of those pairs. Write a table test in the
report-core test file that pins every pair, and in the store tests one test
per store: a patch whose target is not reachable from the row's state is
refused (`applied: false`) and leaves the row unchanged. Model after the
transition tests in `packages/usage-store/src/delegation-store.test.ts`.
`lost` rows are changed by `markDelegationJobsLost` /
`releaseDelegationJobReservation` (and the review-attempt equivalents),
which are separate store functions: leave them as they are.
**Verify**: `cd packages/report-core && bun test src/<vocabulary test file>`;
`cd packages/usage-store && bun test src/delegation-store.test.ts src/review-attempt-store.test.ts`
→ all pass.

**C5. Derive `fromStates`.** In both stores, when `patch.state` is set,
compute `fromStates` from the table; keep the optional explicit `fromStates`
only if a call site needs a narrower set than the table (today
`delegation.ts:1183` and `review-attempts.ts:648` narrow to `['requested']`,
which the table must already allow). A patch without `state` keeps today's
live-states default.
**Verify**: `cd packages/usage-engine-runtime && bun test src/delegation.test.ts src/review-attempts.test.ts`
→ all pass with no expectation changed.

### Done criteria

- [ ] `rg -n "readonly queued: boolean|readonly running: boolean" packages/usage-engine-runtime/src/source-control-state.ts` → only the publication interface.
- [ ] Table tests exist in report-core and pass; the two "unreachable target is refused" store tests pass.
- [ ] `cd packages/usage-engine-runtime && bun test --parallel` exits 0 with no existing expectation changed.
- [ ] `bun run verify` exits 0.

---

## Packet D: One tracked-worker-runs module shared by delegation and review attempts

### Current state

Both services hand-write the same lifecycle (`delegation.ts:468-470`,
`review-attempts.ts:206-208`):

```ts
const runs = new Map<string, TrackedRun>();
const starts = new Set<Promise<unknown>>();
let stopping = false;
```

Each has a `track(id, launch)` that awaits `launch.outcome`, records the end
through `transition`, falls back to a "recorded late" reservation release
when the row already left the live states, reports one line, and removes the
run in `finally` (`delegation.ts:753-808`, `review-attempts.ts:306-360`);
`settle` awaits every `settled` promise (`delegation.ts:1557-1559`,
`review-attempts.ts:741-743`); `shutdown` sets `stopping`, awaits in-flight
starts, terminates every tracked launch, awaits them, then marks remaining
live rows lost (`delegation.ts:1561-1588`, `review-attempts.ts:745-779`).
Differences an adapter must carry: delegation's `terminate('shutdown')` takes
a reason, review attempts' `terminate()` takes none; delegation removes a
private directory in `finally`; the outcome-to-patch mapping and the
`SHUTDOWN_LOST_REASON` text differ per family; review attempts query the
remaining rows with `queryReviewAttempts`, delegation with `liveJobs`.

Two consumers make this a real seam. The audit's other item, "three
unrelated queue mechanisms" (source control's Effect `Queue`,
`runtime-command-coordinator.ts:128-129` arrays, the two runs maps), is
dropped: the Effect queue and the command arrays each have one consumer.

### Files in scope

- `packages/usage-engine-runtime/src/tracked-worker-runs.ts` (create; internal,
  no package export)
- `packages/usage-engine-runtime/src/tracked-worker-runs.test.ts` (create)
- `packages/usage-engine-runtime/src/delegation.ts`, `review-attempts.ts`

Out of scope: the launchers in `packages/local-collectors`
(`review-worker-process.ts`; K04 is plan 132), admission, reservations,
any store file.

### Steps

**D1. Interface proposal (operator approval required).** Recommended shape
(Promise-hosted like its two callers; see "Design decisions" DD-6):

```ts
interface TrackedWorkerRuns<Launch> {
  readonly isStopping: () => boolean;
  /** Registers a start in flight so shutdown waits for it. */
  readonly holdStart: <Value>(start: Promise<Value>) => Promise<Value>;
  /** Tracks a launched worker; `onEnd` records its outcome; the run is removed after `onEnd` settles. */
  readonly track: (id: string, launch: Launch, onEnd: (stoppedAtShutdown: boolean) => Promise<void>) => void;
  readonly live: () => readonly string[];
  /** The tracked launch for one id, or undefined: per-run operations stay in each service. */
  readonly get: (id: string) => Launch | undefined;
  readonly settle: () => Promise<void>;
  /** Sets stopping, awaits held starts, terminates and awaits every tracked run. */
  readonly stopAll: () => Promise<number>;
}
```

with `createTrackedWorkerRuns({ terminate: (launch) => void })`. Marking
remaining rows lost stays in each service (different store functions and
reasons). `get` exists because both services act on one tracked run by id
today: delegation `cancel` terminates it (`delegation.ts:1290-1300`,
`tracked.launch.terminate('cancel')`), review-attempt release reports its pid
(`review-attempts.ts:811-814`, `tracked.launch.pid`), and review-attempt
`stop` needs its handle (`review-attempts.ts:839-840`). Those calls become
`runs.get(id)?.terminate('cancel')` and so on; the per-family meaning of
cancel, release and stop stays in each service. STOP for approval.

**D2. Test the module alone** in `tracked-worker-runs.test.ts` with fake
launches (a deferred `outcome` promise and a recorded `terminate`): `settle`
waits for every run; `stopAll` waits for a held start that resolves after it
was called; a run whose `onEnd` throws is still removed; `live()` lists
tracked ids and empties after `settle`. Model the fake launch after the
`launches[n].terminated` fakes in `delegation.test.ts:744-845`.
**Verify**: `cd packages/usage-engine-runtime && bun test src/tracked-worker-runs.test.ts` → all pass.

**D3. Switch review attempts, then delegation**, one commit each. Behaviour
identical: same report lines, same order of writes, private directory still
removed after the outcome is recorded.
**Verify** after each: `cd packages/usage-engine-runtime && bun test src/review-attempts.test.ts src/review-attempts-process.test.ts src/delegation.test.ts`
→ all pass with no expectation changed.

### Done criteria

- [ ] `rg -n "new Map<string, TrackedRun>|new Set<Promise<unknown>>" packages/usage-engine-runtime/src` → no match outside `tracked-worker-runs.ts`.
- [ ] `rg -n "interface TrackedRun" packages/usage-engine-runtime/src` → at most one match.
- [ ] `cd packages/usage-engine-runtime && bun test --parallel` exits 0.
- [ ] `bun run verify` exits 0.

---

## Packet E: `initializeUsageStore` fails with a typed reason

### Current state

`packages/usage-store/src/connections.ts:392-400`:

```ts
export const initializeUsageStore = (input: InitializeUsageStoreInput): Effect.Effect<number, UsageStoreError> =>
  withUsageStoreWriter(input.dbPath, (database) =>
    Effect.sync(() => {
      const record = database.query('PRAGMA user_version').get() as { user_version?: unknown } | null;
      if (record?.user_version !== USAGE_STORE_SCHEMA_VERSION) {
        throw new Error('Usage store migration did not install the expected schema version');
      }
```

The `throw` inside `Effect.sync` becomes a defect, so the declared error
channel `UsageStoreError` is a lie for this case. The neighbouring
`checkpointUsageStore` (`:403-428`) shows the house pattern: `Effect.try`
with `catch: (cause) => usageStoreError(operation, dbPath, cause, reason)`.
`migration-failure` is in the closed reason list (`errors.ts:4-19`) and is
what `migrateWriterDatabase` already uses for a failure raised while
migrating (`connections.ts:67-85`). Production caller: engine startup
(`live.ts:1127`).

### Files in scope

- `packages/usage-store/src/connections.ts`
- `packages/usage-store/src/connections.test.ts`

### Steps

**E1. Test first.** In `connections.test.ts`, register a writer fixture with
`setUsageStoreConnectionsForTesting` (exemplar: `codex-work-store.test.ts:51`)
that hands `initializeUsageStore` an in-memory database whose
`user_version` is 0. Assert with `Effect.runPromiseExit` that the exit is a
failure (not a die) whose error is a `UsageStoreError` with reason
`migration-failure` and operation `initializeUsageStore`.
**Verify**: `cd packages/usage-store && bun test src/connections.test.ts` → the new test fails (it sees a defect).

**E2. Replace `Effect.sync` with `Effect.try`** mapping to
`usageStoreError('initializeUsageStore', input.dbPath, cause, 'migration-failure')`.
**Verify**: `cd packages/usage-store && bun test src/connections.test.ts` → all pass.

### Done criteria

- [ ] `rg -n "Effect.sync" packages/usage-store/src/connections.ts` → no match.
- [ ] `cd packages/usage-store && bun test` exits 0; `bun run typecheck` exits 0.

---

## Packet F: A store unit of work (interface and first slice)

### Current state

Every exported store write takes `{ dbPath, ... }` and opens its own
connection through `withUsageStoreWriter` (`connections.ts:339-350`), which
runs `openUsageStoreWriterDatabase` (`:87-121`: pragmas, then
`migrateWriterDatabase`) on every call. Non-test counts at `bd020477`: 35
`withUsageStoreWriter(` call sites, 41 `withUsageStoreReader(` call sites,
24 `BEGIN IMMEDIATE` blocks in 16 files; `dbPath` appears 292 times in the
non-test engine-runtime sources (72 in `source-adapters.ts`). The only
family-level transaction helper is `write`/`read` in
`work-thread-rows.ts:286-322` (with `immediate`, `:259`). Tests substitute
connections through a process-global registry keyed by path
(`setUsageStoreConnectionsForTesting`, `connections.ts:315-337`), because
there is no handle to inject.

One pull-request run (`runPullRequestSource`, after packet B in
`work-fact-sources.ts`) performs six store writes, each its own open,
migration check and transaction, in an order only the source knows:
`importPullRequestObservations`, `applyWorkThreadWaitObservations`,
`seedWorkThreads`, `attachDeclaredWorkThreadSessions`, the branch
reconciliation (`reconcilePullRequestBranches`), `recordWorkFactRun`
(`source-adapters.ts:1898-1969` at `bd020477`). The comment at `:1920`
("Candidate selection and PR attachment share the seed writer transaction")
shows atomicity was bought by widening one store function.

Boundaries: the per-open migration cost is plan 143 (K15) and the Work read
snapshot is plan 137 (K14). This packet owns only the write-side handle.

### Files in scope

- `packages/usage-store/src/connections.ts`, `writer.ts` (export of the unit)
- The store functions of the first slice: `work-fact-store.ts`
  (`importPullRequestObservations`, `recordWorkFactRun`),
  `work-thread-waits.ts` (`applyWorkThreadWaitObservations`),
  `work-thread-seeding.ts` (`seedWorkThreads`, `attachDeclaredWorkThreadSessions`),
  `work-thread-branches.ts` (`reconcileWorkBranches`, which opens its own
  writer through `write(input.dbPath, …)` at `work-thread-branches.ts:217-221`),
  `work-thread-rows.ts` (`write` helper), and their tests
- `packages/usage-engine-runtime/src/work-fact-sources.ts` (or wherever B put
  `runPullRequestSource`) and `work-branches.ts` (`reconcileWorkBranchesFromHome`
  passes `dbPath` to `reconcileWorkBranches`, `work-branches.ts:14-22`)
- `docs/public-package-interfaces.md` (the `./writer` capability sentence)

Callers outside this list keep passing `{ dbPath }` unchanged (for example
`packages/report-data/src/work-context-read.test.ts:154-158` calls
`importPullRequestObservations({ dbPath, … })` and `recordWorkFactRun({ dbPath, … })`):
see F1 for how both forms are accepted.

Out of scope: every other family; read paths; `migration.ts`; the schema.

### Steps

**F0. Re-assess after plans 137 and 143.** Record in
`.agent-memory/plan-145/F-assessment.md`: whether 143 already migrates once
per process (then the remaining gain is locality and fewer opens only), the
current counts of the four numbers above, and the number of opens in one
pull-request run on a disposable store (count with a fixture connection that
increments a counter, as `UsageStoreConnectionsForTesting` allows). If 143
made writer opens cheap and the operator does not want the locality change,
mark F `REJECTED` with that one-line reason and stop.

**F1. Interface proposal (operator approval required, together with OD-3).**
Recommended: an opaque handle with two adapters, which makes the seam real:

```ts
// @ai-usage/usage-store/writer
export interface UsageStoreWriteTarget { readonly dbPath: string; /* opaque */ }
export const usageStoreAt: (dbPath: string) => UsageStoreWriteTarget;          // adapter 1: open per call (today)
export const withUsageStoreUnit: <A, E>(
  dbPath: string,
  use: (unit: UsageStoreWriteTarget) => Effect.Effect<A, E>,
) => Effect.Effect<A, E | UsageStoreError>;                                   // adapter 2: one open for the unit
```

The seven first-slice store functions (the six of the run listed in "Current
state" plus `reconcileWorkBranches`) accept either `{ dbPath, ... }` (today's
form, unchanged for every existing caller; internally `usageStoreAt(dbPath)`)
or `{ store: UsageStoreWriteTarget, ... }`, as a discriminated input union
resolved in one store-internal helper next to `withUsageStoreWriter`. No
caller outside F's scope changes. Each still runs its own `BEGIN IMMEDIATE`
inside (no change of transaction boundaries unless OD-3 says otherwise). The
raw `SqliteDatabase` never crosses the package seam. Rejected alternative:
exporting `*WithDatabase(db, input)` variants, because it hands
`bun:sqlite` handles to the engine runtime (plan 136 restricts `bun:sqlite`
imports by package). STOP for approval.

**F2. Test the unit in the store.** In `connections.test.ts`: two writes in
one `withUsageStoreUnit` open the store once (counted with a fixture
connection); a failure in the second write leaves the first committed
(per-step transactions) and surfaces as `UsageStoreError`; the unit closes
its connection on success, failure and interruption. `connections.test.ts`
has no interruption test today; model the fixture-connection setup after
`describe('the connection test seam')` (`connections.test.ts:83-150`) and
count closes with a fixture whose `withUsageStoreWriter` wraps
`Effect.acquireUseRelease` around a counter, then interrupt with
`Effect.interrupt` inside the unit.
**Verify**: `cd packages/usage-store && bun test src/connections.test.ts` → all pass.

**F3. Let the first-slice functions accept `{ store }`** beside `{ dbPath }`
(existing tests keep the `{ dbPath }` form and must pass unchanged; add one
store test per function that passes a unit), pass the unit through
`reconcileWorkBranchesFromHome`, then make `runPullRequestSource`
open one unit after observation (no network or process call happens with an
open transaction; an open connection without a transaction across the
branch reconciliation's process calls is acceptable in WAL mode).
**Verify**: `cd packages/usage-store && bun test`;
`cd packages/usage-engine-runtime && bun test src/source-adapters.test.ts src/work-thread-requests.integration.test.ts src/work-thread-waits.integration.test.ts src/work-fact-startup.integration.test.ts`
→ all pass with no expectation changed.

**F4. Record the follow-up.** In the execution note, list the remaining
families and the order in which a later plan would move them; do not move
them here.

### Done criteria

- [ ] A pull-request run opens the writer once (asserted by a test, not by reading source).
- [ ] `cd packages/usage-store && bun test` and `cd packages/usage-engine-runtime && bun test --parallel` exit 0.
- [ ] `bun run verify` exits 0.
- [ ] The two new `@ai-usage/usage-store/writer` exports (`usageStoreAt`, `withUsageStoreUnit`) are covered by the capability list of the `./writer` entry in `docs/public-package-interfaces.md` (add "write units" to that sentence), and the execution note says why no existing export fits (repository rule for new public exports). No `package.json` `exports` key is added.

---

## Operator decisions

- **OD-1 — Interface approval per packet (A, B, C, D, F).** No interface in
  this plan was reviewed with the operator. Each packet's first step writes a
  proposal and stops. Recommendation: approve the recommended shapes as
  written unless the proposal's measurements (A1, F0) say otherwise.
- **OD-2 — Should a failed Work fact run leave a durable record?** Today a
  failing `checkouts.status`, `github.pull-requests` or `jira.issues` run
  writes nothing to `work_fact_runs`; the failure lives only in the engine's
  in-memory source state. Recording it needs a new `outcome_code` value, and
  the column has a SQL `CHECK` (added by `4d145ec9`; `recordWorkFactRun`
  accepts only `null | 'unauthenticated'`, `work-fact-store.ts:888-897`), so
  it is a schema change under `docs/local-store-upgrade.md` (version bump,
  migration, operator backup before the real store upgrades). Options:
  (a) keep packet B behaviour-preserving and defer; (b) add it in B.
  **Recommended: (a)**, and open a separate plan if the Work view should show
  failed runs. Under (a), B adds no run record on failure.
- **OD-3 — Packet F scope and atomicity.** Options: (a) first slice with one
  connection and per-step transactions (behaviour-preserving); (b) one
  transaction for the whole pull-request run (all-or-nothing; a later
  failure would roll back observations already written); (c) skip F if F0
  shows plan 143 removed the cost and the locality gain is not wanted.
  **Recommended: (a)**. (b) changes what survives a failed run and needs its
  own reasoning about the Work view's coverage lines.

## Design decisions (binding on the executor)

- **DD-1 — The source-control seam does not move.** `ScheduledSource.run`
  returns `SourceRunResult` with the same shape; `source-control-state.ts`
  keeps reading `changed` and `servedProjectionChanged`. Reason: the change
  is about who computes the answer, not who consumes it.
- **DD-2 — The answer is the advance of the two generations, read under the
  writer permit.** `changed` ⇔ `generation` advanced; `servedProjectionChanged`
  ⇔ `machine_fleet_generation` advanced. Reason: these are the exact counters
  the publication skip compares (`served-report-store.ts:1344-1349`), and the
  source job holds the writer gate for its whole run, so no other engine
  write can move them in between. A false positive (another writer moved the
  generation) can only cause a publication the store needed anyway.
- **DD-3 — Paths stay.** `src/source-adapters.ts` (registry, constructor,
  shared types, re-exports) and `src/source-adapters.test.ts` keep their
  paths and the package `exports` map is unchanged. Reason: nine accepted
  ADRs and `apps/usage-engine/src/engine-events.test.ts` link to them.
- **DD-4 — Moves are moves.** In B, a commit that moves code changes no
  logic; logic changes (preamble fold, Jira writer) are separate commits.
- **DD-5 — No generic queue or single-flight abstraction.** Each remaining
  mechanism has one consumer.
- **DD-6 — No wholesale port of the engine host to Effect.** Delegation,
  review attempts and `runtime-lifecycle.ts` stay Promise-hosted; the new
  tracked-runs module is Promise-hosted too. Reason: under Effect 4
  `runPromise` already rejects with the typed failure (ADR 0071), the
  behaviour is pinned by tests, and the gain is speculative.
- **DD-7 — Transition tables live beside the state lists in `report-core`.**
  Both `usage-store` and `usage-engine-runtime` already import those lists;
  no new dependency edge.
- **DD-8 — No schema change.** `USAGE_STORE_SCHEMA_VERSION` and every SQL
  statement a migration runs stay as they are in every packet.

## Findings re-checked and dropped

- **K08 item 1 (64 `Effect.runPromise` re-entries)**: count confirmed, port
  not worth doing. Effect 4 `runPromise` rejects with the typed failure
  (`node_modules/effect/dist/internal/effect.js:2538-2540`, ADR 0071 lines
  16-17), so types are not lost at runtime; the audit's own recommendation
  was not to port delegation or the lifecycle. Packets D and F reduce the
  count incidentally.
- **K08 item 2, `report-data` half** (`packages/report-data/src/index.ts:311-326`):
  the three `throw`s inside `Effect.sync` assert an internal alignment
  invariant between the assembly and the projection. A defect is the correct
  Effect category for a broken invariant; turning it into a typed error would
  ask every caller to handle a bug. Failure causes on events are plan 131.
- **K07 third item (`runtime-lifecycle.ts`)**: corrected count, four booleans
  and five promise slots (`runtime-lifecycle.ts:37-47`), not five booleans.
  It is the only place that holds startup and shutdown order; leave it until
  it changes for another reason.
- **K06 second half (three queue mechanisms)**: see packet D; one consumer
  each.

## STOP conditions

- An engine write that advances `generation` or `machine_fleet_generation`
  runs outside the writer-gate permit (A's DD-2 would be false).
- In A, an existing test expectation changes for a reason other than the A6
  defect or the RTK active-rows rule.
- In B, a move changes behaviour (any existing test fails after a move-only
  commit), or a new module would exceed 1,000 lines without a suppression.
- In C2, an existing transition breaks the coherence invariant.
- In C4, a call site needs a state pair that contradicts ADR 0077/0055.
- Any packet needs a schema change, a change to a `package.json` `exports`
  map, or a new `legacy, plan 127` suppression.
- The operator has not approved the packet's interface proposal.
- Any need to open a store under `$HOME/.config/ai-usage` or any real
  harness history. Work on disposable temp-dir stores only; fixture tests
  never prove live-store safety.
- A verification fails twice after a reasonable fix attempt.

## Maintenance notes

- After A, a new fact family cannot wake a Source publication by accident:
  only advancing a generation in the store does. A reviewer should check that
  any new store write that changes the served projection advances
  `generation` inside its transaction.
- A known gap left as is (behaviour-preserving): a source run that writes
  rows and then fails reports no change, so a generation advanced by the
  partial write waits for the next change to be published. Plan 132's
  terminal outcomes are the natural place to revisit it.
- After B, adding a Collection source means writing a `collect` effect and
  registering it; the constructor owns detection, failure mapping and the
  change answer.
- After C, a new delegation or review-attempt state needs a table entry; the
  table test fails until it has one. Tightening the table below today's
  effective pairs is a behaviour change and needs its own decision.
- Coordination on `source-adapters.ts`: plans 131 and 132 land first (in that
  order). Plan 146 packet D waits for packet B if B is in flight. Plan 155
  packet B and plan 143 packet D both touch the Claude Desktop source's
  `changed` site (`source-adapters.ts:1036` at `bd020477`): whichever lands
  after packet A must not reintroduce a hand-written `changed` value; the
  Desktop family's answer comes from the constructor.
- F is a first slice. Moving the other families onto the unit (and removing
  the path-keyed test registry once no test needs it) is a follow-up plan;
  plan 137's one-snapshot Work read is the read-side counterpart.

## Execution note (2026-12-07, packet E)

- `initializeUsageStore` now maps a `user_version` that is not `USAGE_STORE_SCHEMA_VERSION` after the open to a typed `UsageStoreError` (operation `initializeUsageStore`, reason `migration-failure`) through `Effect.try`, instead of dying with a plain `Error`.
- Test: `connections.test.ts` "store initialization version check" (a writer fixture at `user_version` 0 fails in the typed channel with no defect; one at the expected version resolves to it).
- Review fix: lock contention (`SQLITE_BUSY`/`SQLITE_LOCKED`) met by the version check keeps `storage-failure`, like the other writer open paths (test: "lock contention while reading the schema version keeps the storage-failure reason").

## Execution note (2026-12-07, packet A)

The 2026-12-05 operator answer replaced the A1 approval gate: the executor decided the interface with an independent second reader (a fresh Claude Sonnet session that read the code, no edits).

**Decided interface.** One internal constructor, `collectionSource({ dbPath, detect, id, run, servedProjection })` in `source-adapters.ts`, builds every `ScheduledSource`, `createSessionSource` included. `run` returns `SourceCollectionResult = Omit<SourceRunResult, 'changed' | 'servedProjectionChanged'>`; `wake` and `continueSoon` stay source-supplied; `SourceRunResult` and source control are unchanged (DD-1). The constructor reads `queryUsageStoreGenerations` as the first step of a run (before the Codex `start` collection phase and the Desktop truncated sweep, which keep their writes) and again after a successful run; `changed` is the advance of `generation`, `servedProjectionChanged` the advance of `machine_fleet_generation`, compared with `!==`: a store replaced by a fresh one has a lower generation and still needs a publication. A failed run reads no "after". A failed or interrupted run may have committed writes that advanced a generation; the constructor keeps that run's "before" and the source's next run measures from it, so the advance reaches a publication (review round 1). At worst the next run reports a change another source already published, a wake the publication skips.

- Missing store: a "before" read that fails with `store-missing` means generations `{ 0, 0 }` (the `INSERT OR IGNORE` zeros of `migration.ts`); any other reader failure fails the run as `SourceRunError`. The "after" read accepts `store-missing` only when the "before" read also found no store (a run that created nothing, such as an unavailable result on a fresh test home); a store present before and missing after fails the run.
- `servedProjectionChanged` shape: the Session family (`servedProjection: 'always'`) carries the boolean on every result, as its import always did; the other families (`'when-moved'`) carry it only when the fleet generation moved, which none of their stores does today. Reason: two expectations read `servedProjectionChanged: false` with `toMatchObject` on Session results, and fourteen compare whole results of other families with `toEqual` and expect no key; changing either family's shape would change an existing expectation for a reason other than A6 or RTK (a STOP).
- Alternative (rejected, as the plan says): each store write returns `generationAdvanced` and sources OR the flags; the answer would stay spread over every source and a new family could forget it.
- Second reader's verdict: "A with changes". (1) Drop the `servedProjection` option and either always add the key (updating the `toEqual` tests) or add it only when true. Rejected: either way an existing expectation changes for a reason other than A6 or RTK, which this plan makes a STOP. The option stays and its comment gives the reason. (2) Take the "before" read before any store write, Desktop's sweep marker included. Done. (3) Record the gap left by a run that commits writes and then fails. Review round 1 found that this branch made the gap new for Codex (the base covered the interrupted Codex batch run by accident through A6), so the constructor now closes it as described above, for every source.
- Cost (wall time, a disposable store, a Claude session source over 20 fixture sessions, median of 40 steady passes, base and new code run alternately in four rounds at load 16 to 27): base 47.6 / 48.1 / 50.5 / 49.3 ms against new 43.7 / 43.4 / 46.4 / 49.4 ms. The difference is noise. The two added reads measured on their own take 1.0 ms (1.5 to 2.8 ms in an earlier run at load 20), about 2 % of a pass and under the 5 % threshold. The quota sources already paid two reads, so they pay no more.

**Change table** (base `f9f963c1` lines; the store side is where the generations move).

| Site | Hand value at the base | What the store does in the same case | Difference |
|---|---|---|---|
| `:242` `sourceUnavailableResult` | `false` | The unavailable paths write only the Codex `start` phase (Codex work store, never advances), the Desktop truncated sweep (advances only if resolved titles change, `claude-desktop-session-store.ts:683`) and the Jira disabled run record (Work fact store, never advances). Source control ignores `changed` on an unavailable result anyway (`changed && !unavailable`). | none in practice |
| `:1028` Session `changed` | OR of row inserts/updates, retirements, supersessions, source-turn decisions, skill inserts/updates/state, Codex work changes | `local-rows.ts:475` (active projection or enrichment change), `:786` retire, `:980` supersede, `source-turn-records.ts:727`, `skill-observation-store.ts:480` (inserted, updated or state changed). The Codex work store and the launch evidence store never advance. | A6 (Codex work observations). An inserted or updated row that changes no active projection (for example a new inactive row) is now "no change": no existing expectation encodes it. |
| `:1040` Session `servedProjectionChanged` | `imported.fleetChanged` | `local-rows.ts:486` on `fleetChanged`; retire, supersede and source-turn decisions also advance it, but those runs already report `changed`, which source control ORs in | none |
| `:1177` RTK | `inserted > 0 \|\| updated > 0` | `enrichment.ts:239` only for active rows | the RTK active-rows rule |
| `:1264` Desktop | `imported.titleIdentityChanged` | the same flag advances the generation (`:683`); the truncated sweep at the start of a run is now inside the window too | none (a title change caused by the sweep alone now counts, which is what the store says) |
| `:1313` executors | `false` | `executor-observation-store.ts` never advances | none |
| `:1375` provider quota | `generationAfter !== generationBefore` (read after detection) | `provider-quota-store.ts:442`; the window now starts before detection, which writes nothing | none |
| `:1741` checkouts, `:1794` and `:2178` pull requests, `:2380`, `:2403` and `:2531` Jira | `false` | the Work fact and Work thread writes these runs make (`recordWorkFactRun`, `importCheckoutStatusObservations`, `importPullRequestObservations`, `seedWorkThreads`, `attachDeclaredWorkThreadSessions`, `applyWorkThreadWaitObservations`, branch reconciliation, `importJiraIssueObservations`, `recordJiraSyncState`, `recordJiraIntake`) never advance a generation | none |

**Changed test expectations.**

- `codex-work-batches.integration.test.ts`, "cancellation after a committed request batch prevents the next batch and a rerun resumes safely": `resumed.changed` stays `true`, as at the base, and the test now also asserts that the generations do not move across the rerun. The rerun itself writes nothing a report shows (it completes only the Codex work observations, whose store never advances a generation); the `true` is the advance the interrupted first run committed, which the constructor carries to the next run. At the base the same `true` came from A6 by accident.
- No expectation in `source-adapters.test.ts` changed value. Its launch evidence test now reads the generation through `queryUsageStoreGenerations` instead of `queryUsageStoreGeneration` (same value, same assertion), so the done criterion's `rg` finds no `queryUsageStoreGeneration\b` in `src`.
- New test: "a Codex pass that only changes work observations wakes no publication" (A2). On the base it failed with `changed: true`.
- New tests (review round 1): "a Codex pass that failed after its rows committed has their change reported by the next pass" (fails on the base and before the carry-over); "an RTK pass whose contribution lands only on an inactive row wakes no publication" (fails on the base; the RTK source lists only active rows and holds the writer permit, so the test flips the row's status below the store as the history opens: in the engine the difference is reachable only through a write outside the permit); "a run that finds the store gone after it existed fails" (kills the mutant that accepts `store-missing` on every "after" read); "a run whose store was replaced by a fresh one reports a change" (kills the `>` mutant).
- A4: `generationOf` is gone from `source-adapters.incremental.test.ts`, replaced by `queryUsageStoreGenerations`. `dumpStore` still compares rows, enrichments and the metadata table.

**Step 0** (its own commit, test-only). The cause, as measured: every store write opens a connection, commits and closes it, and the close of the last connection checkpoints the WAL and syncs it to disk. The multi-pass tests now hold one read-only connection per store, opened after their first pass and closed before their directory is removed. Per-test times from `--reporter=junit`, the base file and the new file run alternately (load 9.7 to 12.3): "stores the rows and skill observations…" 3.20 / 3.23 / 3.57 / 3.44 s → 0.90 / 1.23 / 1.32 / 1.44 s; "leaves the store exactly as…" 0.93 / 1.34 / 1.46 / 1.39 s → 0.36 / 0.44 / 0.42 / 0.49 s; "reads only the rows whose content changed…" 1.67 / 1.65 / 1.98 / 1.82 s → 0.68 / 0.90 / 0.97 / 0.98 s; the codex and opencode last-seen tests (two passes each, above 0.5 s) 0.62 to 0.71 s → 0.46 to 0.68 s. File: 12 tests before and after, all assertions unchanged.

## Execution note (2026-12-07, packet C)

**Current state superseded.** The packet's "Current state" was written before #122: `lifecycleAfterDetection`, `lifecycleAfterPolicyChange` and `lifecycleForIdleSource` all went through `lifecycleAtRest`, so a queued source whose detection or policy made it ineligible already read `dormant` while still queued. It no longer "kept `queued` across a detection change", and the premise of C1 (a), "`lifecycle` carries history the job field does not", was gone.

**C2 (characterize, test-only commit).** `source-control-state.test.ts` wraps every transition it calls, and `initialSourceControlState`, with a check on the returned state for every source. The check covers the three weak implications (`running` ⇔ `lifecycle ∈ {running, pausing}`, neither ⇒ `{scheduled, dormant}`, `queued` ⇒ `{queued, dormant}`, never `queued && running`) and the strong form (`lifecycle` equals `running ? (enabled ? 'running' : 'pausing') : !(enabled && detected) ? 'dormant' : queued ? 'queued' : 'scheduled'`). Result: 103 tests, 1,298 states checked, no exception. A throwaway run of the same check after every step of the seeded walk (`source-control-state.walk.test.ts`, 200 seeds × 200 steps × 4 walks) checked 2,080,000 source states, also with no exception. That run was not committed. The strong form holds everywhere, so the stored `lifecycle` carried no history.

**C1 (decided with a second reader).** A fresh Claude Opus session, given read-only tools, reviewed the proposal and edited nothing. Verdict: "accept with changes".
- Source half: `job: 'none' | 'queued' | 'running'` replaces both booleans. `lifecycle` is no longer stored; `sourceLifecycle(source)` derives it and the view projects it. `lifecycleAtRest`, `lifecycleForIdleSource`, `lifecycleAfterDetection` and `lifecycleAfterPolicyChange` are deleted. The reader confirmed that each of the eight writers of `lifecycle` reproduced the formula, that the projection was the only reader, and that nothing outside the two files reads the internal fields. Accepted as proposed.
- Tables: `DELEGATION_JOB_TRANSITIONS` sits in `delegation-vocabulary.ts`, which stays import-free. `REVIEW_ATTEMPT_TRANSITIONS` sits in `work-attempts.ts` beside `REVIEW_ATTEMPT_LIVE_STATES`, so the browser's first-load vocabulary does not grow. Both are `as const satisfies Record<State, readonly State[]>` (the reader's preference, accepted): a missing state does not compile. `delegationJobStatesReaching(target)` and `reviewAttemptStatesReaching(target)` derive the source states.
- Reader point "drop the explicit `fromStates`": rejected. The two `['requested']` call sites are in `delegation.ts` and `review-attempts.ts` outside the `transition` helpers (packet D's scope), and two store tests pass it and must stay unchanged. Reader point "refuse rather than intersect": accepted. An explicit `fromStates` outside the table's set for the target fails with a typed `UsageStoreError` `invalid-input`, before the store opens. A silent intersection would answer `applied: false`, which callers read as "the row left the live states without this engine", and that would make a caller bug look like a lost row. Reader point "pin the self-loop": done in both store tests.
- Store derivation: with `patch.state`, `fromStates` is the set of states that reach it in the table, narrowed to an explicit subset when given; an empty set answers `{ applied: false }` as before. A patch without `state` keeps `fromStates ?? live`.

**Tables** (each pair taken from a runtime call site or an existing test, together with its effective `fromStates`; none contradicts ADR 0053, 0055 or 0077):

| From | Delegation job may go to | Review attempt may go to |
|---|---|---|
| requested | starting, running, finished, failed, cancelled | starting, running, finished, failed, lost |
| starting | running, finished, failed, cancelled | running, finished, failed, lost |
| running | running, finished, failed, cancelled | running, finished, failed, lost |
| any other state | nothing | nothing |

`requested → running` exists because the harness may report its init before the `starting` write lands (the comments at both `starting` call sites). `running → running` exists because the runtime's `running` write uses the live default. A review attempt reaches `lost` through a transition when a Codex launch outcome is `kind: 'lost'`; `released_at` stays null, so the attempt keeps its reservation (ADR 0055). A delegation job reaches `lost` only through `markDelegationJobsLost`: no runtime site and no test sends it there through a transition. `refused` and `abstained` are written only at insertion.

**C4 base failure.** The two store tests "refuses a target state the transition table does not reach from the row, leaving the row unchanged" were run against the base store code and failed on the first refused target (`running → requested`): `expected { applied: false }, received { applied: true }` (`delegation-store.test.ts`, `review-attempt-store.test.ts`). They pass after C5. Every existing expectation is unchanged.

**Commits.** `a37a3f87` (C2, test-only), `1768b1e1` (C3), `bab32679` (C4 tables and table tests), `a6f2022d` (C5 derivation, store refusal tests, `transition` helper comments). The refusal tests went into C5 rather than C4 so that no commit carries a failing test.

**Field mapping in tests (C3).** `source-control-state.test.ts` and `source-control-state.walk.test.ts` read `job` where they read `queued`/`running`, with the same meaning. Assertions on an internal source's `lifecycle` read it through `sourceLifecycle` and keep their expected values. `source-control.test.ts` and `live.test.ts` read only publication fields and are untouched.

## Execution note (2026-12-07, packet B)

The 2026-12-05 operator answer replaced the B1 approval gate: the executor decided the interface with an independent second reader (a fresh Claude Sonnet session, read-only tools, no edits). OD-2 (a): a failed Work fact run still records nothing. DD-8 holds: no schema, migration, cache version, `exports` map or source-control change.

**Modules.** No existing module fits any of these: the reason for each new file is the 1,000-line cap and one family per module.

- `collection-source.ts` (244 lines): the constructor `collectionSource`, `SourceRunError`, `ScheduledSource`, `SourceRunContext`, `SourceCollectionResult`, the option types the families read (`SourceAdapterOptions`, `WorkFactInputs`), and the helpers `detected`, `notDetected`, `misconfigured`, `sourceUnavailableResult`, `sourceFailure`, `reportProgress`, `abortIfRequested`. The constructor cannot stay in `source-adapters.ts`, as DD-3's wording had it: the registry there imports every family module and every family imports the constructor (a cycle). DD-3's reason holds: `source-adapters.ts` re-exports every name other files imported from it, and the package export is unchanged.
- `session-sources.ts` (762), `rtk-source.ts` (139), `claude-desktop-session-source.ts` (109), `executor-capabilities-source.ts` (63), `usage-limits-sources.ts` (88: the three provider quota sources and `createQuotaHelperSources`; not named `provider-quota-*.ts`, the prefix of the existing quota refresh modules).
- The Work fact family in three modules, since one would be about 1,180 lines: `work-fact-sources.ts` (358: the inputs the three sources share, `servedInputsOrEmpty`, `desktopWorkFactInputs`, `WorkFactSourceInput`, `SourceWarning`, and the checkout status source), `pull-request-source.ts` (497), `jira-issue-source.ts` (449).
- `source-adapters.ts` (380, was 2,873): the registry, the path and Cursor detections and the adapter lookups only it uses, `noSourceProgress`, and re-exports of `ScheduledSource`, `SourceAdapterOptions`, `SourceRunContext`, `SourceRunError`, `WorkFactInputs`, `createSessionSource`, `prepareSkillObservationImport`, `PreparedSkillObservationImport` and `pullRequestRunWarnings`. `candidateCheckoutPaths`, exported and imported nowhere, is module-local in `work-fact-sources.ts`.

**Decided constructor input.** `collectionSource({ dbPath, detect, id, phase, servedProjection, run, beforeDetection?, detectForRun?, unavailable? })`. A run does, in order: the "before" read, `beforeDetection` (if given), `reportProgress({ phase })`, detection (`detectForRun ?? detect`), then `unavailable(availability)` (default `sourceUnavailableResult()`) or `run`, then the "after" read on both paths. `run` is called only on `detected`. `beforeDetection` returns a value `run` receives: the Session family's `{ codexCollectionId, complete }` (with the Codex `start` write and `memory.settled = false`, so a pass that finds its input gone still leaves the next pass complete), the Desktop truncated sweep's `collectedAt`. The Session family passes `detectForRun` (the misconfigured-Cursor repair loop); Jira passes `unavailable` (the disabled run record on `not-detected`, the detection's reason in both cases). Phases: `'reading'` for Session, RTK, Desktop, executors and quota; `'discovering'` for checkouts, pull requests and Jira. The constructor maps no failure: every store call keeps its own `sourceFailure` (the orchestrator's launch decision; this packet moves code).

**Second reader's verdict: "accept with changes".** (1) The order reproduces all eight preambles, the writes before detection and the after-read on the unavailable path; `beforeDetection` must run on the unavailable path too. Kept: it runs before detection on every path. (2) No cycle, no module over the cap; put `JIRA_ISSUE_CANDIDATE_LIMIT` and `pullRequestBranchJiraKeys` in the Jira module, `accountFor` and `ghEnvironment` in the pull request module, `stripRtkContribution` in the Session module, and re-export neither `SourceCollectionResult` nor the helpers from `source-adapters.ts`. All done. (3) Replace the two-variant input with one optional `beforeDetection` defaulting to `Effect.void` and `run(context, prepared)`. Rejected: the default would need an `Effect.void as Effect<Prepared>` assertion (an omitted hook with a typed `run` parameter would then compile and receive `undefined`); the two variants keep it checked by the compiler, and `prepareCollection` narrows instead of asserting. Leaving detection to the two sources with a write before it was advised against too (a constructor with two modes, two preambles left). (4) No mapping around the hooks, `consumingDesktopTargets` keeps wrapping the built source, a fresh unavailable result per run, complexity under the cap without a new suppression: all hold.

**Step 0** (test-only commit before any move): "a run whose store cannot tell its generations fails" (`source-adapters.test.ts`, plan 127 characterization group). A store without its `generation` metadata row fails the run as `SourceRunError` (`sourceId: 'claude.sessions'`) whose cause is a `UsageStoreError` with operation `queryUsageStoreGenerations` and reason `storage-failure`, and imports no row. It passes on the base; with the mutant that drops `error.reason === 'store-missing' &&` from `readStoreGenerations` it fails (the run succeeds with `changed: true`).

**New test of the constructor** (with the fold): "a run whose detection no longer finds the input answers unavailable without collecting": a Session source whose `detect` answers `not-detected` returns the `run-unavailable` result, never calls its adapter, and reports `[{ phase: 'reading' }]`. No existing expectation changed in any commit.

**Commits.** Moves: the shared module, then executors, Claude Desktop, provider quota, RTK, the Work fact shared inputs with checkouts, pull requests, Jira, Session sources (one commit each; each changes only imports, `export` keywords, and in the Session commit the line-1 file-size suppression, which Biome's safe fix removed as unused once the file fell under the cap). Logic: the preamble fold (one commit), the Jira sync state writer (one commit: `jira-sync.ts` owns the only `recordJiraSyncState` call, used by `prepareJiraSync` and by the new `settleJiraSync`, which the source calls where it wrote before, after `applyWorkThreadWaitObservations` and before `recordJiraIntake`).

**Suppressions.** Removed: the `noExcessiveLinesPerFile` one on line 1 of `source-adapters.ts`. Kept, moved with their functions, because Biome still needs them (measured with each removed: RTK run 23, checkout run 33, `prepareJiraSync` 61, cap 20): `rtk-source.ts`, `work-fact-sources.ts` and `jira-sync.ts`. None added.

**Packet A's maintenance note** ("a source run that writes rows and then fails reports no change") is no longer true: packet A's review round 1 closed it with the carried "before" of a failed run. No plan 132 follow-up is left for it.

**Left for the documentation phase (plan 141).** These accepted ADR reference lines point at `source-adapters.ts`, which now only registers or re-exports the code they name: `docs/adr/0037` line 107, `0051` line 104 (checkout and pull request sources, now `work-fact-sources.ts` and `pull-request-source.ts`), `0052` line 101 (executor capabilities, `executor-capabilities-source.ts`), `0054` line 111 (`jira.issues`, `jira-issue-source.ts`), `0089` line 70 (`createSessionSource`, `session-sources.ts`), `0098` line 141 (`supersedeReproducedSessionRows`) and `0100` line 320 (`importDeclaredSessionRows`), both in `session-sources.ts`. Links to `source-adapters.test.ts` still resolve.

## Execution note (2026-12-07, packet D)

The 2026-12-05 operator answer replaced the D1 approval gate: the executor decided the interface with an independent second reader (a fresh Claude Sonnet session with read-only tools, no edits).

**Decided interface.** `packages/usage-engine-runtime/src/tracked-worker-runs.ts` (internal, no `package.json` export), Promise-hosted (DD-6), no queue or single-flight helper (DD-5):

```ts
createTrackedWorkerRuns<Outcome, Launch extends { readonly outcome: Promise<Outcome> }>({ terminate: (launch) => void })
  → { isStopping, holdStart(start: Promise<Value>), track(id, launch, { onEnd(outcome, { stopping }), onError(error), afterRemove? }),
      live, get(id), settle, stopAll(): Promise<number> }
```

- `onEnd` receives the outcome and `stopping` read in the same synchronous step as the resolution of `launch.outcome`, as both `track` bodies did; each family keeps its own "stopped at shutdown" condition inside its `onEnd`.
- `onError` is required: it receives a rejected outcome or a throwing `onEnd`, and each family writes its own `write-failed` line there. The run is removed in `finally` either way.
- `afterRemove` runs after the id left `live()` and before the run's end settles. Delegation uses it to remove the private directory; review attempts pass none.
- `stopAll` sets stopping, awaits held starts with `allSettled`, terminates every tracked run through the family's `terminate`, awaits their ends and returns the count. Each service's `shutdown` keeps the read of leftover rows, the loss and its log lines, and uses the count where it used `tracked.length`.
- `get(id)` replaces every per-run use (`runs.has`, the pid in reservation settling and release, cancel and stop terminating one run).

**Second reader's verdict**: "accept, with three small changes"; no behaviour difference found in log text, log order or write order (it checked the `stopping` sampling, `runs.set` against the async body, a throwing `onError` or `afterRemove`, and `holdStart` taking a promise). Points and what was done: (1) keep `onError` required: kept; (2) say in `afterRemove`'s comment that its failure rejects the end and does not reach `onError`: done; (3) the unexported launch interface used in an exported generic: the interface is now exported as `WorkerLaunch<Outcome>`, and the module takes `Outcome` as an explicit type parameter so `onEnd` is typed without an assertion. It also asked that the two `legacy, plan 127` complexity suppressions on the old `track` bodies go if Biome no longer needs them: both went (below).

**Differences kept per family, and where they live now.**

| Difference | Delegation (`delegation.ts`) | Review attempts (`review-attempts.ts`) |
|---|---|---|
| Stopped at shutdown | `onEnd`: `stopping && failed && resultKind !== 'cancelled'` | `onEnd`: `stopping && failed` |
| Terminate at shutdown | `terminate: (launch) => launch.terminate('shutdown')` | `terminate: (launch) => launch.terminate()` |
| Cleanup after the run left `live()` | `afterRemove`: remove the private directory | none |
| A start while stopping | `start` answers the `engine-stopping` refusal; the launch step throws `DelegationLaunchFailure` | `start` throws; the launch step throws `Error` |
| Heartbeat and init while stopping | `runs.isStopping()` | `runs.isStopping()` |
| Leftover rows at shutdown | `liveJobs`, `markDelegationJobsLost`, its own reason and lines | `queryReviewAttempts`, `markReviewAttemptsLost`, its own reason and lines |
| One run | cancel: `runs.get(id)?.terminate('cancel')`; lost settling skips `runs.get(id) !== undefined` | stop and release, lost settling: `runs.get(id)` (`terminate()`, `pid`) |

**Why a new module**: two consumers carry the same lifecycle and no existing module owns process bookkeeping (the launchers in `local-collectors` own one process each; `runtime-lifecycle.ts` owns engine startup and shutdown order). Deleting the module would put the copy back in both services.

**Commits**: `d7c6dad5` the module and its test; `08268780` review attempts switch; `e15d3f5f` delegation switch (shas before any rebase).

**Tests**: `tracked-worker-runs.test.ts` (9 tests, fake launches with a deferred outcome and a recorded `terminate`): `settle` waits for every run and `live()` is empty after it; `stopAll` waits for a held start that resolves after it was called and terminates the run that start tracked; a held start that fails stops nothing; `isStopping()` is true at `stopAll` before any terminate; `onEnd` sees `stopping: false` before and `true` after `stopAll`; a throwing `onEnd` and a rejected outcome reach `onError`, the run is removed and its end settles; `afterRemove` runs once the id left `live()`, `settle` waits for it, and it also runs after a failed end. No existing test changed.

**Suppressions**: the two `noExcessiveCognitiveComplexity: legacy, plan 127` suppressions on the old `track` bodies (`delegation.ts`, `review-attempts.ts`) are removed: the `onEnd` bodies are under the limit without them. None was added. The file-size suppression of `delegation.ts` stays (1,656 → 1,636 lines); `review-attempts.ts` is 888 → 867 lines.

## Execution note (2026-12-07, packet F)

The 2026-12-05 operator answer replaced the F1 approval gate: the implementer decided the interface with an independent second reader who read the code and edited nothing. OD-3 (a): one connection for the slice, every write keeps its own transaction. DD-8 holds: no schema, migration, stored row, cache version or `exports` map change.

**F0 (measured on the base `dbdcb0d5`).** Code counts, non-test: 39 `withUsageStoreWriter(` call sites, 47 `withUsageStoreReader(` call sites, 27 `BEGIN IMMEDIATE` lines in 18 files, 336 `dbPath` mentions in the engine runtime (24 in `pull-request-source.ts`). Plan 143 F already validates or migrates once per schema state and process, so the remaining gain is locality and fewer open/close cycles (the close of the last connection checkpoints the WAL and syncs it), not migration. Writer opens of one pull-request run, counted with a fixture writer: 5 in a run with a waiting task (import, waits, seed, branch reconciliation, run record), 6 when declarations exist (attachment), 4 with neither. Wall time of ten consecutive runs on a disposable store (five linked pull requests, a fake `gh`, no waits or declarations, so four writes per run), median per run, base and branch alternated on a machine also running other work: base 157.0 / 152.8 / 151.5 / 151.7 / 150.7 ms, branch 74.6 / 76.3 / 75.4 / 77.9 / 79.2 ms. The temporary timing test was deleted.

**Decided interface** (`connections.ts`, store-internal unless named in `./writer`):

- `UsageStoreWriteTarget`: a class whose held connection sits in a private `#held` field, read only through a closure set in its static block, so the database handle cannot be reached from outside the package. `./writer` exports it as a type only.
- `usageStoreAt(dbPath)`: adapter 1, one writer connection per write (today's behaviour). Not exported.
- `withUsageStoreUnit(dbPath, use)`: adapter 2, exported. One writer connection, opened through `withUsageStoreWriter` (the test seam sees one open), for every write `use` runs with `{ store: unit }`; closed after `use` on success, failure and interruption. The caller's failure or interruption leaves the writer as an `Exit` and is re-raised after the close, so `use` may fail with its own error type while the connection seam keeps `UsageStoreError`. After the close the unit refuses writes (`invalid-input`).
- `UsageStoreWriteInput = { dbPath } | { store }` and `usageStoreWriteTargetOf(input)`: the one resolver, which tells the forms apart by the `store` key. `withUsageStoreWriteTarget(target, operation, use)` runs `use` on a path target through `withUsageStoreWriter`, or on the unit's connection without opening or closing; it checks the unit when the write runs. A held connection still inside a transaction (a failed write whose `ROLLBACK` also failed) fails `storage-failure`, so no write joins a transaction it did not begin.
- The seven first-slice functions take `UsageStoreWriteInput & {…}`: `importPullRequestObservations`, `recordWorkFactRun`, `applyWorkThreadWaitObservations`, `seedWorkThreads`, `attachDeclaredWorkThreadSessions`, `reconcileWorkBranches`, and `write` in `work-thread-rows.ts` accepts a path or a target (the other families keep passing a path). Every transaction block is where it was: `rg -n "BEGIN IMMEDIATE" packages/usage-store/src --glob '!*.test.ts' | wc -l` is 27 before and after.
- Engine: `reconcileWorkBranchesFromHome` takes `{ dbPath }` (the publication path in `live.ts`) or `{ store }`. `runPullRequestSource` opens one unit after the GitHub reads (`observeSelectedPullRequests`, then `abortIfRequested`) and after every store read, and runs import, waits, seed, attachment, branch reconciliation and the run record through it; a unit that cannot open fails the run as `SourceRunError`. The early `recordWorkFactRun` of the policy-disabled path keeps `{ dbPath }`.

**Why no existing export fits.** The `./writer` exports are write functions keyed by path; none hands a caller a connection lifetime. `withUsageStoreWriter` is store-internal and passes the raw `SqliteDatabase`, which plan 136 keeps out of the engine runtime. The type `UsageStoreWriteTarget` is exported because `work-branches.ts` must accept either form.

**Second reader's verdict: "accept with three changes".** (a) A held connection left inside a transaction by a failed `ROLLBACK` would make the next write fail with an untyped "transaction within a transaction" error (for example the run record after a branch reconciliation that failed into a warning). Done: the typed refusal above, tested. The run record then fails the run where separate connections would have recorded it; this needs a `ROLLBACK` that throws, and the failure is visible. (b) The proposal said branch reconciliation starts a git process inside its transaction; it does not: `readLocalDefaultBranch` reads `refs/remotes/origin/HEAD` as a bounded file read and `readSshHostAliases` runs before the write. Corrected here; no process or network call happens while the unit is open. (c) `quiesceUsageStoreForShutdown` switches to `journal_mode = DELETE`, which SQLite refuses while another connection is open. Checked: `quiesceStore` in `live.ts` runs inside `writerGate.run`, the same gate whose permit a source run holds, so a unit cannot overlap it. Accepted as proposed: keep `usageStoreAt` internal (`{ dbPath }` already means one connection per write; exporting it would add a second public way to say the same thing, which departs from the plan's sketch that named both), the class with a private field over a side table, the `Exit` re-raise over widening `UsageStoreConnection` (implemented by fixtures in several packages), and marking the unit closed inside the writer's acquire/release scope.

**Tests.** `connections.test.ts` "a write unit": two writes open once and commit separately; a failed second write keeps the first and fails `UsageStoreError` with its own operation; the caller's own failure passes through; `Effect.interrupt` inside the unit ends interrupted with one close; an interruption from outside (a timeout over `Effect.never`) closes it; a unit used after it closed fails without opening; a write after one that left its transaction open fails instead of joining it; a path target still opens per write. They failed on the base (missing exports). One store test per function passing a unit, each also refusing the closed unit: `work-fact-store.test.ts` (two), and the new `work-thread-waits.test.ts`, `work-thread-seeding.test.ts` (two) and `work-thread-branches.test.ts` (the last one on a store without a served revision, so it compares the unit form with the path form on an empty pass). Through the source: `source-adapters.test.ts` "a pull-request run opens the usage store writer once for all its writes" (a waiting task, so five writes) counts opens and closes with a fixture writer: `{ opens: 1, closes: 1 }`; on the base it read 5 and 5. No existing expectation changed.

**Counts after.** 38 `withUsageStoreWriter(` call sites (the two Work fact writes and the `write` helper go through `withUsageStoreWriteTarget`; the resolver and the unit add two inside `connections.ts`), 47 reader call sites, 27 `BEGIN IMMEDIATE` lines, 326 `dbPath` mentions in the engine runtime.

**Remaining families, in the order a later plan would move them** (by writes per run that share a source, so by gain):

1. The Jira issue source (`jira-issue-source.ts`): `importJiraIssueObservations`, `applyWorkThreadWaitObservations` (already accepts a unit), `recordJiraSyncState` through `jira-sync.ts`, `recordJiraIntake`, `recordWorkFactRun` (already accepts a unit). Same Work fact and Work thread families, so the smallest next slice.
2. The checkout status source: `importCheckoutStatusObservations` and `recordWorkFactRun`.
3. The Session sources (`session-sources.ts`): `importLocalRows`, `retireLocalRows`, `supersedeReproducedLocalRows`, `supersedeHeldSourceTurnRows`, `importSkillObservations`, `importCodexWorkObservations`, `importSessionLaunchEvidence`. The largest gain per pass, and the largest change: these writes advance the generations packet A reads.
4. The one- or two-write sources: Claude Desktop sessions, provider quota, executor capabilities, RTK enrichment. Little gain each.
5. Delegation and review attempt transitions (one write per transition, Promise-hosted) and the served revision publication (already one transaction) last. Once no test needs it, the path-keyed test registry (`setUsageStoreConnectionsForTesting`) can go.
