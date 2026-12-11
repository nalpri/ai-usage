# Plan 157: Count each Claude call once, in the session that made it

> **Executor instructions**: This plan has two code and documentation packets
> (A, B) that land together on one branch, and one count packet (C) that runs
> on copies of real data. Execute A, then B, inside their write scopes. Run
> every verification command and confirm the expected result before the next
> step. If a STOP condition occurs, stop and report; do not improvise. No test
> may open a real store, a real harness history directory or anything under
> `$HOME/.config/ai-usage`: every test runs on a temporary directory. Packet C
> follows the operator counts rule in `plans/README.md` ("Operator answers
> (2026-12-05)"): a `VACUUM INTO` copy in an owner-only scratch directory,
> harness history read for metadata only, counts and field names reported,
> no prompt, title, session id or path quoted, the copy deleted after use.
> The first real engine start on this code writes the store and stays the
> operator's. When done, update this plan's status row in `plans/README.md`,
> unless the orchestrator that dispatched you said it maintains the index.
>
> **Drift check (run first)**:
> `git diff --stat e96531fa..HEAD -- packages/local-machine/src/claude-session-facts.ts packages/local-machine/src/claude-session-analysis.ts packages/local-collectors/src/collectors/claude.ts packages/local-collectors/src/collectors/claude-cache.ts packages/report-core/src/merge-bundle.ts packages/usage-engine-runtime/src/source-adapters.ts docs/session-analysis-sources.md docs/local-store-upgrade.md CONTEXT.md`
> If any of these changed, compare the "Current state" excerpts against the
> live code. A mismatch in a cited symbol is a STOP. A moved line number is
> not. If `CLAUDE_CACHE_VERSION` is no longer 26, another plan has bumped it
> first: raise it by one from its current value.

## Status

- **Priority**: P1
- **Effort**: M overall (A: M, B: S, C: about one hour of counting)
- **Risk**: MED. On the first pass after it lands, the Claude totals of this
  machine drop by the replayed calls (1,496,170,653 tokens measured on
  2026-12-05). That drop is intended. The cache version bump makes that pass
  re-read every Claude transcript once.
- **Depends on**: plan 129 (wave B, pull request #119): ADR 0089 as amended
  on 2026-12-05 and the engine test file
  `collected-usage-preservation.integration.test.ts`. Plan 130 (same branch)
  set `CLAUDE_CACHE_VERSION` to 26. Plans 146 packet A, 153 packet A and 154
  step 4 also raise the Claude cache version. Each raises it once at execution
  time, from the value it finds.
- **Category**: bug (data correctness)
- **Planned at**: commit `e96531fa` (head of `plans-wave-b-data-correctness`),
  2026-12-05
- **Origin**: plan 129 packet D, check D5 (NUM-15 item 1), and the
  measurement recorded in "Measured on 2026-12-05" below

## Why this matters

When a Claude session is forked or resumed, the new session's transcript
starts with a copy of the session it continues. The copy repeats every model
call of that prefix with the same request identity, the same timestamps and
the same token counts. The collector deduplicates calls only inside one
transcript, so each copied call counts again in the new session's usage row.
On the operator's machine, 7,129 calls count twice. That is
1,496,170,653 tokens: 5.48 % of this machine's active Claude tokens, and
3.09 % of all active Claude tokens in the store. Every additional fork of a
long session adds its whole prefix again. The forks also re-declare the child
sessions their origin launched (129 declarations on 2026-12-05). This makes
the same child appear under two parents.

After this plan, a session's row counts only the records the session wrote
itself. The calls a fork or resume replays stay in the row of the session that
made them, so each call counts once. The proof comes from the replaying
transcript alone, so pruning the origin later changes nothing.

## Packet status

| Packet | What | Findings | Branch | Status |
|---|---|---|---|---|
| A | The Claude parser reads a session's own records only; the cache version moves once | D5-1, D5-2, D5-3 | `fix/claude-replayed-calls-counted-once` | MERGED to main as #130 (`a97ac18e`, 2026-12-06) |
| B | ADR, upgrade note and vocabulary for replayed calls | D5-1 | same branch, separate commit | MERGED to main as #130 (`a97ac18e`, 2026-12-06) |
| C | Counts on copies of real data, before the change and after the operator's first start | D5-1 residuals | none (no code) | DONE, no code: counts on a store copy before the change (2026-12-06) and after the operator's first start; still to count: replayed Skill calls whose `tool_use` block has no id |

A and B land in one pull request: B documents the store behaviour A changes.
Run C1–C3 before the operator's first real start on this code, and C4 after it.

## Findings covered

| Label | Statement | Resolved by | Verification at planning |
|---|---|---|---|
| D5-1 | A forked or resumed Claude session counts the calls of the prefix it replays a second time | Packet A | Measured on real metadata (below). A metadata-only census of the exact rule of design decision 2 drops 7,129 calls and 1,496,170,653 tokens, exactly the marked ones. The 73 matching store rows are confirmed on two store copies. A prototype wired as A4 describes kept the three package suites green at `e96531fa` and was then removed. |
| D5-2 | A fork re-declares the child sessions its origin launched, so one child gets two declared parents (`claude.lineage-conflict`) | Packet A (side effect of D5-1's rule) | Same parser run: declared child sessions in the 73 replaying transcripts go from 129 to 0. |
| D5-3 | The replayed prefix moves a fork's start date to its origin's start and counts the origin's rounds and tools again | Packet A | Same parser run: the start date moves later in all 73, rounds 429 → 189, tools 12,051 → 4,205. End date, dominant model, first folder and title do not change. |
| D5-R | Replays that carry no mark (119 calls in 9 transcripts) | Not resolved: a recorded residual (design decision 4) | Census below; packet C re-measures it. |

## Measured on 2026-12-05

Read-only. Four kinds of run, all on 2026-12-05:
- **Census.** It read the transcripts in place for metadata only: record
  types, field names, identifiers, timestamps and token counts.
- **Parser run.** It ran the repository parser in memory on the replaying
  transcripts. That parser reads prompt text to count rounds and derive
  titles. The run printed aggregate counts only, but reading prompt text
  departs from the operator counts rule ("Only counts, distributions and
  field names are read"). Packet C does not repeat it: its census reads
  metadata only.
- **Rule census.** After review, a metadata-only census applied the exact rule
  of design decision 2, twice, about 30 minutes apart.
- **Store copies.** The store was read through `VACUUM INTO` copies in `0700`
  scratch directories, each deleted afterwards.

No prompt, title, session id or path was kept or printed.

**Transcripts.**
- 1,859 transcript files, about 4.3 GB, under 1,735 distinct names (124
  same-name sub-agent copies, which the collector already reduces to one
  copy). The rule census, run later the same day, saw 1,864 and then 1,866
  files.
- 123,834 calls counted per transcript file, the same-name copies included.
  116,484 distinct call keys (`message.id:requestId`, the key
  `collectClaudeAssistants` uses).

**Shared calls.**
- 4,408 call keys appear under more than one name. Plan 129's D5 found 4,444
  with a wider filter that also took `<synthetic>` and usage-less replies.
- Counted per name, they involve 118 names and 7,252 extra copies: 7,129
  marked copies and 123 unmarked ones.
- The per-file count holds 98 more copies. They sit in same-name sub-agent
  copies, which the collector already drops.
- Upper bound of tokens counted more than once: 1,514,448,832, which is 5.87 %
  of the distinct Claude tokens.
- Copies are identical. In 4,407 of the 4,408 keys every copy has the same
  timestamp and the same per-type token counts.

**Replay marks inside the replaying transcript.** Claude Code writes two
encodings:

- `forkedFrom`, an object with the field names `sessionId` and `messageUuid`.
  - It is carried by 5,863 copied calls in 64 top-level transcripts, all with
    the `sdk-ts` entrypoint.
  - On a copy, the record's own `sessionId` and `uuid` are rewritten to the
    new session. `forkedFrom.sessionId` names the origin transcript.
    `forkedFrom.messageUuid` equals the `uuid` of the origin's copy of the same
    call in all 5,863 cases.
  - Only `user`, `attachment` and `assistant` records carry it. In every one of
    the 64 transcripts the records carrying it form one leading block, and
    none follows an own record (the rule census below confirms this).
- The origin's `sessionId`, kept unchanged on the copy (the `uuid` is kept too).
  - It is carried by 1,266 copied calls in 9 top-level transcripts with the
    `claude-desktop` entrypoint.
  - 22 record types carry it, among them `user`, `assistant`, `attachment`,
    `system`, `queue-operation`, `custom-title` and `pr-link`.

**What the marks prove.**
- Every one of the 7,129 marked calls names an origin transcript that is
  present and holds the same call.
- No call that appears under one name only carries a mark.
- No transcript mixes marked and unmarked records of one call.
- The rule census found 74 top-level transcripts with a mark: 73 with marked
  calls, and 1 whose records are all marked and hold no call.
- In all 74, the exact rule of design decision 2 takes a non-empty leading
  prefix. Where the scan ends:
  - in 64, at an own `atis-latch` record (`sdk-ts` forks);
  - in 9, at an own `custom-title` record (`claude-desktop` resumes);
  - in 1, at the end of the file (the fully replayed transcript).
- The prefix drops 7,129 calls and 1,496,170,653 tokens: exactly the marked
  calls. No marked record follows the prefix, no call is split across its
  boundary, and every dropped call is counted by another transcript.
- Inside the prefix there are 99 records without a `sessionId` field:
  `file-history-delta` 63, `file-history-snapshot` 27, `started` 8,
  `launched` 1. No other record without a `sessionId` sits inside a replayed
  block.
- Sub-agent transcripts: every one of the 1,300 `agent-*` files carries its
  parent's `sessionId`, by design. No record in them carries the file's own
  name as `sessionId`, and none carries `forkedFrom`.

**Ownership.**
- 4,289 of the shared calls have exactly one unmarked copy: the owner is
  unambiguous. Those copies hold 1,482,780,355 extra tokens.
- 119 calls have two or three unmarked copies (115 with two, 4 with three).
  They sit in 9 transcripts:
  - 2 top-level `cli`;
  - 3 top-level `claude-desktop`;
  - 4 sub-agent transcripts.
- After the rule below, those copies leave 18,278,179 tokens counted twice:
  1.2 % of the upper bound.
- The time order inside a transcript does not separate replays: 6,897 of the
  7,129 marked copies follow every earlier record in time. The first-call
  grouping described under design decision 4 finds 7 of the 9 transcripts.
- The residual grows with current use. The second rule census, about 30
  minutes after the first, found 126 calls in 11 transcripts
  (18,921,440 tokens).
  - The 2 new transcripts are top-level `claude-desktop` transcripts written
    in the last hour: a fork and its origin.
  - The fork carries a `derived-from` record with `via: fork`. Its copies keep
    the origin records' `uuid` but carry no mark.
  - The marked figures did not move.

**Other lineage records** (not needed by the rule):
- `derived-from`, in 17 `claude-desktop` transcripts. Its `sessions` field is
  an array of objects with `id`, `type` and `via`, sometimes `started`. `via`
  takes the values `launch`, `resume`, `compact`, `fork` and `clear`.
- `fork-context-ref`, in 1 sub-agent transcript, with the fields `agentId`,
  `contextLength`, `parentLastUuid` and `parentSessionId`.
- Overlap with the unmarked residual:
  - at the first rule census, none of the 9 residual transcripts carried a
    `derived-from` record with `via` `resume` or `fork`, and 1 sub-agent
    transcript carried `fork-context-ref`;
  - at the second, 1 of the 11 carried `derived-from` with `via: fork`.

**Parser run (repository code, in memory, counts only; it read prompt text,
see above).** On the 73 replaying transcripts with calls, without their
replayed prefix:

| Measure | Before | After |
|---|---:|---:|
| tokens | 2,819,177,768 | 1,323,007,115 |
| calls | 11,169 | 4,040 |
| rounds | 429 | 189 |
| tools | 12,051 | 4,205 |
| declared child sessions | 129 | 0 |

- `partial` stays `false` in all 73, and grouping coverage stays complete.
- The start date moves later in all 73.
- End date, dominant model, first recorded folder and title do not change in
  any of them. The `models` list changes in 1.
- The rule census agrees on the totals. Before, the 73 hold 2,819,177,768
  tokens. After, their own records hold 1,323,007,115 tokens.
- The fully replayed transcript holds no call and is not among the 73. Under
  design decision 3 it reads as empty and is retired. Nothing is lost: it has
  no stored row (below).
- Skill tool calls inside marked records: 0 under `forkedFrom`, 2 under a kept
  origin `sessionId`. Those 2 are already attributed to the origin's session
  id by the extractor.

**Store copy.**
- 1,762 active local Claude rows, 27,283,654,188 tokens.
- All 73 replaying transcripts have an active row. For all 73, the stored
  `token_total` and `calls` equal the transcript's parse.
- So the store counts the 1,496,170,653 replayed tokens twice: 5.48 % of local
  active Claude tokens, and 3.09 % of all 48,464,385,518 active Claude tokens.
  The latter figure includes 1,651 active rows (21,180,731,330 tokens) imported
  from other machines.
- 38 active local rows have no transcript any more. All of them are
  usage-unavailable rows with 0 tokens.
- No marked call names a missing origin.
- A second copy was joined with the rule census. It shows:
  - 73 of the 74 replaying names have an active row;
  - their stored `token_total` sums to 2,819,177,768, equal to the census in
    each of the 73;
  - the expected drop is 1,496,170,653 tokens (5.48 %);
  - the fully replayed transcript has no stored row.

## Current state

### Collector: one row per transcript name

`packages/local-collectors/src/collectors/claude.ts` (978 lines). The session
id is the file name. One file gives at most one row.

```ts
// packages/local-collectors/src/collectors/claude.ts:327-328, 349-350
    const sourceSessionId = path.basename(filePath, '.jsonl');
    const isAgentFile = path.basename(filePath).startsWith('agent-');
    // ...
    const extraction = extractClaudeSkillObservations({ records, sourceSessionId });
    const parsed = parseClaudeTranscript({ isAgentFile, records, repository: null, sourceSessionId });
```

When a repository resolves, the collector parses a second time with
`parseClaudeSessionFacts` (`:386-394`). `selectClaudeTranscripts` (`:612-637`)
keeps one copy per name: the copy with the most tokens, then the later last
event, then the path. It retires a name only when every copy parsed cleanly as
empty (`:632`). Names never interact: two different names always give two
rows.

### Parser: calls are deduplicated inside one transcript only

`packages/local-machine/src/claude-session-facts.ts` (2,457 lines, under a
file-level `legacy, plan 127` length suppression):

```ts
// packages/local-machine/src/claude-session-facts.ts:880-883
    const messageId = typeof message.id === 'string' ? message.id : null;
    const requestId = typeof record.requestId === 'string' ? record.requestId : '';
    const deduplicationKey = messageId ? `${messageId}:${requestId}` : null;
    const first = deduplicationKey ? assistantsByMessage.get(deduplicationKey) : undefined;
```

`parseClaudeTranscript` (`:2201`) applies the record budget
(`MAX_CLAUDE_RECORDS`, 100,000) and calls `parseClaudeRecords` (`:2236`). That
function takes the session window from every timestamped record, of any type.
It rejects a transcript without a timestamped record before it looks for
prompts or calls, so the `empty` answer needs at least one dated record:

```ts
// packages/local-machine/src/claude-session-facts.ts:2237-2242
  const { events, unreadableRecords, unrecognized } = parseClaudeEvents(input.records);
  const start = events[0]?.at;
  const end = events.at(-1)?.at;
  if (!(start && end)) {
    return rejectedTranscript('no-timestamped-record', unrecognized);
  }
```

`parseClaudeEvents` (`:656`) counts a line that is not an object, and an
undated `user`, `assistant` or untyped record, as unreadable
(`isUndatedConversationRecord`, `:653`). Housekeeping records such as `mode`,
`last-prompt` and `custom-title` carry no timestamp by design and are skipped
without being counted. `eventDate` (`:357`) reads a timestamp.

Which report value derives from what:
- Tokens, calls, tools, model, models and model segments come from the
  `assistants` list.
- Rounds (the row's `turns`) come from the prompts.
- Duration comes from `system/turn_duration` records attached to rounds.
- `partial` ORs the prompt, assistant, round and timing partial flags and the
  record budget.

A sub-agent transcript names its parent through the `sessionId` its records
carry:

```ts
// packages/local-machine/src/claude-session-facts.ts:1909-1911
    if (input.isAgentFile && typeof record.sessionId === 'string' && record.sessionId !== input.sourceSessionId) {
      parentSourceSessionId = record.sessionId;
    }
```

`ClaudeSessionInput` (`:150-164`) has `records`, `sourceSessionId`,
`isAgentFile?`, `repository`, `sourcePathRepository?`, `agentMetas?` and
`agentMetasUnreadable?`. `ClaudeSkillObservationInput` (`:2015-2018`) has only
`records` and `sourceSessionId`.
`extractClaudeSkillObservations` (`:2107`) stamps each observation with the
record's `sessionId`, or the transcript name when the record has none (`:2165`).
It reads within budget through `extractClaudeSkillObservationsWithinBudget`
(`:2126`, under a `legacy, plan 127` complexity suppression). A `Skill` call
without a `tool_use` id is keyed by its position in the transcript, and the
skill store upserts by that key:

```ts
// packages/local-machine/src/claude-session-facts.ts:2161
        observationKey: toolUseId ?? `record-${index}-block-${blockIndex}`,
```

### Session analysis uses the same parser, and the report compares them

`readClaudeSessionAnalysis` (`packages/local-machine/src/claude-session-analysis.ts:113-127`)
reads one transcript and calls `parseClaudeSessionFacts` with `isAgentFile`
and `sourceSessionId`, as the collector does. The web drawer compares the
analysis projection with the stored row
(`apps/web/src/server/session-detail.server.ts:105`,
`compareSessionProjectionFacts` at `packages/report-core/src/session-detail.ts:769`).
The comparison covers calls, duration, model attribution, coverage, tokens,
tools and rounds. Tests pin `matches-report`:
- `packages/local-collectors/src/claude-history.test.ts:214`;
- `packages/usage-engine-runtime/src/session-report-pipeline.integration.test.ts:273` and `:830`.

### Row key and import

```ts
// packages/report-core/src/merge-bundle.ts:130-137
export const mergeRowIdentity = (row: SerializedUsageRow, source: SerializedMergeRow['source']): MergeRowIdentity => {
  const sourceFingerprint = usageContentHash(identityParts(row, source));
  const sourceId = source.sourceSessionId ?? usageContentHash(stableIdentityParts(row, source));
  return {
    sourceFingerprint,
    rowKey: ['v1', source.machineId, source.harnessKey, sourceId].join(':'),
  };
};
```

A Claude row always has a source session id, so its key is
machine + harness + session id. Tokens, dates and models do not enter it.

The engine imports the emitted rows as they come
(`packages/usage-engine-runtime/src/source-adapters.ts:813`,
`collection.rows.map(stripRtkContribution).map(stripProjectPath)`). A row with
the same key and different content is classified `updated`. A real row with
fewer tokens replaces the stored one by design (plan 129, maintenance notes);
only usage-unavailable rows are guarded (ADR 0089, amended 2026-12-05).

### Claude cache

`packages/local-collectors/src/collectors/claude-cache.ts:105`:
`const CLAUDE_CACHE_VERSION = 26;`, preceded by one comment line per bump
(`:70-104`).
- A cache of any other version is ignored, so every transcript is read again
  and the cache is rewritten.
- An entry caches a file's rows; it holds no call keys.
- Tests pin 26:
  - `packages/local-collectors/src/claude-collector-cache.test.ts:213`, `:287`,
    `:304`, `:375`, `:514`, `:635` (test name) and `:651`;
  - `packages/local-collectors/src/claude-history.test.ts:157` and `:194`.

### Usage store

`USAGE_STORE_SCHEMA_VERSION = 5` (`packages/usage-store/src/migration.ts:30`).
`usage_rows` has no call-level column. `partial` lives in `row_json`.

### Vocabulary and decisions to honour

- `CONTEXT.md`:
  - **Session**: "A single conversation or agent run found in local history".
    The term to avoid for it is "transcript". In this plan "transcript" means
    the local history file.
  - **Round**: "turn" is avoided as the reading unit. Rounds are the row's
    `turns` field.
  - **Usage row**: "The normalized per-session record".
- ADR 0089 (amended 2026-12-05): absence never retires. A degraded observation
  never replaces stored usage. A session re-emitted as a normal row is
  reactivated by the ordinary import.
- ADR 0090: when two records describe the same model call, the one that made
  the call owns the usage. The report collector and the session analysis
  partition facts with the same function, so their projections stay
  identical. This plan applies the same ownership rule inside one harness.
  It departs from one point of 0090: "the session detail still lists
  foreign-owned turns" (`docs/adr/0090-cross-harness-usage-ownership.md:43`).
  A fork's detail does not list its replayed rounds (design decision 3).
- ADR 0095: a pass that leaves files out retires nothing and withholds the
  sessions it did not read in full.
- ADR 0098: the collector declares, the store owns the mechanics; no row key
  changes. This plan needs no store mechanics at all.
- ADR 0075 rule 5: disposable stores prove code, not stores.

## Operator decisions

None gate packets A and B. The first real engine start on this code writes
the store (it lowers 73 rows on 2026-12-05 figures) and stays the operator's,
after a backup (`docs/local-store-upgrade.md`). Packet C states which counts
run before and after it.

## Design decisions (binding on the executor)

1. **Dedupe identity: the call, keyed `message.id:requestId`.** This is the
   identity the parser already uses inside one transcript. A call belongs to
   exactly one session: the session that made it.

2. **The owner is decided from the replaying transcript alone, by the mark
   Claude Code writes on a copy.** A record *carries a replay mark* when:
   - it has a `forkedFrom` object; or
   - the transcript is not a sub-agent transcript and the record's `sessionId`
     is a string that differs from the transcript's name.

   A sub-agent transcript is one whose `isAgentFile` input is `true` or whose
   name starts with `agent-`. Its records carry the parent's `sessionId` by
   design (`claude-session-facts.ts:1909-1911`). The name test guards a
   caller that forgets the flag, which would otherwise drop every record of a
   sub-agent silently.

   A record is **sessionless housekeeping** when it has no `sessionId` field
   and its type is one of the four found inside replayed blocks:
   `file-history-snapshot`, `file-history-delta`, `started` or `launched`.

   The **replayed prefix** of a transcript is computed like this. Read the
   records in file order, from the first:
   - a record that carries a mark extends the prefix to that record;
   - sessionless housekeeping lets the scan go on;
   - any other record ends the scan. That is:
     - an unmarked record carrying the transcript's own `sessionId` (in the
       measured shape an `atis-latch` record for `sdk-ts` forks and a
       `custom-title` record for `claude-desktop` resumes);
     - a record without a `sessionId` of any other type, for example a `user`
       or `assistant` record;
     - in a sub-agent transcript, a record carrying the parent's `sessionId`
       (so a sub-agent transcript's prefix is empty unless `forkedFrom`
       appears);
     - a record whose `sessionId` is present but not a string;
     - a value that is not an object. Both readers drop such lines before the
       seam (`safeJSON`, `packages/local-machine/src/text.ts:11-18`), so this
       case is the function's contract, not a production path.

   The prefix is the records from the first one up to and including the last
   marked record read before the scan ended or the file did. With no marked
   record read, the prefix is empty. A mark takes precedence over the record's
   own `sessionId`: a `forkedFrom` copy carries the fork's own `sessionId` and
   still extends the prefix.

   Consequences of that definition:
   - Sessionless housekeeping inside the prefix is part of the replay. After
     the last marked record it is kept.
   - An unmarked sessionless conversation record never joins the replay.
     Nothing proves it is a copy, and it may be a call the session made.
   - A marked record after the prefix is kept and counted. In the measured
     shape every mark sits in the leading block, so a mark elsewhere means the
     format changed. Counting it keeps today's behaviour instead of dropping
     usage on unproven evidence. Packet C counts such calls.
   - The own records are always a suffix of the transcript, so the seam
     returns the prefix length and callers keep each record's position.

   Why this owner rule:
   - It needs no other file and no store state. So it holds when the origin
     transcript is pruned or left out by the file budget (ADR 0095), and the
     per-file cache stays valid.
   - Every measured mark names a present origin holding the same call, so it
     never hides usage the store does not hold elsewhere today.

   Rejected alternatives:
   - **Excluding a copy only while its origin transcript is present.** The
     replaying row would grow back when the origin is pruned, while the
     origin's row stays stored (ADR 0089). The double count would return for
     every pruned origin.
   - **Picking an owner across the pass** (first seen, earliest start). Same
     pruning and walk-order dependence, and the cache would need every call key
     of every file.

3. **One seam, shared by every reader.** The rule lives in a new internal
   module, `packages/local-machine/src/claude-replayed-records.ts`, which
   exports one pure function:

   ```ts
   /** How many leading records a Claude transcript replays from the session it forked or resumed (ADR 0099); the rest are the session's own. */
   export const claudeReplayedPrefixLength = (input: {
     readonly isAgentFile?: boolean;
     readonly records: readonly unknown[];
     readonly sourceSessionId: string;
   }): number => { /* ... */ };
   ```

   - `parseClaudeTranscript` and `extractClaudeSkillObservations` call it first,
     before their record budget, so the budget counts the session's own
     records.
   - The parser reads `records.slice(length)`.
   - The extractor iterates from `length` over the full list. Each record
     keeps its transcript position, so the position key of an id-less `Skill`
     call (`:2161`) and the look-ahead do not move. Slicing would shift that
     key, and the store would hold the same call twice.
   - `parseClaudeSessionFacts` goes through `parseClaudeTranscript`. The
     collector and `readClaudeSessionAnalysis` therefore read the same records,
     and `compareSessionProjectionFacts` keeps answering `matches-report`.
   - `ClaudeSkillObservationInput` gains `isAgentFile?: boolean`, and the
     collector passes it.
   - The module is new because `claude-session-facts.ts` is already 2,457
     lines under a `legacy, plan 127` length suppression. Growing it adds debt,
     and the rule is self-contained. The module stays internal: no
     `package.json` export.
   - A transcript with no mark gives `0`, and both callers then read their
     input exactly as today.

   Consequences on the row of a replaying session:
   - Calls, tokens, cost, models, model segments, tools, rounds, duration,
     title, folders, VCS facts, declared child sessions and skill observations
     all come from its own records.
   - Its start date moves to its first own record.
   - Its row key does not change.
   - Its session detail starts at its first own record. The replayed rounds
     stay in the origin session's detail. This departs from ADR 0090, which
     keeps foreign-owned turns in the detail. Those turns exist only in that
     one transcript, whereas replayed rounds are copies of rounds the origin's
     own detail already shows. Linking a fork to its origin is the lineage
     work of plan 154 D2 and plan 116.
   - A replayed prefix followed by nothing the session did is observed empty:
     its usage belongs to its origin. When it parsed cleanly, it is retired
     like any empty transcript (ADR 0089). This needs one explicit branch in
     `parseClaudeTranscript`, because the parser rejects a transcript without
     a dated record (`no-timestamped-record`) before it looks for usage, and a
     rejection never retires. The branch answers
     `{ kind: 'empty', ...unrecognized }` when all four of these hold:
     - the prefix is not empty;
     - the own records fit the record budget
       (`records.length - prefix <= MAX_CLAUDE_RECORDS`). Over the budget a
       transcript is never observed empty (ADR 0095), so the ordinary budget
       path answers instead (`record-budget`);
     - `parseClaudeEvents` on the own records finds no dated record and no
       unreadable one;
     - the prefix holds at least one record with a readable timestamp.

     Examples:
     - a fully replayed fork is empty;
     - so is a fork whose only own record is an undated `custom-title`;
     - a fork whose own records include an undated `user` record stays
       rejected, because that record is unreadable;
     - a transcript in which nothing is dated stays rejected, as today. The
       existing test "no record carries a timestamp"
       (`claude-session-facts.test.ts:1279`) pins this; its records carry a
       foreign `sessionId`.

     When own records hold a dated record but no prompt and no call, the
     parser already answers `empty`. On 2026-12-05 one transcript is fully
     replayed. It holds no call and has no stored row.

4. **Residuals, recorded and not fixed here** (the ADR states them).
   - **Unmarked replays.** At the first rule census: 119 calls in 9
     transcripts, leaving 18,278,179 tokens counted twice. Thirty minutes
     later: 126 calls in 11 transcripts (18,921,440 tokens), after a new
     `claude-desktop` fork. So current Claude Code still writes unmarked
     copies on some fork paths. They are not handled here, for these reasons:
     - No in-record evidence marks which records are copies. Time order does
       not separate them.
     - A `derived-from` record with `via: fork` proves the transcript is a
       fork, but not where the copy ends. Only one residual transcript
       carries one.
     - The copies keep the origin records' `uuid`, but that proof needs the
       origin file, which design decision 2 refuses to depend on.
     - A cheap detector (group names by the key of their first own call) finds
       7 of the first 9. It would add a source warning on every pass, which is
       the global data-quality flag this project avoids.

     Packet C re-measures the residual. A follow-up plan can study an owner
     rule for `derived-from` forks once enough of them exist to measure.
   - **An origin never stored.** If a session was pruned before ai-usage ever
     stored it, the calls its forks replayed count nowhere. On 2026-12-05 every
     marked call's origin was present, so this case had zero calls.
   - **Rows from other machines.** Imported rows (1,651 active Claude rows on
     2026-12-05) change only when their machine exports a bundle from this
     code. Their double count cannot be measured here.
   - **Format drift.** A third replay encoding would count twice again, as
     today. In the other direction, a future top-level record that carries a
     foreign `sessionId` without being a replay would have its calls dropped.
     Packet C1 stops on any dropped call that no other transcript counts. The
     census is the check to repeat after a Claude Code change to resume or
     fork.

5. **No store change.**
   - `USAGE_STORE_SCHEMA_VERSION` stays 5, no row key changes, and
     `USAGE_MERGE_BUNDLE_VERSION` stays 3. No column is added, and the control
     contract does not change.
   - `CLAUDE_CACHE_VERSION` rises by one (27 if it is still 26), because every
     cached row of a replaying transcript holds the old totals. The bump costs
     one full re-read of the Claude history on the first pass.
   - The import then classifies the replaying rows `updated`.
   - Peers receive the lower rows through the next merge bundle, under the
     same keys.

6. **Lineage is not read here.** `forkedFrom` and a kept origin `sessionId`
   are used only as replay marks. No `parentSourceSessionId` is set from them.
   Collecting fork lineage is plan 154 decision D2 and plan 116, and needs its
   own change.

7. **Tests go through seams**: the pure function, the parser, the collector
   on a temporary home, the session analysis through
   `readClaudeSessionAnalysis`, and the real `claude.sessions` source on a
   temporary home. No test reads a source file. Fixtures are synthetic and
   reproduce the two measured encodings, field names only.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Parser and seam tests | `bun run --cwd packages/local-machine test src/claude-replayed-records.test.ts src/claude-session-facts.test.ts` | all pass |
| Collector tests | `bun run --cwd packages/local-collectors test src/claude-collector-attribution.test.ts src/claude-collector-cache.test.ts src/claude-history.test.ts` | all pass |
| Engine tests | `bun run --cwd packages/usage-engine-runtime test src/collected-usage-preservation.integration.test.ts src/session-report-pipeline.integration.test.ts` | all pass |
| Filter by test name | append `-t "<substring>"` | the named tests run and pass |
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Static checks | `bun run check` | exit 0 |
| Lint | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |

No browser surface changes, so `bun run test:e2e` is not required.

Tooling pitfalls:
- Inside `.claude/worktrees/*`, `bun run check` lints 0 files and still exits
  0. Run the gates from a worktree outside `.claude/`.
- In a fresh worktree run `bun install --frozen-lockfile --ignore-scripts`
  first, or `@ai-usage/*` resolves to another checkout.
- Agent shells may have no `node`. Put a `node` shim pointing at `bun` first on
  `PATH` for the hooks; do not skip them.

## Git workflow

- One branch, `fix/claude-replayed-calls-counted-once`, cut from `main` once
  plan 129 has merged. Until then, cut it from `plans-wave-b-data-correctness`.
- Conventional commits as in the log, for example:
  - `fix(collectors): count a replayed Claude call only in the session that made it`
  - `docs(adr): record that a replayed Claude call belongs to its origin session`
- Stage explicit paths only; never `git add -A` (other sessions share
  worktrees). No AI or agent attribution in any commit, branch or file.
- Publication follows "Operator answers (2026-12-05)" in `plans/README.md`:
  one branch and one pull request per wave, pushed after the full gate and
  the adversarial review. The executor never merges.
- At planning, plan 157 is in no row of "Execution waves". The orchestrator
  places it. It fits beside 154, which also raises the Claude cache version
  and which the operator answers group with 129 and 130. Once placed, its
  branch joins that wave's branch. Until then, commit locally and ask before
  pushing.

---

## Packet A: the Claude parser reads a session's own records only

### Scope

In scope:
- `packages/local-machine/src/claude-replayed-records.ts` (create)
- `packages/local-machine/src/claude-replayed-records.test.ts` (create)
- `packages/local-machine/src/claude-session-facts.ts`: two call sites, one
  small private helper for the empty branch, the start index of the
  within-budget skill loop, and the `isAgentFile?` field of
  `ClaudeSkillObservationInput`
- `packages/local-machine/src/claude-session-facts.test.ts` (new `describe` block)
- `packages/local-collectors/src/collectors/claude.ts`: pass `isAgentFile` to
  the extraction
- `packages/local-collectors/src/collectors/claude-cache.ts`: version bump
  and its comment line
- `packages/local-collectors/src/claude-collector-attribution.test.ts` (new `describe` block)
- `packages/local-collectors/src/claude-collector-cache.test.ts` and
  `packages/local-collectors/src/claude-history.test.ts`: the version pins,
  plus two tests in `claude-history.test.ts` (cache upgrade, analysis parity)
- `packages/usage-engine-runtime/src/collected-usage-preservation.integration.test.ts` (new `describe` block)

Out of scope:
- the store, the engine adapters, the control contract and the web;
- lineage from `forkedFrom` (plan 154 D2);
- the unmarked-replay residual (design decision 4).

### Steps

**A1. Write the seam tests first.** Create
`packages/local-machine/src/claude-replayed-records.test.ts`,
`describe('claudeReplayedPrefixLength')`. Use synthetic records built from
small helpers (`user`, `assistant`, `housekeeping`), with the session name
`fork-1` and the origin `origin-1`. Cases:
1. No mark anywhere: `0`.
2. `forkedFrom` block: three leading records carry
   `forkedFrom: { sessionId: 'origin-1', messageUuid: … }` and
   `sessionId: 'fork-1'`. An own `atis-latch` record and two own records
   follow. Result: `3`.
3. Kept origin `sessionId` block: two leading records carry
   `sessionId: 'origin-1'`, then an own `custom-title` and own records carry
   `sessionId: 'fork-1'`. Result: `2`.
4. Sessionless housekeeping inside the block: a timestamped
   `file-history-delta` and an undated `file-history-snapshot` between marked
   records count in the prefix. A `started` record after the last marked
   record and before the first own record does not.
5. Sub-agent transcript, `isAgentFile: true`, name `agent-a1`: every record
   carries `sessionId: 'parent-1'`. Result: `0`. The same records with
   `isAgentFile` omitted and the name `agent-a1` also give `0` (the name
   guard).
6. A marked record after the first own record does not extend the prefix:
   the result is the length of the leading block only.
7. Every record marked: the record count.
8. Anything else ends the scan. Each of these, placed first and followed by
   marked records, gives `0`:
   - an `assistant` record without `sessionId`, as in the existing fixture
     "qualifies PR identity evidence: foreign inherited session"
     (`claude-session-facts.test.ts:1061`);
   - a value that is not an object (the function's contract; the readers
     drop such lines before the seam);
   - a record with `sessionId: null`.

Write each sub-case of cases 5 and 8 as its own `expect` inside one `test`,
so the file holds 8 tests.

**Verify**: the file fails to import, because the module does not exist yet.

**A2. Implement `claudeReplayedPrefixLength`** in
`packages/local-machine/src/claude-replayed-records.ts` exactly as design
decision 2 defines it. It makes one pass, stops at the first record that ends
the scan, and allocates nothing. Use `isRecord` from
`@ai-usage/report-core/datasets`, as the parser does. Keep the four
housekeeping types in one named constant. Add the module's doc comment citing
the ADR of packet B (number taken at execution).

**Verify**: `bun run --cwd packages/local-machine test src/claude-replayed-records.test.ts` → 8 pass.

**A3. Parser tests through `parseClaudeTranscript`.** In
`packages/local-machine/src/claude-session-facts.test.ts`, add
`describe('replayed prefix of a forked or resumed session')`. Model it on the
existing fixtures of `describe('parseClaudeTranscript')` (`:1211`). Prompt
texts must pass `usablePrompt`: a two-letter prompt is not a round, and the
parse then reports `partial`. The first own prompt's `parentUuid` may point
into the dropped prefix, as in real forks; the planning prototype still gave
complete grouping. Cases:
1. Origin transcript `origin-1`: one prompt, two calls with tokens.
   Fork `fork-1`: those two calls replayed with `forkedFrom`, the same
   `message.id`, `requestId`, timestamps and usage. Then an undated own
   `atis-latch` record, one own prompt and one own call, one hour later. A
   dated `atis-latch` before the prompt would itself become the start: the
   window takes every dated record. Expect the fork's facts:
   - `report.calls` 1, the own call's tokens, `report.turns` 1;
   - `report.start` equal to the own prompt's timestamp;
   - `projection.partial` false, grouping coverage `complete`.
2. The same with the kept origin `sessionId` encoding, an undated own
   `custom-title` record as the first own record, and a timestamped `file-history-delta`
   inside the block: same expectations.
3. A spawn `tool_use` inside the replayed prefix: the fork's
   `detailFacts.interactions` hold no spawn for that child.
4. A `Skill` tool call inside the replayed prefix:
   `extractClaudeSkillObservations({ records, sourceSessionId: 'fork-1' })`
   returns no observation for it. The own `Skill` call is still observed.
5. Record budget: a fork whose replayed prefix plus own records exceed
   `MAX_CLAUDE_RECORDS` while its own records do not. Expect
   `report.omittedRecords` 0 and `projection.partial` false. Build the records
   in a loop.
6. A fork whose records are all replayed: the parse result is
   `{ kind: 'empty', … }`. The same records followed by one undated own
   `custom-title` record also give `empty`.
7. A replayed prefix followed by an own `user` record without a timestamp:
   rejected with `no-timestamped-record`. An unreadable own record is never
   read as "no usage".
8. A dated replayed prefix followed by more than `MAX_CLAUDE_RECORDS` undated
   own housekeeping records: rejected with `record-budget`, never `empty`
   (ADR 0095). Build the records in a loop.
9. An own `Skill` call whose `tool_use` block has no `id`, after a replayed
   prefix: its `observationKey` is `record-<i>-block-0`, where `<i>` is its
   index in the full transcript.

**Verify**: run the A3 block:
- cases 1–8 fail;
- case 9 passes before and after the wiring, as a regression guard that
  positions do not move.

**A4. Wire the seam.**
- In `parseClaudeTranscript`, after the `sourceSessionId` check, compute
  `const replayed = claudeReplayedPrefixLength(input)`. When it is not `0`:
  - continue with `{ ...input, records: input.records.slice(replayed) }`
    through the budget computation and `parseClaudeRecords`;
  - before that, return `{ kind: 'empty', ...unrecognized }` when design
    decision 3's four conditions hold.

  Put that check in one small private helper so `parseClaudeTranscript`
  stays under the complexity cap without a suppression.
- In `extractClaudeSkillObservations`, compute
  `firstIndex = claudeReplayedPrefixLength(input)` once `sourceSessionId` is
  known:
  - over budget means `records.length - firstIndex > MAX_CLAUDE_RECORDS`;
  - over budget reads `records.slice(0, firstIndex + MAX_CLAUDE_RECORDS)`;
  - `extractClaudeSkillObservationsWithinBudget` takes `firstIndex` and its
    loop starts there with the original indices. Change the loop's start,
    not its body: no new branch in the suppressed function.
- Add `isAgentFile?: boolean` to `ClaudeSkillObservationInput` with a one-line
  doc comment.
- In `claude.ts:349`, pass `isAgentFile` to `extractClaudeSkillObservations`.
- Add no other branching in the parser.

**Verify**:
- the A1 and A3 blocks pass;
- `bun run --cwd packages/local-machine test` → all pass, 420 existing tests
  at planning.
- Several existing fixtures carry a foreign `sessionId` and must keep their
  outcome:
  - the four housekeeping rejection cases (`:1333-1383`);
  - "no record carries a timestamp" (`:1279`);
  - the PR provenance case "foreign inherited session" (`:1061`).
- A prototype of exactly this wiring kept all three package suites green at
  `e96531fa`: local-machine 420, local-collectors 654 (653 pass, 0 fail),
  usage-engine-runtime 456.
- Any existing test that changes outcome is a STOP.

**A5. Collector tests on a temporary home.** In
`packages/local-collectors/src/claude-collector-attribution.test.ts`, add
`describe('Claude replayed calls')`, using the `fixture()` helper (`:70-94`).
Cases:
1. `fixture/origin-1.jsonl` (two calls) and `fixture/fork-1.jsonl` (the
   `forkedFrom` replay plus one own call): two rows. The sum of the rows'
   tokens equals the distinct calls. The fork row has `calls` 1 and its own
   start date. The origin row is unchanged from a run without the fork.
2. The same with the kept origin `sessionId` encoding (`claude-desktop`
   shape).
3. Origin pruned: delete `origin-1.jsonl` and run again. The fork row is still
   its own call only (the rule needs no origin), and no retirement is declared
   for `origin-1`.
4. The origin spawns child `agent-c1` (a sub-agent transcript under
   `fixture/origin-1/subagents/`), and the fork replays that spawn:
   - the child's parent is still `origin-1`;
   - the result carries no `claude.lineage-conflict` warning.
5. A sub-agent transcript (`fixture/origin-1/subagents/agent-c2.jsonl`) whose
   records all carry `sessionId: 'origin-1'` keeps every call. Its row's calls
   and tokens equal the sum of its records, and its `parentSourceSessionId` is
   `origin-1`.
6. A fork whose records are all replayed and that parsed cleanly is listed in
   `retiredSourceSessionIds`.

**Verify**: `bun run --cwd packages/local-collectors test src/claude-collector-attribution.test.ts -t "Claude replayed calls"` → 6 pass.

**A6. Bump the Claude cache version** by one (27 if it is still 26). Add one
comment line in the style of `:70-104`: "27: a forked or resumed session's
rows exclude the prefix it replays from its origin session (plan 157); version
26 entries count those calls twice." Update the version pins listed under
"Claude cache" in both test files, including the test name at `:635`.

Add one cache upgrade test to `claude-history.test.ts`. Model it on "reparses
version 12 caches and retains final streamed output on warm reads" (`:125`)
and its `withLegacyRows` helper (`:36-52`):
- stage an origin and a fork whose replayed records carry no mark;
- collect, and keep the rows as `legacyRows` (inflated: the fork counts the
  replayed calls);
- rewrite the fork with the `forkedFrom` marks added, collect, and keep the
  rows as `freshRows`;
- write the cache back with `withLegacyRows(cache, legacyRows, previous)`,
  where `previous` is the version this plan raises (26 at planning, or the
  value found at execution after another plan's bump). It keeps the current
  fingerprints but restores the inflated rows an old cache holds for the
  unchanged files;
- collect: the result equals `freshRows`, and the cache file's `version` is
  the new value.

**Verify**: `bun run --cwd packages/local-collectors test` → all pass. With
the version left at `previous`, the new upgrade test fails. A pin not listed here that
fails is a moved line, not a STOP.

**A7. Analysis parity.** In `packages/local-collectors/src/claude-history.test.ts`
(`describe('readClaudeSessionAnalysis')`, `:54`), add one test modelled on
`:214`:
- stage an origin and a `forkedFrom` fork;
- collect;
- check that `compareSessionProjectionFacts` of the fork row against
  `readClaudeSessionAnalysis('fork-1')` is `matches-report`;
- check that the analysis has one round.

**Verify**: run that test → pass. The existing `:214` test still passes.

**A8. Engine regression through the real `claude.sessions` source.** In
`packages/usage-engine-runtime/src/collected-usage-preservation.integration.test.ts`,
add `describe('a replayed Claude call counts once')`. Reuse `runSource`,
`withHome`, `storedClaudeRow` and `tokenTotal`. Write the origin and fork
transcripts next to the existing `writeTranscript` helper. Tests:
1. Pass 1 stores both rows. The sum of their stored tokens equals the distinct
   calls, and the fork row holds only its own call.
2. Delete the origin transcript. Pass 2 on the same source returns
   `changed: false`. The origin row keeps its tokens (ADR 0089), and the fork
   row is unchanged.
3. Store upgrade path, through real code only. This test covers the import
   classification. The cache version is covered by A6's upgrade test,
   because rewriting a file changes its fingerprint.
   - pass 1 with a fork transcript whose replayed records carry **no** mark:
     today's residual shape, which stores an inflated fork row (replayed calls
     included);
   - rewrite the fork transcript with the `forkedFrom` marks added to its
     replayed records and nothing else changed;
   - run a fresh source instance;
   - expect the fork row classified `updated` (`changed: true`), its stored
     tokens equal to its own call, and its row key unchanged.

**Verify**: `bun run --cwd packages/usage-engine-runtime test src/collected-usage-preservation.integration.test.ts` → the new 3 and the existing tests pass. Temporarily revert the A4 wiring locally (do not commit the revert): tests 1 and 3 fail. Then restore it.

**A9. Gates**: `bun x ultracite fix <touched files>`, then `bun run verify` from
a worktree outside `.claude/` → exit 0.

### Done criteria (A)

- [ ] The new tests pass: 8 seam, 9 parser, 6 collector, 2 history (cache
  upgrade, analysis parity) and 3 engine tests. The packages' full suites
  pass, every existing test with its outcome unchanged.
- [ ] `rg -n "legacy, plan 127" packages/local-machine/src/claude-session-facts.ts | wc -l`
  prints 15 and `rg -n "legacy, plan 127" packages/local-collectors/src/collectors/claude.ts | wc -l`
  prints 3, as at `e96531fa`. The new module has no suppression.
- [ ] `claude-replayed-records.ts` is not listed in
  `packages/local-machine/package.json` exports.
- [ ] `bun run verify` exits 0.
- [ ] `git status --short` lists only the in-scope files.

---

## Packet B: ADR, upgrade note and vocabulary

### Scope

In scope:
- `docs/adr/NNNN-replayed-claude-calls-belong-to-their-origin.md` (create;
  `NNNN` is the next free number above the highest in `docs/adr/` at execution
  time, 0099 at planning)
- `docs/adr/README.md` (new row)
- `docs/local-store-upgrade.md` (new section before "Backup")
- `docs/session-analysis-sources.md` ("Claude Code", "Source and derivation"
  list, about `:272`)
- `CONTEXT.md` (one sentence in the "Session" entry)
- the doc comment of `claudeReplayedPrefixLength`, so it cites the final ADR
  number

### Steps

**B1. Write the ADR** with the shared header: **Status** Accepted, **Date**,
and **Extends** 0089, 0090 (it departs from one point of 0090, stated under
Consequences). Content:
- **Context**: the two measured encodings, and the double count with its
  2026-12-05 figures (counts only).
- **Decision**: design decisions 1–3 and 5, in prose. It includes the rule
  that a sessionless conversation record never joins the replay.
- **Consequences**:
  - the first pass after the upgrade lowers the replaying rows and moves their
    start dates;
  - a fully replayed transcript is retired like an empty one;
  - a fork's session detail starts at its first own record. This departs from
    ADR 0090's rule that the detail still lists foreign-owned turns, for the
    reason given in design decision 3;
  - the residuals of design decision 4, each with its measured count,
    including the growth seen after a new desktop fork.
- **Rejected alternatives**:
  - excluding a copy only while its origin is present;
  - an owner chosen across the pass;
  - a store-level call ledger: usage schema 6 and a bundle change for a share
    the in-record marks already resolve;
  - time order as evidence (measured not to separate replays);
  - the first-call detector warning.
- **Evidence**: links to the new module, the parser, the collector and engine
  tests.

Add its row to `docs/adr/README.md`:
"A model call a Claude session replays from the session it forked or resumed
counts only in the session it was replayed from; the proof is the mark on
the copy", with the
date and "Accepted; extends 0089, 0090".

Plans executed in parallel worktrees may take the same number. Check it again
at merge time and renumber the file and every reference if another branch took
it first.

**B2. Upgrade note.** In `docs/local-store-upgrade.md`, add
`## Claude replayed calls (<date>, plan 157)` before `## Backup`. It must say:
- no schema change under usage version 5, no key change, no bundle version
  change;
- the Claude cache version rises, so the first Claude pass re-reads every
  transcript once;
- that pass rewrites, as `updated`, the rows of sessions that replay another
  session's calls. Their tokens, calls, rounds and tools drop, and their start
  dates move to their first own record;
- 73 rows and 1,496,170,653 tokens on the operator's store at planning;
- a transcript holding only replayed records, possibly followed by undated
  housekeeping, is retired. On 2026-12-05 the one such transcript had no
  stored row;
- rollback: an older binary ignores the newer cache version, re-reads
  everything and stores the old totals again. That is the double count, not
  a loss, and running the newer code fixes it again;
- back up first;
- validated on disposable stores; packet C of plan 157 gives the expected
  counts on a copy.

**B3. Session analysis sources.** In the "Source and derivation" list of
`docs/session-analysis-sources.md`, add a first bullet:
- the records a forked or resumed session replays from its origin (marked by
  `forkedFrom`, or by the origin's `sessionId` kept on a top-level copy) are
  not read;
- that session's prompts, calls, rounds and window start at its first own
  record;
- the replayed rounds belong to the origin session's analysis.

**B4. Vocabulary.** In `CONTEXT.md`, "Session", add: "A forked or resumed
session is its own session: the activity it replays from the session it
continues remains that session's." Add no new term.

**Verify**:
- `rg -n "^## Claude replayed calls .*plan 157" docs/local-store-upgrade.md` →
  one match;
- `rg -n "NNNN" docs/adr/README.md` (with the real number) → one row;
- every relative link in the touched files resolves, checked with
  `git ls-files` against each link target;
- `git diff --check` → no output.

### Done criteria (B)

- [ ] The ADR exists, its README row matches, and the doc comment cites it.
- [ ] The four documentation edits are present and no other line changed in
  those files (`git diff --stat`).
- [ ] Reference and diff checks pass (documentation change).

---

## Packet C: counts on copies of real data

Run by the executor under the operator counts rule. Each step prints counts
only. The scripts are scratch files outside the repository, never committed.
`sqlite3` may be absent: read the store copy through `bun:sqlite` in read-only
mode.

**C0. Scratch and store copy.**

```sh
CHECK=$(mktemp -d) && chmod 700 "$CHECK"
```

Write a scratch Bun script into `$CHECK`. It opens
`${AI_USAGE_DATABASE_PATH:-$HOME/.config/ai-usage/usage-store.sqlite}` with
`new Database(path, { readonly: true })` and runs
`VACUUM INTO '$CHECK/store.sqlite'`. Never open the live store any other way.

**C1. Census of the rule (metadata only).** Write a scratch Bun script into
`$CHECK`. It imports `claudeReplayedPrefixLength` by absolute path from the
worktree's `packages/local-machine/src/claude-replayed-records.ts`, so it
applies the implemented rule rather than a re-statement of it.

It walks `$HOME/.claude/projects` for `*.jsonl` files and parses each line. A
line that fails to parse is skipped, as the collector rejects it. It calls the
function with `isAgentFile` true when the name starts with `agent-`.

It reads only these fields:
- `type`, `sessionId`, `forkedFrom` and `timestamp`;
- `message.id`, `requestId`, `message.model` and `message.usage`;
- the `via` values of `derived-from` records.

A call is an `assistant` record with a string `message.id`, a usage object
and a model other than `<synthetic>`, keyed `message.id:requestId`. Its tokens
are input + output + cache read + cache creation, with output taken from the
record with the largest output (streaming). Per name, keep the copy with the
most own tokens, as the collector's selection does.

The seam returns only a length. To report where the scan ended, the script
classifies the first record at or after that index that is not sessionless
housekeeping (or the end of the file).

It prints the following. The planning values come from the rule census of
2026-12-05:

| Output | At planning |
|---|---:|
| transcripts with a mark | 74 |
| transcripts with a non-empty prefix | 74 |
| where the scan ended | own `atis-latch` 64, own `custom-title` 9, end of file 1 |
| records without `sessionId` inside the prefix, by type | `file-history-delta` 63, `file-history-snapshot` 27, `started` 8, `launched` 1 |
| marked calls / tokens | 7,129 / 1,496,170,653 |
| dropped calls / tokens | 7,129 / 1,496,170,653 |
| dropped calls without a mark | 0 |
| marked calls kept after the prefix | 0 |
| calls split across the prefix boundary | 0 |
| dropped calls no other transcript counts as its own | 0 |
| fully replayed transcripts | 1 |
| tokens of the replaying names, all records / own records | 2,819,177,768 / 1,323,007,115 |
| residual: calls counted by two or more names / extra tokens / transcripts | 119 / 18,278,179 / 9 (126 / 18,921,440 / 11 thirty minutes later) |

It also writes `$CHECK/replaying.json`, mode `0600`, never printed. The file
holds one entry per replaying name: all tokens, own tokens, and whether it is
fully replayed.

STOP before the operator's first start if any of these holds:
- dropped calls or tokens differ from marked ones;
- a marked call is kept after the prefix;
- a call is split across the boundary;
- any dropped call is counted by no other transcript as its own. A stored
  origin row is no excuse: an origin transcript that lacks the call, or a
  pruned origin kept as a zero-token usage-unavailable row, would leave the
  call counted nowhere.

Any of these means the measured shape no longer holds, or that dropping the
calls could lose usage.

C1 counts calls by `message.id`, but the parser also counts usage-bearing
replies without one (`claude-session-facts.ts:880-914`). C2's equality check
below covers that gap.

**C2. Store copy join (before the first start).** A scratch Bun script reads
`$CHECK/store.sqlite` read-only. It joins `$CHECK/replaying.json` with the
active `local-observed` Claude rows of the local machine
(`usage_local_machine.machine_id`) by `source_session_id`. It prints:
- the replaying names with an active stored row;
- the sum of their stored `token_total`, and how many of them equal the
  census's all-record tokens;
- the expected drop (their all-record tokens minus their own tokens) and its
  share of all active local Claude tokens;
- the stored state of each fully replayed name, read from its row in any
  status (status, tokens), counted by state. C4 needs the `deleted` state.

STOP before the operator's first start if a replaying name's stored
`token_total` differs from the census's all-record tokens. Sessions written to
between C1 and C0 are the only exception, and they must be few. A difference
means the parser counts usage C1 cannot see, such as a reply without a
`message.id`.

At planning (second store copy):
- 73 names with an active row;
- 2,819,177,768 stored tokens, equal to the census in all 73;
- drop 1,496,170,653 tokens, 5.48 %;
- the fully replayed name has no stored row.

**C3. Clean up**: `rm -rf "$CHECK"`. Record the figures in the plan's
execution note, counts and token sums only.

**C4. After the operator's first start on this code** (the operator reports
it done), make a fresh `$CHECK` and repeat C0, C1 and C2 on the current
history and a fresh copy. C2's equality STOP does not apply here: the stored
rows are now meant to equal the own tokens. Expect:
- the replaying names' stored `token_total` now sums to their own tokens from
  this C1 run. Only sessions written to between C1 and C0 may differ, and
  they should be few;
- the local active Claude total dropped by C2's planned drop, give or take
  new activity since C3;
- every fully replayed name that had a stored row is now `deleted`, and no
  other replaying row is `deleted`;
- C1's other figures differ from C3's record only by new activity.

Then clean up as in C3.

---

## Test plan (all packets)

- The pure seam (`claudeReplayedPrefixLength`) with synthetic records:
  - both measured encodings;
  - sessionless housekeeping inside and after the block;
  - sub-agent transcripts with and without the flag;
  - a mark after the prefix;
  - a fully replayed transcript;
  - the records that end the scan (a sessionless conversation record, a
    non-object line, a `null` `sessionId`).
- The parser through `parseClaudeTranscript`, `parseClaudeSessionFacts` and
  `extractClaudeSkillObservations`:
  - window, calls, tokens and rounds;
  - spawn declarations;
  - skill observations and stable position keys;
  - the record budget;
  - the empty branch: a fully replayed fork, a fork with only an undated own
    title, an unreadable own record that stays rejected, and own records
    over the budget that stay `record-budget`.
- Existing fixtures with a foreign `sessionId` keep their outcome: the
  housekeeping rejections, "no record carries a timestamp" and PR provenance.
- The cache upgrade from version 26 rows through `withLegacyRows`.
- The collector on a temporary home (`fixture()` in
  `claude-collector-attribution.test.ts`):
  - both encodings;
  - pruned origin;
  - lineage conflict;
  - sub-agent row unchanged;
  - retirement of a fully replayed transcript.
- Analysis parity: `compareSessionProjectionFacts` → `matches-report` for a
  fork.
- The real `claude.sessions` source on a temporary home, modelled on
  `collected-usage-preservation.integration.test.ts`:
  - counted once;
  - pruned origin;
  - upgrade from an inflated stored row.
- No `.only`/`.skip`. No test reads a source file or a real history.

## STOP conditions

- A step would change any of these:
  - `mergeRowIdentity` or `stableIdentityParts`;
  - `USAGE_STORE_SCHEMA_VERSION` or `USAGE_MERGE_BUNDLE_VERSION`;
  - the control contract;
  - the shape of `ClaudeFileResult`.
- The rule would need another transcript's records, the store, or any state
  kept across passes.
- A new `legacy, plan 127` suppression would be needed.
- Any existing test changes outcome. The planning prototype kept every
  existing test of the three packages unchanged, including the fixtures that
  carry a foreign `sessionId`.
- An existing `matches-report` assertion starts failing.
- Packet C1 or C2 hits one of its STOP checks:
  - dropped calls or tokens differ from marked ones;
  - a marked call is kept after the prefix;
  - a call is split across the boundary;
  - any dropped call is counted by no other transcript;
  - a replaying name's stored tokens differ from the census before the first
    start.

  The measured shape no longer holds, and dropping those calls could lose
  usage.
- A test or script outside packet C would need `$HOME/.claude`, `$HOME/.codex`,
  `$HOME/.config/ai-usage` or a Cursor installation.

## Maintenance notes

- The rule trusts two encodings Claude Code wrote on 2026-12-05, and four
  sessionless housekeeping types. When Claude Code changes how it resumes or
  forks, repeat packet C1. A new encoding shows up as a growing unmarked
  residual (119 at planning, already 126 after one new desktop fork). A new
  housekeeping type inside a block shows up as marked calls kept after the
  prefix.
- Plan 146 packet A moves the Claude reading into one module.
  `claudeReplayedPrefixLength` moves with the parser. "Token, cost, turn and call totals must not change"
  then holds against this plan's totals.
- Plan 153 packet A reads the first raw-record `entrypoint`. It should read it
  from the session's own records, so a fork's launch mode is its own.
- Plans 154 (decision D2) and 116 may collect `forkedFrom` as lineage. This
  plan reads it as a replay mark only, so a lineage link added later does not
  move any count.
- Order with plan 154 step 4. Its launch-edge store never deletes and keys
  edges by parent session
  (`plans/154-lineage-evidence-that-survives-the-transcript.md:546`). If it
  reaches the real store before this plan, each fork's replayed spawns are
  stored as edges under the fork and stay there. That makes the D5-2 double
  parent permanent. This plan lands no later than 154 step 4, or in the same
  operator start.
- Plan 138 packet K: `sessionRowIdentity` hashes the `models` list among
  other fields. On 2026-12-05 one replaying session's list changes, so a
  drawer open on that session loses its identity once, at the first
  publication after the upgrade. End dates do not move, so the active date
  stays the same.
- Reviewers: check that:
  - the seam runs before both record budgets;
  - a transcript with no mark gives `0`, and both callers then read it as
    today;
  - the sub-agent guard holds without the flag;
  - a sessionless conversation record ends the scan;
  - skill observation keys keep their transcript positions.

## Execution notes

### 2026-12-06 — accepted exception to the STOP "any existing test changes outcome"

The orchestrator accepted this exception on 2026-12-06. Packet A changed the
inputs of the shape-sample tests in `tools/harness-record-shapes.test.ts` and
`packages/local-machine/src/harness-record-shapes.test.ts`. Their helpers
passed a transcript name that no record carries. The collector always names a
top-level transcript by its file basename (`parseClaudeFile`), which is the
session id its records carry; under the rule of ADR 0099 a foreign name reads
every record as replayed. The inputs now name each transcript by the session
id its records carry, and every expected total is unchanged. Nothing was
reverted.
