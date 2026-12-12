# Plan 153: Say Which Sessions Ran Without an Interactive Prompt

> **Executor instructions**: This is a design-and-first-slice plan. Run step 0
> and the decision gate first; do not start a packet before the operator has
> answered the "Operator decisions" section in writing. Then follow each packet
> step by step and run every verification command. If a STOP condition occurs,
> stop and report; do not improvise. When done, update the status row for this
> plan in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/local-machine/src/claude-session-facts.ts packages/local-collectors/src/collectors/claude.ts packages/local-collectors/src/codex-history.ts packages/report-core/src/types.ts packages/usage-store/src/work-thread-branches.ts packages/report-data/src/work-thread-branches.test.ts packages/local-collectors/src/db-collectors.test.ts apps/web/src/lib/features/sessions/table/session-cell-projection.ts apps/web/src/lib/features/sessions/table/session-cell.svelte apps/web/src/lib/features/sessions/table/session-table-model.test.ts apps/web/src/lib/foundation/report-data.ts apps/web/e2e/origin-campaign.spec.ts CONTEXT.md`
> If any of these changed, re-locate every cited symbol by name and compare
> the excerpts below with the live code. A symbol that no longer exists, or an
> excerpt whose logic changed, is a STOP. Plans 129, 130, 146 and 154 also edit
> `collectors/claude.ts` (and its cache version); plan 137 may move
> `sessionBranchRole`. A moved symbol found by name is not a STOP.

## Status

- **Priority**: P3
- **Effort**: S–M (step 0 S, packet A S–M, packet B S)
- **Risk**: MED for packet A (it changes which Claude sessions may create a Work task, and its cache bump forces one full re-read of Claude transcripts); LOW for packet B (presentation only, no store, schema or contract change)
- **Depends on**: none. Coordinate the Claude cache version with plans 129, 130, 146 and 154 (see Design decision 5).
- **Category**: direction
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

The report's Origin dimension answers "who started this session" with Human,
Delegated or Automated review. Every Claude transcript that is not a sidechain
is labelled Human, including the `claude -p` review workers ai-usage launches
itself, and every Codex `codex exec` run is Human too (Codex declares
`thread_source: "user"` for it). As ai-usage launches more workers, the Human
volume absorbs work that nobody typed interactively, and nothing in the report
says so. Codex already records how a session was started (`launchMode`), and
that value already reaches the browser inside every Sessions row, but nothing
displays it. This plan verifies, per harness, what is declared and how
faithfully. It then shows the declared value where it costs least: a qualifier
on the session row. A new filter or timeline dimension is deferred until the
data shows it is worth a slot in a report that must stay hierarchised.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| DIR-05 | A "driven by" facet: every non-sidechain Claude transcript is `human`, so headless work is invisible; Work derives a role privately; Codex declares its launch mode | Step 0, decision gate, packets A and B; the facet itself is deferred behind a measured threshold | Audit: re-read. Confirmed `claude.ts:594`, `work-thread-branches.ts:76-91`, `codex-history.ts:1330-1341`. Corrected: Claude's `entrypoint` cannot be mapped naively (see "Findings re-checked and dropped"). |
| Already collected: Codex `launchMode` | Collected, read only by the Work branch index | Packet B (displayed on the session row); packet A extends it to Claude | Audit: re-read. Confirmed the only code reader is `work-thread-branches.ts:140`. Corrected: the value is not unread by the apps' data, it already travels to the browser in `row.source` (`served-revision.ts:454`, `session-query-sqlite.ts:539-540`), it is only not shown. |

## Current state

### What the report calls Origin

- `packages/report-core/src/types.ts:18` — `export const sessionOrigins = ['human', 'subagent', 'classifier'] as const;`
- `packages/report-core/src/session-query.ts:225-229` — labels `classifier: 'Automated review'`, `human: 'Human'`, `subagent: 'Delegated'`.
- `packages/report-core/src/types.ts:12` — absence is provenance, not a value: `originProvenanceKinds = ['origin-unsupported', 'origin-absent', 'origin-degraded']`.
- `packages/report-core/src/focused-report-query.ts:91-99` — seven timeline dimensions: Campaign, Harness, Machine, Model, Origin, Provider, Project.
- `packages/usage-store/src/served-revision.ts:132-133` — the served row has `origin` and `origin_provenance` columns with CHECK constraints. There is no launch column.
- `packages/usage-store/src/session-query-sqlite.ts:260-263` — an origin filter always keeps rows whose origin is NULL (ADR 0017).

`CONTEXT.md:92-95` (binding vocabulary):

> **Session origin**: The declared way a session was started, with three values: human, delegated, or automated review. It is absent when the harness did not declare one. An absent attribute is expressed by provenance, never by a sentinel value in its own domain.
> _Avoid_: unknown origin, origin unknown, undeclared as a category

ADR 0017 (`docs/adr/0017-absence-is-a-gap-not-a-category.md`), decision: "A filter default must never exclude a value that exists only because the underlying data is incomplete" and "When a classification was not declared, the row carries no classification at all ... not modeled as an `unknown` enum member".

### How each harness feeds Origin and launch today

- **Claude**, `packages/local-collectors/src/collectors/claude.ts:577-594`: the row's `source` carries `harnessKey`, `sourceSessionId`, `delegatedSessions`, `parentSourceSessionId`, `sourcePath`, `vcs`, and no `launchMode`; then `origin: report.sidechain ? 'subagent' : 'human',`.
- **Claude facts**, `packages/local-machine/src/claude-session-facts.ts:1797-1813` (`collectClaudeMetadata`): reads `sessionId`, `isSidechain`, `aiTitle`, `cwd`, `gitBranch`, `pr-link` per record. `rg -n -i entrypoint packages/local-machine/src/claude-session-facts.ts` returns nothing. `ClaudeSourceFacts` is at `:128-139`.
- **Claude workers** ai-usage launches: `packages/local-collectors/src/claude-review-launcher.ts:139-147` (`claudeReviewArguments` starts with `'-p', prompt, '--output-format', 'stream-json'`).
- **Codex**, `packages/local-collectors/src/codex-history.ts:1330-1341`:

  ```ts
  ...(session.launchSource === null
    ? {}
    : { launchMode: session.launchSource === 'exec' ? ('exec' as const) : ('interactive' as const) }),
  ```

  `launchSource` is `session_meta.payload.source` when it is a string (`packages/local-machine/src/internal/codex-history.ts:1343`). A subagent's `source` is an object, so it stays null. Every string other than `exec` becomes `interactive`. Origin comes from `codexOrigin` (`codex-history.ts:709-717`): `thread_source === 'user'` gives `human`, even for `exec` runs. The test at `packages/local-collectors/src/codex-history.test.ts:508-510` states it: "`codex exec` keeps its declared human origin but is told apart as a non-interactive run."
- **OpenCode**, `packages/local-collectors/src/collectors/opencode.ts:615-617`: `subagent` with a parent, otherwise `originProvenance: 'origin-absent'`. No launch value is read.
- **Cursor**: `originProvenance: 'origin-unsupported'` (`collectors/cursor.ts:485`, `:520`).

### Where `launchMode` lives and who reads it

- Type and meaning, `packages/report-core/src/types.ts:28-32`: "How the harness says the session was started: `exec` for a non-interactive run (`codex exec`), `interactive` for a terminal or editor session. Absent when the harness did not say." The values are `'exec' | 'interactive'`.
- Accepted by every validator with exactly those two values: collector cache (`packages/local-collectors/src/collector-cache.ts:173`, `:184`), serialized rows (`packages/report-core/src/serialized-usage-validation.ts:69`, `:156`), snapshots (`snapshot.ts:127`) and merge bundles (`merge-bundle.ts:153`).
- Reaches the browser: the served presentation row is `JSON.stringify(row)` with its `source` (`packages/usage-store/src/served-revision.ts:451-454`). The Sessions page parses it back as `SessionPresentationRow` (`session-query-sqlite.ts:539-540`), and web code already reads `row.source?.machineLabel`, `row.source?.harnessKey` and `row.source?.vcs` (`apps/web/src/lib/features/sessions/table/session-columns.ts:85`, `session-cell-projection.ts:198`, `detail/session-drawer.svelte:494`). `rg launchMode apps/web/src packages/web-contract/src` returns nothing: no code displays it.
- The only reader, `packages/usage-store/src/work-thread-branches.ts:76-91` (`sessionBranchRole`):

  ```ts
  if (row.origin === 'subagent' || typeof row.parent === 'string' || delegatedBy !== undefined) {
    return 'delegated';
  }
  if (row.launch_mode === 'exec') {
    return 'exec';
  }
  // Codex says how a run started; a row without it (an older collection) cannot create a task.
  if (row.harness === 'codex' && row.launch_mode !== 'interactive') {
    return 'unknown';
  }
  return row.origin === 'human' ? 'interactive' : 'unknown';
  ```

  Only `role = 'interactive'` creates a task (`:315`). ADR 0081 (`docs/adr/0081-work-branch-evidence.md:29-31`): "A `codex exec` run without a known parent (`session_meta.source = exec`) joins a task but creates none." The check `launch_mode === 'exec'` applies to any harness, so a Claude row that gains `launchMode: 'exec'` stops creating tasks.

### The trap in Claude's `entrypoint`

Claude Code writes an `entrypoint` string on its transcript records. Its values are not in this repository's fixtures. One value is documented here: ADR 0090 (`docs/adr/0090-cross-harness-usage-ownership.md:9-11`) says OpenCode's `claude-agent` provider drives the Claude Agent SDK, which writes `entrypoint: "sdk-ts"` transcripts. A previous read-only look at the operator's machine (2026-11-11, not repeatable here) found that sessions started through the Claude Desktop app are `sdk-ts` too. If that holds, `sdk-ts` covers three different things: the operator's Desktop sessions (interactive), Agent SDK programs (non-interactive) and OpenCode `claude-agent` turns. Mapping `sdk-ts` to `exec` would stop every Desktop session from creating Work tasks. Step 0 settles this before any mapping is written.

### Conventions to follow

- Collector tests write synthetic transcripts into an in-memory `LocalHistoryStorage` and run `collectClaude`. Model after `packages/local-collectors/src/db-collectors.test.ts:347-410` ("collects Claude title provenance and agent parent lineage from transcript files": parent and `agent-child` transcripts; asserts `origin`, `titleSource`, `parentSourceSessionId`).
- Fact-level tests: `packages/local-machine/src/claude-session-facts.test.ts` (`describe('parseClaudeSessionFacts synthetic records')` at `:1130`).
- Work role tests: `packages/report-data/src/work-thread-branches.test.ts:160-190` (`onBranch(id, branches, { launchMode })`, default harness `codex`) and the case at `:261-270` ("shared, default, detached, invalid, delegated, exec-only and old branches create no task").
- Session cell: `apps/web/src/lib/features/sessions/table/session-cell-projection.ts:295-307` (the `session` projection carries `originLabel` only for `classifier`), rendered by `session-cell.svelte:88-90`. Its model test is `session-table-model.test.ts` (`originLabel: 'Automated review'` at `:142`).
- The Claude cache version comment block at `collectors/claude.ts:89-121` records every bump with one line of reason; `CLAUDE_CACHE_VERSION = 25` at `:121`.
- Files over the 1,000-line Biome cap that already carry `// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127` (`claude-session-facts.ts:1`) may receive the few lines this plan adds. Never add a new `legacy, plan 127` suppression. `collectClaudeMetadata` already has a complexity suppression: put the new reading in its own helper rather than growing that function.

