# Plan 151: Let harness sessions see the Work thread they are working on

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. Step 2 is an operator gate: do not write
> production code before the operator has answered it. When done, update the
> status row for this plan in `plans/README.md` — unless a reviewer dispatched
> you and told you they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/report-data/src/work-context-read.ts packages/report-data/src/work-context-read.test.ts packages/usage-store/src/work-thread-reads.ts packages/usage-store/src/work-thread-rows.ts packages/usage-store/src/work-thread-branches.ts packages/usage-store/src/work-thread-schema.ts packages/usage-store/src/reader.ts packages/mcp-adapter/src/index.ts apps/mcp/src/main.ts apps/cli/src/work-context.ts apps/cli/src/app.ts apps/cli/src/cli.ts packages/usage-store/src/work-thread-session-evidence.ts docs/adr/0058-harness-sessions-read-work-context-through-one-bounded-projection.md CONTEXT.md`
> and, for the two guides #114 changed or created (refreshed at `e938dc29`):
> `git diff --stat e938dc29..HEAD -- docs/mcp.md docs/work.md`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition. Plans 137 (Work read on one
> snapshot), 148 (Effect Schema) and 149 (MCP SDK v2) touch some of these
> files; if one of them has landed, re-locate each cited symbol by name and
> follow its new location.

## Status

- **Priority**: P3
- **Effort**: M (step 0 and the gate: S; the slice: M)
- **Risk**: LOW (read-only; no schema change; no write path; one contract version bump)
- **Depends on**: none. Coordinates with 137, 141, 149 (see "Maintenance notes").
- **Category**: direction (design and first slice)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Refreshed**: 2026-12-04 against `e938dc29` for the parts touched by #112, #114 and #115
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The operator keeps the continuation context of each piece of work in `/work`:
a Work thread's title, objective, note, follow state (Following, Waiting,
Done) and its pull request, Jira and branch links. A Claude Code or Codex
session that resumes work in a checkout asks `work.context` (MCP) or
`ai-usage work context` (CLI) what is going on there, and gets the Work
attention model only: waits, decisions, linked facts. No Work thread appears
in that answer, so the agent cannot know which task the operator thinks this
checkout belongs to, what the objective is, or that the operator already
marked it Done.

After this plan, the Work context lists the Work threads that hold a branch
the checkout's sessions recorded (branch evidence, ADR 0081), as **candidates**
with their evidence. It never picks one among several, never links anything,
and never writes: follow state stays the operator's (ADR 0063).

This serves the product's Work loop, not the dataviz report: it adds no
metric, no cost figure and no new report dimension.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| DIR-03 | Harness sessions cannot see the Work thread they work on: `work.context` reads the Work attention dataset only, and the only callers of the Work thread reads are the web server | Steps 0–9 (slice), deferred list | Audit: re-read. Confirmed at `bd020477`: `rg -ci thread packages/report-data/src/work-context-read.ts` prints nothing (0 matches); `queryWorkThreadList`/`queryWorkThreadDetail` (`packages/report-data/src/work-thread-read.ts:1058`, `:1167`) are called in production only from `apps/web/src/server/work-threads.server.ts:90-91`; `rg -il "work-?thread" apps/cli/src apps/mcp/src packages/mcp-adapter/src` returns nothing; `packages/mcp-adapter/src/index.ts:50` registers `work.context` as the only Work tool. Not measured: how often a real checkout resolves to exactly one thread (step 1 is an operator-run check). |

## Current state

### The Work context projection (ADR 0058)

- `packages/report-data/src/work-context-read.ts` (764 lines) — the one bounded
  projection both edges call. Version and bounds:

  ```ts
  // packages/report-data/src/work-context-read.ts:40-56
  export const WORK_CONTEXT_SCHEMA_VERSION = 1 as const;
  export const WORK_CONTEXT_BOUNDS = {
    maxCheckouts: 10,
    maxScopeCheckouts: MAX_WORK_SCOPE_CHECKOUTS,
    maxSessions: 20,
    ...
    maxOutputBytes: 64 * 1024,
  ```

- Scopes are `checkout` (one absolute path), `checkouts` (1–10 absolute paths)
  or `project-label` (`:123-126`), normalized by `normalizeWorkContextScope`
  (`:284-319`, `path.resolve` on each path). A recorded path matches a scope
  literally, only when absolute (`isSameOrInside`, `:325-331`).
- The answer type `WorkContextDataset` (`:243-255`) has `coverage`,
  `decisions`, `generatedAt`, `linked`, `schemaVersion`, `scope`, `sessions`,
  `truncated`, `truncation`, `waiting`. `WorkContextOmitted` (`:194-201`)
  counts per list what bounds cut.
- Byte cutting (`:516-517`, loop at `:642-652`):

  ```ts
  /** Lists cut first when the encoding is over its ceiling: the least urgent first, the waits last. */
  const BYTE_CUT_ORDER = ['sessions', 'jiraIssues', 'checkouts', 'pullRequests', 'decisions', 'waits'] as const;
  ```

- Coverage notes (`:69-94`); the first one is replaced by
  `WORK_CONTEXT_CODEX_NOTE` when Codex campaigns were read (`:617-620`):

  ```ts
  // packages/report-data/src/work-context-read.ts:71-72
  code: 'claude-desktop-only',
  text: 'Only Claude Desktop sessions are represented. Claude Code sessions started outside Claude Desktop, and Codex, OpenCode and Cursor sessions, are not.',
  ```

- `queryWorkContext` (`:676-698`) runs one `queryWorkAttention` read, then
  `projectWorkContext(dataset, applied, 'already-scoped')`. `readWorkContext`
  (`:737-764`) is the edge entry point: typed, path-free failures
  (`WORK_CONTEXT_FAILURE_CODES`, `:257-264`; mapping `workContextFailureOf`,
  `:708-730`).
- Edges: `apps/cli/src/app.ts:347` calls `readWorkContext`; the terminal
  rendering is `renderWorkContext` in `apps/cli/src/work-context.ts`.
  `apps/mcp/src/main.ts` `createLocalWorkContextMcpReadService` passes the
  dataset through as an opaque `object`; `packages/mcp-adapter/src/index.ts:151-190`
  registers `work.context` (zod input schema `:107-116`, description `:157`)
  and wraps the value with `safeToolResult` and the retrieved-data notice.
  The adapter never sees the dataset's type (`WorkContextMcpResult.value: object`, `:71-73`).
- Package boundary: the CLI may import from `report-data` only
  `portable-report` and `work-context-read` (`tools/check-package-boundaries.ts:282-288`).
  Keeping the new read behind `work-context-read` needs no boundary change.

### Work threads and branch evidence (ADR 0063, 0080, 0081)

- `WorkThread` (`packages/report-core/src/work-thread.ts:99-119`): `title`,
  `objective` (≤512), `note` (≤2000), `followState`
  (`'following' | 'waiting' | 'done'`), `waitingFor`, `waitingOn`, `intent`,
  `projectLabel`, `doneAt`, `origin`, `originKey`, `machineId`, … Bounds at
  `:78-90`. Link kinds `'pull-request' | 'jira-issue' | 'session' | 'branch'`
  (`:34`); a branch key is `branch:<host>/<owner>/<repo>@<ref>`
  (`branchLinkKey`, `:267-271`); `parseWorkThreadLinkKey('branch', key)`
  returns its parts including `ref` (`:309-334`).
- Store tables (`packages/usage-store/src/work-thread-schema.ts`):
  `work_threads`, `work_thread_links (thread_id, kind, link_key, detached_at, provenance, …)`,
  `work_thread_combinations (kept_thread_id, member_thread_id, separated_at)`,
  and the derived, disposable branch index:

  ```sql
  -- packages/usage-store/src/work-thread-schema.ts:93-107
  CREATE TABLE IF NOT EXISTS work_session_branches (
    revision TEXT NOT NULL, link_key TEXT NOT NULL, machine_id TEXT NOT NULL,
    harness TEXT NOT NULL, session_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('interactive', 'exec', 'delegated', 'review', 'unknown')),
    repository_label TEXT NOT NULL, started_at TEXT, title TEXT, source_path TEXT, ...
  CREATE INDEX IF NOT EXISTS idx_work_session_branches_key
    ON work_session_branches(link_key, machine_id, role, started_at);
  ```

  `work_session_branch_builds (revision, built_at, aliases_json)` records the
  one built revision (`:108-112`).
- The engine rebuilds the index per served revision
  (`rebuildSessionBranches`, `packages/usage-store/src/work-thread-branches.ts:93-201`):
  it deletes all rows, then inserts one row per recorded branch name of each
  served row with a known repository and `vcs.partial = 0`; `link_key` is the
  canonical branch key with SSH host aliases applied (`:173`), `source_path`
  is the served row's `$.source.sourcePath` (`:144`, `:193`). Claude sets
  `sourcePath` to the last `cwd` of the transcript
  (`packages/local-machine/src/claude-session-facts.ts:1815-1816`), Codex to
  the session `cwd` (`packages/local-collectors/src/codex-history.ts:1336`).
  ADR 0081: "OpenCode records no branch and Cursor no repository; they never
  join by branch."
- Thread reads join the index to branch links directly
  (`sb.link_key = l.link_key`, `packages/usage-store/src/work-thread-reads.ts:157`)
  and treat only `BRANCH_ROOT_ROLES = "('interactive', 'exec', 'unknown')"`
  (`:129`) as sessions of their own. A combined member is hidden behind its
  kept task (`notCombinedMemberSql`, `taskThreadsSql`,
  `packages/usage-store/src/work-thread-rows.ts:250-257`).
- Every thread read goes through `read(dbPath, operation, use)`
  (`packages/usage-store/src/work-thread-rows.ts:298-322`): a `query_only`
  reader that fails `schema-too-old` when a Work thread table is missing.
  `queryWorkThreadById` selects `${threadProjectSql('t')} AS effective_project`
  before `threadFromRecord` (`work-thread-reads.ts:298-306`): reuse that so a
  thread's project label reads as in the Work view.
- Checkout observations: `checkout_status_observations (machine_id,
  checkout_path, observed_at, outcome, branch, …)`
  (`packages/usage-store/src/work-fact-schema.ts:55-74`). The engine's
  `checkouts.status` source observes the served sessions' source paths, their
  linked worktrees and recent Claude Desktop checkouts on a cadence
  (`packages/usage-engine-runtime/src/source-adapters.ts:1153-1193`,
  `:1455-1530`). An observation carries `branch` but not the repository.
- Local machine id: `usage_local_machine (singleton, machine_id, …)`
  (`packages/usage-store/src/migration.ts:201-206`), read by
  `queryUsageLocalMachine` (exported from `@ai-usage/usage-store/reader`).

### Decisions that bind this plan (quoted)

- ADR 0058: "One projection, `@ai-usage/report-data/work-context-read`,
  answers for one scope … It is not a second read model, persists nothing";
  "Both open the usage store through the read-only `query_only` reader, never
  start or contact an engine"; "A change to the shape that breaks consumers
  increments `schemaVersion`."
- ADR 0063: follow state "changes only by explicit, idempotent commands";
  "Sessions link only by explicit keys; a shared checkout, time proximity or
  lineage never links one."
- ADR 0078: "Shared checkout identity is not task identity. We reject guessing
  associations from titles, working directories or arbitrary mentions."
- CONTEXT.md **Branch evidence**: "A folder, a title or a time window is never
  branch evidence (ADR 0081). _Avoid_: checkout match, inferred branch,
  guessed association". Use "branch evidence" and "candidate Work thread" in
  names and copy; never "checkout match".
- CONTEXT.md **Work thread**: "The Work view calls it a task." JSON and code
  say Work thread; operator-facing CLI text may say task.

## Operator decisions

Asked at step 2, after the step 1 numbers are known. Each entry gives the
recommended default and what it changes in the steps.

**OD-1 — Where the threads appear.**
- (A) **Recommended**: a `threads` section of the existing Work context
  (`work.context` and `ai-usage work context`), `schemaVersion` 2. One call
  gives the agent waits, decisions and its candidate task; no new tool to
  register or discover. Cost: the 64 KiB answer grows (bounded below).
- (B) A separate read tool `work.threads` and CLI command
  `ai-usage work threads --checkout <path>`. Keeps `work.context` unchanged;
  adds a tool, a schema, a CLI command and their tests (+M). Steps 4–6 then
  target a new projection module and new edge registrations instead.
- (C) Do not build (if step 1 shows the resolution is mostly ambiguous and the
  operator rejects OD-3 (B)). The plan ends after step 2 with a "REJECTED"
  status row and the step 1 numbers as rationale.

**OD-2 — Which thread fields cross to the agent.**
- (A) **Recommended**: `threadId`, `title`, `objective`, `note`, `followState`,
  `waitingFor`, `waitingOn`, `intent`, `projectLabel`, `doneAt`, `updatedAt`,
  active link keys (kind, key, provenance). The note is the operator's own
  continuation text, which is the point of DIR-03.
- (B) Same without `note` (the note stays private to `/work`). Step 4 drops the
  field; nothing else changes.

**OD-3 — Which evidence resolves a checkout to its candidates.**
- (A) **Recommended**: store only. Branches that Claude Code and Codex
  sessions recorded in the checkout (the branch index), narrowed to the
  checkout's last observed branch when the engine observed one. No process is
  started by the read.
- (B) (A) plus an optional caller-supplied `branch` input (the agent's
  `git branch --show-current`), used instead of the observed branch when
  present. Choose this if step 1 shows many checkouts without a usable
  observation. Adds one input field to the MCP schema and one CLI flag
  (`--branch`) to steps 5–6.
- (C) Run `git` from the edge to read the checkout's current branch and
  remote. Not recommended: the edges would start processes, and the host-alias
  canonicalization that makes branch keys comparable lives in the engine
  (`work-thread-branches.ts:173`); a second copy would drift.

## Design decisions (binding on the executor)

1. **A lookup, never a link.** The read proposes candidates. It writes
   nothing, creates no link, never changes follow state, and never presents a
   candidate as the checkout's task. Reason: ADR 0063/0078.
2. **Evidence is branch evidence.** A thread is a candidate for scope path P
   when it holds an active (`detached_at IS NULL`) `branch` link whose key
   equals a `work_session_branches.link_key` of a row with
   `machine_id` = the local machine, `role IN BRANCH_ROOT_ROLES`, and
   `source_path` equal to P or inside it (`source_path = P OR
   substr(source_path, 1, length(P) + 1) = P || '/'`; never `LIKE`, paths may
   contain `%` or `_`). A non-absolute `source_path` never matches. The
   operator's veto applies per candidate thread exactly as the Work view
   applies it: an index row whose session key
   (`BRANCH_SESSION_KEY_SQL`, `work-thread-reads.ts:139`) has a detached
   session link anywhere in the candidate's combination, not linked again, is
   no evidence for that thread (`branchSessionVetoSql(thread, key)`,
   `work-thread-reads.ts:131-137`, used the same way at
   `work-thread-session-evidence.ts:57`). Reuse that helper; do not copy its
   SQL. A thread left with no unvetoed evidence is not a candidate. Reason: the
   same evidence, roles and veto the Work view already uses (ADR 0081); the
   checkout only selects which recorded branches to consider.
3. **Narrowing by the observed branch.** Read the latest
   `checkout_status_observations` row of any outcome for the local machine
   and exactly P (`ORDER BY observed_at DESC, id DESC LIMIT 1`), then test it:
   when its `outcome = 'observed'` and `branch` is not null, keep only
   candidate keys whose parsed `ref` equals that branch. If no recorded key
   has that ref, the outcome is `no-candidate` with reason
   `observed-branch-not-recorded`: never fall back to older branches. When
   there is no usable observation, do not narrow and say so
   (`narrowedByCheckoutBranch: false`). Report the observation's `branch`,
   `outcome` and `observedAt` in either case.
4. **Combined tasks.** A candidate that is a combination member
   (`work_thread_combinations.separated_at IS NULL`) is reported as its kept
   thread; links listed for a kept thread include its members' active links
   (`taskThreadsSql`). Reason: ADR 0080, as the Work view reads them.
5. **All follow states are listed.** A Done thread holding the branch is a
   candidate; its `followState` and `doneAt` tell the agent the operator ended
   the follow-up. Order: Following/Waiting first, then latest evidence
   `started_at` descending, then `threadId`.
6. **Never choose.** Per scope path: `one-candidate`, `several-candidates`
   (all listed up to the bound) or `no-candidate` with a reason
   (`no-branch-evidence`, `observed-branch-not-recorded`,
   `no-thread-holds-branch`). The index state is reported once:
   `{ state: 'built' | 'not-built', builtAt }` from
   `work_session_branch_builds`; `not-built` gives `no-candidate` everywhere.
7. **Project-label scope**: no resolution; `threads.applicability =
   'not-applicable-for-project-label'`, empty lists. Reason: a project label
   is a directory name, which ADR 0078 rejects as association evidence.
8. **Bounds** (added to `WORK_CONTEXT_BOUNDS`): `maxThreads: 5` (distinct
   threads per answer), `maxThreadLinks: 20` (active links per thread,
   omitted counted), `maxThreadEvidence: 3` (evidence entries per thread).
   `WorkContextOmitted` gains `threads`. `BYTE_CUT_ORDER` becomes
   `['sessions', 'jiraIssues', 'checkouts', 'pullRequests', 'decisions',
   'threads', 'waits']`: threads are cut after decisions and before waits.
   A thread cut for bytes keeps its id in the resolutions (the gap stays
   visible, as an evidence reference with `kind: null` does today).
   Resolutions and evidence entries never repeat a scope path: they carry
   `scopeIndex`, the index into the applied scope's paths (`0` for a
   `checkout` scope, the position in `checkoutPaths` otherwise). Reason: a
   scope path may hold up to `WORK_ATTENTION_BOUNDS.maxPath` characters
   (`packages/report-core/src/work-attention.ts:43`); copies in
   uncuttable entries could push the coverage alone over 64 KiB, where
   `projectWorkContext` throws `RangeError` (`work-context-read.ts:643-647`).
   The store function may return paths; the projection maps them to indices.
9. **`schemaVersion` 2.** Before, absence of threads meant "not read"; after,
   an empty candidate list is an assertion. A consumer pinned to 1 must be
   able to tell. Update `apps/cli/src/work-context.test.ts:77` and every test
   that pins 1 for the Work context.
10. **Where the code goes.** Store query: a new exported function
    `queryWorkThreadCheckoutCandidates` in
    `packages/usage-store/src/work-thread-reads.ts` (owner of thread reads;
    515 lines today), exported through `packages/usage-store/src/reader.ts`
    beside `queryWorkThreadsPage`, one `read()` call for all scope paths.
    Projection: a new internal module
    `packages/report-data/src/work-context-threads.ts`, **not** added to the
    package's `exports`, imported by `work-context-read.ts`. Reason for the new
    module: `work-context-read.ts` is 764 lines and Biome caps non-test files
    at 1,000; the thread projection is a separable concern. No other new
    public export.
11. **Snapshot.** The thread read uses its own reader connection, after the
    attention read; the two may come from different snapshots. Accepted for
    this slice (the sections are independent); plan 137 owns read snapshots.
    State it in a code comment on the call.
12. **Failures.** A store failure of the thread read fails the whole read with
    the existing typed codes (`workContextFailureOf`); no partial answer, no
    silent empty section. The Work thread tables exist on every store the
    reader accepts (`migration.ts:105` lists `WORK_THREAD_TABLES` among the
    families whose absence requires migration).
13. **Untrusted text.** Thread titles may come from GitHub or Jira titles
    written by others. They travel inside the existing retrieved-data
    envelope; do not add a second notice and do not interpret them.

## Findings re-checked and dropped

- Audit lead "its note at `:72` still says only Claude Desktop sessions are
  represented": not a defect on its own. Since ADR 0059 the note is replaced
  by `WORK_CONTEXT_CODEX_NOTE` whenever Codex campaigns were read
  (`work-context-read.ts:617-620`), and it is accurate for waits and sessions.
  It becomes misleading only once threads resolved from Claude Code and Codex
  branch evidence join the answer, so step 4 rewords it.
- ADR 0063's clause "the web and the CLI read it" (`docs/adr/0063-durable-work-threads-and-personal-follow-up.md:28`)
  is stale today; it is owned by plan 141, not here (see "Maintenance notes").

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0 |
| Lint (incl. package boundaries) | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0 |
| One report-data test file | `cd packages/report-data && bun test src/work-context-read.test.ts` | all pass |
| One usage-store test file | `cd packages/usage-store && bun test src/work-thread-store.test.ts` | all pass |
| One CLI test file | `cd apps/cli && bun test src/work-context.test.ts` | all pass |
| MCP composition tests | `cd apps/mcp && bun test src/main.test.ts` | all pass |
| MCP adapter tests | `cd packages/mcp-adapter && bun test src/index.test.ts` | all pass |
| All package and tool tests | `bun run test` | exit 0 |
| Broad gate (end of plan) | `bun run verify` | exit 0 |

Run the gates from the main checkout or a worktree outside `.claude/`: inside
`.claude/worktrees/*`, `bun run check` inspects 0 files and still reports
success. Agent shells may lack `node`; the repository expects Bun. No browser
code changes, so no e2e run is required.

## Scope

**In scope** (the only files you should modify or create):
- `packages/usage-store/src/work-thread-reads.ts` (new query)
- `packages/usage-store/src/reader.ts` (export it)
- `packages/usage-store/src/work-thread-store.test.ts` (store-seam tests)
- `packages/report-data/src/work-context-threads.ts` (create; internal)
- `packages/report-data/src/work-context-read.ts` (types, bounds, version, note wording, cut order, call)
- `packages/report-data/src/work-context-read.test.ts`
- `apps/cli/src/work-context.ts`, `apps/cli/src/work-context.test.ts`
- `apps/mcp/src/main.test.ts` (end-to-end over a seeded store)
- `packages/mcp-adapter/src/index.ts` (tool description only; plus the input field if OD-3 (B)), `packages/mcp-adapter/src/index.test.ts` if it asserts the description
- `apps/cli/src/cli.ts`, `apps/cli/src/cli.test.ts` and `apps/cli/src/app.ts` only if OD-3 (B) (the `--branch` flag: parsed in `cli.ts`, passed through in `app.ts`)
- Docs: `docs/adr/<next>-*.md` (create), `docs/adr/0058-*.md` (amendment note), `docs/adr/README.md` (row), `docs/mcp.md` (row at `:21`), `docs/work.md` (section "Give a harness session the Work context of its checkout", `:223-260`), `CONTEXT.md` (one sentence under **Branch evidence**)

**Out of scope** (do NOT touch):
- Any write path: `work-thread-commands.ts`, `work-thread-branches.ts`
  (reconciliation), the engine. Agents writing follow state is rejected by ADR 0063.
- The web app and `packages/web-contract`: `/work` already shows threads.
- `work-thread-read.ts` and the Work read helper's connection-per-call design:
  plan 137 owns them.
- Thread volume (tokens, value per thread): plan 150.
- The Effect Schema migration of the MCP schema or the contract: plans 148/149.
- ADR 0063's stale clause: plan 141.
- The usage store schema: no table, column or index is added.

## Git workflow

- Branch: `feat/work-context-candidate-threads`.
- Conventional commits in the log's style, for example
  `feat(report-data): list candidate Work threads in the Work context (schemaVersion 2)`,
  `docs(adr): record candidate Work threads through branch evidence`.
- Stage explicit paths only (`git add <path> …`), never `git add -A`: other
  sessions may share the worktree.
- Commit only if the operator asked; no push, no PR, no AI attribution in any
  message or file.

## Steps

### Step 0: Confirm data availability per harness on synthetic fixtures

Read-only. Confirm, from the existing tests and code, which harnesses produce
branch index rows with a `source_path`:

```sh
rg -n "gitBranch" packages/local-machine/src/claude-session-facts.test.ts packages/local-collectors/src/test-fixtures/harness-home.test.ts | head
rg -n "session_meta|vcs" packages/local-collectors/src/codex-history.test.ts | head
rg -n "source_path|sourcePath" packages/report-data/src/work-thread-branches.test.ts | head
rg -n "reconcileWorkBranches|importCheckoutStatusObservations" packages/usage-store/src/testing.ts packages/usage-store/src/writer.ts
cd packages/report-data && bun test src/work-thread-branches.test.ts
```

**Verify**: the last command passes; you can name, for Claude and Codex, the
test that seeds a served row with `source.vcs.repository`, `source.vcs.branches`
and `source.sourcePath`, and you have confirmed that OpenCode and Cursor
record no branch (`rg -n "branches" packages/local-collectors/src/collectors/opencode.ts packages/local-collectors/src/collectors/cursor.ts`:
at `bd020477` OpenCode builds its VCS context with `branches: []`
(`opencode.ts:566`), which the index excludes through
`json_array_length(...) > 0` (`work-thread-branches.ts:151`), and Cursor has
no match). Write the per-harness result (Claude Code,
Codex: branch evidence; OpenCode, Cursor: none) into the coverage note text of
step 4. If the testing entry point does not export `reconcileWorkBranches`,
`publishServedReportRevision`, `importCheckoutStatusObservations` and
`applyWorkThreadCommand`, STOP: the slice's tests need them.

### Step 1: Operator-run fidelity check on a copy of real data (executor does not run it)

The executor never opens real data. Give the operator these instructions
verbatim and wait for the counts (no paths) before step 2.

1. Run this script in bash (the stack may be running: `VACUUM INTO` is a
   read transaction). It fails closed: any failed command stops it, the copy
   lands in a fresh owner-only directory created before the copy, and only
   that directory is removed. It honours `AI_USAGE_DATABASE_PATH` like the
   CLI and the MCP server (`apps/mcp/src/main.ts:67`). Plan 133 owns a backup
   command; this copy exists for this check only.

   ```bash
   set -euo pipefail
   umask 077
   store="${AI_USAGE_DATABASE_PATH:-$HOME/.config/ai-usage/usage-store.sqlite}"
   test -f "$store"
   dir="$(mktemp -d)"            # created 0700 by mktemp, before any copy
   trap 'rm -rf -- "$dir"' EXIT  # removes only this directory
   copy="$dir/usage-copy.sqlite"
   sqlite3 -readonly "$store" "VACUUM INTO '$copy'"
   test -s "$copy"
   sqlite3 -readonly -header -column "$copy" < step1.sql
   ```

2. `step1.sql` (save it next to where you run the script) holds:

   ```sql
   WITH me AS (SELECT machine_id FROM usage_local_machine WHERE singleton = 1),
   idx AS (
     SELECT sb.* FROM work_session_branches sb, me
     WHERE sb.machine_id = me.machine_id AND sb.role IN ('interactive', 'exec', 'unknown')
       AND sb.source_path IS NOT NULL
   ),
   paths AS (
     SELECT source_path, MAX(started_at) AS last_at FROM idx
     GROUP BY source_path ORDER BY last_at DESC LIMIT 10
   ),
   latest_observation AS (
     SELECT p.source_path, (
       SELECT o.id FROM checkout_status_observations o, me
       WHERE o.machine_id = me.machine_id AND o.checkout_path = p.source_path
       ORDER BY o.observed_at DESC, o.id DESC LIMIT 1) AS latest
     FROM paths p
   ),
   observed AS (
     -- The latest observation of any outcome; it narrows only when it read a branch.
     SELECT p.source_path, (
       SELECT CASE WHEN o.outcome = 'observed' THEN o.branch END
       FROM checkout_status_observations o WHERE o.id = p.latest) AS branch
     FROM latest_observation p
   ),
   raw AS (
     SELECT i.source_path, substr(i.link_key, instr(i.link_key, '@') + 1) AS ref,
       COALESCE(c.kept_thread_id, l.thread_id) AS thread_id,
       'session:' || i.machine_id || '/' || i.harness || '/' || i.session_id AS session_key
     FROM idx i
     JOIN work_thread_links l ON l.kind = 'branch' AND l.link_key = i.link_key AND l.detached_at IS NULL
     LEFT JOIN work_thread_combinations c ON c.member_thread_id = l.thread_id AND c.separated_at IS NULL
   ),
   task_threads AS (
     SELECT thread_id AS task, thread_id AS member FROM work_threads
     UNION ALL
     SELECT kept_thread_id, member_thread_id FROM work_thread_combinations WHERE separated_at IS NULL
   ),
   candidates AS (
     -- The operator's veto (work-thread-reads.ts:131-137): a session detached anywhere in the
     -- combination, and not linked again, is no evidence for that task.
     SELECT r.* FROM raw r WHERE NOT EXISTS (
       SELECT 1 FROM work_thread_links v JOIN task_threads tv ON tv.member = v.thread_id AND tv.task = r.thread_id
       WHERE v.kind = 'session' AND v.detached_at IS NOT NULL AND v.link_key = r.session_key
         AND NOT EXISTS (
           SELECT 1 FROM work_thread_links a JOIN task_threads ta ON ta.member = a.thread_id AND ta.task = r.thread_id
           WHERE a.kind = 'session' AND a.detached_at IS NULL AND a.link_key = r.session_key))
   )
   SELECT
     ROW_NUMBER() OVER (ORDER BY p.last_at DESC) AS checkout,
     o.branch IS NOT NULL AS has_observed_branch,
     (SELECT COUNT(DISTINCT thread_id) FROM candidates c WHERE c.source_path = p.source_path) AS candidates_all,
     (SELECT COUNT(DISTINCT thread_id) FROM candidates c
       WHERE c.source_path = p.source_path AND c.ref = o.branch) AS candidates_narrowed
   FROM paths p JOIN observed o USING (source_path);
   ```

   (Exact-path match only; the slice also accepts paths inside a checkout.)
3. Report the ten rows (checkout ordinal, three numbers), never the paths.
   The script's exit trap has already removed the copy's directory.

**Verify** (the operator's numbers decide the gate): count the checkouts where
`candidates_narrowed = 1`, and where `has_observed_branch = 0`.
- 6 or more of 10 with `candidates_narrowed = 1`: proceed with OD-3 (A).
- Fewer, and many rows with `has_observed_branch = 0`: recommend OD-3 (B).
- Fewer, with observed branches present but `candidates_narrowed` mostly 0 or
  above 1: recommend OD-1 (C), "not worth building yet", and record why.

### Step 2: Operator gate

Present OD-1, OD-2, OD-3 with the step 1 numbers and your recommendation.
Record the answers in your execution note. If the answer is OD-1 (C), set this
plan's row in `plans/README.md` to `REJECTED` with the numbers and stop.

**Verify**: written answers to OD-1, OD-2, OD-3 exist.

### Step 3: Store query `queryWorkThreadCheckoutCandidates`

In `packages/usage-store/src/work-thread-reads.ts`, add (shape is binding;
names of private helpers are yours):

```ts
export interface QueryWorkThreadCheckoutCandidatesInput {
  readonly dbPath: string;
  readonly machineId: string;
  /** Normalized absolute checkout paths, 1 to MAX_WORK_SCOPE_CHECKOUTS. */
  readonly checkoutPaths: readonly string[];
  /** OD-3 (B) only: a caller-supplied branch per path, used instead of the observation. */
  readonly branches?: ReadonlyMap<string, string>;
  readonly maxThreads: number;
  readonly maxThreadLinks: number;
  readonly maxThreadEvidence: number;
}

