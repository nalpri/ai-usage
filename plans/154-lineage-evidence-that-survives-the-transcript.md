# Plan 154: Decide which lineage evidence survives the transcript, and keep Claude launch instants before plan 116

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. Step 2 is an operator decision gate: do not start step 3 or 4
> before the operator has answered it in chat. If anything in "STOP
> conditions" occurs, stop and report; do not improvise. When done, update the
> status row for this plan in `plans/README.md`, unless a reviewer dispatched
> you and told you they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/report-core/src/session-lineage.ts packages/report-core/src/session-detail.ts packages/report-core/package.json packages/local-machine/src/claude-session-facts.ts packages/local-machine/src/internal/codex-history.ts packages/local-machine/src/opencode-session-analysis.ts packages/local-collectors/src/collectors/claude.ts packages/local-collectors/src/collectors/index.ts packages/usage-store/src/migration.ts packages/usage-store/src/writer.ts packages/usage-store/src/reader.ts packages/usage-engine-runtime/src/source-adapters.ts apps/web/src/server/session-detail.server.ts docs/local-store-upgrade.md docs/adr/README.md plans/116-session-lineage-view.md`
> If any of these changed since this plan was written, compare the "Current
> state" excerpts with the live code; a mismatch is a STOP condition. Plans
> 129, 130, 146 and 153 edit `collectors/claude.ts` too (153 also bumps
> `CLAUDE_CACHE_VERSION`): if any landed, re-locate every cited symbol by
> name, not by line, and read the cache version's current value.

## Status

- **Priority**: P3
- **Effort**: S for the decision and ADR (steps 0–3); M for the first slice (step 4)
- **Risk**: LOW for steps 0–3 (no code); MED for step 4 (a new additive store family, a collector cache bump)
- **Depends on**: none functionally. Merge order: after plans 129 and 130 when they are in flight (same collector file `packages/local-collectors/src/collectors/claude.ts`). Plan 116 consumes the result. Plans 146 and 153 touch the same collector file and cache version.
- **Category**: direction (decision and ADR first, then the smallest slice)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

Plan 116 (session lineage view, TODO) draws a connector on the campaign time
axis only when a harness declares the launch with a timestamp (its decision 2).
That timestamp lives only in the harness's own files, which are re-read on
demand. Claude Code deletes transcripts after 30 days by default, and ai-usage
already warns about it. Once a transcript is gone, its launch instants, its
link from a launch to a round and its messages to children are gone for good.
Its usage row stays in the store. If plan 116 is built as written, every
Claude campaign older than the retention window loses its timed connectors,
and that loss grows by one day every day.

This plan decides, before plan 116 starts, which lineage evidence must outlive
the transcript. It records the decision in an ADR. If the operator chooses to
keep it, the plan stores Claude launch instants at collection. The collector
already computes those instants and throws them away. Every day this decision
waits loses another day of Claude launch evidence for good.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| DIR-06 | Child links and interactions are re-read on demand from harness files and are lost once the harness prunes them; decide which lineage evidence outlives the transcript before plan 116 | Steps 0–3 (decision + ADR), step 4 (first slice) | Audit: re-read, not measured. Confirmed: the detail reader re-reads harness files (`packages/local-machine/src/session-detail.ts:29-40`). A pruned history answers `not-found`, not `history-unavailable` (corrected below). Parent edges already survive (corrected below). Today only Claude declares timed launches. |
| Declared lineage read by Work only | `spawned_from_session_id` (Claude Desktop) and Codex `forkedFromId` are collected and stored, read only by Work, absent from campaigns | Step 2 decision D2, recorded in the ADR (step 3); presentation deferred to plan 116 phase 2 | Audit: re-read. Confirmed: both are already durable (see "Current state" §4). Nothing needs capturing. Only where to show them is open. |

## Current state

### 1. What the store already keeps after a transcript is pruned

- `usage_rows.row_json` holds the serialized row, including
  `source.parentSourceSessionId` (`packages/report-core/src/types.ts:35`).
  ADR 0089 (`docs/adr/0089-collector-declared-row-retirement.md:56-58`):
  "Absence remains a gap (ADR 0017): source pruning changes nothing in the
  store". ADR 0075:19-20: the usage store "can hold history that a harness has
  since removed from its own files, so losing rows is not recoverable by
  rescanning."
- The campaign tree is built from that durable field
  (`packages/report-core/src/campaign-map.ts:145`:
  `const parentId = node.row.source?.parentSourceSessionId;`), and campaign
  roots from it (`packages/report-core/src/session-lineage.ts:33`). It
  travels in merge bundles (`packages/report-core/src/merge-bundle.ts:156`).
- So campaign membership, the indented Agent Map tree, child span bars (row
  `date`/`endDate`) and plan 116's "parent-only edge in a relationship gutter"
  all **survive pruning already**.

### 2. What is lost when a transcript is pruned

`readLocalSessionAnalysis` (`packages/local-machine/src/session-detail.ts:29-40`)
dispatches to the per-harness reader. The web asks for it per session
(`apps/web/src/server/session-detail.server.ts:101-107`):

```ts
const analysis = await activeDependencies.readAnalysis(anchor.harnessKey, anchor.sourceSessionId, options.signal);
...
if (!analysis) {
  return unavailable(
    'not-found',
    `The local ${historyLabels[anchor.harnessKey]} history for this session is no longer available.`,
```

Lost with the file: `SessionDetail.children[].spawnTurnIndex`,
`children[].label`/`agentType`, every `interactions[]` entry (`at`,
`kind: 'spawn' | 'message'`, `childSourceSessionId`, `toolUseId`, `turnIndex`),
and the rounds themselves (`packages/report-core/src/session-detail.ts:173-194`).
A row from another machine never had them: detail answers `not-local`
(`session-detail.server.ts:86-91`).

### 3. Which harness declares a timed launch today

| Harness | Timed launch in detail today | Prunes its history? | Evidence |
|---|---|---|---|
| Claude Code | Yes: one `interactions[]` entry per `Agent`/`Task`/`Workflow`/message tool call, with `at` and `turnIndex` | Yes, 30 days by default | `packages/local-machine/src/claude-session-facts.ts:1680-1733`; `packages/local-collectors/src/collectors/claude.ts:403-405` (`CLAUDE_DEFAULT_CLEANUP_DAYS = 30`) and the retention warning at `:456` |
| Codex | No: children from thread edges, `spawnTurnIndex: null`, `interactions: []` | Compresses rollouts (ADR 0047), deletion not established | `packages/local-machine/src/internal/codex-history.ts:400-418`, `:1933`, `:1954` |
| OpenCode | No: `interactionAttribution` is `unavailable` | Schema moves (ADR 0089:18) | `packages/local-machine/src/opencode-session-analysis.ts:860-865` |
| Cursor | No lineage collected | — | plan 116 "Not in this plan" |

Plan 116 phase 1 (Codex `spawn_agent` outputs, OpenCode `task` parts) is not
implemented. Its three evidence kinds are absent from
`sessionDetailChildEvidences` (`session-detail.ts:165-170`).

**The Claude collector already holds the instants.** It parses the full
transcript (`parseClaudeTranscript`, `collectors/claude.ts:534`), which builds
`detailFacts.interactions` (`claude-session-facts.ts:2142`). It then keeps only
the child ids (`collectors/claude.ts:563-571`):

```ts
result.declaredChildSourceSessionIds = [
  ...new Set(
    facts.detailFacts.interactions.flatMap((interaction) =>
      interaction.kind === 'spawn' && interaction.childSourceSessionId !== null
        ? [interaction.childSourceSessionId]
        : [],
    ),
  ),
];
result.lineageIncomplete =
  facts.detailFacts.coverage.childDiscovery.status !== 'complete' ||
  facts.detailFacts.coverage.interactionAttribution.reasons.includes('interaction-budget');
```

A `Workflow` call fans out to many agents. The parser always records its
interaction with `childSourceSessionId: null`, even when sidecars list the
children (`claude-session-facts.ts:1688-1692`: "the interaction itself names
no single child"). At collection the sidecars are not passed at all (finding
A3, plan 146). So a per-child launch edge for `Workflow` children needs a
change to the interaction shape. Plan 146 alone will not produce one.

The collector also drops malformed lines (`rejectedLines`) and counts
oversized lines separately (`collectors/claude.ts:500-513`, `:524`). Neither
count feeds `lineageIncomplete`, so a lost launch record can look complete
today.

### 4. Declared cross-session lineage, already durable

- Claude Desktop `spawnedFrom`: `claude_desktop_sessions.spawned_from_session_id`,
  `spawned_from_task_id`, `spawned_from_title`, `spawned_from_side_session`
  (`packages/usage-store/src/claude-desktop-session-schema.ts:54-57`). The
  child's `created_at` dates it. No code deletes these rows. Only
  `claude_desktop_turn_declarations` has a `DELETE`
  (`packages/usage-store/src/claude-desktop-session-store.ts:472-475`). It joins
  to a report row through `(machine_id, cli_session_id)` (schema `:73-75`).
- Codex `forkedFromId`: read from `session_meta`
  (`packages/local-machine/src/internal/codex-work-evidence.ts:134-137`) and
  persisted in `codex_work_observations.observation_json`
  (`packages/usage-store/src/codex-work-store.ts:126`). A fork does not become
  `parentSourceSessionId`: the parent comes from thread-spawn metadata only
  (`codex-history.ts:1353`, `:2018`).
- Readers: Work only (`packages/report-data/src/work-attention-read.ts:332`,
  `packages/report-data/src/work-attention-read-harness.ts:121`). Nothing under
  `apps/web/src/lib/features/campaigns` reads either field.
- Claude transcript `forkedFrom` (declared by `sdk-ts` transcripts, which plan
  153 also mentions): **not collected**. `rg -n "forkedFrom"` over
  `packages/local-machine/src/claude-session-facts.ts` and
  `packages/local-collectors/src/collectors/claude.ts` finds nothing. This plan
  owns its decision (D2). Collecting it is deferred, not built here.

### 5. The pattern a new auxiliary fact family follows

Skill observations are the precedent: parsed beside the rows in the collector,
carried on the collection result, imported by the engine in the same pass,
stored in their own additive tables.

- Collection result field: `HarnessAdapterCollection.observations`
  (`packages/local-collectors/src/collectors/index.ts:45`); the Claude per-file
  result caches them (`collectors/claude.ts:51-56`). The cache version is
  `CLAUDE_CACHE_VERSION` (25 at planning, `:121`), and an entry is used only
  on an exact match (`:134`).
- Engine import: `importSessionSkillObservations`
  (`packages/usage-engine-runtime/src/source-adapters.ts:649-689`), called at
  `:790`. Its result feeds `changed` (`:808-816`), which drives publication.
- Store: DDL in a schema module with a `*_TABLES` constant
  (`packages/usage-store/src/codex-work-schema.ts:3-6`). It is registered in
  `additiveFamiliesMissing` (`packages/usage-store/src/migration.ts:91-108`)
  and created by a `MigrationStep` (`:537-540`). It is exported through
  `writer.ts:18` and `reader.ts:18-19`.
- ADR 0075 rule 2: additive tables keep `user_version` (currently 5,
  `migration.ts:30`). Rule 3: reads only widen. A row that fails the parser is
  counted as `skipped`, never dropped silently.

### 6. Binding vocabulary and decisions (quoted)

- `CONTEXT.md` **Child session**: "A session launched from another session ...
  The link carries its evidence kind". **Campaign**: "a root Session and the
  related Sessions resolved by collected lineage within the same machine and
  harness ... proximity in time, a shared project, or similar titles do not
  establish a parent relationship." **Round**: derived once from native units.
- ADR 0040: child links carry their evidence kind and a nullable spawning turn;
  "the UI shows the gap, never a guessed round."
- Plan 116 decision 2: "A connector sits on the time axis only when the harness
  declares the event with a timestamp. A parent-only edge sits in a
  relationship gutter labelled 'launch time not recorded'."
- `claude-desktop-session-schema.ts:19`: "There is no prompt column, and there
  must never be one." `migration.ts` (skill family): "There is no arguments
  column, and there must never be one." Interaction `label` is the tool's
  `description`/`summary` input, which is prose.
- Product thesis: a dataviz overview of usage; hierarchise, do not drown;
  per-metric provenance; no ROI.

## Operator decisions

Step 2 asks these three questions in chat. Steps 3–4 change with the answers.

**D1. Which lineage evidence must outlive the transcript?**

- **A (recommended): keep Claude launch instants at collection.** Add an
  additive, text-free store family that records one row per Claude
  launch or message tool call: parent session, child session (nullable),
  kind, instant and native call id. It also records, per parent session,
  whether that capture was complete. Codex and OpenCode producers join when
  plan 116 phase 1 reads their launch evidence. Cost: two tables, one
  collector field, one engine import, one collector cache bump (one cold Claude
  rescan). No UI in this plan. Why recommended: Claude is the only harness that
  both declares timed launches and deletes its files. The collector already
  computes the instants and discards them (§3). Every day of delay loses
  evidence that cannot be recovered. ADR 0016 (collect everything) and ADR
  0075 (the store outlives harness files) already point this way.
- **B: accept lanes for recent history only.** No new family. Plan 116 draws
  timed connectors only while the transcript exists. For older campaigns it
  shows the parent-only gutter with "launch time no longer readable" and the
  child's own observed start bar, which is durable. Cost: an ADR only. Choose
  B if plan 116 is not expected to be built, or if the child start bar is good
  enough.
- **C: wait for the measurement of step 1.** Same as A or B, decided from the
  step-1 numbers. Every day of waiting loses more Claude evidence.

What changes: A runs steps 3 and 4. B and C-then-B run step 3 only, with the
ADR recording "recent history only". C waits for step 1.

**D2. Where does declared cross-session lineage (Desktop `spawnedFrom`, Codex
`forkedFromId`, Claude transcript `forkedFrom`) appear?** The first two are
stored. The third is not collected (§4): whatever the answer, collecting it is
a later collector change that follows this decision.

- **D2-a (recommended): as a labelled relation between campaigns, not as
  membership.** The ADR records that plan 116 phase 2 shows "started from" /
  "forked from" as a link to the other campaign, with its own evidence kind.
  Campaign membership, `campaign_total_count` and served grouping stay
  unchanged. Nothing is built here.
- D2-b: keep it Work-only. The ADR says so, and the "shown nowhere" item is
  closed as intended.
- D2-c: fold it into campaign membership. Not recommended: it changes campaign
  identity in the served revision. `CONTEXT.md` calls a campaign execution
  lineage, and a fork or a "started from" is not a launch.

**D3. Do stored launch edges travel in merge bundles?** (only if D1 = A)

- **D3-a (recommended): no, not in this plan.** Bundles carry rows only
  (`merge-bundle.ts`). A merged machine's campaigns keep the parent-only gutter
  they already get (`not-local`). Revisit when a second machine's lanes matter.
- D3-b: yes. That needs a bundle format change, which is out of scope here and
  would need its own plan.

## Design decisions (binding on the executor)

1. **Text-free.** No `label`, no `agentType`, no prompt or tool input. Store
   identities, kind, instants and the native call id only. Reason: house rule
   (§6) and the closed log vocabulary. `agentType` may be added later as a
   nullable column under the ADR 0075 amendment if plan 116 needs it.
2. **No turn index.** The round link (`turnIndex`) is reader-derived and changes
   with reader versions. When the transcript exists, the detail reader
   recomputes it. When it is gone, there are no rounds to link to. Store the
   instant (`occurred_at`) and the native call id (`launch_key` = Claude
   `toolUseId`).
3. **Outside the served revision.** Launch edges are not report data (ADR
   0018 numbers stay identical). Importing them never contributes to the
   session source's `changed` result and never advances the store generation.
   Plan 116 reads them by session identity, like Work facts (ADR 0050).
4. **Never deleted on absence.** A re-parse that no longer shows an edge leaves
   it in place (ADR 0089 reasoning). Re-importing an unchanged transcript writes
   nothing: upsert on the natural key, update only when a value differs, no
   `last_observed_at` heartbeat (a per-row touch was the disk-write problem
   ADR 0046 fixed).
5. **Coverage is a fact, and it is the latest observation's.** A per-parent
   row records that the producer observed the session and whether the latest
   capture was complete. `complete` is false when `lineageIncomplete` is true
   (`collectors/claude.ts:568-570`), **or** when the file had
   `rejectedLines > 0` or `oversizedLines > 0` (`:500-513`, `:524`), because
   a dropped line may be a launch record. Each import overwrites `complete`:
   a transcript that grows and gains an unresolved launch (`child-result-missing`,
   `claude-session-facts.ts:1755-1757`) becomes partial again. Edges stay
   never-deleted (decision 4). A parent with no coverage row reads "launch
   evidence not captured", never "launched nothing" (ADR 0017).
6. **One evidence value per producer.** Claude rows carry
   `evidence = 'claude-tool-call'` (a dated tool-use record that launched or
   messaged). No CHECK on `kind`/`evidence`: vocabulary columns are validated
   on read and widen only (ADR 0075 rule 3, same rule as
   `claude-desktop-session-schema.ts:16-18`).
7. **Extend before adding.**
   - Type, parser and projection go into `packages/report-core/src/session-lineage.ts`
     (76 lines, already exported as `@ai-usage/report-core/session-lineage`),
     not into `session-detail.ts`, which has 1,163 lines under a `legacy, plan 127`
     size suppression.
   - The store family gets its own schema and store modules because every
     family there does (`codex-work-schema.ts`/`codex-work-store.ts`).
   - The engine import goes into a new small module in
     `packages/usage-engine-runtime/src/` because `source-adapters.ts` has
     2,576 lines under a legacy suppression. `source-adapters.ts` gains only
     the call and the error mapping.
   - `collectors/claude.ts` has 962 lines and no suppression: keep its growth
     under 30 lines by calling the report-core projection.
8. **Cached like skill observations.** Per-file launch evidence lives in
   `ClaudeFileResult` beside `observations` and travels on the collection
   result exactly as `observations` do. `CLAUDE_CACHE_VERSION` goes to its
   current value + 1 at execution time (25 at planning; plan 153 may bump it
   first), so that every file is parsed once more and its evidence captured while the
   transcript still exists.
9. **Bounds.** Up to `MAX_CLAUDE_INTERACTIONS` (2,048) edges per parent session,
   the detail contract's own interaction budget. The read takes at most 512
   parent ids per call. Errors are typed `UsageStoreError`s, mapped by the
   engine to `sourceFailure` like the skill import. No silent fallback.

## Findings re-checked and corrected

- "Become `history-unavailable` once pruned": wrong reason. A pruned history
  answers `not-found` ("no longer available",
  `apps/web/src/server/session-detail.server.ts:103-107`). `history-unavailable`
  is a read or anchor failure (`:69`, `:97`, `:117-120`).
- "Child links ... become unavailable": only partly true. Parent edges are
  stored in `usage_rows.row_json` and survive pruning and bundles (§1). What is
  lost is the launch instant, the round link, messages and labels.
- "Timed connectors would vanish from older campaigns": true today for Claude
  only. Codex and OpenCode produce no timed launch yet (§3), so nothing of
  theirs can vanish until plan 116 phase 1 lands.
- The first spike ("share of campaign roots older than 30 days that still
  return detail") is kept as the optional operator-run step 1. For Claude the
  answer is predictable from the collector's own 30-day default, so step 1 does
  not gate D1.

## Scope

**In scope** (step 3, every D1 answer):
- `docs/adr/<next free number>-<slug>.md` (create) and its row in `docs/adr/README.md`.

**In scope** (step 4, only if D1 = A):
- `packages/report-core/src/session-lineage.ts`, `packages/report-core/src/session-lineage.test.ts` (create if absent)
- `packages/usage-store/src/session-launch-edge-schema.ts` (create), `packages/usage-store/src/session-launch-edge-store.ts` (create), `packages/usage-store/src/session-launch-edge-store.test.ts` (create)
- `packages/usage-store/src/migration.ts`, `packages/usage-store/src/migration.test.ts`, `packages/usage-store/src/writer.ts`, `packages/usage-store/src/reader.ts`
- `packages/local-collectors/src/collectors/index.ts`, `packages/local-collectors/src/collectors/claude.ts`, `packages/local-collectors/src/claude-collector-cache.test.ts` (or the Claude collector test that already asserts `parentSourceSessionId`)
- `packages/usage-engine-runtime/src/session-launch-evidence-import.ts` (create), `packages/usage-engine-runtime/src/source-adapters.ts` (call site only), `packages/usage-engine-runtime/src/source-adapters.test.ts`
- `docs/local-store-upgrade.md` (one dated additive-table section)

**Out of scope** (do not touch):
- Any web, contract or CLI surface. Drawing lanes is plan 116 phase 2.
- Codex and OpenCode launch evidence: plan 116 phase 1 must read it first.
- Claude `agent-*.meta.json` sidecars at collection: plan 146 (A3).
- `first_seen_at`/`last_seen_at` per row ("source purged since"): plan 155.
- Merge bundle format (D3).
- `plans/116-session-lineage-view.md`: `plans/` is append-only. The ADR binds
  plan 116's executor instead.
- The served revision, `served_report_rows`, `parentSourceSessionId` derivation.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| One report-core test file | `(cd packages/report-core && bun test src/session-lineage.test.ts)` | all pass |
| One store test file | `(cd packages/usage-store && bun test src/session-launch-edge-store.test.ts)` | all pass |
| Migration tests | `(cd packages/usage-store && bun test src/migration.test.ts)` | all pass |
| One collector test file | `(cd packages/local-collectors && bun test src/claude-collector-cache.test.ts)` | all pass |
| Engine source tests | `(cd packages/usage-engine-runtime && bun test src/source-adapters.test.ts)` | all pass |
| Detail characterization (step 0) | `(cd packages/local-machine && bun test src/claude-session-facts.test.ts src/opencode-session-analysis.test.ts src/session-detail.test.ts)` | all pass |
| Package typecheck | `bun run --cwd packages/<pkg> check` | exit 0 |
| Format + autofix | `bun x ultracite fix` | exit 0 |
| Fast static gate | `bun run check` | exit 0, files inspected > 0 |
| Lint (boundaries, public exports) | `bun run lint` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |

Tooling pitfalls: inside `.claude/worktrees/*`, `bun run check` inspects 0
files and still reports success. Run the gates from the main checkout or from
a worktree outside `.claude/`. Agent shells may lack `node`; the repo expects
Bun.

## Git workflow

- Branch: `docs/lineage-evidence-adr` if D1 = B; `feat/durable-claude-launch-evidence` if D1 = A (ADR and slice on one branch).
- Conventional commits in the log's style, for example
  `docs(adr): record which lineage evidence outlives the transcript`,
  `feat(usage-store): store text-free session launch edges`,
  `feat(local-collectors): keep Claude launch instants at collection`.
- Stage explicit paths only (never `git add -A`; parallel sessions share the
  worktree). No commit unless the operator asked, no push, no PR, no AI
  attribution.

## Steps

### Step 0: Confirm per-harness evidence on synthetic fixtures

No code change. Run the existing characterization tests and read the named
cases:

- Claude: `claude-session-facts.test.ts:756` ("links sub-agents to the round
  that launched or messaged them, once per agent") asserts `interactions` with
  `kind: 'spawn'`, `childSourceSessionId` and complete `interactionAttribution`
  (`:905-941`).
- OpenCode: `opencode-session-analysis.test.ts:627` ("lists child sessions by
  parent id without inventing a spawning turn").
- Absent history: `session-detail.test.ts:65` ("does not create local state
  while histories are absent"). The reader returns `null`, which the web
  maps to `not-found`.

**Verify**: the step-0 command in the table passes. Record in your report
that Claude alone yields dated launches. If any named test is missing or no
longer asserts this, STOP.

### Step 1 (optional, operator-run): measure what a store copy still explains

The executor never opens real data. Write this script to
`.agent-memory/plan-154/measure-launch-evidence.ts` (gitignored, never
committed). It takes a required `--home <dir>` argument and passes it as
`homePath` to every reader call. Without it, `readLocalSessionAnalysis` falls
back to the real home directory
(`packages/local-machine/src/session-detail.ts:33` →
`createLocalHistoryStorage(home = os.homedir())`,
`packages/local-machine/src/local-history.ts:781`). If `--home` is missing,
the script exits non-zero before it opens anything. First run it against a
disposable store built by an existing usage-store test helper, with
`--home` set to a new, empty scratch directory, to prove it runs. Then hand
the operator the commands.

The script, given a store copy path and `--home`:
1. Opens it with `new Database(path, { readonly: true })` (`bun:sqlite`).
2. Reads the current revision (`SELECT revision FROM served_report_current WHERE singleton = 1`)
   and the local machine (`SELECT machine_id FROM served_report_local_context WHERE revision = ?`).
3. Selects multi-member campaign roots of that machine:
   `SELECT json_extract(source_row_json,'$.source.harnessKey') AS harness, json_extract(source_row_json,'$.source.sourceSessionId') AS id, json_extract(source_row_json,'$.date') AS started, campaign_total_count FROM served_report_rows WHERE revision = ? AND machine_id = ? AND campaign_root = 1 AND campaign_total_count > 1`.
4. For each `claude`/`codex`/`opencode` root, calls
   `readLocalSessionAnalysis({ harnessKey, homePath, sourceSessionId })` from
   `@ai-usage/local-machine/session-detail`. It classifies the answer as
   `available-with-dated-launches` (some `interactions[].kind === 'spawn'`),
   `available-without`, `unreadable-or-gone` (`null`) or `failed` (throw).
   `null` covers more than a deleted file: the Claude reader also returns it
   for an unsafe id and for a transcript that exists but yields no facts
   (`packages/local-machine/src/claude-session-analysis.ts:92-93`, `:119-121`,
   `:127`).
5. Prints only counts per harness × age bucket (≤ 30 d, 31–90 d, > 90 d), plus
   the summed member counts. No ids, paths or titles.

Operator commands:
1. Make the copy with step 2 of the "Backup" section of
   `docs/local-store-upgrade.md` (`VACUUM INTO`, owner-only).
2. Run `bun .agent-memory/plan-154/measure-launch-evidence.ts <copy> --home "$HOME"`
   from the repository root. It reads the live harness histories read-only.

**Verify**: on the disposable store with an empty scratch `--home`, the script
exits 0 and prints a JSON object with the three harness keys. Every root is
classified `unreadable-or-gone`, which proves that no real history was read.
Without `--home` it exits non-zero. Give the operator's output to step 2
unchanged.

### Step 2: Operator decision gate

Ask D1, D2 and D3 in chat, each with its recommended default and the step-1
numbers if available. Record the answers verbatim in your report. Do not
continue without them.

**Verify**: the answers are in chat.

### Step 3: Write the ADR

Create `docs/adr/<NNNN>-lineage-evidence-that-outlives-the-transcript.md`.
NNNN is the next free number in `docs/adr/` at execution time (0093 is the
last on main at planning). Do not use 0086–0088, which collide with an
unmerged branch. Follow `docs/adr/README.md` "Writing a new ADR": header
with **Status** Accepted, **Date**, **Extends** 0040, 0050, 0075, 0089. Keep
Context, Decision and Consequences short, name one rejected alternative, link
the evidence. The Decision section states:

- the evidence inventory: what already survives (parent edge in the row, row
  spans, Desktop `spawnedFrom`, Codex `forkedFromId`) and what does not (launch
  instant, round link, messages, labels);
- the D1 answer. For A: the design decisions 1–9 above in one paragraph each
  at most. For B: plan 116 labels older connectors "launch time no longer
  readable" and never infers a launch instant from the child's start;
- the D2 and D3 answers;
- how plan 116 consumes it: detail when the transcript exists; otherwise
  stored edges (A only); otherwise the parent-only gutter. Each source keeps
  its evidence label, and tiers are shown side by side, never summed;
- that `querySessionLaunchEdges` (A only) has no production caller until plan
  116 phase 2, so the dead-export sweep of plan 144 must not delete it.

Add its row to the table in `docs/adr/README.md`.

**Verify**: `ls docs/adr | grep -c "^<NNNN>-"` → 1. Every relative link in
the new ADR resolves (`ls` each target). `bun run check` → exit 0.

If D1 = B, the plan ends here: go to "Done criteria".

### Step 4 (D1 = A only): Store Claude launch instants at collection

Order keeps the tree green: types first, then store, then producer, then
engine.

**4.1 report-core.** In `packages/report-core/src/session-lineage.ts` add:
- `SessionLaunchEdge` `{ parentSourceSessionId; launchKey; kind: 'spawn' | 'message'; evidence: 'claude-tool-call'; childSourceSessionId: string | null; occurredAt: string }`.
- `SessionLaunchEvidence` `{ parentSourceSessionId; complete: boolean; edges: SessionLaunchEdge[] }`.
- `parseSessionLaunchEdge(value: unknown): SessionLaunchEdge | null`. Exact
  keys, non-empty bounded identifiers, `occurredAt` a valid instant, unknown
  `kind`/`evidence` → `null` (the caller counts it as skipped).
- `claudeLaunchEvidenceFromDetail(sourceSessionId, detail: Pick<SessionDetail, 'interactions' | 'coverage'>, droppedLines: number): SessionLaunchEvidence`.
  It maps each interaction to an edge (`launchKey = toolUseId`,
  `occurredAt = at`) and ignores `label`/`turnIndex`.
  `complete = droppedLines === 0 && childDiscovery.status === 'complete' && !interactionAttribution.reasons.includes('interaction-budget')`.

**Verify**: `(cd packages/report-core && bun test src/session-lineage.test.ts)`
passes the new cases below. `bun run --cwd packages/report-core check` → exit 0.

**4.2 usage-store.** Create `session-launch-edge-schema.ts`:

```sql
CREATE TABLE IF NOT EXISTS session_launch_edge_sessions (
  machine_id TEXT NOT NULL, harness_key TEXT NOT NULL, parent_source_session_id TEXT NOT NULL,
  complete INTEGER NOT NULL CHECK (complete IN (0, 1)), first_observed_at TEXT NOT NULL,
  PRIMARY KEY (machine_id, harness_key, parent_source_session_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS session_launch_edges (
  machine_id TEXT NOT NULL, harness_key TEXT NOT NULL, parent_source_session_id TEXT NOT NULL,
  launch_key TEXT NOT NULL, kind TEXT NOT NULL, evidence TEXT NOT NULL,
  child_source_session_id TEXT, occurred_at TEXT NOT NULL, first_observed_at TEXT NOT NULL,
  PRIMARY KEY (machine_id, harness_key, parent_source_session_id, launch_key)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_session_launch_edges_child
  ON session_launch_edges(machine_id, harness_key, child_source_session_id);
```

Add a comment that there is no label or prompt column and that there must
never be one. Export `SESSION_LAUNCH_EDGE_TABLES`. Register it in
`additiveFamiliesMissing` and add a `createSessionLaunchEdgeTables`
`MigrationStep`, both following `CODEX_WORK_TABLES`. `USAGE_STORE_SCHEMA_VERSION`
stays 5.

Create `session-launch-edge-store.ts`:
- `importSessionLaunchEvidence({ dbPath, machineId, harnessKey, evidence, observedAt })`.
  One `BEGIN IMMEDIATE` transaction. Upsert coverage with the new observation's
  `complete` (latest observation wins, decision 5), writing only when it
  differs. Upsert edges, updating only when `kind`,
  `evidence`, `child_source_session_id` or `occurred_at` differ (fill a null
  child, never null a known one). Return `{ inserted, updated, unchanged }`.
  Never `DELETE`. Never touch `usage_store_metadata.generation`, not even on
  a real change. This is unlike the skill-observation precedent, which bumps
  it (`packages/usage-store/src/skill-observation-store.ts:492-494`), because
  launch edges are not report data (decision 3).
- `querySessionLaunchEdges({ dbPath, machineId, harnessKey, parentSourceSessionIds })`.
  Read-only connection, ≤ 512 ids (else `invalid-input`). Returns
  `{ sessions, edges, skipped }`, with rows re-validated through
  `parseSessionLaunchEdge`.

Export the import from `writer.ts` and the query from `reader.ts`, next to the
codex-work exports.

**Verify**: the store and migration test files pass.
`bun run --cwd packages/usage-store check` → exit 0.

**4.3 collector.** In `collectors/index.ts` add `launchEvidence?: SessionLaunchEvidence[]`
to `HarnessAdapterCollection`, documented like `observations`. In
`collectors/claude.ts`:
- add `launchEvidence: SessionLaunchEvidence | null` to `ClaudeFileResult`
  and its cache validator;
- set it from `claudeLaunchEvidenceFromDetail(sourceSessionId, facts.detailFacts, rejectedLines + transcriptRead.oversizedLines)`
  beside `declaredChildSourceSessionIds`;
- emit it on the collection result the same way `observations` are emitted;
- bump `CLAUDE_CACHE_VERSION` to its current value + 1 (read it at execution
  time; plan 153 may have bumped it already), with a one-line comment that
  older entries carry no launch evidence.

**Verify**: the collector test file passes.
`bun run --cwd packages/local-collectors check` → exit 0. `wc -l packages/local-collectors/src/collectors/claude.ts` → < 1,000.

**4.4 engine.** Create `packages/usage-engine-runtime/src/session-launch-evidence-import.ts`
exporting an Effect that calls `importSessionLaunchEvidence` when
`collection.launchEvidence` is defined, inside a
`withPerfSpan('aiUsage.engine.<id>.importSessionLaunchEvidence', ...)` like
the skill import. In `runSessionSource` (`source-adapters.ts:790`) call it
after `importSessionWorkObservations` and map errors with `sourceFailure`. Do
**not** add its result to `changed`.

**Verify**: the engine test file passes.
`bun run --cwd packages/usage-engine-runtime check` → exit 0.

**4.5 operator doc.** Add a dated section "Session launch edges (additive,
usage schema 5)" to `docs/local-store-upgrade.md`. It names the two tables,
says an older binary at schema 5 ignores them, and says that the first start
re-parses every Claude transcript once (the Claude collector cache version
moves up by one). Back up first, as
for every upgrade.

**Verify**: `bun run verify` → exit 0.

## Test plan

Assert through the report-core function, the store seam and the engine source
seam, never by reading source text. No `.only`/`.skip`. All data is synthetic.

- `packages/report-core/src/session-lineage.test.ts` (model after the
  existing report-core unit tests):
  - spawn and message interactions map to edges with `launchKey`/`occurredAt`,
    and no label or turn index appears in the output;
  - a spawn whose child is unknown keeps `childSourceSessionId: null`;
  - `interaction-budget` or a partial `childDiscovery` gives `complete: false`;
  - `droppedLines > 0` gives `complete: false` even with complete coverage and no edges;
  - the parser rejects extra keys, empty ids, an invalid instant and an unknown
    kind, and accepts a valid edge.
- `packages/usage-store/src/session-launch-edge-store.test.ts` (model after
  `codex-work-store.test.ts`):
  - import then query round-trips edges and coverage;
  - the FIRST import of new edges leaves `readUsageStoreGenerations` unchanged;
  - re-importing the same evidence gives `inserted 0, updated 0` and leaves
    the generations unchanged;
  - a second import that lacks an earlier edge leaves it stored (never deleted);
  - "complete, then partial": a later partial capture sets `complete` to 0
    and keeps every earlier edge; a known child is never nulled;
  - a parent never imported comes back with no coverage row (absence ≠ zero);
  - a row with an unknown `kind` written by raw SQL is counted in `skipped`, not thrown;
  - more than 512 parent ids → typed `invalid-input`.
- `packages/usage-store/src/migration.test.ts`: a store at schema 5 without
  the family gains both tables on open, and `user_version` stays 5.
- Claude collector test (model after `claude-collector-cache.test.ts`). A
  synthetic parent transcript with one `Agent` tool call and its result naming
  an agent, plus that agent's transcript, yields `launchEvidence` with one
  dated spawn edge to `claudeChildSessionId(agentId)`. A warm (cached) pass
  yields the same evidence. Two more cases, one each: a transcript with one
  malformed JSON line, and one with an oversized line, yield
  `complete: false`.
- `packages/usage-engine-runtime/src/source-adapters.test.ts` (model after the
  "collector-declared row retirement" case, which injects an adapter):
  - the injected `launchEvidence` reaches the store;
  - a pass whose only new facts are launch edges reports `changed: false`;
  - **the regression this plan exists for**: after a pass that imported the
    edges, delete the synthetic transcript and run another pass. The edges and
    coverage are still returned by `querySessionLaunchEdges`.
- Report fixtures: every existing report test passes unchanged (ADR 0018).

## Done criteria

- [ ] Step 0 command passes; the report states which harness yields dated launches.
- [ ] D1, D2, D3 answers recorded in the report.
- [ ] `ls docs/adr | grep -c "^<NNNN>-lineage-evidence"` → 1, and `docs/adr/README.md` has its row.
- [ ] `bun run check` and `bun run lint` exit 0.
- [ ] If D1 = A: every command in "Commands" passes. `bun run verify` exits 0.
      `rg -n "label|agent_type|prompt" packages/usage-store/src/session-launch-edge-schema.ts`
      matches only the "no label or prompt column" comment.
      `rg -n "USAGE_STORE_SCHEMA_VERSION = 5" packages/usage-store/src/migration.ts` → 1 match.
- [ ] `git status` shows only in-scope paths. `plans/README.md` row updated.

## STOP conditions

- Any existing report, campaign or session-detail test changes its expected
  numbers (tokens, cost, turns, rows, campaign counts). Launch edges must not
  touch report data (ADR 0018).
- The design seems to need a `label`, `agentType`, prompt or tool input column.
- The family cannot stay additive under `user_version` 5 (it seems to need to
  alter an existing table). Follow `docs/local-store-upgrade.md` and ask first.
- Importing launch evidence makes an unchanged engine pass write rows or
  advance the generation. That repeats the disk-write problem ADR 0046 fixed.
- The Claude collector cache grows past half of `COLLECTOR_CACHE_MAX_BYTES`
  (128 MiB, `packages/local-collectors/src/history-budgets.ts:4`) on the
  largest synthetic fixture, or `collectors/claude.ts` would pass 1,000 lines.
- Plans 129 or 130 are mid-flight on `collectors/claude.ts` with uncommitted
  edits in the shared worktree.
- Any step would open real data (`$HOME/.claude`, `$HOME/.codex`, the real
  store). Only the operator runs step 1, on a copy.

## Explicitly deferred

- Drawing anything: plan 116 phase 2 reads the ADR and the query.
- Codex (`codex-spawn-output`) and OpenCode (`opencode-task-part`) producers:
  after plan 116 phase 1 reads that evidence. Each adds one `evidence` value
  and a producer, and needs no schema change.
- Per-child launch edges for `Workflow` fan-out. The interaction shape names
  no single child (`claude-session-facts.ts:1688-1692`), so this needs a
  change to that shape plus plan 146 (A3) sidecars at collection. Until then,
  a `Workflow` launch is stored with a null child.
- `parentAgentId` at collection: plan 116 phase 1 and plan 146.
- Collecting Claude transcript `forkedFrom`: no plan builds it yet. It
  follows the D2 answer, as its own collector change.
- Launch edges in merge bundles (D3-b).
- Showing Desktop `spawnedFrom` / Codex `forkedFromId` in campaigns (D2-a):
  plan 116 phase 2.
- Reading `claude_desktop_sessions.title` for report naming: plan 155.

## Maintenance notes

- Edges captured before this lands are gone for every Claude transcript
  already pruned. Coverage rows make that visible ("not captured"). The
  reader must never present it as "no launches".
- A future Claude reader change that alters `toolUseId` or the interaction
  shape must keep `claudeLaunchEvidenceFromDetail` and the collector cache
  version in step.
- When plan 145 reworks `changed` (ARCH-07), keep launch evidence out of it
  unless plan 116 makes edges part of a revision-keyed projection. That change
  would need its own ADR amendment.
- When plan 148 moves stored-fact guards to Effect Schema,
  `parseSessionLaunchEdge` stays non-transforming and widen-only (ADR 0075).
- Reviewers: check that no label text reaches the store, that the import is
  idempotent, and that `changed` is untouched.