## Step 0: Verify what each harness declares (no code change)

Nothing in this step modifies the repository. The executor never opens the
operator's real data. Hand part 0b to the operator.

### 0a. Synthetic check (executor)

Confirm the plan's reading of the code with the existing tests only:

- `(cd packages/local-collectors && bun test src/codex-history.test.ts)` → all pass. The origin/launch case at `:436-512` covers `cli`, `exec`, subagent object sources and an undeclared source.
- `rg -n -i '"entrypoint"|entrypoint:' packages/local-machine/src packages/local-collectors/src -g '*.test.ts'` → no hit. Record that no Claude fixture carries `entrypoint` today.

### 0b. Census on the operator's machine (operator, read-only)

Give the operator these commands. They print counts only: no paths, no
prompts, no identifiers. Run them in a fresh owner-only directory
(`CENSUS_DIR=$(mktemp -d) && chmod 700 "$CENSUS_DIR"`).

1. Claude entrypoint of each root transcript in the last 90 days (agent files excluded):

   ```bash
   find "$HOME/.claude/projects" -name '*.jsonl' ! -name 'agent-*' -mtime -90 -print0 |
     while IFS= read -r -d '' f; do rg -m1 -o '"entrypoint":"[^"]*"' -- "$f" || echo 'entrypoint-absent'; done |
     sort | uniq -c | sort -rn
   ```

