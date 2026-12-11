# Plan 146: Deepen the collection seams — one Session reading per Harness, one result per pass, one cache entry contract, one Codex rollout list

> **Executor instructions**: This plan is a program of seven packets. Execute
> one packet at a time, in the order of "Packet order and parallelism", each on
> its own branch. Every packet starts with an **interface proposal step that
> the operator must approve before any code moves**: write the proposal, stop,
> and wait. Run every verification command and confirm the expected result
> before the next step. If a STOP condition occurs, stop and report; do not
> improvise. When a packet is done, set its row in "Packet status" below and
> append a dated execution note at the end of this file (plans are append-only:
> never rewrite the body). Update this plan's row in `plans/README.md` when the
> last packet is done.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/local-machine/src/claude-session-analysis.ts packages/local-machine/src/claude-session-facts.ts packages/local-machine/src/codex-session-analysis.ts packages/local-machine/src/internal/codex-history.ts packages/local-machine/src/opencode-session-analysis.ts packages/local-machine/src/opencode-schema.ts packages/local-machine/src/local-history.ts packages/local-machine/src/testing/memory-storage.ts packages/local-machine/src/session-detail.ts packages/local-collectors/src/collectors packages/local-collectors/src/codex-history.ts packages/local-collectors/src/codex-quota-history.ts packages/local-collectors/src/collector-cache.ts packages/local-collectors/src/rtk-enrichment.ts packages/usage-engine-runtime/src/source-adapters.ts packages/report-core/src/session-detail.ts apps/web/src/lib/features/sessions/detail/rounds-model.ts docs/architecture.md`
> Plans 129 and 130 are expected to have changed several of these files (that
> is why they come first). For every symbol this plan cites, re-locate it by
> name and compare with the excerpt here. A cited symbol that no longer exists,
> or whose behaviour differs from the excerpt for a reason this plan does not
> name, is a STOP.

## Status

- **Priority**: P2
- **Effort**: L overall (A: M, B: S, C1: L, C2: M, D: M, E: S–M, F: M–L)
- **Risk**: MED. A, C1 and E intentionally change stored row content for some sessions (listed per packet, each a fidelity gain); B, C2 and D are behaviour-preserving; F changes cache layout only.
- **Depends on**: plans/129-collected-usage-never-overwritten-or-double-counted.md and plans/130-sources-degrade-per-file.md (same collector files). Packet D also waits for plans/145-engine-and-store-seams.md if 145 is in flight (both edit `source-adapters.ts`). Plan 142's packet "frozen identities" and its harness samples (TEST-07) should land first: the characterization tests here reuse them.
- **Category**: tech-debt (architecture: module depth, seams, locality)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

Each Harness's local history is read by two code paths that must agree,
because the product compares them: Session analysis (the detail drawer) is
checked against the collected Usage row by `compareSessionProjectionFacts`
(`apps/web/src/server/session-detail.server.ts:110`). Today they share the
fact parser but each decides alone which file is the Session, with which byte
budgets and which side inputs, so the consistency check measures reader drift
instead of history drift. Collection itself offers three ways to collect (one
unreachable in production) and a multi-harness orchestrator nobody ships, and
each collector runs a hand-written cache protocol whose direct `fs` calls
silently switch caching off under the in-memory test storage. After this plan
a format, budget or selection rule lands once per Harness, the engine's
session source is the only composition, and a cache entry stores everything a
read returned.

Vocabulary (from `CONTEXT.md`, binding): **Harness** (Claude Code, Codex,
OpenCode, Cursor; avoid "source/tool"), **Collection source**, **Session**
(avoid "transcript/thread" as a synonym; "transcript file" and "rollout file"
name the native files), **Child session**, **Session analysis**, **Collected
session** (the intermediate collector result "used by collectors that need
shared row conversion"), **Usage row**, **Quota snapshot**. Design vocabulary:
module, interface, seam, adapter, depth, locality, deletion test; one adapter
is a hypothetical seam, two make it real.

## Findings covered

| Label | Statement | Resolved by | Audit / confirmed here |
|---|---|---|---|
| ARCH-12 | One Session reading per Harness, shared by collection and Session analysis | A (Claude), B (OpenCode), C1 + C2 (Codex) | audit re-read; I re-read every divergence below at `bd020477` |
| A2 | Codex detail reader caps lines at 8 MiB against 32 MiB in collection | C1 | re-read; confirmed `codex-session-analysis.ts:52,156` vs `history-budgets.ts:12`, and the detail discards `oversizedLines` (`:158` keeps only `bytes`) |
| A3 | Claude collection never passes `agent-*.meta.json` sidecars to the facts parser | A | re-read; confirmed `collectors/claude.ts:534,554-560` pass no `agentMetas`; only `claude-session-analysis.ts:115-118` reads them |
| PERF-05 | Parse each Claude transcript file once | A (first half only) | re-read, not measured; confirmed double parse in both callers. Second half dropped (see "Findings re-checked and dropped") |
| ARCH-13 | One complete result per collection pass; delete the unused multi-harness collection | D | re-read; confirmed by grep: no production caller of `collectSelectedHarnessResults`, `collectSelectedHarnessRows`, `enrichCollectorRowsWithRtkSavings*`, or `HarnessAdapter.collect` |
| ARCH-14 | One collection cache owning what an entry holds and when it is valid | F | re-read ("to explore"); confirmed three layouts, three fingerprints, direct `fs` |
| ARCH-15 | List Codex rollouts and read their recorded rate limits once | E | re-read; confirmed private walk `codex-quota-history.ts:139-141` and two decoders with different acceptance |

## Current state

All paths are repo-relative. LC = `packages/local-collectors/src`, LM =
`packages/local-machine/src`, ER = `packages/usage-engine-runtime/src`.

### Package roles (from `docs/architecture.md:408-447`, binding)

- `@ai-usage/local-machine` owns "exact on-demand Claude, Codex, and OpenCode
  session analysis" and "shared pure harness fact parsers"; "It does not
  collect reports, cache Codex rollout data, import usage rows, open the usage
  store … Exact detail readers are read-only and bypass collector caches."
- `@ai-usage/local-collectors` "may use collector-private caches and the
  neutral fact parsers from `local-machine` … Production apps never import it;
  only `usage-engine-runtime` composes it."
- "Claude, Codex, and OpenCode collection plus exact detail share one semantic
  facts/parser owner per harness rather than competing interpretations."
  (`docs/architecture.md:445-447`). This plan extends that sentence from the
  parser to file selection, budgets, side inputs and ownership.
- The web imports LM only (`apps/web/src/server/session-detail.server.ts:1`
  imports `@ai-usage/local-machine/session-detail`), which is why the reading
  modules belong in LM.
- Session analysis anchors carry no paths: "paths and prompts are neither
  anchor fields nor comparison inputs" (`docs/architecture.md:663-665`).

The storage seam `LocalHistoryStorage` (`LM/local-history.ts:49-83`) has two
adapters: the real one (`createLocalHistoryStorage`, `:780-830`) and
`TestMemoryStorage` (`LM/testing/memory-storage.ts:46`). Two of its methods are
optional because the memory adapter lacks them:

```ts
// LM/local-history.ts:61,80
  readFileMetadata?: (filePath: string) => Effect.Effect<LocalHistoryFileMetadata, LocalHistoryError>;
  readTextRange?: (
```

### Claude (packet A)

Collection parses each file twice, without sidecars:

```ts
// LC/collectors/claude.ts:534
    const parsed = parseClaudeTranscript({ isAgentFile, records, repository: null, sourceSessionId });
// LC/collectors/claude.ts:551-560
    const repository = resolveRepository(initialFacts.source.sourcePath);
    ...
    const facts = repository
      ? (parseClaudeSessionFacts({
          isAgentFile,
          records,
          repository,
          sourcePathRepository: resolveRepository,
          sourceSessionId,
        }) ?? initialFacts)
      : initialFacts;
```

Session analysis does the same double parse, with sidecars:

```ts
// LM/claude-session-analysis.ts:115-126
    const metas = isAgentFile
      ? { agentMetas: [], agentMetasUnreadable: 0 }
      : yield* readClaudeAgentMetas(storage, path.join(path.dirname(transcript), sourceSessionId, 'subagents'));
    const input = { ...metas, isAgentFile, records, sourceSessionId };
    const initial = parseClaudeSessionFacts({ ...input, repository: null });
    ...
    const repository = readLocalGitRepository(initial.source.sourcePath);
    const facts = repository
      ? parseClaudeSessionFacts({ ...input, repository, sourcePathRepository: readLocalGitRepository })
      : initial;
```

The parser uses `repository` only in the VCS step, after the launch folder
(`sourcePath`) is known (`LM/claude-session-facts.ts:1843-1871`); `sourcePath`
does not depend on `repository`. So "resolve the repository from the parser's
own `sourcePath`, inside one parse" yields the same facts as today's two
passes.

Other Claude divergences:

- Unparseable lines: collection counts them (`LC/collectors/claude.ts:509-514`,
  `rejectedLines`); analysis drops them silently (`LM/claude-session-analysis.ts:104-110`)
  and also discards the `readLines` result, so `oversizedLines` is lost (`:101-113`).
- Copies of one Session (a sub-agent file copied under several parents):
  analysis fails with `readClaudeSessionAnalysis.ambiguous`
  (`LM/claude-session-analysis.ts:76-84`); collection keeps the most complete
  copy (`selectClaudeTranscripts`, `LC/collectors/claude.ts:779-804`, order in
  `compareClaudeCopies`, `:756-769`: more deduplicated usage, then later last
  event, then path).
- Without sidecars, a Workflow fan-out or a spawn whose tool result was dropped
  counts as `resultsMissing` (`LM/claude-session-facts.ts:1693-1705`), so the
  collector marks the parent's lineage incomplete
  (`LC/collectors/claude.ts:572-574`, consumed by `reconcileClaudeLineage`
  `:617-700`) and links fewer Child sessions than the detail shows.
- The Claude per-file cache keys an entry on the transcript file's size and
  mtime (`fileFingerprint`, `LC/collectors/claude.ts:321-331`) with version
  `CLAUDE_CACHE_VERSION = 25` (`:121`; plan 130 A1 moves both into
  `LC/collectors/claude-cache.ts`); sidecar files are outside that key.

### OpenCode (packet B)

The cross-schema message claim rule is the same closure twice:
`LC/collectors/opencode.ts:305-327` and `LM/opencode-session-analysis.ts:586-606`
(both: `claimedMessageIds`, per-schema `schemaMessageIds`, `claim(messageId)`).
The analysis docstring contradicts its code:

```ts
// LM/opencode-session-analysis.ts:556-559
 * Read one session from every schema the database holds, current schema first.
 * A message found in the current schema is skipped in the legacy tables, since
```

while the code comment at `:582-584` says "Legacy first (`openCodeSchemaKinds`)".
ADR 0090 (cross-harness usage ownership) governs which OpenCode messages
belong to another Harness; do not change that rule.

### Codex (packets C1, C2)

- Line bound: `CODEX_DETAIL_MAX_LINE_BYTES = 8 * 1024 * 1024` (`LM/codex-session-analysis.ts:52`)
  passed at `:156`; collection reads with the storage default
  `HISTORY_LINE_MAX_BYTES` = 32 MiB (`LM/history-budgets.ts:12`,
  `LM/local-history.ts:800`; collection call `LC/codex-history.ts:908`). Per-file
  total: collection 1 GiB default (`HISTORY_JSONL_MAX_BYTES`), detail 128 MiB
  across target and ancestors (`CODEX_DETAIL_MAX_TOTAL_BYTES`, `:50`).
- Rollout chosen for a Session id, three rules:
  1. detail: first listed file whose parsed id matches, exact stem first
     (`indexCodexRolloutFiles` `:111-135`, loop `:150-166`);
  2. collection ownership map: the larger cumulative counter
     (`codexSessionsById`, `LC/codex-history.ts:1302-1312`);
  3. collection emission: the last in session order
     (`lastEmittedCodexSessions`, `LC/codex-history.ts:1399-1411`).
- State-database metadata: collection retries three times on
  `sqlite.identityChanged` and reports the failure (`readCodexThreadMetadata`,
  `LC/codex-history.ts:239-313`); detail swallows every failure to `null`
  (`LM/codex-session-analysis.ts:94,109,243`).
- Usage ownership walked twice: `LC/codex-history.ts:1466-1487` and
  `LM/codex-session-analysis.ts:190-232`.
- LC imports 23 names from LM's `internal` module (`LC/codex-history.ts:5-29`,
  plus a second import at `:30-59`), copies the mutable `CodexSession`
  defensively (`cloneCodexSession`, `:315-354`) and revives it from cache. The
  LM parser's own test is 67 lines (`LM/internal/codex-history-parser.test.ts`);
  LM's Codex reader is tested from LC (`LC/codex-history.test.ts`, 4,455 lines,
  imports `readCodexSessionAnalysis` and `createCodexSessionParser`).
- Existing consistency tests to model after: `LC/codex-history.test.ts:767-774`,
  `:1114-1126` and `LC/claude-history.test.ts:230-259` compare the collected
  projection with the analysis projection.
- ADR 0047 decision 3 (`docs/adr/0047-codex-compressed-rollout-discovery.md:73-77`):
  one file per rollout stem, plain wins over its archive; "The session detail
  index and the collector use that same list."

### One result per pass (packet D)

`HarnessAdapter` (`LC/collectors/index.ts:66-76`) is a real seam (four
adapters, `:118-128`) but offers three ways to collect:

```ts
// LC/collectors/index.ts:66-69
export interface HarnessAdapter {
  collect: Effect.Effect<CollectorRow[], LocalHistoryError, LocalHistoryStorageService>;
  collectResult?: Effect.Effect<HarnessAdapterCollection, LocalHistoryError, LocalHistoryStorageService>;
```

plus `createIncrementalCollector?`. Every adapter has `collectResult`, so the
engine's fallback to `collect` (`ER/source-adapters.ts:362-368`) is
unreachable. Production composition is `runSessionSource`
(`ER/source-adapters.ts:741-822`) via `createSessionSource` (`:830`).
No production caller (grep at `bd020477`, excluding tests):

- `collectSelectedHarnessResults`, `collectSelectedHarnessRows`,
  `collectAdapter`, `collectHarnessResult`, `HarnessCollectionResult`,
  `SelectedHarnessCollectionResult` (`LC/collectors/index.ts:131-307`);
- `enrichCollectorRowsWithRtkSavingsResult` / `enrichCollectorRowsWithRtkSavings`
  (`LC/rtk-enrichment.ts:221-261`; the engine's `rtk.savings` source uses
  `matchRtkSavingsWindows` and `rtkRowWindow` instead, `ER/source-adapters.ts:28-34,859-954`);
- `collectClaude`, `collectCodex`, `collectOpenCode`, `collectCursor`
  (rows-only variants; reachable only through `collect`).

Tests that enter through them: `LC/db-collectors.test.ts` (1,566 lines),
`LC/skill-observation-collection.integration.test.ts` (624),
`ER/skill-observation-chain.integration.test.ts` (168),
`LC/rtk-enrichment.test.ts` (98); rows-only variants also in
`LC/codex-history.test.ts` (7 calls) and `LC/claude-history.test.ts` (11).

Claude's retention notice is a second call the engine must remember:

```ts
// ER/source-adapters.ts:763-767
    const retentionWarnings =
      input.id === 'claude.sessions'
        ? yield* collectClaudeRetentionWarnings.pipe(Effect.provideService(LocalHistoryStorage, input.storage))
        : [];
```

Skill observability (ADR 0022) is enforced by the store
(`packages/usage-store/src/skill-observation-store.ts:563-566,712,749,769,788`),
not only by the orchestrator, so deleting the orchestrator's gating loses no
production behaviour.

### Codex rollout listing and recorded rate limits (packet E)

```ts
// LC/codex-quota-history.ts:139-141
    const files = (yield* walkFiles(storage, historyPath(storage, '.codex', 'sessions'), (name) =>
      name.endsWith('.jsonl'),
    )).sort();
```

beside the shared `listCodexRolloutFiles` (`LM/internal/codex-history.ts:254-265`,
one file per stem, active plus `archived_sessions`). Two decoders of the same
record:

- backfill `eventRateLimits` (`LC/codex-quota-history.ts:61-80`): requires
  `payload.type === 'token_count'`, takes `payload.rate_limits ?? payload.info.rate_limits`
  (any non-null value), string timestamp only;
- latest reader `findLatestRawCodexRateLimits` (`LC/codex-history.ts:1548-1612`):
  any payload, `payload.rate_limits` must be a record, timestamp string or number.

The backfill reads byte ranges with a resumable cursor (`readRange`, `:23-31`)
and ADR 0047 records that it "still read[s] plain rollouts only (their
byte-range readers cannot address a compressed file)" (`docs/adr/0047-…md:168-170`).
Plan 130 owns the `.zst` bug (A4/TEST-06); this packet owns only the shared list
and the single decoder. `readFileMetadata`/`readTextRange` fallbacks at
`LC/codex-quota-history.ts:18-31` exist only because the memory adapter lacks
those methods.

### Collection cache (packet F)

- Three layouts: Claude JSON file of per-transcript entries
  (`LC/collectors/claude.ts:51-83`); Codex SQLite `codex-session-cache.sqlite`
  plus a resident index (`LC/codex-history.ts:142-164,570-600`); a shared DB-row
  JSON cache for OpenCode and Cursor (`LC/collector-cache.ts:355-540`).
- Three fingerprints: `fileFingerprint` (`LC/collectors/claude.ts:321-331`),
  `codexFileStat` (`LC/codex-history.ts:359-366`), `dbStat` with WAL identity
  (`LC/collector-cache.ts:310-344`).
- All three use `node:fs` directly (`claude.ts:127,305,323`,
  `codex-history.ts:361,600,1144`, `collector-cache.ts:323,327,382,386`). Under
  `TestMemoryStorage` (home `/home/test`, not on disk) `fs.existsSync(storage.home)`
  is false and the cache is silently off, so cache tests need temporary real
  homes (`LC/codex-incremental-collection.test.ts`, `LC/db-collectors.integration.test.ts`).
- The protocol each caller runs by hand (read cache, stat, hit test, read,
  re-stat, store only if unchanged, write): OpenCode `opencode.ts:504-517,675-687`;
  Cursor `cursor.ts:556-583`, which refuses to cache rows attributed while a
  workspace read failed, because workspace databases are not in the key
  (`:573-578`; pinned by `LC/db-collectors.integration.test.ts:299`).
- Versions live next to each collector: Claude 25 (`claude.ts:121`), Codex 30
  (`codex-history.ts:221`), OpenCode 18 (`opencode.ts:148`), Cursor 9 (`cursor.ts:59`).

## Packet status

| Packet | What | Status |
|---|---|---|
| D | One complete result per adapter; delete the multi-harness collection, `collect`, the rows-only variants and the row-level RTK join | MERGED to main as #153 (`21c74376`, 2026-12-07) |
| A | Claude Session reading module: one parse, sidecars in collection, one copy rule, loss counts in both readers | MERGED to main as #222 (`825dad77`, 2026-12-10) |
| B | OpenCode cross-schema claim rule once | MERGED to main as #153 (`21c74376`, 2026-12-07) |
| E | Codex quota readers take the shared rollout list and one rate-limit decoder | MERGED to main as #153 (`21c74376`, 2026-12-07) |
| C1 | Codex Session reading module: one budget set, one rollout choice, one metadata read, one ownership decision | MERGED to main as #222 (`825dad77`, 2026-12-10) |
| C2 | Immutable Codex Session facts owned by LM; delete the clone and the cross-package `internal` imports | MERGED to main as #222 (`825dad77`, 2026-12-10) |
| F | One collection cache entry contract and one fingerprint through the storage seam | MERGED to main as #222 (`825dad77`, 2026-12-10) |

### Packet order and parallelism

1. **D** first: it shrinks the entry points so later tests cross one seam.
2. Then **A**, **B** and **E** may run in parallel (disjoint files: A owns the
   Claude files, B the OpenCode files, E `codex-quota-history.ts` plus the
   rate-limit part of the two Codex files). E and C1 both touch
   `LM/internal/codex-history.ts` and `LC/codex-history.ts`: E before C1.
3. **C1**, then **C2** (same files).
4. **F** last (it edits the cache half of every collector, so it must follow
   A, B, C1 and C2).

Shared files: `LC/collectors/claude.ts` (D, A, F), `LC/codex-history.ts`
(E, C1, C2, F), `LC/collectors/opencode.ts` (B, F), `ER/source-adapters.ts`
(D only), `LM/local-history.ts` and `LM/testing/memory-storage.ts` (E, F).

## Operator decisions

1. **Approve each packet's interface proposal** (required for every packet).
   The executor writes it as an execution note at the end of this file:
   module path, exported names with types, invariants, error modes, what is
   deleted, the deletion-test argument, and the test seam. Recommended
   defaults are given in each packet; the operator may amend them.
2. **Accept the one-time row changes of packets A and C1.** A: Claude Usage
   rows gain Child-session links from sidecars and lose some "lineage
   incomplete" marks; bumping the Claude cache version re-parses every Claude
   transcript file once (plan 126 measured a cold Claude pass at 9.7 s). C1: when
   two Codex rollouts share a Session id and the last one in path order is not
   the one with the larger counter, the emitted row switches to the more
   complete reading. Both are fidelity gains under ADR 0016 ("collect
   everything, present faithfully"). **Recommended: accept.** If refused,
   packet A keeps sidecars out of collection (A3 stays open and is recorded as
   such) and C1 keeps the emission rule "last in path order" for both readers.
3. **Packet F go/no-go after its step F0.** ARCH-14 is "to explore": Codex
   volume justified its SQLite store and resident index (plan 126), so only the
   entry contract can be shared. **Recommended: go, limited to** (a) one entry
   contract that stores everything a read returned, warnings included, and
   lets a read declare itself uncacheable, (b) one fingerprint read through the
   storage seam and no weaker than today's (step F0), (c) cache
   persistence behind one small store seam with a file adapter and a memory
   adapter. If F0 shows the contract saves fewer than two hand-run protocols,
   record "not worth doing" and close the packet.

## Design decisions (binding on the executor)

1. **Reading modules live in `@ai-usage/local-machine`, caches stay in
   `@ai-usage/local-collectors`.** This matches `docs/architecture.md:420-422`
   (LM does not cache Codex rollout data; detail readers bypass caches).
   Collection keeps the cache, the conversion to Collected sessions and Usage
   rows, and the pass-level warnings.
2. **One budget set per file.** For one input file both readers use the same
   per-file total and per-line bound: `HISTORY_JSONL_MAX_BYTES` and
   `HISTORY_LINE_MAX_BYTES` from `LM/history-budgets.ts`. The Codex detail's
   128 MiB request budget remains, but applies only to ancestors read after the
   target rollout (a drawer click must stay bounded; the target itself must
   read exactly as collection reads it). Cost in the web process: lines stream
   through the parser, so memory is the parser state plus one line (≤ 32 MiB);
   the largest audited rollout is under 145 MB (`LM/history-budgets.ts:16-24`).
   Step C1.3 measures it (threshold there); above the threshold the target
   keeps a 128 MiB detail budget and reports the cut as `record-budget`
   coverage instead.
3. **Loss counts are never discarded.** A reading returns `oversizedLines`,
   unparseable-line counts and side-input failures. Collection turns them into
   warnings as today. Session analysis surfaces them as coverage: add the
   reasons `'record-oversized'` and `'thread-metadata-unreadable'` to
   `sessionDetailCoverageReasons` (`packages/report-core/src/session-detail.ts:196-213`)
   with labels in `apps/web/src/lib/features/sessions/detail/rounds-model.ts`
   (next to `'child-metadata-unreadable'`, `:111`). If the coverage model has no
   slot where a file-level reason fits, STOP and propose one in the interface
   note instead of dropping the count.
4. **One copy rule per Harness, applied by the reading module.** Claude: the
   collection rule `compareClaudeCopies` (most deduplicated usage, then later
   last event, then path) moves into the Claude module, expressed on parsed
   facts, and Session analysis applies it instead of failing as ambiguous.
   Codex: the rollout with the larger cumulative counter (`maxTotal`), ties to
   the last in sorted path order, for detail, ownership and emission alike.
   Intended change: `codexSessionsById` keeps the first reading on equal
   counters today (strict `<`, `LC/codex-history.ts:1307`).
5. **The Claude parser resolves the repository inside its one parse, through
   the existing `sourcePathRepository` field** (`LM/claude-session-facts.ts:108`);
   no new field. New rule: when `repository` is null and `sourcePathRepository`
   is given, the parser sets `repository = sourcePathRepository(sourcePath)` at
   the VCS step. The only test call sites passing `sourcePathRepository`
   (`LM/claude-session-facts.test.ts:639-653`) pass a non-null `repository`, so
   no existing test changes meaning.
6. **Sidecars become part of the Claude cache key.** An entry records a
   fingerprint of the Session's `subagents` directory: names and sizes of the
   `agent-*.meta.json` files (`LocalHistoryDirEntry` has `size` but no mtime,
   `LM/local-history.ts:22-27`), within the existing budgets
   `MAX_CLAUDE_AGENT_META_FILES = 512`, `MAX_CLAUDE_WORKFLOW_RUN_DIRECTORIES = 64`;
   the entry is re-parsed when it differs, the way `repositoryKey` is re-checked
   today. Bump `CLAUDE_CACHE_VERSION` (in `collectors/claude-cache.ts` after
   plan 130 A1) to its current value + 1 at execution time, with a comment in
   the existing style.
7. **The rule "an emitted Usage row wins over a retirement" stays where it is.**
   The collector rules decide among copies inside one Harness (Claude
   `claude.ts:796-799`, Codex `codex-history.ts:1294-1298`, OpenCode
   `opencode.ts:828`); the engine check (`ER/source-adapters.ts:597-605`) turns
   a remaining conflict into a warning. They are not duplicates; ARCH-13's
   claim that the rule should exist once is not adopted.
8. **One rate-limit decoder, widen-only.** The decoder accepts a record when
   `payload.rate_limits` or `payload.info.rate_limits` is an object and the
   timestamp is a string or finite number that parses to a date. It does not
   require `payload.type === 'token_count'`. Neither reader may lose a record
   it accepts today; `normalizeCodexRateLimitStatus` (report-core) stays the
   validation of the windows.
9. **The backfill takes the shared list, restricted to the active `sessions`
   directory and to what its byte-range reader can address** (as plan 130 left
   it). `archived_sessions` stays out: source event keys contain the physical
   directory (`LC/codex-quota-history.ts:217`; plan 130 decision 12 keeps
   `<same directory>/<stem>.jsonl:<offset>`), Codex moves a file when it
   archives it, and the store dedups on the exact key, else only against the
   latest observation within 30 min (`packages/usage-store/src/provider-quota-store.ts:388-410`),
   so an archived, already imported rollout would be re-inserted. No ADR change.
10. **Make `readFileMetadata` and `readTextRange` required on
    `LocalHistoryStorage`** and implement them in `TestMemoryStorage`; delete
    the fallbacks in `LC/codex-quota-history.ts:18-31` and the optional call in
    `LC/claude-desktop-sessions.ts:122`. Done in packet E (first user), reused by F.
11. **No store schema change, no new collection source, no new public package
    export without a stated reason.** A new LM module needs an `exports` entry
    in `packages/local-machine/package.json`; the PR says why no existing module
    fits (for Claude, `claude-session-analysis.ts` is extended rather than a
    new file added, see packet A).
12. **Two planes (ADR 0009) are untouched**: nothing here opens the usage
    store; LM readers stay read-only.
13. **Every packet that rewrites stored rows or bumps a collector cache version
    (A, C1, F) adds a dated section to `docs/local-store-upgrade.md`** in the
    style of `:370-381` (what changes, that the first collection re-reads the
    history once, "Back up both stores before restarting the engine with this
    change"). Its done criteria include the operator backup step: the
    operator, not the executor, backs up the stores under `$HOME/.config/ai-usage`
    before the first engine start on that change.

## Findings re-checked and dropped

- **PERF-05, second half** ("pass the stored transcript path through the
  detail anchor" to avoid walking the projects tree): dropped. It contradicts
  `docs/architecture.md:663-665` (paths are never anchor fields). The walk
  (`LM/claude-session-analysis.ts:19-86`) runs once per drawer open and is
  bounded by `HISTORY_SCAN_MAX_FILES`; nothing was measured that justifies
  amending that rule.
- **ARCH-13, "the emitted-row-wins rule is written four times"**: corrected,
  see design decision 7.
- **ARCH-14, "one rule change touched 19 files"** (commit `0c2d8230`): not
  re-verified and not needed by any step.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast static check | `bun run check` | exit 0 |
| Lint (incl. package boundaries, public exports) | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| All package tests | `bun run test` | exit 0 |
| One package | `bun run --cwd packages/local-collectors test` (also `packages/local-machine`, `packages/usage-engine-runtime`, `packages/report-core`) | exit 0 |
| One test file | `cd packages/local-collectors && bun test src/claude-history.test.ts` (same form in other packages) | all pass |
| Full gate | `bun run verify` | exit 0 |
| Browser regressions (packets A, C1 only, coverage labels) | `bun run test:e2e` | exit 0 |

Tooling pitfalls: inside `.claude/worktrees/*`, `bun run check` inspects 0
files and reports success (until plan 140 lands), so run gates from the main
checkout or a worktree outside `.claude/`. Agent shells may lack `node`; the
repo expects Bun. The e2e stack uses fixed ports shared by all worktrees: never
run two e2e suites at once.

## Git workflow

- One branch per packet: `refactor/collection-single-result` (D),
  `refactor/claude-session-reading` (A), `refactor/opencode-claim-rule` (B),
  `refactor/codex-rollout-list-for-quota` (E), `refactor/codex-session-reading`
  (C1), `refactor/codex-session-facts-immutable` (C2),
  `refactor/collection-cache-contract` (F).
- Conventional commits in the log's style, e.g.
  `refactor(collectors): return one complete result per harness adapter`,
  `fix(local-machine): read Codex detail lines with the collection bound`.
- Stage explicit paths only (`git add <path> …`), never `git add -A`: parallel
  sessions share the worktree. Do not commit unless the operator asked; never
  push or open a PR; no AI or agent attribution anywhere.

---

## Packet D — One complete result per adapter; delete the multi-harness collection (ARCH-13)

**Files in scope**: `LC/collectors/index.ts`, `LC/collectors/claude.ts`,
`LC/collectors/codex.ts`, `LC/collectors/opencode.ts`, `LC/collectors/cursor.ts`,
`LC/rtk-enrichment.ts`, `LC/index.ts` (re-exports only),
`ER/source-adapters.ts` (only `collectHarness` `:362-368` and the retention
block `:763-767` and their imports), and the test files listed under
"One result per pass" above.

**Behaviour change**: none in production. Claude retention warnings move from
an engine call into the Claude result; their text is unchanged.

### Step D1: Interface proposal (operator gate)

Recommended interface, to write as the execution note:

```ts
// LC/collectors/index.ts
export interface HarnessAdapter {
  collectResult: Effect.Effect<HarnessAdapterCollection, LocalHistoryError, LocalHistoryStorageService>;
  createIncrementalCollector?: () => IncrementalHarnessCollector;
  metadata: HarnessMetadata;
}
```

`HarnessAdapterCollection` (`:37-56`) stays the one pass result. Kept exports:
`HARNESS_ADAPTERS`, `selectedHarnessAdapters`, `HarnessSelection` (the engine
uses them at `ER/source-adapters.ts:279,340,2356,2467`),
`IncrementalHarnessCollector`, `HarnessAdapterCollection`. Deleted: everything
in "No production caller" above, `stripCollectorMetadata` if nothing else
imports it, and the `collectClaudeRetentionWarnings` re-export once the engine
no longer needs it. Deletion test: removing them changes no production
behaviour (grep-proven); `HarnessAdapter` itself stays because removing it would
push four-way dispatch into the engine. Test seam: the adapter's
`collectResult` for collector behaviour, `createSessionSource` for composition.

**Verify**: the note exists at the end of this file; STOP until the operator
approves.

### Step D2: Move the retention notice into the Claude result

In `collectClaudeResult` (`LC/collectors/claude.ts:806`), append the warnings of
`collectClaudeRetentionWarnings` (`:409`) to the returned `warnings`, computed
on every pass outside any cache. Delete the engine block
`ER/source-adapters.ts:763-767` and drop `retentionWarnings` from the
`sanitizeSourceWarnings` list (`:791-795`).

**Verify**: `cd packages/usage-engine-runtime && bun test src/source-adapters.test.ts` → pass;
add one test there (model after the existing `createSessionSource` tests in
that file) proving a Claude session source pass over a `TestMemoryStorage` home
with `cleanupPeriodDays` unset reports the retention warning once.

### Step D3: Make `collectResult` required and delete `collect`

Remove `collect` from the four adapter entries (`LC/collectors/index.ts:118-128`
and the Cursor branch `:139-143`) and the engine fallback
(`ER/source-adapters.ts:362-368`: call `adapter.collectResult` directly).
Delete `collectClaude`, `collectCodex`, `collectOpenCode`, `collectCursor`.
Migrate their test call sites to the `...Result` effect, mapping `.rows` in a
local test helper.

**Verify**: `bun run typecheck` → exit 0;
`rg -n "collectClaude\b|collectCodex\b|collectOpenCode\b|collectCursor\b|adapter\.collect\b" packages`
→ no match.

### Step D4: Delete the orchestrator and the row-level RTK join, moving tests

1. For each test in `LC/db-collectors.test.ts`,
   `LC/skill-observation-collection.integration.test.ts` and
   `ER/skill-observation-chain.integration.test.ts` that calls
   `collectSelectedHarnessResults`/`Rows`: rewrite it against
   `HARNESS_ADAPTERS[key].collectResult` (collector facts: rows, warnings,
   observations, retirements) or against `createSessionSource` over a
   disposable store (composition: what reaches the store). Assertions on the
   orchestrator-only fields `status`, `observability`, `durationMs` are deleted,
   naming the covering test: observability is enforced by
   `packages/usage-store/src/skill-observation-store.ts` and its tests.
2. In `LC/rtk-enrichment.test.ts`, delete the cases that enter through
   `enrichCollectorRowsWithRtkSavings`; keep or add cases for
   `matchRtkSavingsWindows`/`rtkRowWindow`, which production uses. If a deleted
   case covered a matching rule no remaining test covers, re-express it on
   `matchRtkSavingsWindows`.
3. Delete the orchestrator code and the two RTK functions.

**Verify**: `rg -n "collectSelectedHarness|enrichCollectorRowsWithRtkSavings|HarnessCollectionResult|SelectedHarnessCollectionResult" packages apps tools`
→ no match; `bun run --cwd packages/local-collectors test` and
`bun run --cwd packages/usage-engine-runtime test` → pass;
`bun run lint` → exit 0 (public-exports checker included).

**Done criteria (D)**: the greps above return nothing; `HarnessAdapter` has no
`collect` field; `ER/source-adapters.ts` no longer imports
`collectClaudeRetentionWarnings`; `bun run verify` → exit 0. If plan 144 already
deleted some of these symbols, skip those deletions and say so in the note.

---

## Packet A — Claude Session reading module (ARCH-12 Claude, A3, PERF-05)

**Files in scope**: `LM/claude-session-analysis.ts` (becomes the reading
module), `LM/claude-session-facts.ts` (only the `sourcePathRepository` rule at
the VCS step, `:1843-1871`), `LC/collectors/claude.ts`,
`LC/collectors/claude-cache.ts` (created by plan 130 A1),
`docs/local-store-upgrade.md` (design decision 13),
`packages/report-core/src/session-detail.ts` (two
coverage reasons), `apps/web/src/lib/features/sessions/detail/rounds-model.ts`
(two labels), tests: `LM/claude-session-facts.test.ts`,
`LC/claude-history.test.ts`, `LC/claude-collector-cache.test.ts`,
`LC/claude-collector-attribution.test.ts`,
`apps/web/src/lib/features/sessions/detail/rounds-model.test.ts`.

**Intended row changes** (operator decision 2): Claude Usage rows gain
sidecar-proven Child-session links; fewer parents carry "lineage incomplete".
Token, cost, turn and call totals must not change. Workflow children reach
`detailFacts.children` only (their interaction has `agentId = null`,
`LM/claude-session-facts.ts:1688-1699,1739-1743`), while the collector derives
declared children from spawn interactions alone (`LC/collectors/claude.ts:563-571`):
derive `declaredChildSourceSessionIds` from `detailFacts.children` instead, or
the "lineage incomplete" mark disappears while the children stay unlinked.

### Step A1: Characterization tests first

In `LC/claude-history.test.ts` (model after `:230-259`), add fixtures
(synthetic records only; reuse plan 142's Claude sample if it landed). Fixture 1
uses a real temporary home with a `.git` directory, as `makeHome`
(`LC/claude-history.test.ts:26`) does, because repository resolution stats the
real disk (`LM/local-git.ts:116-124`); fixtures 2–4 may use `TestMemoryStorage`:

1. a plain transcript file in a git checkout (parse result with repository);
2. a parent whose Workflow spawn result is absent but whose sidecar
   `subagents/workflows/<run>/agent-<id>.meta.json` names the child;
3. a sub-agent file copied under two parents (one a prefix of the other);
4. a transcript file with one unparseable line (collection counts it today,
   analysis drops it). Oversized-line loss is not built as a unit fixture
   (32 MiB lines are too large); the storage-level count is already covered in
   `LM/local-history.test.ts`, and step A4 only has to prove the count is
   carried from `readLines` to the reading's `oversizedLines`, which a fake
   storage returning a fixed `oversizedLines` can show.

For each, assert today's collected row and today's analysis projection, and
mark with a comment the assertions that A is expected to change (fixtures 2
and 3). Run them green on unchanged code first.

**Verify**: `cd packages/local-collectors && bun test src/claude-history.test.ts` → pass on unchanged code.

### Step A2: Interface proposal (operator gate)

Recommended shape, extending `LM/claude-session-analysis.ts` (it already owns
sidecar reading and the transcript read):

```ts
export interface ClaudeSessionReading {
  readonly parse: ClaudeTranscriptParseResult;      // one parse, repository resolved inside
  readonly skillExtraction: SkillObservationExtraction;
  readonly lines: number;
  readonly unparseableLines: number;
  readonly oversizedLines: number;
  readonly sidecars: { readonly fingerprint: string; readonly unreadable: number };
}
export const readClaudeSessionFile: (
  filePath: string,
  options: { readonly resolveRepository: (sourcePath: string | null) => SessionVcsRepository | null },
) => Effect.Effect<ClaudeSessionReading, LocalHistoryError, LocalHistoryStorage>;
export const pickClaudeSessionCopy: <T extends { readonly filePath: string; readonly reading: ClaudeSessionReading }>(
  copies: readonly T[],
) => T | undefined;
```

`readClaudeSessionAnalysis` becomes: find files (tree walk unchanged) →
`readClaudeSessionFile` each copy → `pickClaudeSessionCopy` → projection and
detail, with coverage reasons for loss counts (design decision 3). The
collector's `parseClaudeFile` (`LC/collectors/claude.ts:487-603`) calls
`readClaudeSessionFile` and keeps only the conversion to a Collected session,
the cache and the retirement flag; `selectClaudeTranscripts` (`:779-804`) uses
`pickClaudeSessionCopy`. Deletion test: the collector's own line reading,
double parse and copy ordering vanish; the analysis's own sidecar call and
ambiguity failure vanish.

**Verify**: proposal note exists; STOP until approved.

### Step A3: One parse with an in-parse repository resolver

Apply design decision 5 at `LM/claude-session-facts.ts:1843` (no new field;
in A2's interface, `resolveRepository` is passed as `sourcePathRepository`).
Add a test in `LM/claude-session-facts.test.ts`
proving, for a fixture with two working folders of one clone, that one parse
with the resolver equals today's two-step result (`parse(null)` then
`parse(resolve(sourcePath))`), compared with `toEqual` on the whole facts value.

**Verify**: `cd packages/local-machine && bun test src/claude-session-facts.test.ts` → pass.

### Step A4: Build the reading module and switch both callers

Implement step A2's interface. Apply design decisions 3, 4 and 6. Bump
`CLAUDE_CACHE_VERSION` to its current value + 1 at execution time. Update the
characterization assertions marked in A1 to the new expected values, and add:
for fixtures 1–3, the collected projection equals the analysis projection
(`compareSessionProjectionFacts(...).status === 'matches-report'`); for
fixture 2, the child's Usage row carries the parent as
`source.parentSourceSessionId` (projection facts carry no lineage,
`packages/report-core/src/session-detail.ts:56-64`, so assert on rows).
Write the `docs/local-store-upgrade.md` section (design decision 13).

**Verify**:
- `cd packages/local-collectors && bun test src/claude-history.test.ts src/claude-collector-cache.test.ts src/claude-collector-attribution.test.ts` → pass;
- `rg -n "parseClaudeTranscript\(|parseClaudeSessionFacts\(" packages --glob '!*.test.ts'` → matches only inside `LM/claude-session-facts.ts` and `LM/claude-session-analysis.ts`;
- `rg -n "readLines\(" packages/local-collectors/src/collectors/claude.ts` → no match for transcript reads (the prompt-history fallback may keep its own read; say so in the note).

### Step A5: Cache invalidation by sidecars

In `LC/claude-collector-cache.test.ts`, add: warm pass after adding a sidecar to
an unchanged transcript file re-parses that file and links the child; warm pass
with nothing changed parses nothing (assert through the existing cache-hit
perf counters or by counting reads on a wrapping storage, as the file already
does). Measure the warm-pass cost of the sidecar check: on a temporary home
with 2,000 synthetic transcript files (half with a `subagents` directory),
compare the `aiUsage.collect.claude` perf span of a warm pass before and after
A (median of 5). Above +20 %, STOP and report.

**Verify**: `cd packages/local-collectors && bun test src/claude-collector-cache.test.ts` → pass.

**Done criteria (A)**: all A verifications pass; `bun run verify` → exit 0;
`bun run test:e2e` → exit 0 (labels compile and render); the execution note
lists the row changes observed on the fixtures.

---

## Packet B — OpenCode claim rule once (ARCH-12 OpenCode)

**Files in scope**: `LM/opencode-schema.ts` (owns `openCodeSchemaKinds`; the
rule joins it), `LM/opencode-session-analysis.ts`, `LC/collectors/opencode.ts`,
`LM/opencode-session-analysis.test.ts`, `LC/opencode-session-facts.test.ts`.

**Behaviour change**: none.

### Step B1: Interface proposal (operator gate)

Recommended: in `LM/opencode-schema.ts`

```ts
/** Messages already read from an earlier schema (legacy first, see openCodeSchemaKinds). */
export interface OpenCodeMessageClaims {
  /** Start reading one schema; returns its claim function. */
  readonly beginSchema: () => (messageId: string | null) => boolean;
}
export const createOpenCodeMessageClaims: () => OpenCodeMessageClaims;
```

`beginSchema` folds the previous schema's ids into the claimed set (today done
by hand after each schema loop). Deletion test: both closures and their
bookkeeping vanish.

**Verify**: note exists; STOP until approved.

### Step B2: Replace both closures; fix the docstring

Replace `LC/collectors/opencode.ts:305-327` and
`LM/opencode-session-analysis.ts:582-606` with the shared module. Rewrite the
docstring at `LM/opencode-session-analysis.ts:556-559` to match the code
(legacy tables first; a message present in both schemas is read from its
legacy original). Add a test in `LM/opencode-session-analysis.test.ts` and keep
the existing collector test proving the same message id in both schemas is
counted once by collection and analysis alike (reuse
`LM/testing/opencode-v2-database` fixtures).

**Verify**: `cd packages/local-machine && bun test src/opencode-session-analysis.test.ts` → pass;
`cd packages/local-collectors && bun test src/opencode-session-facts.test.ts src/db-collectors.test.ts` → pass;
`rg -n "claimedMessageIds" packages --glob '!*.test.ts'` → only `LM/opencode-schema.ts`.

**Done criteria (B)**: the above plus `bun run verify` → exit 0.

---

## Packet E — Codex quota readers take the shared list and one decoder (ARCH-15)

**Files in scope**: `LC/codex-quota-history.ts`, `LC/codex-history.ts`
(`findLatestRawCodexRateLimits` only, `:1548-1612`), `LM/internal/codex-history.ts`
(new decoder next to the listing), `LM/local-history.ts` (required methods),
`LM/testing/memory-storage.ts`, `LC/claude-desktop-sessions.ts` (drop the optional
call), tests `LC/codex-quota-history.test.ts`, `LC/codex-history.test.ts`
(latest-quota cases), `LM/local-history.test.ts`.

**Precondition**: plan 130 merged. Re-read `collectCodexRolloutQuotaBatch`: if
130 already switched it to `listCodexRolloutFiles`, step E3 shrinks to the
decoder.

**Behaviour change**: each reader accepts the union of what both accept today
(design decision 8). The backfill's file set does not change (design decision 9).

### Step E1: Interface proposal (operator gate)

Recommended, in `LM/internal/codex-history.ts`:

```ts
export interface CodexRecordedRateLimits { readonly rateLimits: Record<string, unknown>; readonly observedAt: Date }
/** One recorded rate-limit snapshot from one rollout line, or null. Pure, total, widen-only. */
export const decodeCodexRateLimitRecord: (record: unknown) => CodexRecordedRateLimits | null;
```

The backfill takes `listCodexRolloutFiles`, keeps only files under the active
`sessions` directory that its reader can address, and ignores
`archivedWalkFailure` (it reads nothing archived). Source event keys stay
exactly as today (`LC/codex-quota-history.ts:217`, or as plan 130 left them).
The byte cursor stays the backfill's own.

**Verify**: note exists; STOP until approved.

### Step E2: Required storage methods

Make `readFileMetadata` and `readTextRange` required (design decision 10);
implement them in `TestMemoryStorage` with the real adapter's semantics
(`readTextRange` never decompresses; missing file fails with the same
`LocalHistoryError` operation names as the real adapter). Delete the fallbacks.

**Verify**: `cd packages/local-machine && bun test src/local-history.test.ts` → pass (add one memory-adapter case per method); `bun run typecheck` → exit 0.

### Step E3: One list, one decoder

Write decoder tests first (`LM/internal/codex-history-parser.test.ts` or a new
`codex-rate-limits.test.ts` beside it): every shape either reader accepts
today is accepted (type `token_count` with `rate_limits`; `info.rate_limits`;
numeric timestamp; a non-`token_count` payload with `rate_limits`); invalid
timestamps and non-object limits are rejected. Then switch both readers to the
decoder and the backfill to the shared list. Add to `LC/codex-quota-history.test.ts`:
a rollout imported once, then moved by Codex into `archived_sessions`, yields
no new observation on the next batch, and every source event key of an
unchanged active rollout equals the key before E; a `.zst` rollout is handled
as plan 130 left it.

**Verify**: `cd packages/local-collectors && bun test src/codex-quota-history.test.ts src/codex-history.test.ts` → pass;
`rg -n "walkFiles\(" packages/local-collectors/src/codex-quota-history.ts` → no match;
`rg -n "rate_limits" packages --glob '!*.test.ts' --glob '!**/node_modules/**'` → no match in `LC/codex-quota-history.ts` or `LC/codex-history.ts`.

**Done criteria (E)**: the above; `bun run verify` → exit 0.

---

## Packet C1 — Codex Session reading module: one budget set, one rollout choice, one metadata read, one ownership decision (ARCH-12 Codex, A2)

**Files in scope**: `LM/codex-session-analysis.ts`, `LM/internal/codex-history.ts`,
a new `LM/codex-session-reading.ts` if the proposal needs one (reason: both
existing files carry `legacy, plan 127` size suppressions or are the detail
entry point), `LC/codex-history.ts`, `packages/local-machine/package.json`
(export), `packages/report-core/src/session-detail.ts` and
`apps/web/src/lib/features/sessions/detail/rounds-model.ts` (coverage reasons,
if packet A did not already add them), `docs/architecture.md:410-422,445-447`,
`docs/local-store-upgrade.md` (design decision 13), tests `LC/codex-history.test.ts`, `LC/codex-incremental-collection.test.ts`,
`LM/internal/codex-history-parser.test.ts`.

**Intended row changes** (operator decision 2): rows of Session ids carried by
two rollouts may switch to the larger-counter reading. The detail now reads
lines up to 32 MiB and reports dropped lines and state-database failures.

### Step C1.1: Characterization tests first

In `LC/codex-history.test.ts` (model after `:1114-1126`), one fixture each on
`TestMemoryStorage`: plain rollout; `.jsonl.zst` rollout; resumed thread (two
rollouts, one Session id, the earlier one with the larger counter); forked
child; sidecar-only Child session (state database edge only); archived
rollout. For each assert today's Usage row, today's analysis projection and
their comparison status. Mark the assertions C1 is expected to change (the
resumed-thread fixture). Green on unchanged code.

**Verify**: `cd packages/local-collectors && bun test src/codex-history.test.ts` → pass.

### Step C1.2: Interface proposal (operator gate)

Recommended shape (all in LM, no cache):

```ts
export interface CodexRolloutReading {
  readonly session: CodexSession;           // C2 makes this immutable
  readonly path: string;                    // resolved read path (cache admission, LC/codex-history.ts:876)
  readonly bytes: number;
  readonly lines: number;
  readonly parsedLines: number;
  readonly skippedLines: number;
  readonly rejectedMetricRecords: number;
  readonly parseMs: number;
  readonly oversizedLines: number;
  readonly malformedLines: number;
  /** Present only with captureDetail: what the detail calls today as parser.analysis (codex-session-analysis.ts:236). */
  readonly analysis?: (ownership: CodexUsageOwnership, links?: CodexChildLinks) => LocalSessionAnalysis;
}
export const readCodexRollout: (filePath: string, options: { readonly captureDetail: boolean; readonly maxBytes?: number })
  => Effect.Effect<CodexRolloutReading, LocalHistoryError, LocalHistoryStorage>;
export const pickCodexReading: <T extends { readonly filePath: string; readonly session: CodexSession }>(readings: readonly T[]) => T | undefined;
export const readCodexThreadMetadata: Effect.Effect<{ failure: LocalHistoryError | null; metadata: ReadonlyMap<string, CodexThreadMetadata> }, LocalHistoryError, LocalHistoryStorage>;
export const decideCodexUsageOwnership: (session: CodexSession, byId: ReadonlyMap<string, CodexSession>, isUnreadable: (id: string) => boolean) => CodexUsageOwnership | 'deferred';
```

`readCodexThreadMetadata` moves from `LC/codex-history.ts:239-313` with its
retry; the detail uses a per-id variant built on the same retry. Collection
keeps the cache, the resident index (`LC/codex-history.ts:142-164`) and the
conversion; it calls `readCodexRollout` on a cache miss. Deletion test: the
detail's own index, budgets, metadata swallowing and ownership walk vanish;
`codexSessionsById` and `lastEmittedCodexSessions` collapse into
`pickCodexReading`.

**Verify**: note exists; STOP until approved.

### Step C1.3: Implement and switch both readers

Apply design decisions 2, 3, 4. Update the marked characterization assertions;
add for every fixture: collected projection equals analysis projection. Bump
`CODEX_SESSION_CACHE_VERSION` only if a cached session's content changes
(choice of rollout happens after the cache, so probably not; say which in the
note). Update `docs/architecture.md:445-447` to say selection, budgets, side
inputs and ownership have one owner per Harness. Write the
`docs/local-store-upgrade.md` section (design decision 13).

Measure decision 2's drawer cost before keeping it: in a Bun script outside the
repository tree, call `readLocalSessionAnalysis` on a synthetic 512 MiB plain
rollout (many 1 MiB lines) in a temporary home; record wall time and peak RSS
growth in the execution note. Threshold: ≤ 10 s and ≤ 256 MiB RSS growth keeps
decision 2; above it, apply decision 2's fallback (128 MiB target budget,
`record-budget` coverage) and record it.

**Verify**:
- `cd packages/local-collectors && bun test src/codex-history.test.ts src/codex-incremental-collection.test.ts` → pass;
- `rg -n "CODEX_DETAIL_MAX_LINE_BYTES|maxLineBytes: 8" packages` → no match;
- `rg -n "Effect.catch\(\(\) => Effect.succeed\(null\)\)" packages/local-machine/src/codex-session-analysis.ts` → no match.

**Done criteria (C1)**: the above; `bun run verify` → exit 0; `bun run test:e2e` → exit 0.

---

## Packet C2 — Immutable Codex Session facts owned by LM (ARCH-12 Codex, second half)

**Files in scope**: `LM/internal/codex-history.ts`, `LM/codex-session-reading.ts`
(or wherever C1 put the module), `LC/codex-history.ts`,
`LC/codex-quota-history.ts` (its decoder import from packet E moves to the
public module), `LM/package.json` exports, tests `LC/codex-history.test.ts`, `LM/internal/codex-history-parser.test.ts`.

**Behaviour change**: none (byte-identical rows and detail on every C1 fixture).

### Step C2.1: Interface proposal (operator gate)

Recommended: `CodexSession` becomes `Readonly` deep (arrays `readonly`, dates
not mutated); `mergeMetadata` (`LM/internal/codex-history.ts`, around
`:2014-2041`) returns a new session; the collector stops writing fields after
`finish()` (`LC/codex-history.ts:864`). `cloneCodexSession`
(`LC/codex-history.ts:315-354`) is deleted if no mutation remains. LC imports
only the reading module's public names; the `./internal/codex-history` export
is removed from `packages/local-machine/package.json` if nothing outside LM
imports it afterwards (LM's own tests import by relative path).

### Step C2.2: Implement; move parser tests to LM

Move the parser- and analysis-level cases of `LC/codex-history.test.ts` that do
not involve the collector cache into an LM test file next to the reading
module (replace, do not duplicate: delete each moved case from LC).

**Verify**: `rg -n "@ai-usage/local-machine/internal/codex-history" packages apps` → no match outside LM;
`rg -n "cloneCodexSession" packages` → no match;
`bun run --cwd packages/local-machine test` and `bun run --cwd packages/local-collectors test` → pass;
`bun run verify` → exit 0.

---

## Packet F — One collection cache entry contract (ARCH-14)

**Files in scope**: `LC/collector-cache.ts`, the cache halves of
`LC/collectors/claude.ts`, `LC/collectors/opencode.ts`, `LC/collectors/cursor.ts`,
`LC/codex-history.ts`, `LC/collectors/claude-cache.ts` (plan 130 A1),
`LM/local-history.ts` (only if F0 extends the metadata), `LM/testing/memory-storage.ts`,
`docs/local-store-upgrade.md`, tests
`LC/collector-cache.test.ts` (replaced), `LC/claude-collector-cache.test.ts`,
`LC/codex-work-cache.test.ts`, `LC/codex-incremental-collection.test.ts`,
`LC/db-collectors.integration.test.ts`.

**Do not touch**: the Codex SQLite file's mode and the `bun:sqlite` import
location (plan 136 owns K23/K26); the cache keys of ADR 0047 decision 5.

### Step F0: Inventory and decision (operator decision 3)

Write in the execution note, per collector: what an entry stores, what it
fails to store (Cursor: rows attributed during a failed workspace read are not
cached, `cursor.ts:573-578`), the fingerprint, the validity rule, and the
hand-run protocol lines. The fingerprint must not weaken today's: database
inputs compare dev, ino, size, mtime and the `-wal` file's identity
(`LC/collector-cache.ts:310-344,495-505`), while `readFileMetadata` returns size
and mtime only (`LM/local-history.ts:242-247`). Either extend
`LocalHistoryFileMetadata` with `dev` and `ino` (and read `-wal` through it), or
keep `dbStat` for databases. Propose the contract:

```ts
export interface CollectionCacheEntry<Reading> {
  readonly fingerprint: string;        // no weaker than today's (see above)
  readonly parserGeneration: number;
  readonly reading: Reading;           // everything the read returned: rows, loss counts, retirements, warnings
}
// A read returns { reading, cacheable: boolean }; an uncacheable read is served but never stored.
export interface CollectionCache<Reading> {
  /** "reuse or read": returns the cached reading when the input is unchanged before and after the read. */
  readonly resolve: (input: string, read: Effect.Effect<Reading, LocalHistoryError, LocalHistoryStorage>) => Effect.Effect<Reading, LocalHistoryError, LocalHistoryStorage>;
  readonly prune: (liveInputs: ReadonlySet<string>) => void;
}
```

with a persistence seam (file adapter for JSON layouts, the existing SQLite for
Codex, a memory adapter for tests). STOP for the go/no-go.

### Step F1: Warm-equals-cold tests through the collectors

For each Harness, on `TestMemoryStorage` with the memory cache adapter: a warm
pass returns exactly the cold pass's result (rows, warnings, observations,
retirements, loss counts), and a changed input is re-read. These replace the
helper-level `LC/collector-cache.test.ts` cases (delete each replaced case).

### Step F2: Implement; collectors call `resolve`

Delete the per-collector protocol code. Keep the Cursor rule as a property of
the reading: a read may declare itself uncacheable (`cacheable: false`), and
Cursor does so when a workspace read failed, because workspace databases are
not in the key (`cursor.ts:573-578`; pinned by
`LC/db-collectors.integration.test.ts:299`). Bump each collector's cache version
to its current value + 1 at execution time, with a comment. Write the
`docs/local-store-upgrade.md` section (design decision 13). Remove the direct
`fs` calls of cache code listed in "Collection cache"; `node:fs` stays only in
the file persistence adapter, in `dbStat`'s replacement (if F0 keeps it) and in
the project-root resolver `LC/collectors/claude.ts:245-252` (a git lookup, not
cache code).

**Verify**: `rg -n "fs\.(existsSync|statSync|lstatSync)" packages/local-collectors/src/collectors packages/local-collectors/src/codex-history.ts`
→ only the project-root resolver in `claude.ts`;
`cd packages/local-collectors && bun test src/db-collectors.integration.test.ts` → pass (workspace-failure test included);
`bun run --cwd packages/local-collectors test` → pass; `bun run verify` → exit 0.

---

## Test plan (all packets)

- Every new test asserts through a seam: the adapter's `collectResult`, the
  engine's `createSessionSource` over a disposable store, the LM reading
  module, or `readLocalSessionAnalysis` (`LM/session-detail.ts:29`). No test
  reads a source file and matches its text; no `.only`/`.skip`.
- Fixtures are synthetic (`TestMemoryStorage`, `LM/testing/harness-home`,
  `LM/testing/opencode-v2-database`); never copy real history.
- The central regression for ARCH-12: for each fixture listed in A1 and C1.1,
  `compareSessionProjectionFacts(collectedProjection, analysis.projection).status === 'matches-report'`.
- Exemplars: `LC/codex-history.test.ts:1114-1126`, `LC/claude-history.test.ts:230-259`,
  `ER/source-adapters.test.ts` for engine-seam tests.

## Done criteria (whole plan)

- [ ] Every packet row in "Packet status" is `DONE` or `REJECTED` with a reason.
- [ ] `bun run verify` exits 0 on the final branch; `bun run test:e2e` exits 0 after A and C1.
- [ ] `rg -n "collectSelectedHarness|enrichCollectorRowsWithRtkSavings|CODEX_DETAIL_MAX_LINE_BYTES|cloneCodexSession" packages apps` → no match.
- [ ] `rg -n "parseClaudeTranscript\(" packages --glob '!*.test.ts'` → only LM.
- [ ] `git status` shows only files listed in the packets' scopes.
- [ ] A, C1 and F each added their `docs/local-store-upgrade.md` section, and
      the execution note records that the operator was told to back up the
      stores before the first engine start on each (design decision 13).
- [ ] `plans/README.md` row for plan 146 updated.

## STOP conditions

- The interface proposal of a packet is not approved, or the operator amends it
  in a way that contradicts a design decision here: implement the amended
  version only after confirming which design decision it replaces.
- A characterization test (A1, C1.1) cannot be written green on unchanged code:
  the current behaviour differs from this plan's description.
- Any token, cost, call or turn total of a Usage row changes on a fixture
  (only lineage fields in A and the chosen rollout in C1 may change).
- A step needs a usage-store schema change, a new collection source, or a
  change to ADR 0089/0090/0091 retirement or ownership rules.
- A step needs a path, prompt or new identity field in the Session analysis
  anchor (contradicts `docs/architecture.md:663-665`).
- Any step would open real history (`$HOME/.claude`, `$HOME/.codex`,
  `$HOME/.local/share/opencode`, `$HOME/.cursor`) or the real usage store.
- A new `legacy, plan 127` suppression would be needed, or a non-test file
  would pass 1,000 lines.
- Plan 129, 130 or 145 changed a cited function in a way this plan does not
  anticipate.

## Maintenance notes

- After this plan a new Harness format rule (budget, file selection, side
  input) belongs in that Harness's LM reading module; a collector change that
  re-reads files itself is a regression of ARCH-12.
- A sixth fact a collector reads must go into the cache entry's `reading`
  (packet F), or warm passes will under-report it.
- Reviewers: check that no loss count became silent (design decision 3), that
  the Claude cache key covers sidecars, and that the copy rules are applied in
  exactly one place per Harness.
- Deferred: the Claude detail's projects-tree walk (see dropped findings); the
  two shell-command tokenizers in LM (`claude-session-facts.ts:1070-1218`,
  `codex-skill-observation.ts:988-1155`), a speculative candidate the audit did
  not rank; reading compressed rollouts in the quota backfill (plan 130, and an
  ADR 0047 amendment if done); adding `archived_sessions` to the backfill,
  which first needs path-independent source event keys and a decision on the
  keys already stored (design decision 9).
- The engine's `changed:` computation (`ER/source-adapters.ts:810-818`) and the
  source execution skeleton are plan 145 (ARCH-07, ARCH-10); this plan does not
  touch them.

## Execution notes

(Append dated notes here: interface proposals, approvals, observed row changes.)

### 2026-12-07 — Packet D: interface decision and execution

Executed on branch `plan-146-db-one-result-per-pass` from `7f0918ea` (main after #142). Packet
status: D DONE (this note stands in for the status table, which stays as planned).

**Drift check.** Every cited symbol still exists with the excerpt's meaning; only line numbers moved:
`collect`/optional `collectResult` at `LC/collectors/index.ts:87-88`, the orchestrator at `:264` and
`:326`, the engine fallback `collectHarness` at `ER/source-adapters.ts:419-426`, the retention call at
`:934-937` and its list entry at `:995`. Plan 144 had deleted none of these symbols.

**Decided interface** (executor, with an independent second opinion as the 2026-12-05 operator
answer requires: a fresh read-only reader on another model reviewed the proposal against the code and
answered "approve with changes"; its changes are folded in below):

```ts
// LC/collectors/index.ts
export interface HarnessAdapter {
  collectResult: Effect.Effect<HarnessAdapterCollection, LocalHistoryError, LocalHistoryStorageService>;
  createIncrementalCollector?: () => IncrementalHarnessCollector;
  metadata: HarnessMetadata;
}
export interface HarnessSelection { cursorCsv?: …; harness: HarnessKey | null; includeCursor: boolean }
```

- `HarnessAdapterCollection` stays the one pass result, every optional field unchanged.
- `HarnessSelection.keepSource` is deleted: only the deleted orchestrator read it.
- Kept exports: `HARNESS_ADAPTERS`, `selectedHarnessAdapters`, `HarnessSelection`, `HarnessAdapter`,
  `IncrementalHarnessCollector`, `HarnessAdapterCollection`.
- Deleted: `collectSelectedHarnessResults`, `collectSelectedHarnessRows`, `collectAdapter`,
  `collectHarnessResult`, `HarnessCollectionResult`, `SelectedHarnessCollectionResult`,
  `HarnessCollectionStatus`; `collectClaude`, `collectCodex`, `collectOpenCode`, `collectCursor`;
  `enrichCollectorRowsWithRtkSavingsResult`, `enrichCollectorRowsWithRtkSavings`,
  `CollectorRowsWithWarnings`, `stripCollectorMetadata`; the `collectClaudeRetentionWarnings`
  re-export, and the function's own export: it is now private to `collectors/claude.ts` and its unit
  tests assert through `collectClaudeResult(...).warnings`.
- Claude retention: `collectClaudeResultWith` reads the settings on every pass, outside the transcript
  cache, and appends the notice LAST in its warnings (after the unknown-record count). The engine
  list it fed was `[...collection.warnings, ...retentionWarnings, ...retirementWarnings, …]`, so the
  sequence `sanitizeSourceWarnings` partitions and caps is identical; `claude.settings` keeps its
  engine-added priority in `source-warnings.ts` (not touched).
- ER: `collectHarness` deleted, `collectSessionSource` calls `adapter.collectResult`; the separate
  retention call and its list entry deleted; the import of `collectClaudeRetentionWarnings` is gone.

**Deletion test.** No production caller of any deleted name (grep over `packages`, `apps`, `tools`);
the engine already called `collectResult` on every adapter, so the `collect` fallback was dead.
`HarnessAdapter` stays: removing it would push a four-way dispatch into the engine.

**Behaviour.** No stored row, cache version or schema changes. Observable differences, all outside
the store: a direct caller of `collectClaudeResult` now receives the retention notice; the settings
read now runs inside the engine span `aiUsage.engine.claude.sessions.collect` (before, it ran right
after it, after an abort check); the orchestrator span `aiUsage.collect.<harness>` no longer exists,
so packet A's warm-pass measurement should read `aiUsage.engine.claude.sessions.collect` or time
`collectClaudeResult` directly. The deleted `collectCursor` failed on a Cursor database read error;
`collectCursorResult`, the only path production used, turns it into a warning — tests that used the
rows-only variant now read `.rows` of the result.

**Tests.** Entry points migrated to `HARNESS_ADAPTERS[key].collectResult`,
`selectedHarnessAdapters(selection)[0].collectResult` (Cursor CSV) or a local `.rows` helper:
`LC/db-collectors.test.ts`, `LC/skill-observation-collection.integration.test.ts`,
`ER/skill-observation-chain.integration.test.ts`, `LC/claude-history.test.ts`,
`LC/codex-history.test.ts`. Orchestrator-only assertions deleted: `status` (each harness's warnings
are asserted instead) and `observability` (re-expressed on the adapter result: Cursor's pass carries
neither `observations` nor `observationCompleteness`, Codex's carries both, which is what the engine
reads; the marker itself is the store's, `usage-store/src/skill-observation-store.ts` and its tests).
`LC/rtk-enrichment.test.ts` now covers `matchRtkSavingsWindows` + `rtkRowWindow` with the same two
cases (narrowest window, missing history). New: `ER/source-adapters.test.ts` "a Claude session pass
reports the retention notice of its collector exactly once" (and none once retention is raised);
`LC/claude-collector-cache.test.ts` "re-reads the retention setting on a warm pass, outside the
transcript cache" (its fixture now seeds `cleanupPeriodDays: 3650` so other cases carry no notice);
`LC/db-collectors.test.ts` "puts the retention notice after every warning of the Claude pass itself".
Engine test adapters lose their `collect` field; the two incremental-only fixtures get a
`collectResult` that dies if ever called.

### 2026-12-07 — Packet B: interface decision and execution

Same branch, after packet D. Packet status: B DONE.

**Drift check.** Both closures still exist with the excerpt's meaning (`LC/collectors/opencode.ts`
`readOpenCodeDatabaseFacts`, `LM/opencode-session-analysis.ts` `readOpenCodeDetailRows`), and the
analysis docstring still said "current schema first" against legacy-first code.

**Decided interface** (the recommended one, unchanged; the same independent second-opinion reader
answered "approve" after checking that no early `continue`/`return` in either schema loop makes the
deferred fold differ from today's end-of-loop fold, and that both callers claim at the same points as
before, the collector before decoding):

```ts
// LM/opencode-schema.ts, beside openCodeSchemaKinds
export interface OpenCodeMessageClaims {
  readonly beginSchema: () => (messageId: string | null) => boolean;
}
export const createOpenCodeMessageClaims: () => OpenCodeMessageClaims;
```

Invariants: one instance per database read, one `beginSchema` per schema in `openCodeSchemaKinds`
order; a null id is always read; an id read by an earlier schema is skipped; any other id is read by
every row of the current schema carrying it. `beginSchema` folds the previous schema's ids before it
returns. No error mode. No new package export entry (`./opencode-schema` is already exported).
Deletion test: both closures, their per-schema sets and the two hand-written folds are gone. The
analysis docstring now says legacy tables first, a message in both schemas read from its legacy
original. ADR 0090's ownership rule is untouched (the foreign-message filter stays where it was).

**Tests.** New `LM/opencode-schema.test.ts`: cross-schema skip, repeated ids within one schema,
null ids, an empty schema and fresh instances. Kept as the behaviour proof: the analysis test
"reads a partially migrated session once per message across both schemas"
(`LM/opencode-session-analysis.test.ts`) and the collection/analysis parity test "keeps report and
detail projection facts identical across the session_v2 and legacy schemas"
(`LC/opencode-session-facts.test.ts`), both green unchanged. The unit test went into a new file next
to its module rather than into `opencode-session-analysis.test.ts`, which already holds the
analysis-level proof. Both `legacy, plan 127` complexity suppressions on the two readers are still
needed (checked by removing each: Biome reports the function again).

### 2026-12-07 — Packet A: interface decision and execution

Executed on branch `plan-146-data-claude-session-reading` from `f9f963c1`. Packet status: A DONE
(this note stands in for the status table, which stays as planned). Packets C1, C2 and F follow on
the same branch; F must fold its Claude cache change into version 28 rather than raise it again.

**Decided interface.** `LM/claude-session-analysis.ts` owns the one Claude reading:

```ts
export interface ClaudeSessionReading extends ClaudeSessionCopy {
  readonly lines: number;
  readonly oversizedLines: number;
  readonly unparseableLines: number;
  readonly parse: ClaudeTranscriptParseResult;
  readonly sidecars: ClaudeSessionSidecars; // childSourceSessionIds, fingerprint, unreadable
  readonly skillExtraction: SkillObservationExtraction;
}
export const readClaudeSessionFile: (
  filePath: string,
  options: { resolveRepository: (sourcePath: string) => SessionVcsRepository | null },
) => Effect.Effect<ClaudeSessionReading, LocalHistoryError, LocalHistoryStorageService>;
export const orderClaudeSessionCopies / pickClaudeSessionCopy; // the one copy rule
export const readClaudeSidecarFingerprint / claudeSidecarFingerprintFrom; // the cache key part
```

The reading lists the session's sidecars, reads the transcript once within the history budgets,
reads the sidecars (an unsafe id, an unreadable or invalid sidecar is counted, never fatal) and
calls `parseClaudeTranscript` once with them; the repository is resolved inside that parse
(`collectClaudeMetadata` takes a resolver, decision 5). The collector and the session detail both
call it; the collector keeps launch evidence (ADR 0111), withholding (ADR 0095) and lineage
reconciliation. The collector's copy ordering now delegates to `orderClaudeSessionCopies`, keyed
from a stored row by `claudeRowCopyUsage`, so one rule picks the copy in both places (a test checks
the key from a parse equals the key from the row). The detail reads every copy and fails when one
cannot be read, instead of reporting the session ambiguous.

Sidecar evidence is weaker than the transcript's: a sidecar links a child only when the child
records no direct parent and no parent declares it, never contradicting stronger evidence. A
sidecar id can sit under several sessions (a copy of a whole session directory), so
a sidecar id named by two parents links neither and raises `claude.lineage-conflict`. Rows carry
`sidecarChildSourceSessionIds` and `sidecarFingerprint` in the cache (version 28); the fingerprint
hashes the sidecars' names, sizes and modification times plus the budget and unreadable counts, and
is checked against the directory listings the newest-files walk already made, so a warm pass lists
nothing twice.

Loss counts: lines too large to read and lines that are not JSON both become the detail's grouping
coverage reason `record-oversized` with the lost-line count. The write scope allowed two reasons,
so unparseable lines fold under it with a broader label; a follow-up should split them into their
own reason. `thread-metadata-unreadable` is added to `sessionDetailCoverageReasons` and labelled,
but no Claude reader emits it: it is reserved for packet C1.

**Second reader.** An independent reader (a different model, read-only) answered "approve with
changes": fail the detail on a copy read failure, restrict declared children to retained ones,
derive the copy key from the row instead of persisting it, and record the sidecar-check cost. All
four were applied. It preferred a third coverage reason for unparseable lines; that is the
follow-up above.

**Row changes on the fixtures** (`LC/claude-history.test.ts`, characterized first, then updated):
a Workflow fan-out child and a Task child whose result was not recorded gain their parent, the
parent's `claude.lineage-partial` warning drops to the one child no sidecar names, and its launch
capture becomes complete; a transcript copied under two parents now gives the detail the same
session the report shows instead of an ambiguity failure; a torn line shows in the detail as one
omitted record with `record-oversized`. Token, cost, call and round totals are identical on every
fixture.

**Benchmark** (`collectClaudeResult` timed directly, a temporary real home, 2,000 synthetic root
transcripts, half with a `subagents` directory holding one agent transcript and its sidecar; one cold
pass, then the median of five warm passes; base and branch interleaved, three pairs per variant (five
for the stress one), the table gives their means; load average 8 to 11):

| Variant | Base warm | Branch warm | Change | Base cold | Branch cold |
| --- | --- | --- | --- | --- | --- |
| No Workflow run (the plan's case) | 49.1 ms | 55.3 ms | +13 % | 340 ms | 383 ms |
| One session in fifty with a Workflow run | 48.3 ms | 57.4 ms | +19 % | 317 ms | 432 ms |
| Every such session with a Workflow run (stress) | 67 ms | 99 ms | +48 % (+17 to +109 % per pair, noisy) | 380 ms | 600 ms |

The plan's case stays under the +20 % STOP. The stress variant, where every sub-agent session also
holds a Workflow run directory, exceeds it; the verdict is taken on the plan's case, as the STOP
says. The first version, which listed sidecars through
the storage, cost +50 % on the plan's case; replaying the walk's listings brought it down.

**Census before the first start** (a read-only copy of the usage store, deleted afterwards, and the
names and sizes of the Claude history files, never their content): it measured the parent links,
partial coverage rows, spawn edges without a child, and how sidecars and Workflow runs are spread,
so the first start's effects in the upgrade section could be judged. A session past the sidecar or run budget is counted by
the fingerprint.

**Kept as is.** The prompt-history fallback in `LC/collectors/claude.ts` still reads its own lines:
it reads `history.jsonl`, not a transcript.

**Operator.** Back up the usage store before the first start (`docs/local-store-upgrade.md`,
"Claude sub-agent sidecars"); the start re-reads every Claude transcript once and rewrites the
rows whose lineage changes.

**Review round 1 (2026-12-07).** Two independent reviews led to four changes. (1)
`collectors/claude.ts` had reached 1,021 lines, past the packet's limit of 1,000 (Biome's count
leaves out comment lines, so `check` stayed green); the walked-listings storage moved to
`claude-cache.ts`, next to the cache hit it serves, and `claude.ts` is now 949 lines. (2) A reviewer
re-measured the warm pass at about +26 % on the plan's case. A cache hit whose sidecar directories
the walk listed is now answered without an Effect per file; a session with one copy skips the copy
key, a parent without sidecar children skips the sidecar lineage pass, and the sidecar check builds
no path it does not read. Re-measured on the same synthetic home under machine load 9 to 25, base and
branch alternated in one process (50 to 60 rounds, median of the warm passes after the fifth): +10 to
+16 % on the plan's case (the code before the fix gave +18 to +19 % in the same runs), +13 to +17 %
with Workflow runs in one session in fifty, +15 % with a Workflow run in every sub-agent session
(previously +48 %). Separate processes, five warm passes each, 8 to 10 rounds pinned to the
performance cores: +22 %, +17 % and -2 % on three series, so the margin under +20 % is thin and
depends on load. (3) Collection now counts a sidecar it cannot read, or one past the budget, against
the parent's launch capture, as the detail did. So a coverage row can also turn partial, and
`claude.lineage-partial`, `claude.lineage-unresolved` and `claude.lineage-conflict` can appear; only a
launch matched by a sidecar's `toolUseId` gains a launch edge. The upgrade section says so, and two
fixtures pin it with usage unchanged. (4) The sidecar-declarations docstring now matches the conflict
it raises.

### 2026-12-07 — Packet C1: interface decision and execution

Executed on branch `plan-146-c1-codex-session-reading`, cut from the data branch at `92d1215b` (packet A
plus main `7df7484b`). Packet status: C1 DONE (this note stands in for the status table, which stays as
planned). Packets C2 and F follow on the same branch.

**Drift check.** Every cited symbol exists with the excerpt's meaning; only lines moved:
`CODEX_DETAIL_MAX_LINE_BYTES` and the 128 MiB total (`LM/codex-session-analysis.ts:51-53`), the detail's
index and first-match loop (`:112-171`), its four swallows (`:95`, `:110`, `:211`, `:246`) and ownership
walk (`:193-235`); `readCodexThreadMetadata` with its retry (`LC/codex-history.ts:257-328`),
`codexSessionsById` (`:1393`, strict `<`), `lastEmittedCodexSessions` (`:1490`). Packet E had already
shared the rollout list and the rate-limit decoder, and packet A had added both coverage reasons.

**Decided interface.** A new module `LM/codex-session-reading.ts`, exported as
`@ai-usage/local-machine/codex-session-reading`: `LM/internal/codex-history.ts` carries a file-wide size
suppression and must not grow, and `LM/codex-session-analysis.ts` is the detail entry point, so neither
fits (design decision 11).

```ts
export interface CodexRolloutReading {
  readonly filePath: string;   // the listed path, the copy rule's tie key
  readonly path: string;       // where it was read (after compression or archiving): cache admission
  readonly session: CodexSession; // finished, oversizedLines set, no thread metadata merged
  readonly bytes, lines, parsedLines, skippedLines, rejectedMetricRecords, parseMs, oversizedLines, malformedLines: number;
  readonly analysis: ((ownership: CodexUsageOwnership, links?: CodexChildLinks) => LocalSessionAnalysis | null) | null; // captureDetail only
}
export const readCodexRollout: (filePath: string, options: { captureDetail: boolean; maxBytes?: number })
  => Effect.Effect<CodexRolloutReading, LocalHistoryError, LocalHistoryStorage>;
export const pickCodexReading: <T extends { filePath: string; session: CodexSession }>(readings: readonly T[]) => T | undefined;
export const pickCodexReadingsById: <T extends { filePath: string; session: CodexSession }>(readings: Iterable<T>) => Map<string, T>;
export type CodexStateDatabase = { kind: 'absent' } | { kind: 'unreadable'; failure: LocalHistoryError } | { kind: 'open'; database: LocalHistoryDatabase };
export const withCodexStateDatabase: <A, E, R>(use: (state: CodexStateDatabase) => Effect.Effect<A, E, R>) => Effect.Effect<A, E, R | LocalHistoryStorage>;
export const readCodexThreadMetadata: Effect.Effect<CodexThreadMetadataRead, never, LocalHistoryStorage>; // collection: { failure, metadata }
export const readCodexThreadMetadataForId: (database, sessionId) => Effect.Effect<CodexThreadMetadata | null, LocalHistoryError>;
export const readCodexChildLinks: (database, sessionId) => Effect.Effect<CodexChildLinks, LocalHistoryError>;
export const codexChildLinksUnreadable: () => CodexChildLinks; // 'thread-metadata-unreadable', status 'unavailable'
export const decideCodexUsageOwnership: (session, byId, isUnreadable) => 'deferred' | 'root' | 'session';
```

- `readCodexRollout` reads with `HISTORY_JSONL_MAX_BYTES` and `HISTORY_LINE_MAX_BYTES` (the storage
  defaults collection already used); only the detail's ancestors pass a smaller total. Its `analysis`
  adds the read's oversized and malformed lines to the grouping coverage as `record-oversized` (packet
  A's rule).
- The copy rule: the larger `maxTotal`, then the later rollout stem (the file name without `.jsonl` or
  `.jsonl.zst`), then the whole path; an imported transcript (ADR 0091) is never a copy. Order
  independent.
- `withCodexStateDatabase` opens with the collector's retry (three attempts, 100 ms apart, on
  `sqlite.identityChanged` only). `openDatabase` is the only place that raises it, so retrying the open
  equals today's retry of the whole read. An absent database stays "no metadata"; a database that
  exists but fails to open or to answer a query is a typed failure: collection's warning as before,
  and in the detail `childDiscovery` says `thread-metadata-unreadable` instead of
  `harness-no-child-evidence` (`codex-session-analysis.ts`, `codexDetailMetadata().childLinks`).
- `decideCodexUsageOwnership` is the one decision: `deferred` (collection leaves the session out, the
  detail says `unknown`), else `root`, else `session`.

Collection keeps the cache, the resident index, the withholding (ADR 0095), the retirement of imports
(ADR 0091) and the conversion, and calls `readCodexRollout` on a cache miss. Pass sessions carry their
listed file; `pickCodexReadingsById` gives the ownership map, and only the picked copy of an id is
emitted (`codexSessionsById` and `lastEmittedCodexSessions` are deleted). Observations, work
observations, children and metric warnings still use every copy, as before. `ownershipDeferredSessions`
now counts one copy per id. The detail reads every listed copy of its session at collection budgets
(a copy that fails to read fails the detail, as packet A decided for Claude), picks with the same rule,
reads ancestors the same way within 128 MiB that start after the session itself, and decides ownership
with the shared function. The collector keeps the outer perf span `aiUsage.collect.codex.threadMetadata`;
the inner `.open`, `.threads` and `.edges` spans are gone (no test read them).

**Second reader.** A fresh read-only reader on another model (Claude Sonnet) answered "approve with
changes". Applied: (1) imported transcripts are excluded inside the copy rule, so the detail cannot pick
an import that collection drops; (2, Q2) ties break on the rollout stem, not the whole path, because
archiving moves a file to `archived_sessions` (which sorts before `sessions`) and compression changes
its suffix, and either would have switched an equal-counter row once; this reads design decision 4's
"sorted path order" as the order of rollout names; (4) the picked copy is checked before withholding and
deferral, and the count change is stated; (5) the cached copy is still cloned before the metadata
merge (probe below); (Q3) a database the detail cannot read does not make ownership `unknown`: both
readers decide on the rollouts, as collection already does when it warns. Not applied: (2) restricting
copies to files whose name carries the id would change which copy collection keeps, a row change
operator decision 2 does not cover; the residual below describes the case it would address; (3) a separate
`record-budget` reason for an ancestor past the detail budget: the projection is then `unknown`, which
the product shows as "cannot compare", so the loss is visible; the coverage model has no lineage fact
for it.

**Row changes on the fixtures** (`LC/codex-history.test.ts`, characterized first on unchanged code,
then updated): resumed thread (earlier rollout with the larger counter) goes from 120 in, 60 out, one
turn ("differs from report") to 360 in, 180 out, two turns, "matches report"; equal counters go from the
copy `a` (one turn) to `b` (two turns), tokens and cost unchanged. Plain, compressed, archived, forked
child and a child only the state database links keep every total. Every fixture compares
`matches-report`. Also pinned: the choice survives archiving and compression of one copy; an import
beside a native copy with no usage; lost lines in the detail's grouping coverage; a session past the
former 128 MiB detail budget; the retry, an unopenable and an unqueryable state database; a complete,
an incremental and a repeated pass emit the same copy while one copy changes (`LC/codex-incremental-collection.test.ts`).
Two older tests encoded the old behaviour and were updated: the incremental test that expected the
later copy, and the lineage-budget test (the root now exceeds the 128 MiB ancestor budget on its own).

**Drawer cost of decision 2** (`readLocalSessionAnalysis`, a synthetic 537 MB plain rollout of 1 MiB lines
in a temporary home, a separate Bun process, RSS sampled every 5 ms, three runs each, machine load 10):
half the lines parsed, 384 to 398 ms and 155 to 198 MiB RSS growth; every line parsed, 428 to 437 ms
and 179 to 209 MiB. Under 10 s and 256 MiB: decision 2 kept, no fallback.

**Cache.** `CODEX_SESSION_CACHE_VERSION` stays 30: the choice of copy, the metadata merge and the
ownership decision happen after the cache, and the read keeps its budgets. Probe (a synthetic real home,
eight rollouts: plain, compressed, archived, resumed, child, equal counters): the base wrote the cache,
then the head ran on the same home; every cache row, `updated_at` included, stayed byte-identical (all
hits, nothing rewritten), and on a fresh home the head writes the same `session_json` as the base.

**Census before the first start** (run on a read-only copy of the usage store and of the Codex
collector cache, both deleted afterwards): no stored Codex row is expected to change under the new
rule. Residual: a session can have a copy whose file name does not carry its id (the id is only in
the parsed rollout); the detail, which finds copies by file name, cannot read such a copy (as before
C1). Reading every rollout per drawer click was not considered, and a follow-up should decide whether
such a file is a copy at all.

**Operator.** Back up the usage store before the first start on this change
(`docs/local-store-upgrade.md`, "Claude sub-agent sidecars", point 4 and Rollback).

**Review fixes, round 1.** (1) The detail held the parsed detail of every copy until the pick, so its
memory grew with the number of copies: with several listed copies it now reads each for its counter
alone, picks, and reads only the kept copy again with every line (one listed copy is still read once).
Re-measured with the bench above, every line parsed, three runs each: two equal copies of 1,000 MiB
went from 3.9 to 4.2 s and 412 to 418 MiB RSS growth before the fix to 2.0 to 2.4 s and 230 to 260 MiB
after it, which is what one 1,000 MiB copy alone costs (1.7 to 1.9 s, 212 to 255 MiB); two copies of
512 MiB: 1.3 to 1.8 s, 155 to 161 MiB. At the plan's 512 MiB size decision 2 stays well within its
bounds; at the 1 GiB per-file collection bound one copy already sits at the 256 MiB line, whatever the
number of copies. (2) A session whose other copy the file budget left out now fails the detail with the
list's failure, as collection holds its row back (ADR 0095), instead of showing the listed copy.
(3) A child session of an id with equal copies follows its parent's kept copy for subscription and
ownership, so its row may change once too (fixture added; the upgrade document says so). (4) The
detail's per-line bound is now pinned by a test.

### 2026-12-07 — Packet F, first half (F0 for all four collectors; F1 and F2 for Claude, OpenCode, Cursor)

Executed on branch `plan-146-f-collection-cache-contract` from `92d1215b` (the data branch after packet A
and main `7df7484b`). Codex moves onto the contract in a second item (Fb) after packet C2, because only
its cache shares files with C1 and C2. Packet status: F half done (this note stands in for the status
table, which stays as planned).

**Drift.** The plan's citations of the Claude cache in `claude.ts` moved to `LC/collectors/claude-cache.ts`
(packet A extended it: version 28, `fileFingerprint`, the sidecar fingerprint, `WalkedListings`); the
shared DB-row cache is `LC/collector-cache.ts`. Packet E had already made `readFileMetadata` and
`readTextRange` required. Meanings unchanged.

**F0 inventory (at `92d1215b`).**

| | Claude | OpenCode | Cursor | Codex (read only) |
|---|---|---|---|---|
| Layout | `claude-cache.json` `{version 28, provider, files: {path: {size, mtimeMs, ...ClaudeFileResult}}}` | `opencode-db-cache.json` `{version 18, entries: {db: {...dbStat, rows, counts, observations, retirements}}}` | `cursor-db-cache.json`, same, version 9 | `codex-session-cache.sqlite` rows + resident index |
| Entry stores | every per-file fact (rows, observations, loss counts, lineage and launch evidence, keys outside the fingerprint) | rows, metric rejects, observations with rejects and truncation, retirements | rows, metric rejects | the parsed Codex session, counts included |
| Fails to store | read failures (retried, by design) | read failures | **the read's warnings** (a hit returned `warnings: []`); rows attributed while a workspace read failed (not keyed) | unreadable rollouts; a rollout read under another path |
| Fingerprint | `fs.lstatSync` size and mtime, regular non-symlink | `dbStat`: lstat dev, ino, size, mtime of the db and `-wal` | same | `fs.statSync` size and mtime |
| Validity | fingerprint and provider equal, then repository key, project root, sidecar fingerprint re-checked | fingerprint equal before and after the read | same, and no workspace read failed | size and mtime equal, version column |
| Hand-run protocol | `claude.ts` 664-720 (store, hit), 800-804 (read), 918-924 (write) | `opencode.ts` 490-502, 660-671, 695-699, 785-789 | `cursor.ts` 568-595 | `codex-history.ts` 616-720, 922-1006 |
| Direct `fs` | `claude-cache.ts:148,256,274` | `collector-cache.ts:323,327,382,386` | same | `codex-history.ts:376,617,1196` |

What a hit dropped: Cursor its warnings (the "more than 512 workspaces" warning vanished on a warm pass).
OpenCode's read returns no warning of its own (a failed database is reported by the pass, uncached) and
stores its counts; Claude stores every per-file fact and recomputes pass warnings from them. A cold and a
warm pass of each collector on a seeded real home confirm it: on the base only Cursor's warnings differ;
on this branch nothing differs.

**Decision: go** (the contract replaces three hand-run protocols). Contract, in `LC/collector-cache.ts`
(extended rather than a new module: it already owned the shared cache primitives):

```ts
export interface CollectionRead<Reading> { readonly cacheable: boolean; readonly reading: Reading }
export interface CollectionCacheEntry<Reading> { readonly fingerprint: string; readonly reading: Reading }
export interface CollectionCache<Reading> {
  readonly loaded: number | null;                                    // null: disabled for the pass
  readonly lookup: (input, fingerprint: string | null) => Reading | undefined;  // synchronous
  readonly retain: (input) => void;                                  // a hit: kept, not rewritten
  readonly keep: (input, fingerprint, read: CollectionRead<Reading>) => Reading; // stored when cacheable
  readonly resolve: (input, fingerprint: Effect<string | null>, read: Effect<CollectionRead<Reading>, E, R>)
    => Effect<Reading, E, R>;                                         // reuse, else read; stored only if the fingerprint is unchanged after
  readonly persist: Effect<'disabled' | 'oversize' | 'unchanged' | 'written'>;
}
export const openCollectionCache: (storage, { fileName, version, scope?, revive }) => Effect<CollectionCache<Reading>>;
export interface CollectionCacheStore { load(home, fileName): CollectionCacheLoad; save(home, fileName, document): void }
export const CollectionCacheStore: Context.Reference<CollectionCacheStore>; // default fileCollectionCacheStore
export const createMemoryCollectionCacheStore: () => MemoryCollectionCacheStore;
```

`parserGeneration` is the file's `version`, one per collector. The document is the same for the three:
`{ version, scope, entries: { [input]: { fingerprint, reading } } }` (scope: Claude's pricing provider). A
pass keeps only the entries it retained or stored and writes only when one was stored or dropped, so a
warm pass writes nothing. A read declares itself uncacheable with `cacheable: false` (Cursor when a
workspace read failed); a failed read is never kept. The file adapter keeps today's rules: no cache for a
home not on disk, owner-only files, `COLLECTOR_CACHE_MAX_BYTES`, a write failure is a defect as before.
`CollectionCacheStore` is a `Context.Reference`, so `HarnessAdapter.collectResult` still requires only the
history storage.

Fingerprints, no weaker than today's: a transcript's lstat size and mtime from the walk's listing of its
directory (`LocalHistoryDirEntry` is lstat and `isRegularFile` excludes symlinks; the storage answers only
an unlisted directory, which the walk never leaves), taken before the read as `fileFingerprint` was; a
database's dev, ino, size and mtime and those of its `-wal` file through `readFileMetadata`, which now
returns `dev` and `ino` (`TestMemoryStorage` gives every fixture an inode, device 0, and a database fixture
the byte length of its row sets as its size). A missing `-wal` is told by `isMissingHistoryFileError`; a
`-wal` that is not a regular file gives no fingerprint, as `dbStat` did. `dbStat`, `fileFingerprint` and the
per-collector protocol code are deleted. `node:fs` in this cache code: the file adapter
(`collector-cache.ts`, `fs.existsSync(home)`) and the project-root resolver (`claude.ts:108`, a git lookup).

**Second reader.** A fresh read-only reader on another model (Claude Sonnet) answered "approve with
changes". Applied: a hit retains its entry without marking the cache changed (no rewrite of a large
Claude cache on a warm pass); `resolve` takes the fingerprint as an argument (no optional function); the
Claude cache opens after the provider is known; the store load is a tagged result (`absent`, `disabled`
with a reason, `document`) and `persist` reports what it did on its perf span (an oversize document
shows); F1 tests assert that a hit happened (no read, the document holds the entry). Recorded rather than
changed: Claude stays at 28 (the assignment's rule: packets A and F reach the operator in one pull
request, and a file in packet A's layout has no `entries`, so it is re-read); entries of a database not
read in a pass are now dropped (OpenCode never pruned; harmless, it is read again); a cache file that
does not parse is now replaced (the database caches used to disable themselves for good on one); Cursor
warnings are replayed as stale as its workspace attribution, both outside the key. Rejected: a new
storage method for the database identity in place of `readFileMetadata` plus `isMissingHistoryFileError`
(the predicate is the storage's existing typed "missing" test, pinned on both adapters by
`local-history.test.ts`; a new required method would widen the seam for every adapter); a typed error for
a failed cache write (today it is a defect in every collector; changing that is not this packet's).

**Tests.** F1 (`5c2033a5`, `LC/db-collectors.test.ts`, "one collection cache entry contract…"): Claude,
OpenCode and Cursor through `collectResult` on `TestMemoryStorage` with the memory adapter: a warm pass
equals the cold pass (rows, warnings, observations, retirements, completeness, launch evidence) and reads
nothing; a changed input is read again; a `-wal` change re-reads and a `-shm` file does not; an entry
whose retirements, rows or warnings do not revive is read again and replaced; a file at the previous
version (OpenCode 18, Cursor 9) is ignored and replaced; a warm pass saves nothing; a Cursor reading made
while a workspace read failed is never stored. The assertion that fails on the base is Cursor's warm
warnings (shown on a seeded real home, since the memory adapter does not exist there). Replaced cases of
`LC/collector-cache.test.ts`: "round-trips rows by db path…", "discards an entry whose retirement list is
missing…", "discards entries written under a different cache version", "drops cached rows with invalid
metrics or dates", "invalidates on WAL changes but ignores SHM churn" (by the collector-level cases), and
"drops cached rows whose model segments do not reconcile…" (now a row-revival case). Kept and re-expressed
on the file adapter: owner-only modes, "replaces a multiply-linked disposable cache…"; new: a home not on
disk and a symlinked cache path keep no cache, an unparseable file is no document, and the database
fingerprint tells a replaced database by its inode, counts the `-wal` and ignores `-shm`. Claude's cache
tests (`claude-collector-cache.test.ts`, `claude-history.test.ts`) read and edit the new layout through
helpers; packet A's sidecar invalidation tests pass unchanged.

**Cache versions.** OpenCode 18 → 19, Cursor 9 → 10 (entry layout and the stored warnings); Claude stays 28
with its comment extended. Codex is Fb's.

**No row change.** One cold pass of each collector on two seeded real homes (the harness home and the
OpenCode v2 scenario) gives byte-identical results on the base and this branch (home path masked); every
collector test passes unchanged apart from the cache-layout helpers.

**Benchmark** (in-process alternation, machine load 10 to 33, indicative). Claude, packet A's script, the
plan's case and Workflow runs in one session in fifty, 40 and 60 rounds: this branch against `f9f963c1`
+7.7 %, +8.4 %, +8.0 % (plan's case) and +8.4 %, +8.7 %, +13.6 %; against its base `92d1215b` -2.6 % to
+2.1 % (the walk's listing replaces one `lstat` per transcript). Cold: base 398-527 ms, branch 355-449 ms.
A warm Claude hit runs no Effect and no storage call per file. OpenCode and Cursor, a synthetic seeded
home on disk grown to 1,000 OpenCode sessions and 100 Cursor composers, 200 rounds,
three runs: OpenCode +2.1 to +5.6 % (warm 4-7 ms), Cursor +12.2 to +19.4 % (warm 0.15-0.40 ms). On the
two-session, one-composer fixture the warm pass is 0.07-0.25 ms and the branch adds a fixed 20-50 µs
(+13 to +36 %): two metadata reads per database, the missing `-wal` costing a thrown `ENOENT`, where
`dbStat` asked `lstat` not to throw. Cold passes are unchanged or faster.

**Census** (metadata only: names and sizes of the database files, never their content): the first start
re-reads every OpenCode database and the Cursor state database once; the Cursor workspace databases are
already read on every Cursor miss.

**For Fb (Codex).** Adopt the entry rule, not the JSON store: Codex keeps `codex-session-cache.sqlite` and
its resident index. A rollout's reading is the parsed session with its counts (already true); a hit
retains the row, a fresh read keeps `{fingerprint, reading}` unless uncacheable (a rollout read under
another path); the fingerprint is the rollout's lstat size and mtime from the walk's listing (today
`codexFileStat` uses `fs.statSync`, which follows symlinks: listing entries are lstat and exclude symlinks,
equal for regular files), and the `fs.existsSync` checks at `codex-history.ts:617,1196` move behind a
store adapter over the SQLite file (with a memory adapter for `codex-incremental-collection.test.ts` and
`codex-work-cache.test.ts`). Keep the pruning rules (unlisted directory, file budget) as properties of the
pass. Raise the Codex cache version once, and write the upgrade section below together with Codex's.

**Paragraph for `docs/local-store-upgrade.md`** (Fb writes it into packet A's section; the integrator
does if Fb does not land): "The OpenCode and Cursor collector caches move to one entry layout (OpenCode
cache version 19, Cursor 10), so the first start after this change reads every OpenCode and Cursor
database once more; the Claude cache change rides the re-read version 28 already announces. A pass that
reuses the cache now reports the same warnings as the pass that read the files (a Cursor pass served from
its cache used to drop them). No stored row changes. Rollback: an older binary ignores the new cache files
and reads the databases once more."

**Review fixes, round 1 (2026-12-07).** The database fingerprint now asks whether the `-wal` exists before
reading its metadata (`9a106158`): a database without a `-wal` failed one metadata read on every
fingerprint, which doubled its cost (micro-benchmark about 10 µs against 5 µs per database). A dangling
symlink `-wal` now reads as absent, since it holds nothing SQLite can read; one with a target is still
refused, so nothing a reading depends on escapes the key. Re-measured against `92d1215b` (load 28 to 32,
indicative): Cursor +4.7 to +8.0 % on the grown home and +4.7 to +6.2 % on the small fixture; OpenCode
-4.3 to +1.2 % grown and +6.7 to +15.5 % small (warm 0.11-0.17 ms). The fingerprint tests now kill the
two mutants they let through (`c9ea9a5c`): the real-file case restores the exact `mtimeMs` and asserts it,
and a memory-storage case replaces the database, then the `-wal`, with the same bytes at the same mtime,
so dropping either inode from the key fails. Recorded rather than changed: F1's commit `5c2033a5` does
not load on its own (it imports the memory store `7fcc6199` adds), so at that commit the whole
`db-collectors.test.ts` file and the typecheck fail, and the criterion "the marked assertions fail on the
base" was not shown through those tests. It cannot be: the base collectors never consult a store seam, and
on `TestMemoryStorage` their file cache is off, so every hit assertion fails there, not only the marked
one. The seeded-real-home comparison above replaces it. Also a change for Claude: a cache path the private
reader refuses (a symlink, an unreadable file) used to fail the Claude pass when the cache was written. It
now turns the cache off for the pass (`disabled`, `unreadable`, on the perf spans), as the OpenCode and
Cursor caches already did, so such a path costs a full Claude read every pass without a warning. Surfacing
it as a source warning needs a new published warning code in `usage-engine-runtime`, which is outside this
packet.

### 2026-12-09 — Packet C2: interface decision and execution

Executed on branch `plan-146-c2-immutable-codex-session-facts`, cut from the data branch at `f8fee14a` (packets
A, C1 and Fa). Packet status: C2 DONE (this note stands in for the status table, which stays as planned).
Behaviour-preserving: no stored row, cache entry, cache version or session detail changes.

**Drift.** C1 moved the reading into `LM/codex-session-reading.ts`; the plan's citations otherwise only moved:
`mergeMetadata` (`LM/internal/codex-history.ts`, then about `:2130`), `cloneCodexSession` and a second copy the
plan does not name, `residentCodexSessionCopy` (`LC/codex-history.ts`), the `oversizedLines` write after `finish()`
(now in `readCodexRollout`, C1 moved it there) and the sibling observations write in `refreshResidentCodexIndex`.
The detail also wrote into the session in place (`codex-session-analysis.ts`), and the parser's `analysis` read
that same object, so the detail's models and the model of a turn recorded as `codex` came from the in-place
merge.

**Decided interface.**

- `CodexSession` and `CodexSessionPhase` are read-only: every field `readonly`, arrays `readonly`, the skill
  completeness a read-only nested type; dates are never mutated. The parser accumulates into an internal mutable
  type and returns the read-only one from `finish()`. Report-core types nested in a session (`SessionVcsContext`,
  `SkillObservation`, `CodexWorkObservation`) keep their own declarations.
- `mergeCodexThreadMetadata(session, metadata): CodexSession` in `LM/codex-session-reading.ts` replaces
  `mergeMetadata`: it returns a new session, never writes its input (a phase recorded as `codex` becomes a new
  phase, the others are shared), returns its input when there is nothing to merge, and drops a self-parent on a
  new value.
- `readCodexRollout` returns `{ ...finished session, oversizedLines }` (the key exists on the parser's empty
  session, so the cache JSON keeps its key order).
- `CodexRolloutReading.analysis` takes the session whose facts it renders: `(session, ownership, links?)`, the
  reading's session or what the merge made of it. The parser's `analysis` and `detail` take it as an optional last
  argument (default: the parser's own session, so existing callers keep their meaning), and every session fact
  the detail reads goes through it.
- The collector writes nothing after `finish()`: a cache hit, a resident hit and a fresh read each merge into a
  new session; the cache and the index keep the session as read; a sibling's observations replace its emitted
  session with a new value. The row copies `models` (the row type is mutable and the array is now shared).
- Both copies are deleted (`cloneCodexSession`, `residentCodexSessionCopy`); no copy remains.
  `residentCodexRollout` stays: it is the index entry without observations, not a copy anything writes.
- Export: `LM/codex-session-reading.ts` re-exports the names the collector, the quota backfill and the shape
  tools use (session types, the parser, the rollout list, the rate-limit decoder, the row facts); local-machine's
  own tests import the internal module by relative path; `tools/harness-record-shapes.test.ts` imports the parser
  from the reading module. No importer outside local-machine's `src` remains, so the `./internal/codex-history`
  subpath is removed (README and the `tools/harness-record-shapes.ts` comment updated). The parser
  (`createCodexSessionParser`) is public in the reading module only for that shape test: no other code outside
  local-machine imports it. It stays there rather than keeping the internal subpath because the test needs the
  parser itself and nothing else from the internal module, and the scope allowed only an import change in that
  test. `finish()` still returns the parser's own accumulator, typed read-only: a caller that kept visiting after
  `finish()` would change it, and none does (`readCodexRollout` spreads it into a new value).

**Second reader.** A fresh read-only reader on another model (Claude Sonnet) answered "approve with changes".
Applied: (1) `cloneCodexSession` re-parsed the work observation and the VCS context through the strict parsers the
cache revival uses, so dropping it could change the cache JSON if the parser's own values were not a fixed point
of those parsers; I chose to prove it rather than move the parse into `finish()`: a parser test reads a session
with a VCS context and answered, accepted and refused requests back through both parsers byte for byte, the
identity test below carries both shapes, and the cache probe compares the JSON each version writes; (2) every
session fact the detail reads goes through the given session, which a collector test pins (a turn recorded as
`codex` shows the model the state database gives); (4) the detail takes the merge's return value for the session
and each ancestor; (5) the sibling observations replace the emitted session by file path; (6) the row copies
`models`; nothing downstream writes a session's observations, dates or phases; (8) the merge is pinned on a
deep-frozen session. Not applied: a runtime check that `analysis` receives its own reading's session (the one
caller sits in the same package and passes the merge of it; the type and its comment state the contract);
replacing the stale resident hit list as well (nothing reads it after the sibling list is taken); a separate
public subpath for the rollout list (no reason to state for a second subpath).

**Identity tests** (`LC/codex-incremental-collection.test.ts`, "Codex sessions read as values", committed first
and green on the base): C1's fixtures plus a VCS context, an answered request and a child whose model, parent,
nickname and first prompt only the state database gives, on a home on disk. A cold, a warm and an incremental pass
emit the same rows; inline snapshots record the rows, a digest of every row, every cache entry's session JSON,
every session detail and the observations, and a changed copy of the resumed thread through the index. A second
test removes the child's state rows between passes: the next full pass (cache hits) and incremental pass
(resident hits) equal a collection that never saw them. On the base, removing either copy fails one of the two
tests. Both pass unchanged on the head.

**Cache.** `CODEX_SESSION_CACHE_VERSION` stays 30. Probe (base and head trees side by side, a seeded home on disk,
synthetic fixture with plain, compressed and archived rollouts, VCS contexts, requests, children and state rows):
a cache the base wrote is read by the head with every entry a hit and nothing rewritten, and the reverse; both
versions write the same session JSON and emit the same collection result.

**Moved tests** (replaced, not duplicated). To the new `LM/codex-session-analysis.test.ts`: "reads state metadata
for a detail lineage through one database lease", "prefers exact rollout names and continues through suffix
collisions", "prices a task that switched models like its phases and reports turns past the budget", "reads the
session detail of a rollout that exists only as an archive", "keeps one file per rollout stem, plain over archive
and active over archived", "fails the detail of a session left out past the file budget instead of answering not
found", "fails the detail of a session whose other copy was left out, as collection holds its row back", "the
detail parses one copy of a session with every line at a time", "is retried for the detail while its identity
moves, as collection retries it", "that cannot be opened is said in the detail, not shown as no child evidence".
To `LM/internal/codex-history-parser.test.ts`: "only clears a counter-reset warning when its usage is fully
attributable" (three cases). Counts (bun's): `LC/codex-history.test.ts` 111 → 98; `LM/internal/codex-history-parser.test.ts`
3 → 7 (3 moved, 1 new: the stored-form test); `LM/codex-session-analysis.test.ts` 0 → 13 (10 moved, 3 new: the
merge); total 114 → 118. Cases that read through the collector stay in local-collectors, which local-machine
cannot import.

**Warm pass** (packet A's in-process alternation protocol: base and head trees in one process, two identical
seeded homes on disk, synthetic fixture of 2,000 rollouts with a state row each, 50 rounds, the median after the
fifth, three runs, machine load 8 to 15): full-cache pass base 40.8 to 43.3 ms, head 38.4 to 41.1 ms (-5.1 to
-5.8 %); incremental pass with a resident index base 24.2 to 25.6 ms, head 24.8 to 25.6 ms (0.0 to +2.3 %). Under
the +20 % line.

**Residual.** The stored form now rests on the parser emitting a work observation and a VCS context that the strict
parsers return unchanged, as their design and the existing work-evidence test (every parser observation satisfies
the contract) intend; a parser change that broke it would show as an unrevivable cache entry, read again on every
pass. `docs/public-package-interfaces.md` still lists `./internal/codex-history` and not `./codex-session-reading`
(C1's export); documentation is outside this packet.

### 2026-12-09 — Packet F, second half (Codex on the cache entry contract)

Executed on branch `plan-146-f-codex-cache-contract`, cut from the data branch at `ca969e5e` (packets A, C1, Fa and
C2). Packet status: F DONE for every collector (this note stands in for the status table, which stays as planned).
No stored row, cache entry, cache key or cache version changes.

**Drift.** C1 and C2 moved the Codex reading into `LM/codex-session-reading.ts`; the cache half of
`LC/codex-history.ts` kept its meaning: `CODEX_SESSION_CACHE_VERSION = 30`, `codexFileStat` (`fs.statSync`, size and
`mtimeMs`), `fs.existsSync(codexSessionsDir)` in `loadCodexSessionCache` and in `readCodexSessions`,
`openCodexSessionCache`, `readCachedCodexSkillObservations`, `writeCodexSessionCache` and the resident index.

**Codex inventory as implemented.** Fa's contract is the rule Codex adopts, not its JSON store: Codex keeps
`codex-session-cache.sqlite` (same table, same statements, same owner-only file) and its resident index.

- Entry: the parsed session with its counts, keyed by the listed path, size and mtime (ADR 0047 decision 5). It
  already held everything a warm pass returns: every result field (rows, warnings, observations, retirements,
  malformed, oversized and rejected counts, completeness, withheld and deferred counts) derives from the sessions.
  The read's perf counters (bytes, lines, parse time) describe the read, not the result, and a hit reports none.
- Fingerprint: `storage.readFileMetadata(listedPath)`, its size and `mtimeMs`. The listing never returns a symlink
  (`isRegularFile` from `lstat`), and `lstat` and `stat` give the same size and mtime for a regular file, so every
  listed rollout keeps the key it had. A path that is no longer a regular file (a symlink swapped in after the
  listing) has no key and is read, and the read refuses it (`O_NOFOLLOW`) as an unreadable rollout; `fs.statSync`
  followed it and served the cached reading. Pinned by a real-home test.
- Validity: a fresh reading is stored only when the key is the same after the read as before it (Fa's `resolve`
  rule; Codex took the key before the read only), and a reading made under another path stays uncacheable (ADR 0047
  decision 3): the next pass lists the rollout there, parses it once and caches it under that path. The resident
  index keeps the key taken before the read, which a changed rollout never matches again, so the session id it read
  still marks its siblings as moved on the next pass.
- Persistence seam: `CodexSessionCacheStore` (`open(home)` gives a connection with `db` and `release`, or null),
  a `Context.Reference` defaulting to `fileCodexSessionCacheStore`, so `HarnessAdapter.collectResult` still requires
  only the history storage. The file adapter keeps today's database and keeps no cache for a home not on disk
  (`homeOnDisk`, now shared with Fa's file adapter in `collector-cache.ts`); `createMemoryCodexSessionCacheStore`
  opens the same schema in an in-memory SQLite database per home, so the memory adapter runs the same statements
  as the file. `openCodexSessionCache` keeps the `bun:sqlite` import and `preparePrivateSqliteFile`. The seam's
  names (`CodexSessionCacheStore`, `CodexSessionCacheConnection`, both adapters) are exported from
  `codex-history.ts` because the tests provide the memory adapter and read its rows; no package export key changed,
  and the SQLite structural types stay private to the module.
- The `sessions` directory check asks `storage.exists` once per pass; the second check was the same question.
- `node:fs` left in this cache code: `homeOnDisk` in `collector-cache.ts` (the file adapters) and
  `preparePrivateSqliteFile`; none in `codex-history.ts`. The plan's `rg` check now matches only the project-root
  resolver in `claude.ts`.
- `codex-history.ts` grows by about 65 lines (the store seam and its two adapters): it must sit beside
  `openCodexSessionCache`, whose `bun:sqlite` import location plan 136 fixes.

**Cache version.** Kept at 30, under the assignment's rule (a version moves only when what an entry holds or how it
is keyed changes): neither changed. Probe (base and head trees side by side, a seeded home on disk with plain,
compressed and archived rollouts, VCS contexts, requests, children and state rows): a cache the base wrote is read
by the head with every entry a hit and no row rewritten, `updated_at` included, and the reverse; the results are
equal and both trees write the same session JSON. Raising it would re-parse every Codex rollout on the first start
for no difference. The upgrade document says the Codex cache is kept. This departs from step F2 ("Bump each
collector's cache version to its current value + 1") and from Fa's note ("Raise the Codex cache version once"): both
were written before the Codex key was known to keep its values, and the assignment's rule decides. Both reviewers of
this half found the kept version sound (listed rollouts are regular files, and an entry keyed before a read that
overlapped a write already missed on the next pass). If the integrator raises it anyway, it is the constant with a
`// 31:` comment, the version literals of the new tests, upgrade point 6 and the Rollback sentence.

**Tests.** Step 1 (`e0d7debf`, `LC/codex-incremental-collection.test.ts`, "the Codex cache on the collection cache
contract, on the memory storage"): through `HARNESS_ADAPTERS.codex.collectResult`, `readCodexUsageSessionsResult` and
the incremental collector on `TestMemoryStorage` with the memory adapter, a warm full pass and an incremental pass
with a resident index return the cold result (rows, warnings, observations, retirements, malformed and rejected
counts, withheld and deferred counts) and read only the two archives that do not decompress; a changed rollout is
read again by both; a rollout that changes form between passes is parsed once under its new path; one read under
another path is served, cached under that path by the next pass, then hit; one that changed during its read is not
kept and is read again; entries of another version are ignored; the file adapter
keeps no cache for a home not on disk. That commit does not load on its own (it imports the adapter the next commit
adds), as Fa's F1 commit. Shown instead by running the head tests against the base collector with the seam stubbed
and never consulted: 14 of the new and moved cases fail there (every assertion that a hit happened, and the
symlink case), and the file-adapter case passes, as expected. After review, two cases pin rules no other guard
isolates: a reading that followed the rollout to another path is not cached under the listed path even when that
file is back with the key the listing saw (the next pass reads it), and a rollout a pass found unreadable is read
again even once it is back at the key its dropped index entry had. Each fails when its guard is removed from the
collector. Two closing cases pin the deletion of entries of another version that the pass does not write again,
on both write paths: the ordinary path (`deleteStale`: its `version != ?` clause also removes such an entry of a
listed rollout that changed during its read and of a rollout under the unlisted archived directory, while the
current-version entries under that directory stay) and the keep-unlisted path past the file budget
(`deleteOtherVersions`: such an entry of a rollout left out is removed, while the current-version entry of another
left-out rollout stays). Each fails when its deletion is disabled.

Moved to the memory storage (replaced, not duplicated), from the real-home describe of the same file: "emits one row
for a session id two rollouts share…", "returns the full collection on a complete pass…", "re-reads one changed
rollout…", "matches a full collection after rollouts are added, rewritten and deleted…", "re-reads a rollout whose
stat changed, and drops the entry of a deleted one…", "returns the observations of every rollout sharing the id…",
"emits the same copy of a shared session id…", "keeps a separate index per collector", the two "returns the
remaining copy…" cases, "keeps the index equal to a full collection while a rollout is unreadable…", "matches a full
collection while the archived directory cannot be walked…", "falls back to a complete pass when the cache no longer
holds a sibling…", "uses the index up to the observation bound…"; and `LC/codex-work-cache.test.ts` (C05). Kept on a
real home (the file adapter): C2's two guard tests (byte-identical), the state-database cases, "does not read a
sibling back from a cache entry older than the index" (a cache file that cannot be written) and every cache case of
`LC/codex-history.test.ts` (owner-only mode, symlinked cache path, archives).

**Warm pass** (packet A's in-process alternation, C2's script: base and head trees in one process, two identical
seeded homes on disk, synthetic fixture of 2,000 rollouts with a state row each, 50 rounds, the median after the
fifth, three runs, one-minute load 3.8 to 4.6): full-cache pass +4.7 to +6.7 % (pair medians +5.4 to +5.8 %), incremental
pass with a resident index +7.5 to +9.2 % (pair medians +7.2 to +9.3 %). Under the +20 % line. The cost is one
storage Effect per rollout in place of a synchronous `stat`: no fingerprint is known before it, since the listing
returns paths only and changing it belongs to the reading (C1). A lighter Effect shape measured the same within noise.

**Census and first-start estimate.** Not run: no Codex rollout is re-read by this change, so there is no first-start
cost to estimate, and the census only served that estimate.

**Operator.** Back up the usage store before the first start on the data branch (`docs/local-store-upgrade.md`,
"Claude sub-agent sidecars", point 6 and Rollback). `docs/public-package-interfaces.md` now lists
`./codex-session-reading` in place of the removed `./internal/codex-history`.

### 2026-12-09 — Follow-up: lost transcript lines named by cause

The session detail gave one grouping coverage reason, `record-oversized`, for two losses: a line over the reader's
per-line bound, and a line the reader could not use as a record (not JSON; for Codex also a record without a readable
timestamp). Rule: a coverage reason names one cause. A line too large for the reader is `record-oversized`, a line the
reader could not use as a record is `record-malformed`, and a session with both carries both reasons with the summed
omitted count. Reason: the two have different remedies, and the panel's sentence must be true of the session it
describes; collection already warns about them apart (`oversizedHistoryLine`, `malformedHistoryLine`).

- `packages/report-core/src/session-detail.ts`: `record-malformed` joins `sessionDetailCoverageReasons` in sorted position (widened only;
  the parser and the web contract accept it through that list).
- `LM/transcript-lost-lines.ts` (new, internal: not a package export): the one `withLostLines`, taking the two counts
  apart. It replaces the two copies packet A and C1 left in `LM/claude-session-analysis.ts` and
  `LM/codex-session-reading.ts`. A new module because the two readings share no module about the session detail, and
  `LM/session-detail.ts` imports both readings.
- Panel (`apps/web/src/lib/features/sessions/detail/rounds-model.ts`): `record-oversized` now reads "some transcript lines were too large to read" (before:
  "some transcript lines were too large or malformed to read"); `record-malformed` reads "some transcript lines could
  not be read as records".
- Tests: report-core accepts the new reason alone and with `record-oversized`, and still refuses an unknown one; both
  readings give `record-malformed`, `record-oversized` or both on a fixture with an invalid line, an undated Codex
  record, an oversized line, or several; a Claude session already partial for unattributed activity keeps its reason
  and gains the cause; the helper's own test pins an unknown omitted count staying unknown. Two collector tests that
  encoded the old single reason (`LC/claude-history.test.ts` fixture 4, `LC/codex-history.test.ts` C1 parity) now
  expect the split.

No cache version moved (Claude 28, Codex 30 on this branch): the detail is computed per read from the transcript, and
the counts it splits (`unparseableLines` and `oversizedLines` of the Claude reading, `malformedLines` and
`oversizedLines` of the Codex reading) were already read or cached as they are. Nothing stored changes, so there is no
upgrade step.

### Merge with main (2026-12-10)

main (`b3264949`) was merged into this branch. While the branch was open, main's plan 159 packet E (#168, "GPT-6.2
Sol priced") raised the OpenCode cache to 19 and the Cursor cache to 10 so that rows cached before that model had a
price are read again and costed. Packet Fa had raised the same two caches to the same numbers for a different reason
(the new entry layout). The same number would then mean two different things: a cache that main's code wrote at 19
(or 10) still has the old layout. So the merge raises each once more. Versions after the merge:

| Cache | Before the branch | main | This branch | After the merge | Why |
|---|---|---|---|---|---|
| Claude (`CLAUDE_CACHE_VERSION`) | 27 | 27 | 28 | 28 | Only this branch changed the Claude entry (packet A, Fa); main did not touch it. |
| Codex (`CODEX_SESSION_CACHE_VERSION`) | 30 | 30 | 30 | 30 | Neither side changed what an entry holds or how it is keyed (main: Codex caches token counts, not costs). |
| OpenCode (`OPENCODE_DB_CACHE_VERSION`) | 18 | 19 | 19 | 20 | Both sides changed the entry: main its prices, this branch its layout. |
| Cursor (`CURSOR_DB_CACHE_VERSION`) | 9 | 10 | 10 | 11 | Both sides changed the entry: main its prices, this branch its layout. |

What the first start after the merge re-reads: every Claude transcript still on disk once (version 28), every OpenCode
database and the Cursor state database once (versions 20 and 11, whether the previous start wrote 18/9 or main's
19/10; that one re-read also costs the GPT-6.2 Sol rows), and no Codex rollout beyond those that changed since the
last pass. `docs/local-store-upgrade.md` keeps main's "GPT-6.2 Sol priced" section first and this branch's "Claude
sub-agent sidecars" section after it (same date, main's landed first); point 5 and the Rollback of the latter now say
20 and 11.

Earlier sentences of these notes that now state a superseded number (left as written): in "Packet F, first half", the
test list ("a file at the previous version (OpenCode 18, Cursor 9) is ignored": the test now plants 19 and 10, the
version before 20 and 11), "**Cache versions.** OpenCode 18 → 19, Cursor 9 → 10" (now 20 and 11), and the paragraph
for `docs/local-store-upgrade.md` ("OpenCode cache version 19, Cursor 10"). The Claude 28 and Codex 30 sentences
still hold. Tests: the branch's "ignores a … written at the version before …" cases now name 20 and 11; main's two
GPT-6.2 Sol re-cost tests keep planting 18 and 9 (the versions before that model had a price, still older than the
merged ones) and now edit the rows inside the entry's `reading`, the layout this branch introduced.

### 2026-12-10 — Follow-up: a collection cache that cannot be read or saved says so

Rule: a collection cache that cannot be read or written says so through the source's own warnings; it never turns
itself off silently, and it never fails a collection pass that can still read the history. Reason: the repository
forbids silent fallbacks, and a cache is disposable, so its failure costs time, never usage; failing the pass loses
usage the history could still give. This supersedes the last sentences of "Packet F, first half", "Review fixes,
round 1" ("so such a path costs a full Claude read every pass without a warning. Surfacing it … is outside this
packet"): it now warns.

| State | Where it arises | Before | After |
|---|---|---|---|
| No cache file | load `absent` | silent; read, then written | silent (normal) |
| Home not on disk | load `disabled/home-absent` | silent, no cache | silent: there is no cache location (the in-memory test storage) |
| File does not parse, invalid UTF-8, second hard link, over the bound on disk | load `absent` | replaced by the next save | silent: repaired in the same pass |
| Other version, other scope, wrong shape, an entry that does not revive | no entries / a miss | read again, rewritten | silent (normal first pass after an upgrade) |
| Refused by the private reader (symlink, not a regular file, EACCES, any other throw) | load `disabled/unreadable` | silent; never written; every pass cold | `collectionCache.unreadable`, every pass it holds |
| Save throws (symlinked or non-directory cache folder, mkdir/write/rename error) | `persist` → `store.save` | the pass failed (a defect) | `collectionCache.unwritable`; the pass returns its rows |
| Document over 128 MiB | `persist` `oversize` | silent; never written | `collectionCache.oversize` |
| Codex: the SQLite cache cannot be opened or read for a pass's load | `loadCodexSessionCache` | silent miss | `collectionCache.unreadable` |
| Codex: a write, or the open for a write, fails (cold or incremental) | `writeCodexColdCache`, `refreshResidentCodexIndex` | ignored | `collectionCache.unwritable` |

One value per pass and per collector; a pass whose load was refused never saves, so at most one applies. Only a pass
that tried to read or write its cache can warn: an incremental Codex pass that touches no cache says nothing, and a
Codex pass refused for a sibling it cannot read back returns the value of the complete pass that answers for it.

- `LC/collector-cache.ts`: `CollectionCachePersistence` gains `unreadable` and `unwritable`; `persist` returns
  `unreadable` for a refused load (`disabled` now means home-absent only) and catches a throwing `save` as
  `unwritable`. `collectionCacheWarning(harness, persisted)` (new export, beside the type it maps) gives the warning
  for the three values and null otherwise: `operation` the code, `harness`, a fixed message without a path, no count.
- Collectors: Claude puts it after the loss and lineage warnings and before the unrecognized-record count; OpenCode
  after its pass warnings (one cache for every database); Cursor in `collectCursorRowsFromDb`'s returned warnings,
  outside the stored reading; Codex last in its list (before `unrecognizedRecordType` once that lands), from a new
  `cachePersistence` field of `CodexUsageSessionsResult`.
- `usage-engine-runtime/src/source-warnings.ts`, three sentences (`label` is the source label):
  - `collectionCache.unreadable`: "`label` could not read its collection cache, so this pass read all its history
    again; usage is unaffected."
  - `collectionCache.unwritable`: "`label` could not save its collection cache, so a later pass may read the same
    history again; usage is unaffected."
  - `collectionCache.oversize`: "`label` did not save its collection cache because it is over the cache size bound,
    so a later pass may read the same history again; usage is unaffected."

  "May": the Codex resident index keeps a running engine warm without the cache.

No cache version moved (Claude 28, Codex 30, OpenCode 20, Cursor 11), no cached field or entry layout, no store
schema and no control protocol: the warning is computed per pass and never stored, and a warning code is an open,
pattern-bounded string on every surface. Residual: the `oversize` branch of `persist` is unchanged and reached by no
collector test (reaching it needs a 128 MiB document); the mapping test covers its warning and its sentence.

### 2026-12-10 — Review fix: the Cursor cache warning comes last

Supersedes, in the note above, "Cursor in `collectCursorRowsFromDb`'s returned warnings, outside the stored
reading". Placed there, the Cursor cache warning came before the Cursor export (`cursorCsv.*`) and metric-validation
warnings, so the per-source warning cap could drop a loss warning and keep the cache warning. `collectCursorRowsFromDb`
now returns the cache persistence as its own field, outside its warnings and the reading, and `collectCursorResult`
appends the cache warning last, after the metric-validation warning. Nothing stored changes.

### 2026-12-10 — Codex cache version 31 (plan 159 packet D on this branch)

Plan 159 packet D was carried on this branch (branch `plan-159-d-history-drift-counters`) so that its cache changes
ride this branch's raises. The Codex session cache entry now also holds two counts of the session: the lines the prefix
gate dropped that the reader could not place (`unrecognizedRecords`) and their type names (`unrecognizedTypes`). An
entry written at version 30 cannot report them, so `CODEX_SESSION_CACHE_VERSION` is 31: the first start on this
branch reads every Codex rollout once. The OpenCode entry carries the same two counts under version 20, the raise this
branch already holds over main. No stored row changes. `docs/local-store-upgrade.md` ("Claude sub-agent sidecars",
point 6 and the Rollback) says so.

This supersedes, without editing them: in "Packet F, second half", the "**Cache version.** Kept at 30" paragraph and
"no Codex rollout is re-read by this change" under "Census and first-start estimate" (true of that packet alone); in
"Merge with main (2026-12-10)", the table's Codex row ("After the merge" 30) and "no Codex rollout beyond those that
changed since the last pass" (the first start now reads every Codex rollout once) and "The Claude 28 and Codex 30
sentences still hold" (Codex is 31); and the "Codex 30 on this branch" of "No cache version moved (Claude 28, Codex
30 on this branch)" in "Follow-up: lost transcript lines named by cause" (Codex is 31 since this note). The packet
F tests that write the version as a `30:` prefix now write `31:`, and the planted older version stays 29.

### 2026-12-10 — Claude cache version 29 (entries written before GPT-6.2 Sol had a price)

An earlier build of this branch wrote Claude cache entries at version 28 before main's GPT-6.2 Sol price reached the
branch. Claude rows are priced when parsed and the cost is stored in the entry, so such an entry holds that model's
rows without an API value, and the merged code served it as it was until the transcript changed (a synthetic probe
showed it during the review of the merge with main). `CLAUDE_CACHE_VERSION` is therefore 29, raised once, with a
comment naming this reason: the first start on this branch reads every Claude transcript once and re-costs those
rows. Test: `claude-collector-cache.test.ts`, "does not serve a version 28 entry that holds a GPT-6.2 Sol row priced
before that model had a price" (it failed before the raise: the transcript was not read again). The tests that pin
the written version now say 29; `docs/local-store-upgrade.md` ("Claude sub-agent sidecars", points 1 and 5, the
closing paragraph and the Rollback) says 29 and names the re-cost.

This supersedes, without editing them: in "Packet A: interface decision and execution", "F must fold its Claude
cache change into version 28 rather than raise it again" (F did; the version is 29 since this note); in "Packet F,
first half", the table's layout cell "`{version 28, provider, …}`", "Claude stays at 28 (the assignment's rule: …)",
"Claude stays 28 with its comment extended" and "the Claude cache change rides the re-read version 28 already
announces"; in "Follow-up: lost transcript lines named by cause", the "Claude 28" of "No cache version moved (Claude
28, Codex 30 on this branch)"; in "Merge with main (2026-12-10)", the table's Claude row ("Merged" 28, "main did not
touch it": main did not touch the entry, but its price changed what a version 28 entry written before it holds),
"every Claude transcript still on disk once (version 28)" and the "Claude 28" of "The Claude 28 and Codex 30
sentences still hold"; and in "Follow-up: a collection cache that cannot be read or saved says so", "No cache version
moved (Claude 28, Codex 30, OpenCode 20, Cursor 11)" (Claude is 29 since this note, and Codex 31 since the Codex
cache version 31 note, which was written beside that note and does not name it).

### 2026-12-10 — Why OpenCode 20 and Cursor 11 (the reason corrected)

Supersedes, in "Merge with main (2026-12-10)", "a cache that main's code wrote at 19 (or 10) still has the old layout.
So the merge raises each once more", and the table's OpenCode and Cursor "Why" cells as a reason for the raise. An
entry main's code wrote at 19 or 10 has the older layout, which carries no `fingerprint` and never revives as a hit,
so it would have been read again without a raise. What the raise retires are the entries this branch had already
written at 19 and 10 for its own change: the new layout, with GPT-6.2 Sol rows unpriced because the branch did not
have that price yet. The comments above `OPENCODE_DB_CACHE_VERSION` and `CURSOR_DB_CACHE_VERSION` and point 5 of
"Claude sub-agent sidecars" in `docs/local-store-upgrade.md` now say so. The numbers do not change.

### 2026-12-10 — "Seeded real home" in the packet F, first half note

In "Packet F, first half", "a seeded real home" (the cold and warm pass that confirms what a hit dropped, and the
Cursor warm warnings shown "on a seeded real home") and "two seeded real homes (the harness home and the OpenCode v2
scenario)" mean synthetic homes: a new temporary directory seeded by the test fixtures `seedHarnessHome` (Claude,
OpenCode and Cursor) and `seedOpenCodeV2Scenario` from `@ai-usage/local-machine/testing`, read through the on-disk
history storage and file cache adapter rather than the memory adapter. "Real" meant on disk; no operator history
was read.

### 2026-12-10 — Follow-up: no cache warning on a home that never used the harness

Refines, in "Follow-up: a collection cache that cannot be read or saved says so", "Only a pass that tried to read or
write its cache can warn". Claude and OpenCode open and persist their cache on every pass, also on a home with no
history of theirs, so a refused cache (for example `.config/ai-usage` a regular file) warned
`collectionCache.unreadable` there: the source showed as degraded, and the sentence claimed the pass "read all its
history again" when there was none. Now a pass warns about its cache only when it had input to read: Claude at least
one transcript listed, OpenCode at least one database present (a database that exists but fails to read counts).
Cursor (no database path, no persistence) and Codex (its history guards) were already silent in that state. The
cache is still opened and persisted as before; only the warning depends on the input. Tests in
`db-collectors.test.ts`: on a home whose only content is `.config/ai-usage` as a regular file, OpenCode gives no
warning and Claude only `claude.settings` (both failed before the change); with one transcript or one database and
the same refused cache, each still gives one `collectionCache.unreadable`.

### 2026-12-10 — Closing the integration step 2 reviews: warning order, Codex cache condition, OpenCode check

Warning order (tests only). Nothing pinned the OpenCode order: moving its cache warning after the unrecognized-record
warning, or ahead of `metricValidation`, left every test green, and the per-source cap of eight could then drop a
warning that reports lost usage while keeping the cache one. `db-collectors.test.ts` gains an OpenCode order test (a
metric rejection, a refused cache folder and an unrecognized record give exactly `metricValidation`,
`collectionCache.unwritable`, `unrecognizedRecordType`), and the Claude order test gains an unrecognized record, so
its list ends `collectionCache.unwritable`, `unrecognizedRecordType`. Each of the three mutants (OpenCode cache after
unrecognized, OpenCode cache before `metricValidation`, Claude cache after unrecognized) fails one of these tests. The
Codex order test's title now names the unrecognized-record warning its list ends with.

Codex cache condition. Refines, in "Follow-up: no cache warning on a home that never used the harness", "Codex (its
history guards) were already silent in that state": true for a home without `.codex/sessions`, but an empty sessions
directory with a refused cache warned `collectionCache.unreadable` and marked the source degraded. The Codex collector
now gives its cache warning (`unreadable`, `unwritable` or `oversize`) only when the pass listed at least one rollout
(`listedFiles > 0`). Tests: `codex-collector-warnings.test.ts` (each of the three values, silent with no rollout
listed, warned with one), `codex-incremental-collection.test.ts` (an empty sessions directory with a refused cache
file or folder is silent on a full and an incremental pass; one rollout with the same refusal warns), and the
no-history probe in `db-collectors.test.ts` now covers Codex with no sessions directory and with an empty one; all
but the no-directory case failed before the change.

