# Plan 130: A Source Degrades per File Instead of Failing Whole or Dropping Silently

> **Executor instructions**: This plan is a program of six packets. Execute
> them in the order given in "Packet status" unless a packet is marked
> parallel. Run every verification command and confirm the expected result
> before moving to the next step. If anything in a "STOP conditions" section
> occurs, stop and report; do not improvise. Do not edit this plan. When done,
> update this plan's status row in `plans/README.md` — unless a reviewer
> dispatched you and told you they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/local-collectors/src/collectors/claude.ts packages/local-collectors/src/collectors/codex.ts packages/local-collectors/src/metric-validation.ts packages/local-collectors/src/codex-history.ts packages/local-collectors/src/codex-quota-history.ts packages/local-machine/src/local-history.ts packages/local-machine/src/history-budgets.ts packages/local-machine/src/claude-session-facts.ts packages/local-machine/src/internal/codex-history.ts packages/local-machine/src/codex-session-analysis.ts packages/local-machine/src/testing/memory-storage.ts docs/adr/0047-codex-compressed-rollout-discovery.md`
> Plan 129 is expected to land first and edits `collectors/claude.ts` (the
> prompt-history fallback). A diff there is not a STOP by itself: re-locate
> every symbol named below by name and compare the excerpts. A symbol that no
> longer exists, or an excerpt whose logic changed (not just its line number),
> is a STOP.

## Status

- **Priority**: P1
- **Effort**: M overall (A S, B S, C1 M, C2 M, D S, E M)
- **Risk**: MED — every packet changes what a collection pass emits; the
  dangerous direction is a pass that emits a smaller row over a stored one, or
  declares a retirement it did not observe. The tests below pin both.
- **Depends on**: plan 129 (same file `collectors/claude.ts`; land it first to
  avoid conflicts, no semantic dependency except the fallback guard of C1).
  Plan 146 depends on this plan.
- **Category**: bug
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The Claude collector stops the whole Claude collection when one history file
cannot be read (a damaged tail, a file deleted between the listing and the
read): every Claude session stops updating, on every pass, until the file is
fixed by hand. A Claude history file over 100,000 records yields no usage row
and only a misleading skill-observation warning, so a very long session freezes
or never appears. Over 50,000 history files, Claude and Codex collection fails
outright, and the product itself advises raising Claude's retention, which
brings that cliff closer. The Codex collector already degrades per file (ADR
0047 decision 4); this plan gives the Claude collector and both listings the
same rule, adds a format-drift counter for Claude records, and lets the Codex
quota backfill read compressed rollouts, which it silently skips today.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what I confirmed at `bd020477` |
|---|---|---|---|
| P07 | A source must neither fall over nor fall silent for one new file | A, B, C1, C2 | re-read; umbrella of NUM-04/05/06 |
| NUM-04 | One unreadable Claude history file stops the whole Claude collection | A | re-read; confirmed: `collectors/claude.ts:873` yields `parseClaudeFile` with no `Effect.result`; `local-history.ts:406,426` fatal UTF-8 decoder; `local-history.ts:835` per-entry `lstat` inside `readDir` fails the whole walk on a vanished entry |
| NUM-05 | A Claude history file over 100,000 records disappears without a usage warning | B | re-read; confirmed with a correction: `claude-session-facts.ts:2090-2092` rejects with `record-budget`, `claude.ts:542-544` copies `rejectedMetricRecords` = 0. One warning does fire, `skillObservationTruncated` (`claude-session-facts.ts:2008-2016` sets `truncated`), which misstates the cause and says nothing about usage |
| NUM-06 | Over 50,000 history files, collection fails entirely | C1 (Claude), C2 (Codex) | re-read; confirmed: `history-budgets.ts:13` `HISTORY_SCAN_MAX_FILES = 50_000`, `local-history.ts:962-971` fails with `walkFiles.completenessLimit`; callers `claude.ts:812`, `internal/codex-history.ts:258,260`; retention advice `claude.ts:456` |
| K10 (first half) + SF | No unknown-record-type counter for harness format drift | D (Claude only) | not measured; confirmed no counter exists. Codex/OpenCode/Cursor scoped out, see "Findings re-checked" |
| A4 + TEST-06 | Codex quota backfill walks only `.jsonl`; no test would notice | E | re-read; confirmed `codex-quota-history.ts:139-141`; the four tests in `codex-quota-history.test.ts` use plain files. ADR 0047 accepted this limitation, so E amends ADR 0047 first |

Boundaries: the structural merge of the Codex rollout listing and the two
rate-limit decoders is plan 146 (ARCH-15); E fixes only the bug and its test.
The prompt-history fallback that overwrites stored rows (NUM-01) is plan 129.
The Claude collector cache that is silently not written above 128 MiB
(`claude.ts:314-316`) belongs to plan 146 (ARCH-14).

## Packet status

| Packet | What | Order / parallelism | Status |
|---|---|---|---|
| A | Claude per-file failure isolation; vanished directory entries; room-making moves; new ADR | first | TODO |
| B | Over the record budget, a partial lower-bound row and a counted warning | after A (same files) | TODO |
| C1 | Over the file budget, the Claude collector reads the newest files and says so | after B (same files) | TODO |
| C2 | Over the file budget, the Codex listing keeps the newest rollouts and is marked incomplete | after C1 (needs `walkNewestFiles`) | TODO |
| D | Count unrecognized Claude record types | after C1 (same files); may run before or after C2 | TODO |
| E | Codex quota backfill reads `.jsonl.zst` rollouts (ADR 0047 amended) | independent; may run in parallel with A–D | TODO |

Shared files: `collectors/claude.ts` (A, B, C1, D), `metric-validation.ts`
(B, C1, C2, D add one helper each), `history-walk.ts` (A creates, C1 extends),
the new ADR (A creates, B, C1, C2 append). E shares `docs/adr/0047-*.md` with
C2 (C2 appends after E's amendment) and `local-history.ts`,
`testing/memory-storage.ts` and `local-history.test.ts` with A and C1 (E only
adds the `carriageReturns` count): if E runs in parallel, rebase it after
those packets.

## Current state

### Vocabulary and rules to honour (inline; binding)

- `CONTEXT.md`: a **Harness** is the installed tool (Claude Code, Codex …); a
  **Collection source** is the engine's scheduled contribution; a **Session**
  is one conversation or agent run (avoid "transcript" in prose and new
  identifiers; existing identifiers keep their names); a **Usage row** carries
  "optional partial/subagent markers"; a **Quota snapshot** is a durable Codex
  usage-limit observation. Write "history file" for a file.
- ADR 0016: "partial aggregates present as explicit lower bounds rather than
  being dropped or silently completed."
- ADR 0017 / ADR 0089: absence is a gap. "An id that is merely absent,
  unreadable or filtered for a transient reason is never listed" as retired. A
  stored row that a pass does not emit stays active; this is what makes
  skipping a file safe.
- ADR 0047 decision 4 is the Codex precedent this plan generalizes: an
  unreadable rollout "is a per-file failure: the collector keeps the typed
  error per file in its result, reports one `codex` warning with the count of
  skipped rollouts (operation `unreadableHistoryFile` …), marks both skill
  observation tiers of that pass as having rejected a source …, writes no cache
  entry for the file, keeps collecting the other rollouts, and retries it on
  the next scan."
- ADR 0009: only `apps/usage-engine` writes the usage store. Nothing here
  touches a store schema; no store is opened.
- Warnings cross the control plane as code + count only
  (`packages/usage-engine-runtime/src/source-warnings.ts:32-65`); at most 8
  per source (`packages/report-core/src/source-control.ts:445`,
  `maxWarningsPerSource: 8`, applied at `source-warnings.ts:39`). Order
  matters: a warning past the eighth is dropped.

### Files

- `packages/local-collectors/src/collectors/claude.ts` (962 lines; Biome caps
  non-test files at 1,000) — the Claude collector: per-file cache (`:45-208`,
  `:300-331`), `parseClaudeFile` (`:487-611`), copy selection
  (`selectClaudeTranscripts`, `:779-804`), `collectClaudeResult` (`:806-960`).
- `packages/local-machine/src/local-history.ts` (976 lines) — storage seam:
  `readLines` (`:798-816`), `readDir` (`:827-844`), `walkFiles` (`:942-976`).
- `packages/local-machine/src/history-budgets.ts` — read budgets.
- `packages/local-machine/src/claude-session-facts.ts` — `MAX_CLAUDE_RECORDS`
  (`:39`), `ClaudeTranscriptRejection` (`:158-180`), parse result union
  (`:189-192`), `extractClaudeSkillObservations` (`:2007-2016`),
  `parseClaudeTranscript` (`:2085-2120`), coverage assembly (`:2196-2250`).
- `packages/local-collectors/src/metric-validation.ts` — warning helpers,
  including `unreadableHistoryFileWarning` (`:85-100`).
- `packages/local-collectors/src/codex-history.ts` — Codex collector; per-file
  failure precedent `recordUnreadableCodexRollout` (`:832-849`),
  `readMissedCodexRollout` (`:891-915`).
- `packages/local-machine/src/internal/codex-history.ts` — shared Codex
  listing `listCodexRolloutFiles` (`:254-265`), `resolveCodexRolloutFiles`
  (`:224-238`), `isCodexRolloutFileName`, `codexRolloutStem`.
- `packages/local-collectors/src/codex-quota-history.ts` — quota backfill.
- `packages/local-machine/src/testing/memory-storage.ts` — in-memory adapter
  of the storage seam (`readDir` at `:201-226`).

### Excerpts

The Claude per-file read has no failure isolation
(`packages/local-collectors/src/collectors/claude.ts:869-876`):

```ts
        } else {
          if (parsed > 0) {
            yield* Effect.promise(() => scheduler.yield());
          }
          const collected = yield* parseClaudeFile(storage, filePath, provider, resolveRepository, resolveProjectRoot);
          parsed++;
```

Codex already isolates it (`packages/local-collectors/src/codex-history.ts:903-914`):

```ts
    const read = yield* Effect.result(
      readCodexRolloutWithFallback(storage, filePath, (candidatePath) => {
      ...
    if (Result.isFailure(read)) {
      recordUnreadableCodexRollout(pass, filePath, read.failure);
```

A vanished entry fails the whole directory read
(`packages/local-machine/src/local-history.ts:833-836`):

```ts
        return fs.readdirSync(dirPath, { withFileTypes: true }).map((entry) => {
          const stat = fs.lstatSync(path.join(dirPath, entry.name));
```

The file budget fails the walk (`packages/local-machine/src/local-history.ts:960-970`):

```ts
          files.push(filePath);
          aggregateBytes += entry.size;
          if (files.length > maxFiles || (maxBytes !== undefined && aggregateBytes > maxBytes)) {
            return yield* Effect.fail(
              new LocalHistoryError({
                operation: 'walkFiles.completenessLimit',
```

The record budget refuses the whole file
(`packages/local-machine/src/claude-session-facts.ts:2090-2092`):

```ts
  if (input.records.length > MAX_CLAUDE_RECORDS) {
    return rejectedTranscript('record-budget');
  }
```

`record-budget` already exists as a session-detail coverage reason that
nothing produces (`packages/report-core/src/session-detail.ts:208`) and has a
UI label (`apps/web/src/lib/features/sessions/detail/rounds-model.ts:118`,
"the transcript exceeded the record budget").

The prompt-history fallback relies on the walked file list
(`collectors/claude.ts:837`), so any file the walk returned is never replaced
by a zero-token "usage unavailable" row:

```ts
  const existingSessionIds = new Set(files.map((filePath) => path.basename(filePath, '.jsonl')));
```

The quota backfill walk (`packages/local-collectors/src/codex-quota-history.ts:139-141`):

```ts
    const files = (yield* walkFiles(storage, historyPath(storage, '.codex', 'sessions'), (name) =>
      name.endsWith('.jsonl'),
    )).sort();
```

and its event identity (`:217`), which the store deduplicates on
(`packages/usage-store/src/provider-quota-store.ts:386-397`):

```ts
              sourceEvents.push({ key: `${filePath}:${offset + relativeOffset}`, observationIndex });
```

ADR 0047, Consequences: "Distillation evidence and the rollout quota backfill
still read plain rollouts only (their byte-range readers cannot address a
compressed file); compressed rollouts are unavailable to them, as before this
change."

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| One local-collectors test file | `cd packages/local-collectors && bun test src/claude-collector-cache.test.ts` | all pass |
| One local-machine test file | `cd packages/local-machine && bun test src/local-history.test.ts` | all pass |
| Package type check | `cd packages/local-collectors && bun run check` (same in `packages/local-machine`) | exit 0 |
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast checks | `bun run check` | exit 0 |
| Lint (incl. export and boundary checkers) | `bun run lint` | exit 0 |
| Type check | `bun run typecheck` | exit 0 |
| All package tests | `bun run test` | exit 0 |
| Broad gate | `bun run verify` (= check + lint + typecheck + test + build) | exit 0 |

Run gates from the main checkout or a worktree outside `.claude/`: inside
`.claude/worktrees/*`, `bun run check` inspects 0 files and still reports
success (until plan 140 lands). Agent shells may lack `node`; the repo expects
Bun (put a `node` → `bun` shim first on `PATH` if a hook needs it). No packet
needs the e2e stack.

## Scope

**In scope**: the files listed under each packet. **Out of scope**:

- `packages/usage-store/**`, any schema version, any migration.
- `apps/web/**` (the `record-budget` label already exists).
- The prompt-history fallback rule itself (plan 129); C1 only adds a guard.
- `findLatestRawCodexRateLimits` and the Codex rate-limit decoders (plan 146).
- Reading `archived_sessions` in the quota backfill (plan 146, ARCH-15).
- The shared UTF-8 decoder and line emitter in `local-history.ts`.
- Any real local history or real store: never open `$HOME/.claude`,
  `$HOME/.codex` or `$HOME/.config/ai-usage`. Tests use temp directories or
  `TestMemoryStorage`.

## Git workflow

- Branch: `fix/sources-degrade-per-file` from `main`.
- One commit per packet, conventional style as in `git log`, for example
  `fix(collectors): skip an unreadable Claude history file instead of failing the source`,
  `fix(collectors): keep a lower-bound row for a Claude session over the record budget`,
  `fix(collectors): read the newest history files past the file budget`,
  `feat(collectors): count unrecognized Claude record types`,
  `fix(collectors): backfill Codex quota snapshots from compressed rollouts`.
- Stage explicit paths only (`git add <path> …`), never `git add -A`: parallel
  sessions may share the worktree.
- Do not commit unless the operator asked; never push or open a PR; no AI or
  agent attribution anywhere.

## Design decisions (binding on the executor)

1. **A failed file costs itself, as in ADR 0047 decision 4.** It is kept as a
   typed `LocalHistoryError`, counted in one `unreadableHistoryFile` warning
   (the existing helper), weakens the Claude invocation tier by one source per
   file, gets no cache entry, and is retried next pass. Defects (thrown bugs)
   are not caught: use `Effect.result`, never `Effect.catchAll`/`catchDefect`.
2. **A failed file blocks retirement of its Session id and is never replaced
   by the fallback.** It stays in the walked list (so `existingSessionIds`
   still covers it) and enters copy selection as a result with no row and
   `parsedWithoutUsage: false`, so `selectClaudeTranscripts` can neither
   retire the id nor prefer the failed copy over a readable one.
3. **The shared reader is not changed.** A truncated multi-byte tail stays a
   per-file failure. Reason: the decoder is shared by every harness and by the
   archive path; per-file isolation already bounds the cost to that file, and
   its stored row stays active (ADR 0089).
4. **A vanished entry is skipped, not failed.** In `readDir`, an entry whose
   `lstat` fails with `ENOENT` is omitted; in the walk, a non-root directory
   whose `readDir` fails with `ENOENT` (`isMissingHistoryFileError`,
   `packages/local-machine/src/errors.ts:28`) is skipped. Any other error, and
   any failure of the root directory, still fails as today.
5. **Over the record budget, the first `MAX_CLAUDE_RECORDS` records are read
   and the row is a lower bound** (ADR 0016). The parser reads
   `records.slice(0, MAX_CLAUDE_RECORDS)`. If that yields facts: the
   projection is `partial: true`, the `grouping` coverage gets reason
   `record-budget`, status `partial`, `omittedCount: null`, and
   `facts.report.omittedRecords` carries `records.length - MAX_CLAUDE_RECORDS`
   (0 otherwise). If it yields anything else, the result is the existing
   `{ kind: 'rejected', reason: 'record-budget', rejectedMetricRecords: <the
   slice's count> }`, never `empty` (so never a retirement). The rejected
   variant's shape does not change in this packet (packet D adds two fields). Skill extraction reads the same slice and
   reports `truncated: true`. The collector's in-memory record list is not
   bounded here (unchanged memory profile; noted for plan 146).
6. **Over the file budget, read the newest files.** A new walk,
   `walkNewestFiles`, visits the whole tree and keeps the `maxFiles` newest
   matching files by `mtimeMs` (ties by path), returning
   `{ files, omittedFiles, omittedKeys }`, where `omittedKeys` is the set of
   `omittedKey(fileName)` values of the files it dropped (a caller-supplied
   key: the Claude Session id `basename(.jsonl)`, the Codex rollout stem
   `codexRolloutStem`). The keys are short strings bounded by
   `HISTORY_SCAN_MAX_VISITED_FILES`; full omitted paths are not kept. It keeps memory at most `2 × maxFiles`
   candidates (sort and truncate when the buffer doubles) and still fails with
   `walkFiles.completenessLimit` past `HISTORY_SCAN_MAX_VISITED_FILES =
   1_000_000` matching files, so the work stays bounded. `walkFiles` keeps its
   fail-closed contract for strict callers. Reason for a new export instead of
   an option: the return type differs, and four callers rely on the strict one.
7. **A pass with omitted files declares no retirement, for Claude and for
   Codex, and Claude emits no prompt-history fallback row**, because an omitted
   file is indistinguishable from a pruned one. For Codex this includes the
   import retirements of `separateCodexExternalImports`
   (`codex-history.ts:1280-1298`): it retires an imported id whenever no kept
   rollout carries it, so a cut that keeps the import copy and omits the native
   rollout would retire the stored native row. Codex also treats an omitted
   file like an unlisted `archived_sessions` directory (ADR 0047 decision 2):
   the list is incomplete.
7a. **A Session whose copies may not all have been read is not emitted.**
   Both collectors keep the fuller copy, not the newest: Claude ranks copies by
   token total, then end time (`compareClaudeCopies`, `claude.ts:756-769`), and
   Codex keeps the rollout with the larger `maxTotal` (`codexSessionsById`,
   `codex-history.ts:1302-1312`). A newest-by-mtime cut, or an unreadable
   copy, can leave only a shorter copy, and importing it would overwrite the
   richer stored row (`packages/usage-store/src/local-rows.ts:289-304`
   classifies any differing active row `updated`). Rules: Claude withholds the
   rows of every Session id in `omittedKeys` or with a failed copy (packet A),
   and Codex withholds every Session whose id is among the
   `codexRolloutSessionIdCandidates` of an omitted stem or of an unreadable
   rollout. A withheld Session keeps its stored row (ADR 0089) and is counted
   in the `historyFileBudget` or `unreadableHistoryFile` warning that caused
   it; it is read again on the next pass that sees all its copies.
8. **Warnings for loss go first.** Claude warning order:
   `unreadableHistoryFile`, `historyFileBudget`, `historyRecordBudget`, then
   the existing ones, then lineage, then `unrecognizedRecordType` last
   (informational).
9. **New warning helpers live in `metric-validation.ts`** next to
   `unreadableHistoryFileWarning`; operation codes match
   `/^[a-zA-Z0-9._-]{1,64}$/` (the sanitizer's alphabet, `source-warnings.ts:8`).
   `rejectedRecords` carries the count, as `unreadableHistoryFile` does.
10. **The Claude cache entry shape changes once per packet that adds a field**
    (B, D): bump `CLAUDE_CACHE_VERSION` and add a comment line in the existing
    history block. If B and D land in one branch before any release, one bump
    covering both is acceptable.
11. **Room under the 1,000-line cap is made by move-only extractions** before
    any new code (packet A, steps A1–A2). No new `legacy, plan 127`
    suppression anywhere. Functions that already carry one may be edited; new
    branching goes into new small helpers.
12. **Backfill archive events keep the plain file's identity** (packet E): the
    source event key of a record read from `<stem>.jsonl.zst` is
    `<same directory>/<stem>.jsonl:<decoded byte offset>`, byte-identical to the
    key the plain file produced, so the store's `provider_quota_source_events`
    lookup reports those records `unchanged` instead of inserting duplicates.

## Operator decisions

1. **Let the quota backfill read compressed rollouts (packet E).** ADR 0047
   recorded the limitation on a technical ground (byte-range reader). Options:
   (a) amend ADR 0047 and implement E as written — recommended: Codex
   compresses every finished rollout, so a machine whose engine was not
   running during a session never backfills that session's Quota snapshots,
   and the latest-quota reader already reads archives; (b) keep the
   limitation and reduce E to one test that pins "archives are skipped" plus a
   sentence in ADR 0047. Default if unanswered: (a).
2. **Operator input for packet D (not a decision).** The list of top-level
   Claude record types actually present on the operator's machine. Run, on the
   operator's own machine (read-only; nothing is written):

   ```sh
   find "$HOME/.claude/projects" -name '*.jsonl' -type f -print0 \
     | xargs -0 jq -Rr 'fromjson? | if type == "object" then (.type // "<untyped>") else "<non-object>" end' \
     | sort | uniq -c | sort -rn
   ```

   Paste only the type names and counts. If unavailable, D uses the
   code-derived list in step D1 and the first live pass names the rest in the
   local warning message.

## Packet A — Claude per-file isolation and vanished entries (NUM-04)

**Files**: `packages/local-collectors/src/collectors/claude.ts`,
`packages/local-collectors/src/collectors/claude-cache.ts` (create, move-only),
`packages/local-machine/src/local-history.ts`,
`packages/local-machine/src/history-walk.ts` (create, move-only),
`packages/local-collectors/src/claude-collector-cache.test.ts`,
`packages/local-machine/src/local-history.test.ts`,
`docs/adr/<next>-collection-degrades-per-history-file.md` (create),
`docs/adr/README.md` (table row).

### A1. Move the Claude cache out of `claude.ts` (move-only)

Move to `collectors/claude-cache.ts`: `FileFingerprint`, `ClaudeProvider`,
`ClaudeFileResult`, `ClaudeCacheEntry`, `ClaudeCache`, the version history
comment and `CLAUDE_CACHE_VERSION`, `MAX_DECLARED_CLAUDE_CHILDREN`,
`claudeCachePath`, `readClaudeCache`, `reviveClaudeCacheEntry`,
`writeClaudeCache`, `fileFingerprint`. Export what `claude.ts` imports; this is
a module-internal file (no `package.json` `exports` change). Reason for a new
module: `claude.ts` is at 962 of 1,000 lines and the cache is a self-contained
concern.

**Verify**: `cd packages/local-collectors && bun test src/claude-collector-cache.test.ts src/claude-history.test.ts src/claude-collector-attribution.test.ts` → all pass, test count unchanged; `wc -l src/collectors/claude.ts` → under 800.

### A2. Move the walk out of `local-history.ts` (move-only)

Move `walkFiles` to `packages/local-machine/src/history-walk.ts` and
re-export it from `local-history.ts` (`export { walkFiles } from './history-walk';`)
so `@ai-usage/local-machine/local-history` importers are untouched. Keep
`historyPath` where it is.

**Verify**: `cd packages/local-machine && bun test src/local-history.test.ts` → all pass; `bun run lint` → exit 0 (if `tools/check-public-package-exports.ts` refuses the re-export, STOP).

### A3. Tolerate vanished entries (decision 4)

In `readDir` (`local-history.ts:827-844`), wrap the per-entry `lstatSync` so
an `ENOENT` drops that entry and any other error rethrows. In `walkFiles`,
when `storage.readDir(current.directory)` fails for a directory other than
`dirPath` and `isMissingHistoryFileError(failure)`, skip it; otherwise fail as
today.

Tests in `local-history.test.ts`, modelled after "bounds iterative history
traversal and ignores symlink entries" (`:251`):
- a storage whose `readDir` lists a subdirectory that then fails with an
  `ENOENT` `LocalHistoryError` → the walk returns the other files;
- the same for the root directory → the walk fails;
- a non-`ENOENT` failure of a subdirectory → the walk fails.
The per-entry `ENOENT` in the real `readDir` is a race; cover it by a unit
test only if it can be made deterministic, otherwise state in the commit body
that it is covered by review.

**Verify**: `cd packages/local-machine && bun test src/local-history.test.ts` → all pass, 3 new tests.

### A4. Isolate each Claude file (decisions 1, 2, 8)

In `collectClaudeResult`, extract the cache-miss branch into a helper (for
example `readClaudeFileOrFailure`) that runs
`Effect.result(parseClaudeFile(...))`. On failure: push the
`LocalHistoryError` to a `readFailures` array, push
`{ filePath, result: <empty ClaudeFileResult with rows: [], parsedWithoutUsage: false> }`
to `transcripts`, write no `nextFiles` entry, count it in the perf span as
`unreadable`. After `selectClaudeTranscripts`, drop the rows of any Session id
that has a failed copy, even when another copy was read (decision 7a). After selection, the completeness becomes
`claudeObservationCompleteness(rejectedObservations + readFailures.length, observationsTruncated)`
— do not add the failures to `rejectedObservations` itself (that would make
`skillObservationValidation` claim malformed skill records). Prepend
`unreadableHistoryFileWarning('claude', readFailures)` to the warnings.

Tests in `claude-collector-cache.test.ts` (it builds homes with
`createLocalHistoryStorage(home)` and real files; follow its `jsonl()` and
`assistant()` helpers):
- two Session files, one valid, one with an invalid UTF-8 byte sequence in
  the middle (`Buffer.from([0xff, 0xfe])` between two lines) → the pass
  succeeds, emits the valid Session's row, one warning with operation
  `unreadableHistoryFile` and `rejectedRecords: 1`, and
  `observationCompleteness.invocation.rejected >= 1`;
- the damaged file is retried: a second pass after replacing it with valid
  content emits its row (no stale cache entry);
- a damaged file whose Session id also has a `history.jsonl` prompt entry →
  no "usage unavailable" fallback row for it;
- two copies of one sub-agent Session id (as the existing selection tests
  build them), one damaged and one that parsed without usage → the id is not
  in `retiredSourceSessionIds`;
- two copies of one sub-agent Session id, the fuller one damaged and the
  shorter one readable → no row for that id (the stored, fuller row is not
  overwritten).

**Verify**: `cd packages/local-collectors && bun test src/claude-collector-cache.test.ts` → all pass, 5 new tests.

### A5. Record the decision

Write `docs/adr/<next free number>-collection-degrades-per-history-file.md`
(take the next free number in `docs/adr/` at execution time; 0093 is the last
on main and 0086–0088 collide with an unmerged branch, do not reuse them).
Plans 129, 130 and 133 each add an ADR and may run in parallel worktrees:
re-check the number at merge time and, if another plan took it first,
renumber this ADR and every reference to it (file name, title, README row,
amendments in B, C1, C2).
Status Accepted, Extends 0016, 0017, 0047, 0089. Decision: the per-file rule
of ADR 0047 decision 4 applies to every file-based collector, starting with
Claude, with decisions 1–4 above. Add the table row in `docs/adr/README.md`.

**Done criteria (A)**: the A1–A4 verify commands pass;
`cd packages/local-collectors && bun run check` and the same in
`packages/local-machine` exit 0; `bun run lint` exits 0;
`wc -l packages/local-collectors/src/collectors/claude.ts packages/local-machine/src/local-history.ts`
both under 1,000.

## Packet B — Lower-bound row over the record budget (NUM-05)

**Files**: `packages/local-machine/src/claude-session-facts.ts`,
`packages/local-machine/src/claude-session-facts.test.ts`,
`packages/local-collectors/src/collectors/claude.ts`,
`packages/local-collectors/src/collectors/claude-cache.ts`,
`packages/local-collectors/src/metric-validation.ts`,
`packages/local-collectors/src/claude-collector-cache.test.ts`, the ADR of A.

### B1. Parser (decision 5)

In `parseClaudeTranscript` replace the early refusal with the slice; thread
`omittedRecords` into `facts.report` (add the field to the report type) and
add `record-budget` to `groupingReasons` with `omittedCount: null` when
`omittedRecords > 0`; set `projection.partial` when `omittedRecords > 0`.
Map any non-`facts` outcome of a truncated input to the `record-budget`
rejection. In `extractClaudeSkillObservations`, extract from the same slice
and return `truncated: true` when the input exceeded the budget. Update the
`record-budget` line of the `ClaudeTranscriptRejection` doc comment
(`:160`): "more records than the reader accepts and the records within the
budget hold no usage session".

Tests in `claude-session-facts.test.ts`:
- the existing case "the transcript exceeds the record budget" (`:1294-1297`)
  passes unchanged;
- `MAX_CLAUDE_RECORDS` dated records with one assistant reply carrying usage,
  plus 5 more records → `kind: 'facts'`, `report.omittedRecords === 5`,
  `projection.partial === true`, the reply's tokens counted,
  `detailFacts.coverage.grouping.reasons` contains `record-budget`;
- a usage reply placed after the budget is not counted (the row is a lower
  bound, not a guess).

### B2. Collector

Add `recordBudgetTruncated: boolean` to `ClaudeFileResult` (cache revive
validates it; bump `CLAUDE_CACHE_VERSION`, decision 10). Set it when
`parsed.kind === 'facts' && parsed.facts.report.omittedRecords > 0` or
`parsed.kind === 'rejected' && parsed.reason === 'record-budget'`. Add
`recordBudgetHistoryFileWarning(harness, files)` to `metric-validation.ts`:
operation `historyRecordBudget`, message
`` `${files} ${harness} history file(s) exceed the ${MAX} record budget; their sessions count only the records within it and are lower bounds.` ``,
`rejectedRecords: files`. Emit it in the order of decision 8.

Test in `claude-collector-cache.test.ts`: a home with one file over the
budget (write the lines in a loop; use cheap dated `system` records plus one
usage reply) → one row with `partial` set, one `historyRecordBudget` warning
with `rejectedRecords: 1`, no `skillObservationTruncated`-only outcome; a warm
second pass reports the same warning (cached flag).

**Verify**: `cd packages/local-machine && bun test src/claude-session-facts.test.ts` and `cd packages/local-collectors && bun test src/claude-collector-cache.test.ts` → all pass.

### B3. Amend the ADR of A with a dated "Record budget" section.

**Done criteria (B)**: verify commands above pass; both package `bun run check`
exit 0; `rg -n "return rejectedTranscript\('record-budget'\)" packages/local-machine/src/claude-session-facts.ts`
returns at most one match, inside the truncated non-facts mapping.

## Packet C1 — Newest files past the budget, Claude (NUM-06)

**Files**: `packages/local-machine/src/history-walk.ts`,
`packages/local-machine/src/local-history.ts` (interface + re-export),
`packages/local-machine/src/history-budgets.ts`,
`packages/local-machine/src/testing/memory-storage.ts`,
`packages/local-machine/src/local-history.test.ts`,
`packages/local-collectors/src/collectors/claude.ts`,
`packages/local-collectors/src/metric-validation.ts`,
`packages/local-collectors/src/claude-collector-cache.test.ts`, the readDir
stubs in `packages/local-collectors/src/codex-history.test.ts`,
`codex-incremental-collection.test.ts`, `datasets.test.ts` (type fixes only),
the ADR of A.

### C1.1. Give directory entries their mtime

Add `mtimeMs: number` to `LocalHistoryDirEntry` (`local-history.ts:22-27`);
fill it from the `lstat` already made in `readDir`. In `TestMemoryStorage`,
keep an optional per-file mtime (a `setMtime(relativePath, mtimeMs)` helper;
default 0) and return it from `readDir`. Fix the readDir stubs listed above so
the packages type-check.

### C1.2. `walkNewestFiles` (decision 6)

In `history-walk.ts`, factor the traversal shared with `walkFiles` (depth
bound, symlink exclusion, decision 4) and add
`walkNewestFiles(storage, dirPath, include, omittedKey, budgets?: { maxDepth?, maxFiles?, maxVisitedFiles? })
: Effect<{ files: string[]; omittedFiles: number; omittedKeys: ReadonlySet<string> }, LocalHistoryError>`
(decision 6).
Add `HISTORY_SCAN_MAX_VISITED_FILES = 1_000_000` to `history-budgets.ts` with
a one-line comment. Re-export from `local-history.ts`.

Tests in `local-history.test.ts` (real temp dir, `fs.utimesSync` to set mtimes):
- 5 files, `maxFiles: 2` → the 2 newest, `omittedFiles: 3`, `omittedKeys`
  holding the keys of the 3 oldest;
- under the budget → every file, `omittedFiles: 0`, same set as `walkFiles`;
- more matching files than `maxVisitedFiles` → fails with
  `walkFiles.completenessLimit`.

### C1.3. Claude collector (decisions 7, 7a, 8)

Introduce `collectClaudeResultWith(options: { maxFiles?: number })` and define
`collectClaudeResult = collectClaudeResultWith({})` (precedent:
`readCodexUsageSessionsResultWith`, `codex-history.ts:1445`); export it from
the module only, not from `collectors/index.ts`. Use `walkNewestFiles` with
`maxFiles ?? HISTORY_SCAN_MAX_FILES`. When `omittedFiles > 0`: return
`retiredSourceSessionIds: []`, skip the prompt-history fallback rows, withhold
the rows of every Session id in `omittedKeys` (decision 7a), add
`omittedFiles` to the invocation tier's `rejected`, and emit
`omittedHistoryFilesWarning(harness, omitted, budget)` (operation
`historyFileBudget`, message
`` `Read the ${budget} most recently changed ${harness} history files of ${budget + omitted}; ${omitted} older file(s) were not read this pass and their stored sessions are unchanged.` ``,
`rejectedRecords: omitted`).

Tests in `claude-collector-cache.test.ts` with `collectClaudeResultWith({ maxFiles: 2 })`:
- 3 Session files with distinct mtimes → rows for the 2 newest only, one
  `historyFileBudget` warning, `rejectedRecords: 1`;
- one omitted file whose Session id is in `history.jsonl` → no fallback row;
- an omitted copy beside a kept copy that parsed without usage → no
  retirement declared;
- starting from a fuller stored row: a first pass with no budget collects
  two copies of one sub-agent Session id (the fuller one older by mtime);
  a second pass with `maxFiles` cutting the older copy → no row for that id,
  so importing the second pass leaves the fuller row's tokens unchanged
  (assert on the collected rows; the store's overwrite rule is
  `local-rows.ts:289-304`).

**Verify**: `cd packages/local-machine && bun test src/local-history.test.ts`; `cd packages/local-collectors && bun test src/claude-collector-cache.test.ts` → all pass; `bun run typecheck` → exit 0.

### C1.4. Amend the ADR of A with a dated "File budget" section.

**Done criteria (C1)**: verify commands pass;
`rg -n "walkFiles\(storage, dir" packages/local-collectors/src/collectors/claude.ts` → no match.

## Packet C2 — Newest rollouts past the budget, Codex (NUM-06)

**Files**: `packages/local-machine/src/internal/codex-history.ts`,
`packages/local-machine/src/codex-session-analysis.ts`,
`packages/local-collectors/src/codex-history.ts`,
`packages/local-collectors/src/collectors/codex.ts`,
`packages/local-collectors/src/codex-history.test.ts`,
`docs/adr/0047-codex-compressed-rollout-discovery.md` (amendment),
the ADR of A.

Current consumers of `archivedWalkFailure` (all verified at `bd020477`):
`internal/codex-history.ts:263-271` (list and strict list),
`codex-session-analysis.ts:173-174,203` (detail "not found" and ancestor
truncation), `codex-history.ts:1089` (resident index), `:1122-1135`
(observation completeness, cache retention via `unlistedDirectory`), `:964`
(index refill), `:1476-1477` (ownership deferral), `:1555` (latest quota),
`collectors/codex.ts:83-85` (warning).

### C2.1. List

`listCodexRolloutFiles` walks both directories with `walkNewestFiles` (key:
`codexRolloutStem`) and adds `omittedFiles: number` (sum of both walks) and
`omittedStems: ReadonlySet<string>` (union) to `CodexRolloutFileList`. Add one
exported helper `codexRolloutListIncomplete(list): boolean` =
`list.archivedWalkFailure !== null || list.omittedFiles > 0`.
`listCodexSessionFiles` (strict) fails when `omittedFiles > 0` with a
`LocalHistoryError` of operation `walkFiles.completenessLimit`.

### C2.2. Consumers

Replace each "is the list complete?" use of `archivedWalkFailure` with
`codexRolloutListIncomplete(list)`: detail not-found and ancestor truncation,
resident index (`resident` only when complete; no refill when incomplete),
ownership deferral (`isUnreadableSession` true for any missing ancestor when
incomplete), observation completeness (+1 per tier when omitted, as for the
unlisted directory). Cache retention: when `omittedFiles > 0`, skip the stale
deletion in `writeCodexSessionCache` (pass a flag next to `unlistedDirectory`;
omitted paths are unknown, so no prefix can protect them). Keep the
`unlistedHistoryDirectory` warning for the archived walk; add
`omittedHistoryFilesWarning('codex', …)` in `collectors/codex.ts`.
Thread a `maxFiles` test override the same way C1.3 did (an internal option of
`readCodexUsageSessionsResultWith`, not a package export).
Retirements and withholding (decisions 7, 7a): when `omittedFiles > 0`,
`retiredSourceSessionIds` is `[]` (including the import ids of
`separateCodexExternalImports`); and in `readCodexUsageSessionsResultWith`,
before `codexCollectedSession`, withhold every Session whose id is in the
candidate set built from `omittedStems` and from the unreadable rollouts'
file names (the same `codexRolloutSessionIdCandidates` construction as
`unreadableSessionIds`, `codex-history.ts:1471-1475`). Count withheld Sessions
in the `historyFileBudget` warning's message, not as a new code.

Tests in `codex-history.test.ts`, modelled after "skips a corrupt archive with
a warning and keeps collecting the rollouts beside it" (`:3692`):
- 3 rollouts, override `maxFiles: 2` → the 2 newest collected, one
  `historyFileBudget` warning;
- a child rollout kept whose parent rollout was omitted, the child holding no
  tokens of its own after prior usage → held back (`deferredUsageOwnership`),
  as with an unlisted archived directory;
- the session detail of an omitted rollout's id fails with a typed error
  instead of returning `null`;
- an external-import rollout (newer) kept and the native rollout with the
  same id (older) omitted → that id is not in `retiredSourceSessionIds`;
- starting from a fuller stored row: a native rollout and its resumed
  continuation share an id, the older file carrying the larger `maxTotal`;
  a pass whose cut omits it → no row for that id (the fuller stored row
  stays), while a pass without a cut emits the fuller reading.

### C2.3. Amend ADR 0047 decision 2 and the ADR of A: an over-budget listing is
incomplete the same way an unlisted `archived_sessions` is.

**Verify**: `cd packages/local-collectors && bun test src/codex-history.test.ts src/codex-incremental-collection.test.ts` and `cd packages/local-machine && bun test` → all pass.

**Done criteria (C2)**: verify passes; `rg -n "archivedWalkFailure !== null \|\| unreadableSessionIds" packages/local-collectors/src/codex-history.ts` → no match (replaced by the helper).

**C2-specific STOP**: after decision 7a is implemented, any test still shows
a pass emitting a Session with fewer tokens than a fuller copy that was
omitted or unreadable, or a retirement declared while files were omitted.
Stop and report; do not widen the store's classifier (plan 129's territory).

## Packet D — Unrecognized Claude record types (K10 first half, SF)

**Files**: `packages/local-machine/src/claude-session-facts.ts`,
`packages/local-machine/src/claude-session-facts.test.ts`,
`packages/local-collectors/src/collectors/claude.ts`,
`packages/local-collectors/src/collectors/claude-cache.ts`,
`packages/local-collectors/src/metric-validation.ts`,
`packages/local-collectors/src/claude-collector-cache.test.ts`.

### D1. Known types

In `claude-session-facts.ts` declare `CLAUDE_KNOWN_RECORD_TYPES` (a
`ReadonlySet<string>`) with one comment line per group: types the parser
consults (`user`, `assistant`, `system`, `ai-title`, `pr-link`) and housekeeping
types it deliberately ignores, named in its own doc comments (`mode`,
`last-prompt`, `bridge-session`, `claude-session-facts.ts:160-170`), plus
`permission-mode`, which appears as a housekeeping record in the parser's test
(`claude-session-facts.test.ts:1227`), plus the
operator's list from "Operator decisions" item 2. Do not invent names beyond
those sources.

### D2. Count

`parseClaudeEvents` (`:558-583`) counts object records whose `type` is a
string outside the set, and keeps up to 8 distinct such names, each reduced to
`[a-zA-Z0-9._-]` and 64 characters. Expose `unrecognizedRecords: number` and
`unrecognizedTypes: string[]` on every variant of the parse result
(add the two fields to the rejected and empty variants and to `facts.report`;
update the expectations of the rejection table in `claude-session-facts.test.ts`
accordingly). The count is informational: it changes no classification, no
retirement and no `partial` flag.

### D3. Collector

Cache both fields in `ClaudeFileResult` (decision 10), sum counts and union
names (cap 8) over retained files, and emit last
`unrecognizedHistoryRecordWarning(harness, count, names)`: operation
`unrecognizedRecordType`, local message names the types, `rejectedRecords:
count`.

Tests: parser — a file with a dated `user`/`assistant` exchange plus two
`future-kind` records → facts unchanged versus the same file without them,
`unrecognizedRecords: 2`, `unrecognizedTypes: ['future-kind']`; collector —
one `unrecognizedRecordType` warning with `rejectedRecords: 2`, last in the
list, and the same on a warm pass.

**Verify / done (D)**: `cd packages/local-machine && bun test src/claude-session-facts.test.ts`; `cd packages/local-collectors && bun test src/claude-collector-cache.test.ts` → all pass; both package `bun run check` exit 0.

## Packet E — Quota backfill reads compressed rollouts (A4, TEST-06)

Execute only under operator decision 1(a); under 1(b) write the single test
"a `.jsonl.zst` rollout contributes no Quota snapshot" and the ADR sentence,
then stop.

**Files**: `packages/local-machine/src/local-history.ts` (the
`carriageReturns` count only), `packages/local-machine/src/testing/memory-storage.ts`,
`packages/local-machine/src/local-history.test.ts`,
`packages/local-collectors/src/codex-quota-history.ts`,
`packages/local-collectors/src/codex-quota-history.test.ts`,
`docs/adr/0047-codex-compressed-rollout-discovery.md` (amendment).

### E1. Amend ADR 0047 first

Add "Amendment <date>: the quota backfill reads archives" under the existing
amendment: the backfill lists `.jsonl` and `.jsonl.zst` under
`~/.codex/sessions` with one file per stem (plain wins), reads an archive
whole, once, through `readLines` (no partial archive cursor), keys its events as the
plain file would (decision 12), and fails a batch on an oversized archive line
exactly as on a plain one. Replace the backfill half of the Consequences
sentence quoted above. `archived_sessions` stays out (plan 146).

### E2. Implementation

1. Walk with `isCodexRolloutFileName` and pass the result through
   `resolveCodexRolloutFiles(files, sessionsDir)` (both exported by
   `@ai-usage/local-machine/internal/codex-history`).
2. Extract the plain-file branch of the loop into a helper and add an archive
   helper; the loop keeps its legacy suppression and gains no branch beyond
   the dispatch.
3. **One archive is read whole, in one batch; no per-batch byte slicing for
   archives.** `readLines` has a `void` visitor and no early stop
   (`packages/local-machine/src/local-history.ts:74-78`, `:807-811`), so slicing
   an archive into `bytesRemaining` pieces (2 MiB by default,
   `codex-quota-history.ts:15`) would decode the whole archive once per batch:
   about 50 full decodes for a 100 MB rollout. Rules: an unfinished archive is
   processed only when `bytesRemaining > 0` at its turn; its decoded bytes are
   charged to `bytesRemaining` after the read (the remainder may go negative,
   which ends the batch with `hasMore` set if files remain, exactly as the loop
   head already does at `:151-153`). Archives are finished files (ADR 0047
   context), so one read covers them for good.
4. `RolloutCursor` gains optional `decodedBytes` (archives only; `parseCursor`
   validates it as a non-negative safe integer). After a successful archive
   read the checkpoint is `{ ...metadata, offset: result.bytes, decodedBytes:
   result.bytes }`. An archive is skipped when `size` and `mtimeMs` match and
   `decodedBytes` is present. Do not use the plain check
   `cursor.offset >= metadata.size` for an archive: a decoded offset routinely
   exceeds the compressed size. Resumption: there is no partial archive cursor.
   An archive whose read failed, or whose `size`/`mtimeMs` changed (rewritten),
   is read again whole on a later batch; records already imported come back
   with identical keys (decision 12) and the store counts them `unchanged`
   (`provider-quota-store.ts:386-397`). A plain file's existing cursor is not
   consulted for its archive; the key dedupe makes that unnecessary.
5. The archive helper calls `storage.readLines(path, visit)`; the visitor
   tracks each line's start (`Buffer.byteLength(line) + 1` per line, empty
   lines included) and emits every rate-limit event at or after `from`. The
   shared emitter strips a trailing `\r` before calling the visitor
   (`packages/local-machine/src/local-history.ts:349`, `:377`) while the plain
   backfill path counts that byte (`codex-quota-history.ts:203-224`), so one
   CRLF line and an unterminated final line cancel out in any total check and
   every later offset would be off by one. Therefore, before this step,
   extend the `readLines` result with `carriageReturns: number` (records whose
   trailing `\r` the emitter stripped), counted in `createBoundedLineEmitter`
   and reported by both adapters (`createLocalHistoryStorage` and
   `TestMemoryStorage`; if the memory adapter splits lines on its own regex,
   count there too); existing callers ignore the field. After the read: if
   `result.oversizedLines > 0`, fail with the existing
   `quotaHistoryLineBudget` operation (parity with `:193-199`); if
   `result.carriageReturns > 0`, fail with a new operation
   `quotaHistoryArchiveOffsets` (decoded positions are not recoverable; Codex
   writes LF); with no carriage return, the tracked total must equal
   `result.bytes` or `result.bytes + 1` (final line without newline), and any
   other total also fails with `quotaHistoryArchiveOffsets` rather than emit
   keys that could duplicate stored events.
6. Event key per decision 12: strip the trailing `.zst` from the path; the
   offset is the line's decoded start, which equals its byte offset in the
   plain file.
7. Observation bound: the store refuses a batch of more than 10,000
   observations (`packages/usage-store/src/provider-quota-store.ts:121`). If
   an archive's events plus those already collected in the batch would exceed
   it, end the batch before that archive (`hasMore` set) unless it is the
   batch's first file; an archive that alone exceeds the bound is a STOP
   (report its synthetic size; do not raise the store bound).

### E3. Tests in `codex-quota-history.test.ts` (real temp dirs; archives with
`Bun.zstdCompressSync`, as `packages/local-machine/src/local-history.test.ts:525` does)

- a rollout present only as `.jsonl.zst` with two `token_count` events →
  two observations;
- the same content read once as `.jsonl` then, with the plain file replaced
  by its archive, read again → identical `sourceEvents` keys (the dedupe
  contract), and the archive's cursor marks it done on the third batch;
- plain and archive of one stem side by side → only the plain file is read;
- with `maximumBytes: 64`, an archive larger than 64 decoded bytes followed by
  a plain rollout → the whole archive's events in the first batch, `hasMore`
  true, the plain rollout in the second batch, and the archive skipped in the
  third (its cursor carries `decodedBytes`), no event emitted twice;
- an archive older than `from` by mtime → skipped;
- an archive whose content has one CRLF line in the middle and an
  unterminated final line → the batch fails with
  `quotaHistoryArchiveOffsets` and emits no event; the same content as a plain
  file yields keys that the LF-only variant's archive reproduces exactly
  (compare against the plain path's keys, not against a computed total);
- in `packages/local-machine/src/local-history.test.ts`: `readLines` reports
  `carriageReturns` for a plain file and for its `.zst` archive.

**Verify / done (E)**: `cd packages/local-collectors && bun test src/codex-quota-history.test.ts` → all pass, 6 new tests, and `cd packages/local-machine && bun test src/local-history.test.ts` passes with 1 new test; `bun run check` in `packages/local-collectors` exit 0; `rg -n "name.endsWith\('.jsonl'\)" packages/local-collectors/src/codex-quota-history.ts` → no match.

## Test plan (summary)

All tests assert through the collector, parser or storage seams; none reads a
source file. Models: `claude-collector-cache.test.ts` (Claude homes on disk),
`codex-history.test.ts` "skips a corrupt archive with a warning…" (Codex
per-file failure), `local-history.test.ts` walk tests,
`codex-quota-history.test.ts` (backfill cursors). No `.only`/`.skip`. Expected
new tests: A 8, B 3, C1 7, C2 5, D 2, E 7.

## Done criteria (whole plan)

- [ ] Every packet's done criteria hold.
- [ ] `bun run verify` exits 0 on the branch.
- [ ] `rg -c "legacy, plan 127" packages/local-collectors/src packages/local-machine/src packages/usage-engine-runtime/src | awk -F: '{s+=$2} END {print s}'` prints at most `102` (the count at `bd020477`).
- [ ] `wc -l` of every non-test file touched without a file-level suppression is under 1,000.
- [ ] `git status --short` lists only files named in the packets.
- [ ] `docs/adr/README.md` lists the new ADR; ADR 0047 carries the amendments of C2 and E (if executed).
- [ ] `plans/README.md` status row updated (unless a reviewer maintains it).

## STOP conditions

- An excerpt in "Current state" no longer matches its symbol's logic.
- A test shows a pass emitting a row with fewer tokens than the stored row of
  the same Session because of this plan (a skipped, truncated or omitted file
  must never shrink a stored row).
- A pass declares a retirement for a Session id one of whose files failed,
  was truncated or was omitted.
- Any change to `packages/usage-store/**`, a schema version, a migration or a
  `package.json` `exports` map appears necessary.
- `bun run lint` rejects the `history-walk.ts` re-export or the
  `claude-cache.ts` module.
- A new `legacy, plan 127` suppression would be needed.
- The C2-specific STOP above.
- Packet E: one synthetic archive alone yields more than 10,000 observations
  (step E2.7).
- Operator decision 1 answered (b) while E is in progress: drop to the
  single-test variant.

## Findings re-checked and dropped or corrected

- NUM-05 "no warning at all": corrected. `skillObservationTruncated` fires
  (`claude-session-facts.ts:2008-2016`, `claude.ts:947-949`); it names skill
  observations, not usage. B replaces the silence about usage.
- NUM-06 line reference `history-budgets.ts:14`: the constant is at `:13`.
- K10 first half for Codex: not planned. The Codex parser selects lines by
  payload substrings before any JSON parse (`internal/codex-history.ts:622-658`,
  `:1630-1635`) and consults the top-level type only for `session_meta` and
  `turn_context`; a reliable type counter would parse every skipped line, the
  cost the gate exists to avoid. A Codex drift signal belongs on the parse
  result (a rollout with task records and no `token_count`) and needs its own
  design.
- K10 first half for OpenCode and Cursor: not planned here. Cursor already
  fails visibly on missing CSV headers (`collectors/cursor-csv.ts:147`);
  OpenCode v2 drift could be one `GROUP BY type` over `session_message`
  (`collectors/opencode.ts:204-205`), deferred until its known type list can be
  established.
- Truncated multi-byte tail (`local-history.ts:426`): kept as a per-file
  failure by design decision 3, not fixed in the reader.

## Maintenance notes

- Plan 146 (collection seams) will move the Claude per-file read and the Codex
  listing behind one reading module per harness: `walkNewestFiles`,
  `codexRolloutListIncomplete` and the per-file failure shape are the
  contracts it must keep. It also owns the Claude cache's silent skip above
  `COLLECTOR_CACHE_MAX_BYTES` (`claude-cache.ts` after A1) and the
  collector's unbounded in-memory record list (decision 5).
- The warning budget is 8 per source. Claude can now emit up to four new
  codes; if a later change adds more, revisit decision 8 rather than raising
  the cap silently.
- A reviewer should check: every new failure path uses `Effect.result` on
  `LocalHistoryError` only; the copy selection still retires only when every
  copy parsed without usage; the archive offset arithmetic in E against the
  plain path's (`codex-quota-history.ts:203-224`).
- The plain backfill path fails a batch on a record over the line budget
  (`codex-quota-history.ts:192-199`), and E keeps parity. Whether that stalls
  the backfill on one file across passes was not examined here; it is a
  candidate for plan 132 (bounded retries) if confirmed.
- Unconfirmed residual (review lead, not fixed): the store skips an existing
  source event key without comparing content (`provider-quota-store.ts:388`),
  so an archive rewritten with different bytes under the same path would have
  its changed events at reused offsets dropped. Nothing shows that Codex
  rewrites an archive in place: per ADR 0047, a resumed thread is rehydrated
  to a plain file, which wins over its archive. The plain path has the same
  property for a rewritten plain file. Revisit if Codex starts editing
  archives.
- Upgrading the operator's real store is not involved: no schema changes.
  Fixture tests do not prove behaviour on real history; the first live passes
  after merge should be read for the new warning codes.