2. For `sdk-ts` transcripts: whether Claude Desktop lists them and whether they declare a fork parent:

   ```bash
   rg -o --no-filename '"cliSessionId":"[^"]*"' "$HOME/.config/Claude/claude-code-sessions" | cut -d'"' -f4 | sort -u > "$CENSUS_DIR/desktop-ids"
   rg -l '"entrypoint":"sdk-ts"' --glob '!agent-*' "$HOME/.claude/projects" | while IFS= read -r f; do
     id=$(basename "$f" .jsonl); reg=no; fork=no
     grep -qx -- "$id" "$CENSUS_DIR/desktop-ids" && reg=yes
     head -n1 -- "$f" | rg -q '"forkedFrom"' && fork=yes
     echo "desktop=$reg forked=$fork"
   done | sort | uniq -c
   ```

3. The entrypoint of one known `claude -p` session: take the session id of any Claude review attempt shown in `/work`, then run `rg -m1 -o '"entrypoint":"[^"]*"' "$HOME"/.claude/projects/*/<that id>.jsonl`. Do the same for one session the operator knows they typed in a terminal, and for one Desktop session.

4. Codex launch declarations in the last 90 days. The collector lists both
   the active and the archived rollout trees
   (`packages/local-machine/src/internal/codex-history.ts:254-260`), and
   rollouts may be plain `.jsonl` or `.jsonl.zst`. It takes `source` from the
   first `session_meta` record carrying an id (`:1589-1591`, applied at
   `:1343`), and that record need not be line 1. The census matches the same
   record. If `CODEX_HOME` is set, use it in place of `$HOME/.codex`:

   ```bash
   find "$HOME/.codex/sessions" "$HOME/.codex/archived_sessions" \( -name '*.jsonl' -o -name '*.jsonl.zst' \) -mtime -90 -print0 2>/dev/null |
     while IFS= read -r -d '' f; do
       zstd -dcf -- "$f" | rg -m1 '"type":"session_meta"' | rg -o '"(source|thread_source|originator)":("[^"]*"|\{)' | sort | tr '\n' ' '; echo
     done | sort | uniq -c | sort -rn
   ```

   An empty line in the output counts rollouts with no `session_meta`.