OpenCode existence check. Supersedes, in the note above, "OpenCode at least one database present" as far as it took
a database that cannot be checked for absent. The check used `storage.exists` (false on a permission error) and also
took any failure as false, so a database under a directory without search permission was skipped without a word,
even with a refused cache. Absent is now no such file (`ENOENT`) or a symbolic link that leads nowhere (`exists`
false while `readFileMetadata`, which does not follow links, answers that it is not a regular file, with no system
error code). Any other failure to check counts as present: the read is attempted and its read-failure warning given,
plus the cache warning when the cache is refused. This uses the storage's existing `exists` and `readFileMetadata`;
no storage method was added or changed. A symbolic link whose target cannot be reached still counts as absent. With
the database directory unreachable, the stable database beside it cannot be told absent either, so both are
attempted and both reads warn. Tests in `db-collectors.test.ts` ("an OpenCode database that cannot be checked is not
absent", the database directory set to mode 000 and restored in a `finally`): two read failures, and with a refused
cache also `collectionCache.unreadable` (both failed before the change, giving no warning); a missing database and a
dangling link stay silent with a refused cache.

### 2026-12-10 — The OpenCode existence check withdrawn; order tests pin every neighbour; two lineage cases pinned

OpenCode existence check withdrawn. Supersedes the "OpenCode existence check" paragraph of "Closing the integration
step 2 reviews". The check is removed and `collectors/opencode.ts` is back to its content at `d82e846a`, for two
reasons. It regressed a healthy home: the collector probes the candidate paths of every platform
(`resolvePathCandidates`), and a candidate path through a regular file (a file named `Library`, `AppData` or
`.local` in the home) fails `lstat` with `ENOTDIR`, which has a system code and is not `ENOENT`, so the check
answered "present" and a home with a working database gained two read-failure warnings and incomplete skill
evidence. And it did not reach users: the engine runs the OpenCode source only after detection
(`detectPathCandidates`, `firstExisting`, `existsSync`), which still takes a path it cannot check for absent. The
limit stands as before this plan: an OpenCode database that exists but cannot be checked (for example under a
directory without search permission) counts as absent for detection and for the collector, with no warning. The
mode-000 tests are gone; a missing database and a dangling link still stay silent with a refused cache
(`db-collectors.test.ts`, "an OpenCode database that is not there").

Order tests. The previous note's Claude order test compared the cache warning with `metricValidation` and the last
two entries only. Its "its list ends `collectionCache.unwritable`, `unrecognizedRecordType`" holds once
`claude.settings` is removed: the collector lists that retention notice last and the engine's per-source cap moves
it first, and the test removes it before comparing and says so. Both tests now compare the whole list. Claude:
`unreadableHistoryFile`, `historyFileBudget`, `historyRecordBudget`, `metricValidation`,
`skillObservationValidation`, `oversizedHistoryLine`, `skillObservationTruncated`, `claude.lineage-partial`,
`collectionCache.unwritable`, `unrecognizedRecordType`. OpenCode: `metricValidation`, `skillObservationValidation`,
`skillObservationTruncated` (a skill-part budget of one through `setOpenCodeSkillPartLimitForTesting`),
`collectionCache.unwritable`, `unrecognizedRecordType`. Every warning `claudePassWarnings` and the OpenCode pass can
place is produced except, for Claude, the other lineage warnings (`claude.lineage-unresolved`,
`claude.lineage-conflict`), which come from the same list as `claude.lineage-partial` and sit in the same place,
and, for OpenCode, the read-failure warnings of a database, which the pass adds while it reads, before all of
these. Eight mutants each fail one of the two tests: Claude cache before oversized lines, before truncation,
before lineage, after unrecognized; OpenCode cache before skill validation, before truncation, before
`metricValidation`, after unrecognized.

Two lineage cases pinned (`claude-history.test.ts`, no code changed). A sub-agent whose own transcript records no
parent, launched by session `holder` whose result names it, while session `copy` holds the same launch without its
result: without a sidecar the child's parent is `holder` and `copy` is `claude.lineage-partial`; with a sidecar in
`copy` naming the child by `toolUseId`, both sessions declare it, the child gets no parent and
`claude.lineage-conflict` counts it. And children named by sidecars count toward the 512-child bound: a parent whose
Workflow run lists 512 agent sidecars before a Task launch whose result names agent e leaves e (recording no parent)
without a parent, with `claude.lineage-partial` (1) and `claude.lineage-unresolved` (512, the agents without a
transcript); without the sidecars e's parent is that session. Point 2 of "Claude sub-agent sidecars" in
`docs/local-store-upgrade.md` now says this.