export interface WorkThreadCheckoutCandidates {
  readonly index: { readonly state: 'built' | 'not-built'; readonly builtAt: CanonicalInstant | null };
  readonly resolutions: readonly {
    readonly checkoutPath: string;
    readonly checkoutBranch: {
      readonly branch: string | null;
      readonly observedAt: CanonicalInstant;
      readonly outcome: string;
    } | null;
    readonly narrowedByCheckoutBranch: boolean;
    readonly outcome: 'one-candidate' | 'several-candidates' | 'no-candidate';
    readonly reason: 'no-branch-evidence' | 'observed-branch-not-recorded' | 'no-thread-holds-branch' | null;
    readonly threadIds: readonly string[];
    readonly omitted: number;
  }[];
  readonly threads: readonly {
    readonly thread: WorkThread;
    readonly links: readonly WorkThreadLink[];
    readonly linksOmitted: number;
    readonly evidence: readonly {
      readonly branchKey: string;
      readonly checkoutPath: string;
      readonly latestSessionStartedAt: CanonicalInstant | null;
      readonly sessionCount: number;
    }[];
  }[];
}
```

Rules: design decisions 2–6 and 8. One `read(input.dbPath,
'queryWorkThreadCheckoutCandidates', (db) => …)` call. Validate input with the
existing `invalidInput` (empty or more than `MAX_WORK_SCOPE_CHECKOUTS` paths, a
non-absolute path, bounds not positive safe integers). Select the thread rows
with `${threadProjectSql('t')} AS effective_project` and `threadFromRecord`,
links with `linkFromRecord`, exactly as `queryWorkThreadById` and
`queryWorkThreadLinks` do. Parse the observed `observed_at` through the
existing canonical-instant helpers; an unparsable stored value is a
`validated(...)` failure, not a skipped row. Export the function and both
types from `packages/usage-store/src/reader.ts` next to `queryWorkThreadsPage`.

**Verify**: `cd packages/usage-store && bun test src/work-thread-store.test.ts`
passes including the step 7 store cases; `bun run typecheck` exits 0.

### Step 4: Projection `work-context-threads.ts` and the dataset change

1. Create `packages/report-data/src/work-context-threads.ts` with the
   exported (module-internal to the package) types `WorkContextThread`,
   `WorkContextThreadResolution`, `WorkContextThreads` and a function that maps
   the store result to them, applying OD-2 (drop `note` if (B)) and
   replacing every path in resolutions and evidence by its `scopeIndex`
   (decision 8).
   `WorkContextThreads = { applicability: 'checkout-scope' |
   'not-applicable-for-project-label'; index; resolutions; items }`.
2. In `work-context-read.ts`:
   - `WORK_CONTEXT_SCHEMA_VERSION = 2`; add the three bounds of decision 8;
     add `threads: WorkContextThreads` to `WorkContextDataset`; add `threads`
     to `WorkContextOmitted` and to `BYTE_CUT_ORDER` at the decision 8
     position.
   - `projectWorkContext` gains an optional `threads` argument (default: the
     not-applicable or empty section) so a caller-supplied dataset projection
     still type-checks and states what it did not read.
   - `queryWorkContext`: for a checkout(s) scope, read
     `queryUsageLocalMachine` (or use `input.machineId`), then
     `queryWorkThreadCheckoutCandidates`, then project. For a project-label
     scope, no thread read (decision 7). Add the decision 11 comment.
   - Add a coverage note `{ code: 'threads-by-branch-evidence', text: … }`
     saying: Work threads are listed only as candidates, through branches
     Claude Code and Codex sessions recorded in the checkout, narrowed by the
     checkout's last observed branch; OpenCode and Cursor record no branch; a
     new session or branch appears after the engine's next publication;
     several candidates are listed, never chosen; a candidate is not a link.
   - Reword the text of `claude-desktop-only` and of
     `WORK_CONTEXT_CODEX_NOTE` so they speak of "waits and sessions", not of
     the whole answer; keep their `code` values.
3. Keep `work-context-read.ts` under 1,000 lines and every function under
   cognitive complexity 20 without a new suppression.

**Verify**: `wc -l packages/report-data/src/work-context-read.ts` < 1000;
`rg -n "legacy, plan 127" packages/report-data/src/work-context-threads.ts`
returns nothing; `cd packages/report-data && bun test src/work-context-read.test.ts`
passes with the step 7 cases; `bun run lint` exits 0.

### Step 5: CLI rendering

In `apps/cli/src/work-context.ts` `renderWorkContext`, add a section after
"Waiting": heading `Work threads (candidates by branch evidence)` with
`counted(...)` and `omitted.threads`; per resolution one line
(`checkout <path>: one candidate | N candidates | none (<reason>)`, the path
looked up from `context.scope` by `scopeIndex`, plus
`on <branch> observed <at>` or `branch not observed`); per thread
`  - <title> [<followState>] <objective or "no objective">` and its link keys
on one indented line. Project-label scope prints
`  not resolved for a project label`. `--json` prints the dataset unchanged.
OD-3 (B) only: arguments are parsed in `apps/cli/src/cli.ts`
(`parseWorkCommand`, `:484-500`), not in `app.ts`. Add `--branch <name>`
there (one value per `--checkout`, same order; a count mismatch is a
`cliArgumentError`), carry it on `WorkContextArgs`, and pass it to
`readWorkContext` at `apps/cli/src/app.ts:347`. Parser cases go in
`apps/cli/src/cli.test.ts`. `parseWorkCommand` already carries a
`legacy, plan 127` suppression: do not add a second one; if the flag pushes
it over the limit, extract the scope parsing into a helper.

**Verify**: `cd apps/cli && bun test src/work-context.test.ts` passes, and
under OD-3 (B) also `cd apps/cli && bun test src/cli.test.ts`.

### Step 6: MCP tool description (and input, OD-3 (B) only)

In `packages/mcp-adapter/src/index.ts:157`, extend the description with one
sentence: candidate Work threads (title, objective, follow state, links) are
listed for checkout scopes through recorded branch evidence, never chosen
among several and never linked. OD-3 (B) only: add an optional
`branches` array (same length as the checkout paths, each 1–255 characters)
to `workContextInputSchema`, pass it through `WorkContextMcpReadService`, and
reject a length mismatch with `invalid-input`. Keep
`mcpServerBounds.maxToolInputElements` valid (recount the largest input).

**Verify**: `cd packages/mcp-adapter && bun test src/index.test.ts` and
`cd apps/mcp && bun test src/main.test.ts` pass.

### Step 7: Tests

See "Test plan". Write them alongside steps 3–6 (test-first is fine).

**Verify**: `bun run test` exits 0.

### Step 8: Docs and ADR

1. New ADR with the next free number in `docs/adr/` at execution time (0093
   is the last on main; never reuse 0086–0088): "Harness sessions see
   candidate Work threads through branch evidence". Status Accepted; Extends
   0058, 0063, 0081; cites 0078. Record decisions 1–9, the step 1 numbers
   (counts only) and the rejected alternatives (OD-3 (C); choosing one
   candidate; resolving a project label; agent writes). Evidence: the test
   files of step 7. Give ADR 0078 its own paragraph, quoting "Shared checkout
   identity is not task identity. We reject guessing associations from
   titles, working directories or arbitrary mentions", and say why this read
   is not a working-directory match: (a) the evidence is the repository and
   branch a harness recorded, already canonicalized by the engine's branch
   index, equal to a branch link the thread holds (ADR 0081); the checkout
   path only chooses which recorded branches to look at, and a checkout whose
   sessions recorded no branch yields no candidate; (b) a shared checkout
   that held several branches yields several candidates, listed and never
   chosen, and the observed branch narrows them without falling back; (c) the
   result is never stored, linked or used to change follow state, so 0078's
   rule about associations is untouched; (d) a project label (a directory
   name) is not resolved at all.
2. `docs/adr/0058-*.md`: add a dated section "Amendment: candidate Work
   threads (plan 151)" pointing at the new ADR and stating `schemaVersion` 2.
3. `docs/adr/README.md`: add the row; amend the 0058 row's status cell
   ("amended by NNNN").
4. `docs/mcp.md:21` and `docs/work.md` section "Give a harness session the
   Work context of its checkout" (`:223-260`): mention the
   `threads` section, version 2, and (B) the branch input.
5. `CONTEXT.md` **Branch evidence**: one sentence — the Work context lists
   Work threads holding branches recorded in a checkout as candidates, never
   as a link (ADR NNNN).

**Verify**: `rg -n "schemaVersion. 1" docs/work.md docs/mcp.md` returns nothing
for the Work context; every relative link in the new ADR resolves
(`rg -o "\]\(([^)]+)\)" docs/adr/<new>.md` and check each path exists);
`bun run check` exits 0.

### Step 9: Full gate

**Verify**: `bun x ultracite fix` then `bun run verify` exits 0;
`git status --porcelain` lists only in-scope files.

## Test plan

Model store tests after `packages/report-data/src/work-thread-branches.test.ts`
(fixture: `initializeUsageStore`, `updateUsageMachineLabel`,
`publishServedReportRevision`, `reconcileWorkBranches`,
`applyWorkThreadCommand` from `@ai-usage/usage-store/testing`) and Work context
tests after `packages/report-data/src/work-context-read.test.ts`
(`describe('queryWorkContext', …)`, `:178`). Synthetic data only; never copy a
real transcript or path. Every assertion goes through the store function,
`queryWorkContext`/`readWorkContext`, the CLI renderer or the MCP read
service, never through source text. No `.only`/`.skip`.

`packages/usage-store/src/work-thread-store.test.ts` (or a new
`work-thread-checkout-candidates.test.ts` beside it if the file's structure
makes that clearer):
1. One Codex and one Claude served row on branch `feat/a` in `/fixture/repo`,
   a thread holding `branch:github.com/owner/repo@feat/a`: `one-candidate`,
   evidence `sessionCount: 2`.
2. Same checkout, a second thread holding `feat/b` recorded earlier, and an
   observation of `/fixture/repo` on `feat/a`: narrowed to the first thread;
   without the observation: `several-candidates`, both listed, open first,
   then latest evidence.
3. Observation on `feat/c`, which no session recorded: `no-candidate`,
   `observed-branch-not-recorded`, no fallback.
4. A session in `/fixture/repo/packages/x` matches scope `/fixture/repo`; a
   session in `/fixture/repo-other` does not; a path containing `%` and `_`
   matches only itself.
5. A combination member holds the branch: the kept thread is reported, with
   the member's active links.
6. A detached branch link: not a candidate (`no-thread-holds-branch`).
6a. Veto: the operator detached (`detach-session` command) the only session
    that recorded the branch in the checkout: the thread holding the branch
    is not a candidate; after the session is linked again it is. The same
    veto recorded on a combination member applies to the kept thread.
6b. The latest observation of the checkout has outcome `missing` (or another
    non-`observed` outcome) after an older `observed` one on `feat/b`: no
    narrowing (`narrowedByCheckoutBranch: false`), and `checkoutBranch`
    reports the latest outcome, not the older branch.
7. Only an OpenCode row (no `vcs`) in the checkout: `no-branch-evidence`.
8. A delegated (`role = 'delegated'`) or review row alone: not evidence.
9. A Done thread holding the branch: listed with `followState: 'done'`.
10. No `work_session_branch_builds` row: `index.state = 'not-built'`,
    `no-candidate` for every path.
11. More than `maxThreads` candidates and a thread with more than
    `maxThreadLinks` links: omitted counts are exact.
12. Invalid input (11 paths, a relative path, zero bound): typed
    `invalid-input`.

`packages/report-data/src/work-context-read.test.ts`:
13. A checkout scope answer carries `schemaVersion: 2`, the `threads`
    section, and the `threads-by-branch-evidence` note.
14. A project-label scope: `applicability: 'not-applicable-for-project-label'`,
    no thread read.
15. Byte cut: with oversized notes and many sessions, sessions are cut before
    threads and threads before waits; `truncation.omitted.threads` counts the
    cut; resolutions keep the cut thread's id.
15a. A `checkouts` scope of ten paths, each near the 4,096-character bound:
    the answer fits 64 KiB without throwing, and resolutions and evidence
    carry `scopeIndex` values 0–9, never a path.
16. OD-2 (B) only: no `note` field on any item.
17. The read writes nothing: the store's `work_threads`, `work_thread_links`
    and `work_thread_events` row counts are equal before and after.

`apps/cli/src/work-context.test.ts`: rendering of one, several, none and
project-label cases; `schemaVersion` 2 in `--json`.

`apps/mcp/src/main.test.ts`: over a seeded store (the existing
`machine-mcp-work-context` fixture, `:233`), `readWorkContext` for a checkout
returns the candidate thread; OD-3 (B): a mismatched `branches` length answers
`invalid-input`.

## Done criteria

- [ ] Step 2 answers recorded; if OD-1 (C), the plan row is `REJECTED` and nothing else changed.
- [ ] OD-1 (B) only: the criteria below that name `work.context`, `WORK_CONTEXT_SCHEMA_VERSION` or `schemaVersion` 2 do not apply as written, because `work.context` stays at version 1; restate them for the `work.threads` tool in the execution note before step 4 and have the operator confirm them.
- [ ] `cd packages/usage-store && bun test src/work-thread-store.test.ts` passes (plus the new file if created)
- [ ] `cd packages/report-data && bun test src/work-context-read.test.ts` passes
- [ ] `cd apps/cli && bun test src/work-context.test.ts` passes
- [ ] `cd apps/mcp && bun test src/main.test.ts` and `cd packages/mcp-adapter && bun test src/index.test.ts` pass
- [ ] `rg -n "WORK_CONTEXT_SCHEMA_VERSION = 2" packages/report-data/src/work-context-read.ts` matches once
- [ ] `rg -n "work-context-threads" packages/report-data/package.json` returns nothing (internal module)
- [ ] `rg -n "INSERT|UPDATE|DELETE" packages/report-data/src/work-context-threads.ts` returns nothing
- [ ] `wc -l packages/report-data/src/work-context-read.ts` prints fewer than 1000
- [ ] `bun run verify` exits 0
- [ ] `git status --porcelain` lists only in-scope files; no store schema file changed (`git diff --stat bd020477 -- packages/usage-store/src/migration.ts packages/usage-store/src/work-thread-schema.ts` is empty)
- [ ] New ADR present and indexed; `plans/README.md` row updated

## STOP conditions

Stop and report (do not improvise) if:
- Any "Current state" excerpt does not match the live code (drift), in
  particular `rebuildSessionBranches` no longer writing `source_path`, or
  `work_session_branches` holding several revisions at once.
- Step 0 shows that Claude or Codex rows reach the index without
  `source_path`: the evidence the slice relies on is missing.
- The operator's step 1 numbers fall in the "not worth building" band and the
  operator has not chosen OD-3 (B) or (A) explicitly.
- Implementing decision 2 or 3 seems to require a new index, column or table:
  that is a store schema change (`docs/local-store-upgrade.md`), outside this
  plan.
- The thread read needs the engine, a control-plane call, or a writable
  connection.
- A test needs real harness history or the operator's store.
- Keeping `work-context-read.ts` under 1,000 lines or complexity under 20
  requires a suppression.
- Plan 149 has moved the MCP server to SDK v2 and the `work.context`
  registration no longer matches `index.ts:151-190`: re-plan step 6 against
  the new registration instead of guessing.

## Maintenance notes

- Plan 141 corrects ADR 0063's "the web and the CLI read it". If this plan
  lands first, the CLI does read Work threads (through the Work context): the
  corrected clause should say "the web reads them; the CLI and the MCP
  server read candidate threads through the Work context (ADR NNNN)".
- Plan 137 may give the Work reads one snapshot; when it does, fold
  `queryWorkThreadCheckoutCandidates` into that unit so the attention and
  thread sections share a snapshot (decision 11).
- Plan 149 (SDK v2, Effect Schema tool shapes) rewrites the `work.context`
  registration; carry the description sentence and, with OD-3 (B), the
  `branches` input across.
- Plan 150 (thread volume) may add volume to the Work view's thread rows; do
  not copy it into the Work context without a separate decision: it would
  grow the 64 KiB contract with numbers an agent does not need.
- Reviewers should scrutinize: no path from candidate to link or follow-state
  change; the operator's session veto holds for candidates; the narrowing
  never falls back to older branches; Done threads are
  visible as Done; the byte cut order; the version bump in every consumer.
- Explicitly deferred:
  - Resolving by the calling session's own id. The MCP server is not told its
    caller's session id; nothing in `apps/mcp` reads one. Revisit only if a
    harness exposes it to MCP servers.
  - Thread pull request and Jira observation states, timeline and native
    requests in the Work context (the Work view's `WorkThreadRow` markers).
    The existing `linked` section already carries those facts for attention
    roots; add them per thread only on demand.
  - Agents writing anything (notes, follow state, links): rejected by ADR 0063.
  - Shared branch flagging (`main`, `github.sharedBranches`): the ref is in
    the evidence; add a flag only if step 1 or use shows candidates on shared
    branches.