5. Share of root-session volume per harness, origin and current launch value
   (`campaign_root = 1`, `packages/usage-store/src/served-revision.ts:136`,
   matches the root sessions the D2 threshold is about). Use a copy made with
   `VACUUM INTO`, as `docs/local-store-upgrade.md` "Backup" step 2 describes,
   into `$CENSUS_DIR/usage-store.sqlite`:

   ```bash
   sqlite3 -readonly "$CENSUS_DIR/usage-store.sqlite" "SELECT json_extract(source_row_json, '$.source.harnessKey') AS harness, COALESCE(json_extract(source_row_json, '$.source.launchMode'), '-') AS launch, COALESCE(origin, '-') AS origin, COUNT(*) AS sessions, CAST(SUM(token_total) AS INTEGER) AS tokens FROM served_report_rows WHERE revision = (SELECT revision FROM served_report_current WHERE singleton = 1) AND campaign_root = 1 GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;"
   ```

   Claude rows carry no `launchMode` before packet A
   (`packages/local-collectors/src/collectors/claude.ts:577-584`). This query
   therefore measures the Codex share only. The Claude share can be measured
   only by running the same query again after packet A lands and the engine
   has re-read the transcripts. Until then, census 1 gives Claude session
   counts per entrypoint, not tokens.

   Delete `$CENSUS_DIR` afterwards.

### 0c. Record the census

The executor records the operator's counts, and only the counts, in the
execution note: entrypoint values with counts, the `desktop`/`forked` split of
`sdk-ts`, the three known-session entrypoints, the Codex `source` and
`originator` values, and the volume table. The mapping in packet A is then
fixed by Design decision 2 and these facts.

**Verify**: the note answers each of these with a count: (1) which entrypoint
value a `claude -p` run writes; (2) which value a terminal session writes;
(3) whether Desktop sessions are `sdk-ts`; (4) whether Codex writes any
`source` string other than `cli`, `vscode` and `exec` (for example `mcp`);
(5) what share of root-session tokens is already `exec` for Codex.

## Decision gate

Present the census and the "Operator decisions" section to the operator. Do
not start a packet until D1–D4 are answered. Then, before any code:

### Step G: Record the decision

- Write an ADR with the next free number in `docs/adr/` at execution time
  (0093 is the last on main at planning time; never reuse 0086–0088, which
  collide with an unmerged branch). Follow the format in `docs/adr/README.md`.
  Title: "Launch mode is each harness's own declaration". Content: the meaning
  of `launchMode` (how the harness says the session was started, not who drove
  it); the per-harness mapping chosen at the gate, with the census facts that
  justify it (counts only); that an ambiguous or unrecognised value leaves the
  field absent; that absence stays a gap (ADR 0017), never an `unknown` value;
  the Work consequence (a session declared `exec` joins a task but creates
  none, extending ADR 0081 to Claude); and that a report filter or timeline
  dimension is deferred behind the threshold in D2.
- Add a `CONTEXT.md` term next to **Session origin** (after `:95`), worded to
  match the decision. Default wording:

  > **Launch mode**:
  > How the harness says a session was started: interactive (a terminal, editor or desktop session) or non-interactive (`codex exec`, `claude -p`). It says nothing about who started it: a non-interactive run may be started by a person or by a program. It is absent when the harness did not say, or said something this product cannot map without guessing; absence is a gap, never a value.
  > _Avoid_: driven by, headless as a category, automated (for a non-interactive run), unknown launch

**Verify**: `ls docs/adr | sort | tail -3` shows the new ADR. `rg -n '\*\*Launch mode\*\*' CONTEXT.md` returns one line.
`git diff --check` → no output.

## Packet status

| Packet | What | Status |
|---|---|---|
| Step 0 | Census of launch declarations per harness | MERGED to main as #130 (`a97ac18e`, 2026-12-06) |
| Gate + G | Operator decisions, ADR and `CONTEXT.md` term | MERGED to main as #130 (`a97ac18e`, 2026-12-06) (ADR 0110) |
| A | Claude declares its launch mode from `entrypoint` (unambiguous values only) | MERGED to main as #130 (`a97ac18e`, 2026-12-06) |
| B | The Sessions row says "Non-interactive" when the harness declared it | MERGED to main as #130 (`a97ac18e`, 2026-12-06) |

A and B share no file and may run in parallel after step G. B alone already
shows Codex `exec` runs, and Claude rows join it once A lands.

## Packet A: Claude declares its launch mode

Run only if D2 includes A, and only if the census found at least one Claude
entrypoint value whose meaning is unambiguous (see STOP conditions).

**Files in scope**:
- `packages/local-machine/src/claude-session-facts.ts`
- `packages/local-machine/src/claude-session-facts.test.ts`
- `packages/local-collectors/src/collectors/claude.ts`
- `packages/local-collectors/src/db-collectors.test.ts`
- `packages/report-core/src/types.ts` (doc comment of `launchMode` only)
- `packages/report-data/src/work-thread-branches.test.ts`

### A1. Read the first declared entrypoint into the facts

In `claude-session-facts.ts`:
- Add `launchMode?: UsageRowSource['launchMode']` to `ClaudeSourceFacts` (`:128-139`), with a one-line comment that it comes from the transcript's own `entrypoint`.
- Add a private helper next to `collectClaudeMetadata` that returns the first string `entrypoint` found in `input.records` (`ClaudeSessionInput.records`, `:101`), scanning the raw records in file order, skipping non-objects and stopping at the first hit. Do not scan `events`: they are sorted by timestamp and exclude undated records (`:566-581`). File order is "how the session was started" as the file recorded it, and it is what census 1 (`rg -m1`) measures, so the code and the census agree. Add a private mapping function from that string to `'exec' | 'interactive' | undefined`. The mapping table is exactly what D3 approved. Default, if the census confirms it: the value a `claude -p` run writes maps to `exec`; the value a terminal session writes and the value the editor extension writes map to `interactive`; every other value, including `sdk-ts` and `sdk-py`, maps to `undefined`.
- Set `launchMode` only when the transcript is not a sidechain and not an agent file (`input.isAgentFile !== true` and `sidechain === false`). A delegated session already says how it started through its origin.
- Put the result into the returned source facts. Do not add the logic inside `collectClaudeMetadata`'s loop. Call the helper once from where the metadata is assembled (`:2166` area).

**Verify**: `(cd packages/local-machine && bun test src/claude-session-facts.test.ts)` → all pass, including the new tests listed below.

### A2. Carry it into the collected row and invalidate the cache

In `collectors/claude.ts`:
- In the `source` object at `:577-584`, add `...(source.launchMode === undefined ? {} : { launchMode: source.launchMode }),`, in the same style as the neighbouring optional keys.
- Bump `CLAUDE_CACHE_VERSION` (`:121`) to the current value plus one at execution time. Add one comment line in the block above it, for example: `// 26: root transcripts record the launch mode their first `entrypoint` declares.` Without the bump, unchanged transcripts keep their cached rows without `launchMode`.
- No validator changes: `launchMode` keeps its two values, which the collector cache (`collector-cache.ts:184`), serialized rows and merge bundles already accept. An older ai-usage on another machine can still import a bundle from this one.

In `packages/report-core/src/types.ts:28-31`, widen the doc comment's examples to name both harnesses (`codex exec`, `claude -p`). The type does not change.

**Verify**: `(cd packages/local-collectors && bun test src/db-collectors.test.ts src/claude-collector-cache.test.ts)` → all pass.

### A3. Prove the Work consequence

In `work-thread-branches.test.ts`, add Claude rows to the role tests: a Claude
row with `launchMode: 'exec'` on its own branch creates no task. A Claude row
with no `launchMode` and `origin: 'human'` still creates one, which is
unchanged behaviour. Build them with `onBranch(..., { launchMode, source: { harnessKey: 'claude', ... } })`
or a sibling helper. Do not change `sessionBranchRole` unless D4 chose
option (b) (see D4).

**Verify**: `(cd packages/report-data && bun test src/work-thread-branches.test.ts)` → all pass.

### Packet A tests (all synthetic; never copy a real transcript)

- `claude-session-facts.test.ts`: (1) the first record's `entrypoint` is the `-p` value, so the facts say `exec`; (2) the terminal value gives `interactive`; (3) `sdk-ts` gives no `launchMode` (property absent, not `undefined`-valued: assert with `expect('launchMode' in facts.source).toBe(false)` or `toStrictEqual`); (4) no `entrypoint` at all gives none; (5) a later record with a different value does not override the first; (5b) out of order: the first record in the file carries the `-p` value but has a later timestamp than a second record carrying the terminal value, and the result is `exec` (file order, not time order); an undated first record carrying the value also counts; (6) an agent file or a sidechain transcript carrying the `-p` value gives none.
- `db-collectors.test.ts`: a root transcript with the `-p` value collects as `origin: 'human'` (unchanged) with `source.launchMode: 'exec'`; its `agent-child` sidechain has no `launchMode`.
- `work-thread-branches.test.ts`: the two Claude cases of A3.

### Packet A done criteria

- [ ] The five test commands above exit 0.
- [ ] `rg -n "launchMode" packages/local-collectors/src/collectors/claude.ts` shows the new `source` key.
- [ ] `rg -n "^const CLAUDE_CACHE_VERSION = " packages/local-collectors/src/collectors/claude.ts` shows a value one above the value found at execution start.
- [ ] `git diff --stat` lists only packet A's files (plus step G's ADR and `CONTEXT.md` if they land in the same branch).

## Packet B: The Sessions row says "Non-interactive"

Run only if D2 includes B. Presentation only: no store, schema, served
column, contract or query change. The value is already in `row.source`.

**Files in scope**:
- `apps/web/src/lib/features/sessions/table/session-cell-projection.ts`
- `apps/web/src/lib/features/sessions/table/session-cell.svelte`
- `apps/web/src/lib/features/sessions/table/session-table-model.test.ts`
- `apps/web/src/lib/foundation/report-data.ts` (one fixture row gains `source.launchMode: 'exec'`)
- `apps/web/e2e/origin-campaign.spec.ts` (one assertion), or a new spec beside it if that file's fixture cannot carry the row

### B1. Project the qualifier

In `session-cell-projection.ts`, add `readonly launchLabel: string | null` to
the `kind: 'session'` member of `SessionCellProjection` (`:44-52`). Set it in
the `id === 'session'` branch (`:295-307`): `row.source?.launchMode === 'exec'`
gives the D1 label (default `'Non-interactive'`). Anything else gives `null`.
`interactive` is the common case and shows nothing, so the row is not drowned
in labels. Absence also shows nothing (ADR 0017). Unlike `originLabel`, show it
at every depth: a root session is the case that matters most.

### B2. Render it

In `session-cell.svelte`, after the title segments and provenance marker
(`:84-90`), render `{#if projection.launchLabel}<span class={muted} data-session-launch="exec"> · {projection.launchLabel}</span>{/if}`.
Keep it visible text. Do not add a native `title=` attribute (plan 139 is
retiring those). Do not use colour alone.

### B3. Fixture and browser check

Give one existing Codex fixture row in `apps/web/src/lib/foundation/report-data.ts`
`source.launchMode: 'exec'`, and leave one Codex row `interactive`. If the e2e
server reads a different fixture, find it with
`rg -ln "launchMode|harnessKey: 'codex'" apps/web/src/server apps/web/e2e`
and use that one. In `origin-campaign.spec.ts` (Sessions tab,
`openHydratedReport(page, '/?tab=sessions')`), assert that exactly the fixture
row shows `Non-interactive` and that the interactive row does not.
`origin-campaign.spec.ts` runs no axe scan itself; the Sessions tab is covered
by `apps/web/e2e/accessibility.spec.ts`, which must stay green (ADR 0013), so
run it too.

### Packet B tests

- `session-table-model.test.ts`: `launchLabel` is `'Non-interactive'` for `launchMode: 'exec'` at depth 0 and at depth 1; `null` for `interactive`; `null` when `source` or `launchMode` is absent; `originLabel` behaviour unchanged.
- The e2e assertion above.

### Packet B done criteria

- [ ] `bun --filter @ai-usage/design-system build && bun run --cwd apps/web dev:prepare && (cd apps/web && bun test src/lib/features/sessions/table/session-table-model.test.ts)` exits 0.
- [ ] `(cd apps/web && bun --bun playwright test e2e/origin-campaign.spec.ts e2e/accessibility.spec.ts)` exits 0, run after the prerequisites of `test:e2e`, from the main checkout or a worktree outside `.claude/`.
- [ ] `rg -n "launchMode" apps/web/src/lib/features/sessions/table/session-cell-projection.ts` returns one line.
- [ ] `git diff --stat` lists only packet B's files.

## Operator decisions

**D1. Name and wording.** Options: (a) a row qualifier "Non-interactive",
backed by the `CONTEXT.md` term "Launch mode" (recommended); (b) "Driven by:
human / automated", the audit's name; (c) "Headless". Recommendation: (a).
`exec` says how a session started, not who drove it: a person can type
`codex exec`, and a program can drive a Desktop session. (b) claims something
the data does not say. Changes: only the label string in B1 and the
`CONTEXT.md` wording in step G.

**D2. Scope of this plan.** Options: (a) A + B (recommended); (b) A only, which
fixes Work and stores the fact with nothing shown; (c) B only, which shows
Codex `exec` runs now and Claude stays unlabelled; (d) the full facet now: a
served `launch_mode` column, a usage schema bump with a migration, a filter
and an eighth timeline dimension. Recommendation: (a). Open a follow-up plan
for (d) only if the census shows non-interactive root sessions at 10 % or more
of root-session tokens for at least one harness. Below that, a dimension adds
a control to a hierarchised report for a sliver of volume. The threshold is
the operator's to move. Changes: which packets run. (d) is not specified here,
and choosing it means writing a new plan.

**D3. Claude mapping table.** Fixed from the census: which entrypoint values
map to `exec`, which to `interactive`, and which stay absent. Recommended
default: map only a value the census tied to a known `claude -p` session
(`exec`) or to a known terminal or editor session (`interactive`). `sdk-ts`,
`sdk-py` and every unseen value stay absent, even if Desktop sessions turn out
to be `sdk-ts`. Joining the Desktop registry at publication time to say
"interactive" would be a cross-source derivation with its own plan. Changes:
the mapping function in A1 and its tests.

**D4. Work consequence.** With packet A, Claude sessions declared `exec` (the
review workers ai-usage launches, and any scripted `claude -p`) join a task but
no longer create one. Options: (a) accept, which applies ADR 0081's existing
`exec` rule to Claude (recommended); (b) keep Claude rows creating tasks by
restricting the `exec` branch of `sessionBranchRole`
(`work-thread-branches.ts:82-84`) to `row.harness === 'codex'`, with a test.
Recommendation: (a). A non-interactive run is not where an operator starts a
task. Changes: (b) adds `packages/usage-store/src/work-thread-branches.ts` to
packet A's scope and inverts the first A3 assertion.

## Design decisions (binding on the executor)

1. **Reuse `launchMode`; add no field and no value.** It already means "how
   the harness says the session was started". Every validator, cache and
   bundle path already accepts its two values, and older readers on other
   machines keep reading new rows. A third value (for example `sdk`) or a raw
   `entrypoint` key would need widening in four validators. Older ai-usage
   versions would reject the new rows in merge bundles. Neither is needed for
   the slice.
2. **The first declared `entrypoint` in file order wins.** Session origin and launch mode
   describe how the session was started. A resumed session keeps its first
   value, matching `CONTEXT.md` "the declared way a session was started".
3. **An ambiguous or unrecognised value is absence, not a guess.** This
   follows ADR 0016 (collect everything, present faithfully) and ADR 0017
   (absence is a gap).
4. **Origin is not changed.** Codex declares `thread_source: "user"` for
   `exec` runs, and overriding a declaration would make Origin less faithful.
   The non-interactive qualifier sits beside Origin, not inside it.
5. **Cache version: the current value plus one at execution time.** Plans
   129, 130, 146 and 154 may bump the same constant. Never reuse a number another
   branch already used. If two branches bump concurrently, the later merge
   takes the next number and keeps both comment lines.
6. **Packet B reads `row.source.launchMode` already in the page data.** The
   presentation row is serialized whole (`served-revision.ts:454`), so no
   query, column or contract change is needed. If a reviewer asks for a
   filter, that is D2 (d), not a packet B extension.
7. **No new module or public export.** The helper and mapping stay private
   to `claude-session-facts.ts`. `ClaudeSourceFacts` gains one optional field.

## Findings re-checked and dropped or corrected

- **"Read Claude's entrypoint, publish one role value per row" (audit fix
  sketch).** Corrected. `sdk-ts` is shared by Agent SDK programs and
  OpenCode's `claude-agent` provider (ADR 0090:9-11), and per an earlier
  operator-machine observation by Desktop sessions too. A naive mapping would
  label the operator's Desktop sessions non-interactive and stop them creating
  Work tasks (`work-thread-branches.ts:82-84`, `:315`). Packet A maps only
  census-verified values.
- **"Old rows will stay unknown" (audit trade-off).** Corrected. There is no
  `unknown` value: absence is a gap (ADR 0017). Rows whose transcript still
  exists are re-read once by the cache bump and gain the value. Rows whose
  transcript was purged keep no launch mode, and that is accurate.
- **"Work derives a role; publish it" (audit evidence).** Not reused. Work's
  `sessionBranchRole` mixes origin, delegation edges and launch mode to decide
  task creation (`work-thread-branches.ts:76-91`), including an `unknown`
  value for Codex rows. That is a Work rule, not a report concept, and
  publishing it would put an `unknown` category in the report against
  ADR 0017.
- **"`launchMode`: no reader in the apps."** Corrected. No code reads it in
  the apps, but it already reaches the browser in every Sessions row's
  `source` (`served-revision.ts:454`, `session-query-sqlite.ts:539-540`).
  This is why packet B needs no data change.
- **Desktop title reuse for id-named Claude sessions (audit fix sketch, same
  card).** Owned by plan 155. Not here.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Format and autofix before committing | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0 (run from the main checkout or a worktree outside `.claude/`: inside `.claude/worktrees/*` it inspects 0 files and reports success until plan 140 lands) |
| Lint and boundary checks | `bun run lint` | exit 0 |
| Type checks | `bun run typecheck` | exit 0 |
| All package and tool tests | `bun run test` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |
| One local-machine test file | `(cd packages/local-machine && bun test src/claude-session-facts.test.ts)` | all pass |
| One local-collectors test file | `(cd packages/local-collectors && bun test src/db-collectors.test.ts)` | all pass |
| One report-data test file | `(cd packages/report-data && bun test src/work-thread-branches.test.ts)` | all pass |
| One web unit test file | `bun --filter @ai-usage/design-system build && bun run --cwd apps/web dev:prepare && (cd apps/web && bun test src/lib/features/sessions/table/session-table-model.test.ts)` | all pass |
| One browser spec | `(cd apps/web && bun --bun playwright test e2e/origin-campaign.spec.ts)` after the two prerequisites above | all pass |
| Browser suite | `bun run test:e2e` | exit 0 |

Agent shells may lack `node`. The repository expects Bun; do not skip hooks
because of it. The Playwright stack uses fixed ports shared by every worktree,
so do not run two e2e suites at once.

## Git workflow

- Branch: `feat/session-launch-mode`.
- Commits, conventional style as in the log: `docs(adr): record launch mode as each harness's own declaration`, `feat(collectors): read the launch mode a Claude transcript declares`, `feat(web): mark non-interactive sessions in the Sessions table`.
- Stage explicit paths only, never `git add -A`. Parallel sessions share this worktree.
- Do not commit unless the operator asked; never push or open a PR. No AI or agent attribution anywhere.

## Done criteria (whole plan)

- [ ] Step 0's note answers the five census questions with counts.
- [ ] D1–D4 answered by the operator and quoted in the execution note.
- [ ] Step G's ADR exists and `CONTEXT.md` has the **Launch mode** term.
- [ ] The done criteria of each packet chosen in D2 hold.
- [ ] `bun run verify` exits 0. For packet B, the browser spec exits 0 as well.
- [ ] `git status --short` shows no file outside the chosen packets, step G's ADR and `CONTEXT.md`.
- [ ] `plans/README.md` status row updated.

## STOP conditions

- The census shows that `claude -p` and an interactive terminal session write
  the same entrypoint value, or that no value maps to `exec` without
  ambiguity. Packet A then has nothing honest to map: stop it and report.
  Packet B may still run.
- The census shows that Desktop sessions write the value packet A would map
  to `exec`. Stop: that mapping would remove the operator's Desktop sessions
  from task creation.
- The census shows Codex `source` strings other than `cli`, `vscode` and
  `exec` (for example `mcp`, or the value ai-usage's app-server review
  threads record). Today the collector maps them to `interactive`
  (`codex-history.ts:1337-1339`). Report the counts and do not change the
  Codex mapping in this plan: changing it changes which Codex sessions create
  Work tasks, and needs its own decision.
- A packet would need a store schema change, a served column, a
  `SERVED_REPORT_PROJECTION_SCHEMA_VERSION` bump, a contract change or a new
  `launchMode` value. That is D2 (d): stop.
- A visual snapshot test fails because the new label appears in a captured
  view. Do not regenerate Linux references locally (they come from CI
  artifacts): report.
- Any step would require reading the operator's real transcripts or store
  from the executor's side.

## Deferred, explicitly

- A launch filter and an eighth timeline dimension (D2 (d)): a served column,
  a usage schema bump following `docs/local-store-upgrade.md`, and an absence
  design per ADR 0017. Open only past the D2 threshold.
- "Launched by ai-usage": the engine knows its own review attempts and
  delegation jobs by native session id. Resolving those to report rows is
  stronger evidence than a launch mode, and belongs with plan 152 (native
  session id of a delegation job).
- Claude `forkedFrom` and Desktop `spawnedFrom` as delegation evidence:
  plan 154 (declared lineage).
- Claude Desktop titles on report rows: plan 155.
- OpenCode `run` and Cursor launch declarations: none is read today. Nothing
  was found to read without a census of their stores.
- Codex `source` values beyond `exec`/`interactive`: see the STOP condition
  above. A follow-up decision only if the census finds them.

## Maintenance notes

- A new harness, or a new entrypoint value, enters the mapping only with
  evidence of its meaning. Until then it is absent. A reviewer should reject
  any mapping that defaults unrecognised values to `interactive` or `exec`.
- `sessionBranchRole` treats `launch_mode = 'exec'` from any harness as
  non-creating. Any harness that starts declaring `exec` changes Work's task
  creation, so pair such a change with a Work test.
- When plan 142 adds faithful harness samples (TEST-07), the Claude sample
  should carry an `entrypoint` field so packet A's reading is covered by the
  samples too.
- Review focus: that `launchMode` is absent (not `undefined`-valued) when not
  declared, so serialized rows keep their exact shape; and that the cache
  bump comment states the reason.
