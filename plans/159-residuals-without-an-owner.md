# Plan 159: Close What the Executed Plans Left Without an Owner

> **Executor instructions**: This plan is fifteen packets (A–O). Packet A was
> started first, on its own branch (`fix-unstable-browser-tests`), on
> 2026-12-06; do not start it again. Run
> one packet per agent, inside the packet's write scope, in the order and
> parallelism of "Packet status". Run every verification command and confirm
> the expected result before the next step. If a STOP condition occurs, stop
> that packet and report; do not improvise. When a packet is done, update this
> plan's status row in `plans/README.md`, unless the orchestrator told you it
> maintains the index.
>
> **Drift check (run first)**: this plan runs last in the 2026-12-06 order,
> after plans 135–158 have landed, so most cited files will have moved.
> `git diff --stat fe3dfec1..HEAD -- <the files of the packet you execute>`.
> For each changed file, re-locate every cited symbol by name and compare the
> packet's "Current state" with the live code. A citation that only moved is
> fine. If the point a step fixes is already fixed (another plan did it),
> record that with the commit and skip the step. If the code still has the
> defect but its shape changed so the step no longer applies as written,
> STOP for that packet.

## Status

- **Priority**: P2
- **Effort**: L overall (A: merged as #142; B S; C S; D M; E S plus an operator
  step; F M; G S–M; H M; I S–M; J S; K S–M; L M; M S; N M; O S)
- **Risk**: LOW for B, C, J, M, O; LOW–MED for D, F, G, H, I, K, L (engine,
  store reads, control contract, user-visible text); MED for E (stored costs
  change: a DATA packet) and N (privacy of the shape samples). H is a DATA
  packet too (it writes the release of unreadable delegation and review rows)
- **Depends on**: the 2026-12-06 order puts this plan last. Per packet: A none
  (merged as #142); C after plan 146 packets A and E; D after plan 146 packet C1;
  E after D and operator decision OD-1; F after operator decision OD-2; L after
  plans 137, 138 and 139, and after F when F runs (shared `/sync` files); O
  after I. Every other packet has no plan dependency
  beyond the drift check.
- **Category**: residuals (bugs, robustness, tests, presentation, docs)
- **Planned at**: commit `fe3dfec1`, 2026-12-06
- **Origin**: the coverage review of 2026-12-06 (after waves A and B): the
  partly treated points whose owner was "none", the residuals of plans
  129–134 and 140–142 that no plan owns, and the stale documents. Every point
  below was re-read in the code at `fe3dfec1`.

## Why this matters

Waves A and B (plans 129–134, 140–142) fixed what they planned and wrote down
what they left: a warning the web never sees in full, two reads that still fail
past 50,000 history files, Codex warnings cut by the cap in the wrong order, a
config lock a second writer can steal, a delegation row that holds its
reservation forever once it stops parsing, a startup failure that rejects with
an `AggregateError`, failures whose cause never reaches the wide event, a quota
bar fed from the wrong figure, four local formatters, tests that still reach
the operator's real CLIs, and documents that describe the previous gate. Each
was recorded only in a status row, an executor report or an ADR "known limit",
so nothing would ever pick it up. This plan gives every one of them an owner,
a test that pins the fix, or a recorded reason to leave it.

## Findings covered

Labels are the audit roster's where one exists; `R<n>` marks a residual the
roster never labelled.

| Label | Statement | Packet | Confirmed at `fe3dfec1` |
|---|---|---|---|
| F-3, CI flakes | Two browser tests fail now and then with no relation to the change; `engine-busy` 409s in the campaign-continuity step of `test:e2e-production` | A (merged as #142) | `apps/web/e2e/production-localhost-mutation.scale.ts:15` failed the only red `main` run (`9d5251a5`, docs only); `apps/web/e2e/svelte-shell.spec.ts:498` (`routeData` 4 for 3) under load; F-3 recorded in the plan 142 row of `plans/README.md` |
| R1 | Only a code and a generic "rejected N records as incomplete or malformed" cross the control plane, so "held back", "lower bound" and "left out" never reach the web, and budget warnings and store refusals read as malformed records | B | `packages/usage-engine-runtime/src/source-warnings.ts:34-67` (fallback `:61-66`); collector sentences at `packages/local-collectors/src/metric-validation.ts:78-219`; the web shows `warning.message` (`apps/web/src/lib/features/sources/source-control-summary.svelte:256-257`, `source-card.svelte:117-132`) |
| R2 | Codex can emit ten warning codes against a cap of eight, and its loss warnings sit after its informational ones; the engine's own warnings come after any collector's | D (collector order), B (engine warnings first) | `packages/local-collectors/src/collectors/codex.ts:109-120` (order: metric, skill validation, oversized, malformed, skill truncation, unreadable, file budget, unlisted, deferred ownership, thread metadata); cap `packages/report-core/src/source-control.ts:445`, applied at `source-warnings.ts:39`; Claude puts loss first (`collectors/claude.ts:784-808`). With all ten present the cap drops `deferredUsageOwnership` and `codex.threadMetadata`, both losses, and every engine-added warning after them (`source-adapters.ts:839-844`) |
| K10 (first half) | No unknown-record-type counter for Codex and OpenCode | D | `rg -n unrecognizedRecordType packages --glob '!*.test.ts'` → Claude files and `metric-validation.ts` only. Plan 130 scoped them out (`plans/130-sources-degrade-per-file.md:906-917`) and named the designs used here |
| R3 | Claude session detail fails past 50,000 directory entries | C | `packages/local-machine/src/claude-session-analysis.ts:48-56` (`readClaudeSessionAnalysis.fileLimit` on `HISTORY_SCAN_MAX_FILES`, `history-budgets.ts:14`); plan 146 rewrites the file (packet A) but never names this |
| R4 | The Codex quota backfill fails past 50,000 rollouts | C (check only) | `packages/local-collectors/src/codex-quota-history.ts:411-416` still uses `walkFiles`; plan 146 step E3 removes it (`plans/146-collection-seams.md:838`) |
| R5 | Two Codex models are missing from the price catalogue | E (DATA) | `packages/report-core/src/pricing.ts:24-51`: no `gpt-6.2-sol`, no `codex-auto-review`; `priceFor(...).known` is false for both (plan 142 executor observation). Codex costs are computed at collection and stored in rows (`packages/local-machine/src/internal/codex-history.ts:1872,1914,2128`) |
| NUM-03 (limit) | Importing an older bundle after a newer one reactivates a retired row | F | `packages/usage-store/src/index.test.ts:3400-3411` pins it; ADR 0089 amendment "Known limit" (`docs/adr/0089-collector-declared-row-retirement.md:122-126`); the classifier calls it `updated` (`packages/usage-store/src/local-rows.ts:343-358`) |
| R6 | Stale config-lock removal compares the inode only, so a writer can remove a live lock re-created on a reused inode | G | `packages/local-machine/src/machine-config.ts:73-84` (`removeConfigLockIfUnchanged`), called from `removeStaleConfigLock` `:121-145`; the holder's own check compares the owner id (`:151-171`) |
| R7 | A malformed `config.json` makes `readAiUsageConfig` die with a `SyntaxError` defect although its type declares `LocalHistoryError` | G | `machine-config.ts:675-685` (bare `JSON.parse` inside `Effect.gen`); plan 131 C1 typed it only at the call site |
| R8 | An engine start on a malformed machine config rejects with an `AggregateError`, because cleanup reads a machine that was never set | G | `packages/usage-engine-runtime/src/live.ts:930-935` (`requireMachine` throws), `:1151-1156` (`quiesceStore` calls `reviewAttempts.shutdown()`), `review-attempts.ts:746-758` (`options.machine().id`); `live.test.ts:1876-1881` unwraps the `AggregateError` and so pins it |
| R9 | A delegation job or review attempt whose JSON parses but fails its shape check is skipped, so its reservation stays held | H | Skipped at `packages/usage-store/src/delegation-store.ts:1168-1178` and `review-attempt-store.ts:691-700`. Startup marks every live row lost by SQL (`delegation-store.ts:855-890`), but `recoverLost` scans launch markers of parsed jobs only (`usage-engine-runtime/src/delegation.ts:1548-1590`), so the unreadable one is never released; `settleLostDelegationJobs` (`:540-556`) reads parsed rows only too. The store comment at `delegation-store.ts:454-458` names this exact hazard for column decoding |
| R10 | A disk-full failure during `once` is labelled `startupFailureKind=startup-failure` | I | `apps/usage-engine/src/main.ts:132` (two kinds only), `:182-201`; `process.ts:397-450` (`runOnce`); observed by the plan 142 executor under `RLIMIT_FSIZE` |
| R11 | No directory `fsync` after the Skills atomic write, and the usage-store directory is created without a parent `fsync` | J | `packages/skills/src/filesystem.ts:361-370` (`atomicWriteFile` renames, never syncs the directory); `packages/usage-store/src/private-storage.ts:99` (`mkdirSync` recursive, no parent sync; `backup.ts:110` has the helper) |
| R12 | `git-runner` reports the `stdio-held` cause as "signalled" | K | `packages/local-collectors/src/git-runner.ts:15,96-100`; cause defined at `packages/local-machine/src/bounded-process.ts:29-31`; consumer message at `claude-review-scope.ts:362-363` says "killed by a signal" |
| R13 | Web RPC catch blocks drop the caught error, so the `web.rpc` event has no cause; a failure in `createWebRpcRouterDependencies` answers 500 with no event; `WorkThreadServiceUnavailableError` projects as `Error` | K | `apps/web/src/lib/server/rpc/session.ts:54-88` (two catch helpers), `sync.ts:81-84,113-116`, `work-routing.ts:44-47`, `delegation.ts:159-176` (`relay`, two catches); none passes `cause`; `handler.server.ts:70-74`; `apps/web/src/server/work-threads.server.ts:44-46` and the note at `web-read-observability.server.ts:39` |
| R14 | The overview provider bar is fed from raw `usedPercent`, so a remaining-only window shows a percentage label beside an indeterminate bar | L | `apps/web/src/lib/features/report/overview/provider-status.svelte:287`; the label uses `limitWindowUsedPercent` (`provider-presentation.ts:12-15`, `packages/report-core/src/provider-status.ts:184-189`) |
| R15 | The Work timeline view hides the "history entries could not be read" sentence | L | `apps/web/src/lib/features/work/work-threads-page.svelte:595`; the timeline dataset carries no count (`timeline/work-timeline-load.ts:13-34`) |
| DEBT-09 (rest) | Four formatters outside `format.ts`, and one quota duplicate | L | `report/actions/quota-history-series.svelte:48-51` (decimal hours `1.5h`); `campaigns/campaign-agent-map.svelte:48-60` (floors minutes); `work/work-thread-model.ts:1222-1236` (`threadAge`, "12 min"); `sync/manual-transfer-model.ts:47-60` (`formatTransferBytes`, 2 MiB reads "2.0 MB" where `fmtBytes` reads "2048 KB"); `packages/report-core/src/delegation-qualification.ts:213-214` (`remainingOf` copies `limitWindowRemainingPercent`) |
| R16 | The CLI session table prints `?` for a partially priced session, against plan 134's rule (known subtotal, marked `≥`) | L | `apps/cli/src/render/table.ts:20-26` (`usageRowPricedCost` → `?`); the rule at `apps/cli/src/render/analytics.ts:14` |
| TEST-01 (rest) | Eight sites of the CLI integration test put the host `PATH` back behind a fake binary | M | `apps/cli/src/main.integration.test.ts:350,530,548,625,655,697,794,896`; the sandbox already builds a curated path (`apps/cli/src/test-support/run-cli.ts:72-89`) |
| TOOL-04 (rest) | A dead hand-written `inputs` list on the engine dev task, pinned by a test | M | `turbo.json:98-122` (no `local-machine`; `interruptible: false`); `tools/start-production.test.ts:604-608`; the fix sits on local branch `plan-140-truthful-gates-stopped-C3` at `c046f069` |
| TEST-07 (rest) | No shape-faithful OpenCode or Cursor sample | N | `packages/local-machine/src/test-fixtures/shapes/` holds 3 Claude and 3 Codex files; `tools/harness-record-shapes.ts:9` reads JSONL only; deferred by plan 142's maintenance notes |
| Docs | Old `verify` step lists; a cited README check that no longer exists; waves A and B behaviour absent from the architecture and upgrade docs | O | `README.md:64`, `docs/development.md:54,186`; `docs/architecture.md` has no word on ADR 0097's retry, the longer CLI collection wait, ADR 0095, the worker-exit bound or the lock expiry; `docs/local-store-upgrade.md:604-625` lacks `startupPhase=`/`startupReason=` |

## Packet status

| Packet | What | Kind | Shares files with | Status |
|---|---|---|---|---|
| A | Remove the cause of three unstable browser checks | CODE | none | MERGED to main as #142 (`7f0918ea`, 2026-12-07); executed on 2026-12-06, merged into `web-security-plans-135-136-138`: Chrome 156 reports a large `no-store` export fetch as aborted, so the test allows that one abort and parses the file; a view transition let the hover-preload timer fetch the destination twice, so links to the destination hold their preload during the transition; the freeze helper queued engine commands faster than the engine applied them until it refused them as `engine-busy`, so it sends one command at a time and waits for their publications |
| B | Source warnings say what they mean across the control plane | CODE | D (`local-collectors/src/metric-validation.ts`) | MERGED to main as #134 (`e30f394b`, 2026-12-06); EXECUTED 2026-12-06 on branch `fix/source-warnings-say-what-they-mean` (`9216f5d6`..`4e112d23`, merged with main at `abd8c3b1`) |
| C | Detail and quota reads past the history file budget | CODE | none | MERGED to main as #153 (`21c74376`, 2026-12-07), with plan 146 packets D, B and E: steps 1 and 2; step 3 was done by plan 146 packet E (plan execution note) |
| D | Codex loss warnings first; Codex and OpenCode format-drift counters | CODE | E (the Codex and OpenCode cache versions); B (`local-collectors/src/metric-validation.ts`) | MERGED to main as #222 (`825dad77`, 2026-12-10), with plan 146: step 1 (the Codex warning order), then steps 3, 4 and 6 (the Codex and OpenCode format-drift counters) on the answers to the step 2 and step 5 censuses (plan execution notes) |
| E | Price the Codex models the catalogue misses | DATA | D | MERGED to main as #168 (`085e7b36`, 2026-12-07); OD-1 answered (A). Left: step 3, the operator's before-and-after comparison on store copies after the merge |
| F | An older merge bundle cannot silently undo a retirement | CODE (OD-2 option B) | L (`sync/manual-transfer-model.ts`, `sync/manual-transfer.svelte` and their tests); G (`usage-engine-runtime/src/live.ts`, `live.test.ts`) | MERGED to main as #200 (`6cd46a76`, 2026-12-10); OD-2 answered (B): the merge preview, its confirmation and the import count the rows that become active again, and `/sync` names them before the Confirm button; the engine control protocol moved from 4 to 5 |
| G | Machine config: lock owner check, typed read, startup cleanup | CODE | F (`usage-engine-runtime/src/live.ts`, `live.test.ts`) | MERGED to main as #138 (`1695f484`, 2026-12-07); EXECUTED 2026-12-06 on `residuals-plan-159-g-i-j-m`: a stale config lock is removed only while its owner id is unchanged, a malformed or unsafe config read fails typed without quoting file content, and a start that fails config validation rejects with the startup error alone. #138 lists as still open: the shape defect of `parseAiUsageConfig`; #149 (`77518242`, 2026-12-07) fixed it: an unusable config is a typed failure |
| H | Unreadable delegation and review rows release their reservation | DATA (writes delegation and review rows), user-visible (release control for unreadable attempts) | none | MERGED to main as #140 (`51b2f1f8`, 2026-12-07); a follow-up as #205 (`c149a95d`, 2026-12-09): review launch, list and release answer what the store holds, and a failure keeps its cause |
| I | A failure during `once` is not called a startup failure | CODE | O (doc line) | MERGED to main as #138 (`1695f484`, 2026-12-07); EXECUTED 2026-12-06 on `residuals-plan-159-g-i-j-m`: a failure after `once` started is the third failure kind `command-failure`, which packet O documents |
| J | Sync the directory after the Skills write and the store directory creation | CODE | none | MERGED to main as #138 (`1695f484`, 2026-12-07); EXECUTED 2026-12-06 on `residuals-plan-159-g-i-j-m`: both steps (the Skills directory syncs and the store directory parent sync), and the engine lock's creation of the store directory is synced in this wave. #138 lists as still open: the `skill-markdown-io` recovery link and rename syncs, and the empty database file created without a directory sync; #149 (`77518242`, 2026-12-07) syncs the Skills folder before cleanup on every restoring path of `skill-markdown-io`, the recovery link among them, and does not name the other two. Of those two (execution note of 2026-12-11): the store directory is synced after the empty database file is created, as #238; #246 syncs the Skills directory after the claim rename, before advancing the journal |
| K | Failures carry their cause: git `stdio-held`, web RPC | CODE | none | MERGED to main as #155 (`d4f30d66`, 2026-12-07): git `stdio-held`, the caught cause on Session, Sync and Delegation RPC failures, one `web.unexpected-error` event for an `/rpc` failure before any procedure ran; step 4 with plan 137 D1 |
| L | One notation and truthful bars | CODE, user-visible | F (the `/sync` files) | MERGED to main (the first steps; step 2, the Work Timeline states the history entries it could not read; step 3's size notation, `fmtBytes`, KB to TB) as #155 (`d4f30d66`, 2026-12-07), #218 (`76c5a260`, 2026-12-10) and #227 (`4f2b98a2`, 2026-12-10); the compact Work row keeps its short age by operator decision (2026-12-13) |
| M | Hermetic CLI integration tests; drop the dead dev-watch list | CODE | none | MERGED to main as #138 (`1695f484`, 2026-12-07); EXECUTED 2026-12-06 on `residuals-plan-159-g-i-j-m`: the CLI integration tests run on the sandbox PATH only, and the engine dev task's dead watch inputs are dropped |
| N | OpenCode and Cursor shape samples | CODE, operator review | none | MERGED to main (steps 1 and 2, the tool `tools/harness-database-shapes.ts`) as #186 (`d0679fc0`, 2026-12-07); left: the samples, none committed from a real history, which wait for the operator's review |
| O | Documents in phase with waves A and B | docs | I | MERGED to main as #138 (`1695f484`, 2026-12-07); EXECUTED 2026-12-06 on `residuals-plan-159-g-i-j-m`: five commits `875e034a` to `ee67f770`, merged in `398e8f17`, corrected against this branch in `f6cb1519` |

B, C, D, G, H, I, J, K, M and N may run in parallel, except the pairs
named below. F or L may join them, but not both at once: F and L both edit
`sync/manual-transfer-model.ts`, `sync/manual-transfer.svelte` and their
tests, so L runs after F (or alone when F is not executed). F also edits
`usage-engine-runtime/src/live.ts` and `live.test.ts`, which G edits, so F
and G run one after the other, in either order. B and D both edit
`local-collectors/src/metric-validation.ts`, so they also run one after
the other, in either order. E follows D (the
Codex and OpenCode cache constants). O follows I (it documents I's new value).
**DATA** means
the packet changes stored rows or merge rules: per the operator answers of
2026-12-06 it waits for the operator's merge, and the real-store comparison
after it waits for the operator's go-ahead. E and H are DATA. E re-costs
stored usage rows. H changes no usage row and no merge rule, but on the first
start that finds an unreadable live delegation or review row it writes
`released_at`, the release evidence and `updated_at` on that row, which
today's code never writes for it: a stored-row change, so H waits for the
operator's merge like E. D raises two disposable cache versions and must
leave every stored row byte-identical (its done criteria check that).

## Operator decisions

Each has a recommended default. An executor applies the default when the
operator answers sections of `plans/README.md` give no other answer.

### OD-1 (packet E): which price source for `gpt-6.2-sol`, and `codex-auto-review`

The catalogue holds published first-party rates with the date and page they
were checked on (`pricing.ts:24-30`). An agent must not invent a rate.

- **(A, recommended)** The executor reads the provider's public pricing page
  once (read-only, one URL, the same page `pricing.ts:29-30` cites), adds the
  Standard short-context rates of `gpt-6.2-sol` with a "checked <date> at
  <url>" comment, and leaves `codex-auto-review` unpriced with a comment saying
  it is an internal review model with no published rate. Changes: E runs as
  written. Needs network for that single page.
- **(B)** The operator supplies the rates in chat; the executor does not use
  the network. Changes: step E1 uses the operator's figures and source.
- **(C)** Leave both unpriced. Changes: E is not executed; record it as
  REJECTED in the status row.

Human input is required because the packet changes stored costs on the real
store (Codex rows are re-collected with a cost), and because it needs network
outside the Bun cache.

### OD-2 (packet F): what to do about an older bundle that undoes a retirement

- **(A)** Order imports by each origin machine's bundle `generatedAt`: a stored
  per-origin watermark refuses a row older than the last merged bundle. Needs
  a usage schema change and a migration: hard to reverse, a DATA plan of its
  own, not built here.
- **(B, recommended)** Keep the merge rule and make the rollback visible: the
  preview and the import report `reactivated`, the part of `updated` whose
  stored row was retired or superseded, and `/sync` names it before
  confirmation. No schema change, no row changes. Changes: F runs as written.
- **(C)** Leave the known limit as documented. Changes: F is not executed;
  record it as REJECTED.

Human input is required because A is a schema decision and B changes what the
`/sync` confirmation screen says.

Not a new decision: packet N's samples are reviewed by the operator before they
are committed, under the 2026-12-05 answer for plan 142 (OD-1 (a)).

## Design decisions (binding on the executor)

1. **Warnings cross the control plane as code-owned sentences (B).** ADR 0009
   forbids report data on the control plane; a warning is source health, and
   it already crosses as a closed code plus validated integer counts
   (`source-warnings.ts:16-30`, `LocalHistoryWarning.rejectedRecords` comment
   at `packages/local-machine/src/errors.ts:17-19`). The engine therefore owns
   one table, keyed by warning code, that builds each published sentence from
   the source label and validated integers only. The collector's own message
   (which may hold a path, a SQL text or a record type name) never crosses; it
   stays in the local message and the wide event. One new integer joins
   `rejectedRecords`: `withheldSessions`. Unknown record type names stay local:
   they are strings read from history files.
2. **Loss first, everywhere (D).** A collector orders its warnings: what it
   could not read or left out, then lower bounds, then usage validation, then
   skill-only warnings, then informational counts, as Claude does
   (`claude.ts:784-808`, ADR 0095). The cap then drops the least important.
3. **Codex drift is read from the line prefix, not by parsing (D).** The
   Codex reader skips most lines without a JSON parse on purpose
   (`internal/codex-history.ts:695-704`). Codex writes the record type as the
   second key of every line (`{"timestamp":"…","type":"<t>",…`), so one
   anchored regular expression over the 300-character prefix the reader
   already takes (`:668`) reads it at no parse cost. Only a line the reader
   ignores counts: one the prefix gate drops without a parse (`:695-704`)
   and that is not a skill-catalogue line, and whose prefix either carries a
   type outside the known set or does not match the layout. The gate is a
   substring test, not a key-order test, so a line it admits (a `token_count`
   line with reordered keys, or an unknown type whose prefix holds
   `token_count`) is parsed and collected as today and is never counted: the
   warning's "Ignored … nothing collected depends on them"
   (`metric-validation.ts:162`) then stays true for every counted line. A
   counted line whose layout does not match has no type name, and it may be
   of a known type (a dropped `response_item` with reordered keys), so the
   builder's "of a type this reader does not know (…)" would misname it and,
   with drift lines only, print empty parentheses. D therefore rewords that
   one message line: "Ignored N <harness> history record(s) of a type or
   layout this reader does not recognize (types: a, b); nothing collected
   depends on them.", with the "(types: …)" part left out when no name was
   kept. The code, the fields and the count stay; Claude's message takes the
   same wording, which stays true for it (it counts unknown types only).
   The control plane publishes packet B's table sentence for this code, not
   the local message, so B's sentence says "of a type or layout it does not
   recognize" too. A
   wholesale key reorder still shows, as a large count of dropped lines.
   Step D2 measures the layout on real history before this is built.
4. **OpenCode drift is one grouped count per read (D).** `GROUP BY type` over
   `session_message`, and `GROUP BY json_extract(data, '$.role')` over the
   legacy `message`, the design plan 130 named. The known lists come from step
   D4's census. Cursor gets no counter: its CSV reader already fails on a
   missing header (`collectors/cursor-csv.ts:175-180`), and its database read
   selects user bubbles in SQL (`collectors/cursor.ts:54`), so a type count
   would scan every bubble value, the cost that filter exists to avoid.
5. **The detail search uses the walk's completeness bound (C).** Finding one
   transcript by name keeps nothing per entry, so the 50,000-file collection
   budget does not apply to it. It is bounded by `HISTORY_SCAN_MAX_VISITED_FILES`
   (1,000,000, `history-budgets.ts:16`), the bound `walkNewestFiles` already
   uses, and it still fails typed past that.
6. **A stale lock is removed only if it is still the lock that was judged
   stale (G).** Removal re-reads the lock synchronously and unlinks only when
   the file identity and the owner id (or, for a lock without readable
   metadata, its size and mtime) still match what the judgement read, with
   only synchronous calls between that re-read and the unlink. This narrows
   R6; it does not close it, and it is not the window `withConfigFileLock`
   documents (`machine-config.ts:189-195`, which needs a fresh lock to expire
   during a stall of over a minute). The residual: writers B and C both judge
   the same already expired lock X stale; between B's re-read and B's unlink,
   C unlinks X and creates Y; B then unlinks Y. Today that happens whenever C
   recreates the lock on X's inode anywhere between B's judgement and B's
   unlink; after G it needs C's unlink and exclusive create to land inside
   B's few synchronous microseconds. Its outcome is unchanged: usually C's
   `assertLockHeld` throws `ConfigLockLostError` (a visible, typed failure),
   rarely one config update is lost. That residual is accepted and recorded
   in the comment above `removeConfigLockIfUnchanged`; closing it needs
   cross-process exclusion around reclamation. A rename-based protocol was
   considered and rejected: putting back a live lock renamed by mistake is
   itself racy.
7. **No worker can exist without a machine (G).** Workers start only after
   the machine is set, so `quiesceStore` skips the review-attempt and
   delegation shutdowns when it was never set, instead of catching their
   failure.
8. **Unreadable live rows are released from their columns (H).** A
   delegation job's release needs only `job_id`, `launch_marker`, `state` and
   `released_at`; a review attempt's needs `attempt_id`, `executor_harness`,
   `launch_session_id`, `state`, `released_at` and `ended_at` (review attempts
   have no `launch_marker` column, `review-attempt-store.ts:245-251`; `ended_at`
   is the `lostAt` a held reservation's refusal names, `review-attempts.ts:275`).
   All are plain columns. The queries return those columns for the rows they
   skip, beside the parsed rows. A plain column is not a validated one (a
   review attempt's `attempt_id`, `ended_at`, `released_at` and
   `launch_session_id`, `review-attempt-schema.ts:15,32,48,47`, and a job's
   `job_id`, `launch_marker` and `released_at`, `delegation-schema.ts:41,74,84`,
   are TEXT with no CHECK), and a
   raw value that reaches a consumer breaks it: a control character in
   `ended_at` copied into the `attempt-unresolved` refusal makes the refusal
   row fail its own re-read (`optionalText` with `isRenderableMultilineText`,
   `report-core/src/work-attempts.ts:611-615`, `:180`), so the launch errors
   instead of being refused. **Rule: no raw value of an unreadable row leaves
   the store read that builds its tuple.** It is applied once, where the store builds the tuple of
   a skipped row, by one function per family exported beside its parser
   (packet H step 1), so every consumer receives values that already satisfy
   the parser's contract. Each field is either accepted by the check the
   parser applies to the same field of a readable row, or replaced by `null`,
   or the whole row is left out of the tuple list (it is still counted in
   `skipped`):
   - review attempt (`parseReviewAttempt`, `report-core/src/work-attempts.ts:903`):
     `attemptId` must pass the id check `isBoundedText(…, REVIEW_ATTEMPT_BOUNDS.maxId)`
     (`:952`), else the row is left out; `state` must be one of
     `REVIEW_ATTEMPT_STATES` (`:957`), else the row is left out;
     `releasedAt` goes through the canonical timestamp check `optionalInstant`
     (`:909`, `:617-623`, built on `normalizeIsoTimestamp`), SQL `NULL` stays
     `null`, and a non-null value that fails leaves the row out; a non-null
     `releasedAt` that passes still leaves the row out when `state` is not
     `lost`, the parser's own row check (`:922-923`);
     `executorHarness` must be one of `EXECUTOR_HARNESSES` (`:956`), else
     `null`; `launchSessionId` must pass the UUID test (`:913-914`) and is
     `null` when it fails or when `executorHarness` is `null`; `endedAt` goes
     through `optionalInstant` (`:931`) and is `null` when it fails;
   - delegation job (`parseDelegationJob`, `report-core/src/delegation-job.ts:544`):
     `jobId` must pass `isLineText(…, DELEGATION_JOB_BOUNDS.maxIdCharacters)`
     (`:621`), else the row is left out; `state` must be one of
     `DELEGATION_JOB_STATES` (`:549`), else the row is left out; `releasedAt`
     goes through the parser's `optionalInstant` (`:565`, `:129-135`), SQL
     `NULL` stays `null`, and a non-null value that fails leaves the row out;
     a non-null `releasedAt` that passes still leaves the row out when
     `state` is not `lost`, the parser's own row check (`:630-631`);
     `launchMarker` goes through `optionalLine` with
     `DELEGATION_JOB_BOUNDS.maxIdCharacters` (`:576`) and is `null` when it
     fails.
   A timestamp that passes is carried as the parser carries it, normalized to
   its canonical instant. Leaving out a row whose state or release instant
   fails changes no reservation compared with today: by the store's own reserving predicate
   (`RESERVING_SQL`, `review-attempt-schema.ts:8-9`, `delegation-schema.ts:23`)
   a state outside the list reserves nothing (and the `state` column's CHECK
   forbids it), and neither does a `lost` row with a non-null `released_at`,
   nor a terminal row other than `lost`.
   A live row with a non-null `released_at` (valid or not; a valid one is
   left out by the row check above, an invalid one by the field check)
   still reserves by SQL, but startup marks it lost by SQL, without a scan and
   whatever H does (`markDelegationJobsLost` and `markReviewAttemptsLost` select
   live rows by state and leave `released_at` as stored,
   `delegation-store.ts:862-870`, `review-attempt-store.ts:573-581`), after
   which it reserves nothing. That frees its target without release evidence
   while its worker may still run, for a Codex attempt too: a defect of
   today's startup marking that H neither causes nor closes, named as a
   residual of the packet (keeping the reservation would mean changing how
   startup marks a live row, which H does not). A
   row whose id fails is left out because the id is the key every consumer
   names it by (the refusal text, the release command, the list) and a
   value the parser's id check refuses cannot be carried safely; it stays
   reserved and is a residual of the packet. The rule covers the tuple read
   only. One other store read names reserving rows by raw columns and is
   outside H: the shared reservation admission. `readReviewReservationHolders`
   (`packages/usage-store/src/review-reservations.ts:185`) selects every
   reserving row of both families by SQL and copies `attempt_id` / `job_id`
   into `holder.id` as stored (`:203`, `:223`); `holderLabel` (`:233-234`),
   `describeReviewReservation` (`:256`) and the `pool-busy` text (`:284`,
   `:329`) print it (and a legacy row's `checkout_path` and a job's
   `pool_id`); the review launch writes that text into its refusal row's
   `failure_reason` (`review-attempts.ts:596-597`, `refuse` at `:509`). So a
   reserving row whose id holds a C0 or C1 control other than TAB, LF or CR,
   inside the first 512 characters of that text (the store cuts the reason
   there before the insert, `review-attempt-store.ts:513`, `:358-359`), makes
   every launch it reserves against (same target, or same pool while the
   pool is full) fail with a storage failure instead of being refused
   (`review-attempt-store.ts:518-521`, `:529`): the re-read
   allows TAB, LF and CR in a reason (`isRenderableMultilineText`,
   `report-core/src/work-attempts.ts:180`) and refuses every other control.
   A refusal by the shared admission over an id that fails otherwise (TAB,
   line break, blank, over its bound) parses. This is true
   today, for readable and unreadable rows alike (a readable row's id passes
   the check, so in practice only an unreadable one), and H does not change
   it: the admission is shared by both families and its holder type reaches
   the delegation start result (`delegation-store.ts:739`) and the
   qualification (`delegation.ts:659`, `:675`), so cleaning it is a change of
   its own, not part of releasing unreadable rows. It is named as a residual
   of the packet, with the row whose id fails. Separately, and unchanged by
   H, a launch that passes the runtime admission and reaches the insert of
   its requested row fails in `requestReviewAttempt` when its idempotency
   key matches an unreadable reserving row: that lookup runs before the
   store's holder check (`review-attempt-store.ts:450-460`). A scan key
   that fails is `null`, so the row is never scanned and stays reserved:
   the process scanner matches the key as a substring of
   each command line (`review-attempts-process.ts:149-170`), so a damaged key
   would read as "process absent" while the worker runs. Recovery, settlement
   and the operator release command then apply to them exactly the rule they
   apply to a parsed row: a job is scanned by its launch marker; a review
   attempt is scanned by its launch session id only when its harness is not
   `codex` (`review-attempts.ts:703`, `:282`, `:816`), so an unreadable Codex
   attempt, like a readable one, has no process evidence, stays reserved by
   recovery and settlement, and is freed only by the operator's
   `release-review-reservation` (`review-attempts.ts:791-834`, recorded as
   `operator-declared-ended`). That command looks the attempt up among the
   parsed rows only (`:803-809`) and answers `not-held` for an unreadable one
   today, so H extends it to the unreadable rows. The operator reaches that
   command only through the "Declare the review ended" button of the Work
   attempts list, which today draws only parsed rows; H lists the unreadable
   attempts there too (attempt id, state, `endedAt`, whether the reservation
   is held) with the same button. A CLI command taking an attempt id was
   considered and rejected as the larger change: it adds a command surface
   the release does not have today, the operator would still need a way to
   learn the id, and the refusal text already sends the operator to "that
   attempt in the Work view" (`report-core/src/work-attempts.ts:1051-1066`).
   Delegation jobs have no
   operator release command (the control contract has only
   `release-review-reservation`); a job whose marker is missing or fails its
   bound stays held exactly as a parsed job without a marker does today.
   Failing the whole read
   (`corrupt`) was rejected: one bad row would stop all delegation, the
   retroactive-brick pitfall schema hardening already caused once.
9. **One diagnostic line, one more value (I).** `usage-engine startupFailureKind=…`
   is the machine-readable line the upgrade doc teaches
   (`docs/local-store-upgrade.md:604-625`). A failure after `runtime.start()`
   resolved prints `startupFailureKind=command-failure`, with `startupReason=`
   from the same closed store reason list. Keeping one key keeps every reader's
   single match; a second line format was rejected.
10. **Directory sync uses the helpers each package already has (J).** Skills
    gets a small `syncDirectory` beside `atomicWriteFile` (the package does not
    depend on `local-machine`); the usage store reuses
    `syncParentsOfCreatedDirectories` from its own `backup.ts`. The collector
    caches (`local-collectors/src/private-storage.ts`) get none: see "Findings
    re-checked and dropped".
11. **One notation (L).** Plan 134 design decision 9 already chose the shared
    notation of `apps/web/src/lib/foundation/presentation/format.ts`. Durations
    use `fmtMeasuredDuration`/`fmtDuration`, ages `fmtAge`, sizes `fmtBytes`.
    `fmtBytes` grows to the multi-unit scale (KB, MB, GB, TB, one decimal with
    a trailing `.0` dropped, as it formats KB today) and `formatTransferBytes`
    is deleted. `threadAge` is deleted in favour of `fmtAge` (weeks become
    days, "12 min" becomes "12m ago").
12. **The web RPC rule (K).** Every `errors.<Code>(...)` built inside a
    `catch (error)` passes `cause: error`, as `report.ts:131-134` does. A code
    built from a typed outcome (a `DelegationFailure`, a `result.error.reason`,
    a demo refusal) has no exception to carry and is left alone.

## Findings re-checked and dropped

- **NUM-02, an export row whose input is no longer read or has changed**: by
  design. Plan 158 keeps a row whose turns are no longer read active
  (`plans/158-cursor-turns-counted-once-across-export-and-session-rows.md:58-59`);
  superseding it would hide usage nobody can prove is counted elsewhere.
- **NUM-02, more than 64 inputs, inputs whose mtimes do not follow staging
  order, rows built under other composer windows**: these limit ADR 0098's
  prefix rebuild (`collectors/cursor.ts:747-777`). Plan 158 decides rows by
  their recorded turns, and rows stored before it by the exact-aggregate
  interval rule (operator answer 2026-12-06, decision 1), neither of which
  orders by mtime or caps inputs. Removing ADR 0098's rebuild is a plan 158
  maintenance note (`:1279-1281`).
- **NUM-02, rows on another machine**: plan 158 decision 3 (packet D on the
  machine that collected the rows) owns them.
- **PERF-08, shard or cache lever for the browser CI**: plan 140 F1 measured
  both below their thresholds (`.agent-memory` executor report; `plans/README.md`
  row 140). No defect; reopen only on a new measurement.
- **Projection mismatch mapped to `corrupt`, not `revision-unavailable`**:
  kept by plan 133 packet E with a reason (`plans/133-store-backup-and-durable-writes.md:935-944`:
  Work fact sources read `revision-unavailable` as "no served inputs" and would
  seed pull-request threads without declarations). The engine rebuilds a
  revision whose validation fails at its next publication
  (`packages/usage-store/src/served-report-store.ts:1327-1347`), the first of
  which runs at startup, so readers see `corrupt` only between an upgrade and
  that publication.
- **A pre-migration copy left without a manifest after a kill**: ADR 0094
  decision 9 accepts it (`docs/adr/0094-engine-owned-store-backup-and-pre-migration-snapshot.md:114-126`).
  The window is the milliseconds between the rename and the manifest, and the
  copy was verified with `quick_check` before the rename (`backup.ts:281`,
  ADR 0094 decision 6), so it is a complete snapshot without its marker.
  A kill before the rename leaves instead the empty file that reserved the
  name (`backup.ts:241-273`), which is not a snapshot. Packet O tells the
  operator how to tell the two apart.
- **No `fsync` in `local-collectors/src/private-storage.ts`**: it writes the
  collector caches only. Both readers return "no cache" on any failure
  (`collector-cache.ts:378-388`, `collectors/claude-cache.ts:110-114`), so a
  torn cache costs one re-parse; a sync per cache write would cost on every pass.
- **`source-control.ts` at exactly 1,000 lines**: not a defect; plan 145 edits
  the file and must split it. No packet here touches it.
- **Plan 132's multi-worker waiter races** (a refused wake after the retry
  budget; a publish recorded between transition and admission): the engine
  runs `workerCount: 1` (`packages/usage-engine-runtime/src/live.ts:172`), so
  production cannot reach them.
- **Dangling `node_modules/@ai-usage` links** (plan 140 K44 follow-up):
  `node_modules` is disposable and `check-workspace-root.ts` ignores extra
  links by design.
- **Stale rows of `plans/README.md` and the 0096/0099 note in
  `docs/adr/README.md`**: the change that recorded the 2026-12-06 operator answers owns them.
  Packet O only checks they were done.
- **A stderr line for paused sources on every quota refresh** (plan 134
  executor note): the consequence of answer 134 option A, which the operator
  chose knowing the timer journal reads it.
- **Out of scope by assignment**: the darwin visual reference (needs the other
  machine), and what plan 158 leaves active by design.

## Operator steps outside the packets

- **The origin machine's degraded copy of the restored peer row.** The row
  restored on 2026-12-05 was degraded on the other machine before plan 129's
  guard existed; that machine's own store still holds the degraded copy, and
  no bundle from this machine can repair a row of the other machine's own
  origin. It needs the same one-row restore, run on that machine with its own
  backup first. Nothing in this repository can do it; record it in the plan
  159 status row until the operator has done it.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Format and autofix before committing | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0, "Checked <N> files" with N > 1,000 |
| Lint (Biome restriction and repository checkers) | `bun run lint` | exit 0 |
| Typecheck (includes `check:effect`) | `bun run typecheck` | exit 0 |
| All unit tests | `bun run test` | exit 0 |
| Broad gate | `bun run verify` | exit 0 |
| One package's test file | `cd <package> && bun test src/<file>.test.ts` | pass |
| One web unit test | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun test <path>` | pass |
| One tools test | `bun test tools/<file>.test.ts` | pass |
| One dev browser spec | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun --bun playwright test e2e/<spec>.ts` | pass |
| Production browser suite | `bun run build && bun run test:e2e-production` | exit 0 |

Package `test` scripts run `bun test --parallel` in `usage-engine-runtime`,
`apps/usage-engine` and `local-collectors`, plain `bun test` elsewhere. Browser
suites bind fixed ports shared by every worktree: never run two at once (the
campaign serialises them with `flock /tmp/claude-1000/ai-usage-e2e.lock`).
Agent shells may lack `node`: put a `node` symlink to `bun` on `PATH` rather
than skipping hooks. Gates inside `.claude/worktrees/*` are not trustworthy;
use a worktree outside `.claude/`.

## Git workflow

- One branch per packet, or one branch for the plan with one commit per packet
  when the orchestrator says so. Names: `fix/source-warning-sentences` (B),
  `fix/detail-read-past-file-budget` (C), `feat/codex-opencode-drift-counters`
  (D), `fix/price-missing-codex-models` (E), `feat/merge-preview-reactivated`
  (F), `fix/machine-config-lock-and-read` (G), `fix/release-unreadable-reservations`
  (H), `fix/once-command-failure-kind` (I), `fix/directory-sync-after-write`
  (J), `fix/failures-carry-their-cause` (K), `fix/one-notation-truthful-bars`
  (L), `test/hermetic-cli-and-dead-watch-list` (M), `test/opencode-cursor-shape-samples`
  (N), `docs/waves-a-b-in-phase` (O).
- Conventional commits like the log, for example
  `fix(usage-engine-runtime): publish warning sentences from a code-owned table`.
- Stage explicit paths only; never `git add -A`. Run `bun x ultracite fix` on
  the touched files first. No AI or tool attribution anywhere. Commit, push and
  open pull requests only as the orchestrator or operator allows.

## Constraints every packet respects

- Two planes (ADR 0009): only `apps/usage-engine` opens the usage store
  read-write; nothing on the control plane carries report data.
- Disposable fixtures only. Nothing opens `$HOME/.config/ai-usage` read-write.
  Counting steps (D2, D4, E0) follow the 2026-12-05 "Operator counts" answer:
  harness history metadata and `VACUUM INTO` copies in an owner-only scratch
  directory; only counts, distributions and field names are reported; copies
  are deleted after use. A counting script keeps only the structural field it
  counts (a record type, a role, a model name) and never prints, stores or
  logs message content.
- Effect code: typed errors, no silent fallback. Non-test files stay under
  1,000 lines and cognitive complexity 20; no new `legacy, plan 127`
  suppression; remove one when your change removes its cause.
- Tests assert through a model, store, HTTP, process or browser seam, never by
  reading source text. No `.only`/`.skip`. A test that fixes a defect is seen
  failing before the fix.
- Every packet but E leaves stored usage rows unchanged; every packet but E
  and H leaves every stored row unchanged.

---

## Packet A: Remove the cause of three unstable browser checks (MERGED as #142)

Started first, on 2026-12-06, on its own branch
(`fix-unstable-browser-tests`), under the rules below. Recorded here so the
plan owns it; do not start
it again. When that branch merges, record its result in this plan's status row.

### Current state

1. `apps/web/e2e/production-localhost-mutation.scale.ts`, "exports the current
   machine from a tab opened at localhost": the fetch of
   `/api/manual-merge/download` ended with `net::ERR_ABORTED`. It failed the
   CI run of `9d5251a5` on `main`, a documentation-only commit.
2. `apps/web/e2e/svelte-shell.spec.ts:498`, "reuses one browser cache across
   Skills children and Report Skills Sync navigation": `routeData` was 4 where
   3 was expected, under load.
3. F-3: `engine-busy` 409 answers in the campaign-continuity step of
   `test:e2e-production`. The plan 142 executor saw
   `session-detail-integration.scale.ts` fail 4 of 13 with 409 `engine-busy`
   (the command coordinator's queue depth and its identity cache at
   `MAX_COMMAND_IDENTITIES = 256`), identically on the untouched base.

### Rules of the packet

State the mechanism before changing anything (read-only `gh run view
--log-failed`, local reproduction under the e2e lock, `taskset -c 0-3` if
needed). A fix removes the cause: a missing await or readiness barrier, a race
in the test's own setup, or a real race in the product (fixed test-first).
Retries, sleeps, longer timeouts and `.skip` are not fixes. A failure not
reproduced after an honest effort is reported with what was ruled out and left
as it is.

### Done criteria

- [ ] The packet report states a mechanism and a fix (or what was ruled
  out) for each of the three.
- [ ] `bun run build && bun run test:e2e-production` → exit 0, and the dev spec
  of item 2 passes repeated under CPU restriction.

---

## Packet B: Source warnings say what they mean across the control plane

### Current state

- `packages/local-machine/src/errors.ts:10-21`: `LocalHistoryWarning` carries
  `operation`, `message` (local, may hold a path or SQL), optional `path`,
  `sql`, `rejectedRecords`, `affectedSessions`, `lastObservedAt`.
- `packages/local-collectors/src/metric-validation.ts`: one builder per code.
  The withheld-session count exists only inside the local message
  (`withheldSessionsSentence`, `:78-81`, used by `unreadableHistoryFileWarning`
  `:89-107` and `omittedHistoryFilesWarning` `:115-129`). Other codes:
  `metricValidation`, `skillObservationValidation`, `oversizedHistoryLine`,
  `malformedHistoryLine`, `historyRecordBudget` (`:136-147`),
  `unrecognizedRecordType` (`:153-165`), `unlistedHistoryDirectory`
  (`:172-181`, no count), `<harness>.threadMetadata` (`:188-193`, no count),
  `deferredUsageOwnership` (`:199-208`), `skillObservationTruncated`
  (`:215-219`, no count).
- `packages/usage-engine-runtime/src/source-warnings.ts:34-67`
  (`sanitizeSourceWarnings`): keeps `metricValidation` as a dated sentence; for
  every other code it publishes `${label} rejected N local records as
  incomplete or malformed.` or `${label} completed with an incomplete or
  rejected local record.` So `historyFileBudget` ("older files were left out")
  and `unrecognizedRecordType` ("nothing collected depends on them") both read
  as malformed records, and "held back" and "lower bound" never appear.
  Callers: `source-adapters.ts:839-844`, `:1008`, `:1089`.
- Codes outside `metric-validation.ts` reach the same fallback:
  the engine's own `rowRetirement.emittedAndRetired`,
  `rowRetirement.storeRefused` (`source-adapters.ts:639,641`),
  `rowSupersession.storeRefused` (`:679`) and
  `claudeDesktopSessions.storeRefused` (`:1078`), all with
  `rejectedRecords`; Claude's `claude.lineage-partial`,
  `claude.lineage-unresolved`, `claude.lineage-conflict`
  (`collectors/claude.ts:557-573`, `affectedSessions` only) and
  `claude.settings` (`:249`, `:271`, no count, appended by the engine as
  `retentionWarnings`, `source-adapters.ts:804-807`); Cursor's
  `cursor.workspaceStorage` (`collectors/cursor.ts:261`), `cursorCsv.input`
  (`collectors/cursor-csv.ts:89,96-101`), `cursorCsv.deferred`
  (`cursor.ts:669`, `:813-817`) and `cursorCsv.supersessionSkipped`
  (`:668`, `:730-733`), none with a count. So a store refusing five
  retirements publishes "<label> rejected 5 local records as incomplete or
  malformed". The remaining warnings are built from a `LocalHistoryError`
  (`localHistoryWarningFromError`, 14 call sites in `local-collectors/src`)
  and carry that error's operation, an open set of read failures.
- The cap keeps the first eight warnings in caller order
  (`source-warnings.ts:39`), and the engine appends its own warnings after
  the collector's (`source-adapters.ts:839-844`): a collector that emits
  eight warnings pushes out a store refusal or the Claude retention warning.
- Published messages are cut to `sourceControlBounds.maxMessageLength` (240,
  `packages/report-core/src/source-control.ts:439`, applied in
  `source-control-state.ts:256-262`).
- Tests: `packages/usage-engine-runtime/src/source-warnings.test.ts` (four
  cases, `:6`, `:30`, `:58`, `:72`).

### Scope

- `packages/local-machine/src/errors.ts` (one optional field)
- `packages/local-collectors/src/metric-validation.ts` (set the field)
- `packages/usage-engine-runtime/src/source-warnings.ts` and its test
- the collector tests that assert a published message, if any break
  (`rg -n "incomplete or malformed" packages apps --glob '*.test.ts'`)
- Out of scope: the collectors' local messages (packet D rewords the one of
  `unrecognizedHistoryRecordWarning` in the same file, so B and D run one
  after the other, in either order; B's published `unrecognizedRecordType`
  sentence in step 3 uses the same "type or layout" wording), `codex.ts`
  (packet D), the web
  (it already renders `warning.message`).

### Steps

1. **Field.** Add `readonly withheldSessions?: number;` to
   `LocalHistoryWarning` with a comment like the `rejectedRecords` one: a
   count, never local detail. Set it in `unreadableHistoryFileWarning` and
   `omittedHistoryFilesWarning` when the count is above zero. Add it to
   `SanitizableSourceWarning`.
2. **Tests first.** In `source-warnings.test.ts`, add one case per code below:
   given a warning with that `operation`, a `rejectedRecords` count, and a
   `message`, `path` and `sql` holding a fake path such as `/private/x.jsonl`
   and a SQL text, the published message equals the literal sentence of the
   table and contains none of those strings (the three lineage codes carry
   `affectedSessions` instead of `rejectedRecords`; the no-count codes carry
   neither). Add: a `withheldSessions` that is
   negative, fractional, zero or above `1_000_000` publishes the sentence
   without its withheld part; a code missing from the table keeps today's
   fallback; every table sentence with the longest source label
   (the `label` values of the source catalogue,
   `packages/report-core/src/source-control.ts:60-185`) and seven-digit counts fits in 240 characters. **Verify**:
   `cd packages/usage-engine-runtime && bun test src/source-warnings.test.ts`
   → the new cases fail.
3. **Table.** In `source-warnings.ts`, replace the fallback branch with a
   lookup in one `const` table keyed by code (a `<harness>.threadMetadata`
   code matches by its `.threadMetadata` suffix). `n` is the validated
   `rejectedRecords`, `w` the validated `withheldSessions` (same bounds as
   `rejectedRecordDescription`). A code that needs `n` and lacks a valid one
   uses the fallback. Sentences (binding wording; `(s)` as the collectors
   write it):
   - `unreadableHistoryFile`: `{label} could not read {n} history file(s); their sessions are missing from this pass.` + (w) ` {w} session(s) were held back and keep their stored rows.`
   - `historyFileBudget`: `{label} read its most recently changed history files; {n} older file(s) were left out this pass and their sessions keep their stored rows.` + (w) the same withheld sentence
   - `historyRecordBudget`: `{label}: {n} history file(s) exceed the record budget; their sessions are lower bounds.`
   - `oversizedHistoryLine`: `{label} dropped {n} oversized history record(s); the affected sessions are lower bounds.`
   - `malformedHistoryLine`: `{label} dropped {n} unreadable history record(s); the affected sessions are lower bounds.`
   - `deferredUsageOwnership`: `{label} held back {n} child session(s) until their parent history can be read.`
   - `unrecognizedRecordType`: `{label} ignored {n} history record(s) of a type or layout it does not recognize; nothing collected depends on them.` (packet D also counts, under this code, Codex lines of a known type whose layout does not match, design decision 3, so the sentence names the layout too; D's wording decision governs it)
   - `skillObservationValidation`: `{label} rejected {n} malformed skill observation record(s); usage is unaffected.`
   - `skillObservationTruncated` (no count): `{label} read only part of the skill observations; their count is a lower bound.`
   - `unlistedHistoryDirectory` (no count): `{label} could not list one history directory; the sessions there are missing from this pass.`
   - `*.threadMetadata` (no count): `{label} could not read its thread metadata; parent, model, origin and title are missing this pass.`
   - `rowRetirement.emittedAndRetired`: `{label} both collected and retired {n} session(s) in one pass; they stay active.`
   - `rowRetirement.storeRefused`: `The usage store refused to retire {n} {label} session(s); they stay active.`
   - `rowSupersession.storeRefused`: `The usage store refused {n} {label} row replacement(s); the older rows stay active.`
   - `claudeDesktopSessions.storeRefused`: `The usage store refused {n} {label} record(s); they are missing from this pass.`
   - `claude.lineage-partial` (`a` = validated `affectedSessions`): `{label}: {a} session(s) have incomplete launch evidence; related sessions may be unlinked.`
   - `claude.lineage-unresolved` (`a`): `{label}: {a} session link(s) name a session absent from collected history; related work may be missing.`
   - `claude.lineage-conflict` (`a`): `{label}: {a} session(s) have conflicting lineage evidence; no ambiguous parent is added.`
   - `claude.settings` (no count): `{label} history may be deleted by Claude Code's transcript retention; check cleanupPeriodDays in its settings.`
   - `cursor.workspaceStorage` (no count): `{label} read only part of the workspace storage; some sessions carry no project.`
   - `cursorCsv.input` (no count): `{label}: a configured usage export path does not exist.`
   - `cursorCsv.deferred` (no count): `{label} did not reconcile the usage export because the Cursor database could not be read.`
   - `cursorCsv.supersessionSkipped` (no count): `{label} skipped replacing export rows this pass; the older rows stay active.`
   - `metricValidation`: unchanged.
   `a` uses the same bounds as `n`; a lineage code without a valid `a` uses
   the fallback. Every other code (the error-derived read failures listed
   under "Current state", an open set) keeps the fallback: each is a failed
   read, which the fallback sentence describes. Before writing the table, run
   `rg -o -N "operation: ['\`][^'\`]+['\`]|_OPERATION = '[^']+'" packages/local-collectors/src packages/usage-engine-runtime/src/source-adapters.ts --glob '!*.test.ts'`;
   a fixed code it lists that is neither above nor a `LocalHistoryError`
   operation is a drift: give it a sentence in the same style and record it.
   **Verify**: same command → pass.
3b. **Engine warnings survive the cap (test first).** In
   `source-warnings.test.ts`: eight collector warnings followed by one
   `rowRetirement.storeRefused` publish the store refusal, and a
   `claude.settings` warning after eight collector warnings is published too.
   Then, in `sanitizeSourceWarnings`, before the cap, move the warnings whose
   code is `rowRetirement.emittedAndRetired`, `rowRetirement.storeRefused`,
   `rowSupersession.storeRefused`, `claudeDesktopSessions.storeRefused` or
   `claude.settings` ahead of the others with a stable partition (their own
   order and the collectors' order kept). The collectors' own order (packet D
   for Codex) decides what the cap drops among the rest. **Verify**: same
   command → pass.
4. **Callers.** `cd packages/local-collectors && bun test` and
   `cd packages/usage-engine-runtime && bun test --parallel` → pass; update a
   test that asserted the old generic sentence for one of these codes to the
   new literal.

### Done criteria

- [ ] `rg -n "as incomplete or malformed" packages/usage-engine-runtime/src/source-warnings.ts` → exactly one match (the fallback).
- [ ] The step 2 cases pass, including "no path, SQL or local message text in any published sentence".
- [ ] The step 3b cases pass: an engine-added warning is published after eight collector warnings.
- [ ] `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.

---

## Packet C: Detail and quota reads past the history file budget

### Current state

- `packages/local-machine/src/claude-session-analysis.ts:19-60`
  (`findClaudeTranscript`): a depth-first walk of the Claude projects tree
  that counts every directory entry and fails with
  `readClaudeSessionAnalysis.fileLimit` at `HISTORY_SCAN_MAX_FILES` (50,000,
  `history-budgets.ts:14`). It keeps only the paths whose name matches the
  wanted session id. Collection reads past 50,000 files since plan 130
  (`history-walk.ts:163-194`, `walkNewestFiles`), so a session collected from
  a large history can no longer open its detail.
- `packages/local-collectors/src/codex-quota-history.ts:411-416`: the backfill
  lists rollouts with `walkFiles`, strict at 50,000. Plan 146 step E3 switches
  it to the shared Codex listing and its done criterion is
  `rg -n "walkFiles\(" packages/local-collectors/src/codex-quota-history.ts` →
  no match (`plans/146-collection-seams.md:838`).
- Plan 146 packet A turns `claude-session-analysis.ts` into the Claude reading
  module; re-locate the search by its operation name `readClaudeSessionAnalysis.fileLimit`.

### Scope

- `packages/local-machine/src/claude-session-analysis.ts` (or the module plan
  146 moved the search into) and its test
- `packages/local-collectors/src/codex-quota-history.ts` and its test, only if
  step C3 finds `walkFiles` still there

### Steps

1. **Test first.** In `claude-session-analysis.test.ts`, build a memory or
   temporary-directory history with more entries than a small injected budget
   and the wanted transcript among the last ones visited; assert the detail
   resolves. Add a case past the completeness bound that fails with a typed
   `LocalHistoryError` whose operation names the visited-entry bound. Inject
   the budgets through an optional parameter of the search (default the
   constants), not a module mock. **Verify**: `cd packages/local-machine && bun test src/claude-session-analysis.test.ts`
   → the first case fails.
2. **Fix.** Count visited entries against `HISTORY_SCAN_MAX_VISITED_FILES`
   (design decision 5); rename the operation to
   `readClaudeSessionAnalysis.completenessLimit`. **Verify**: same command → pass.
3. **Quota backfill check.** `rg -n "walkFiles\(" packages/local-collectors/src/codex-quota-history.ts`.
   No match: record "done by plan 146 E" and stop here. A match: switch the
   listing to `walkNewestFiles` with the default budgets (the backfill reads
   from its window start, so the newest rollouts are the ones it needs), keep
   `resolveCodexRolloutFiles`, and add a test with a small injected budget
   where the rollouts past it are omitted and the batch still returns. **Verify**:
   `cd packages/local-collectors && bun test src/codex-quota-history.test.ts` → pass.

### Done criteria

- [ ] `rg -n "fileLimit" packages/local-machine/src/claude-session-analysis.ts` → no match.
- [ ] `rg -n "walkFiles\(" packages/local-collectors/src/codex-quota-history.ts` → no match.
- [ ] `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.

---

## Packet D: Codex loss warnings first; Codex and OpenCode format-drift counters

### Current state

- `packages/local-collectors/src/collectors/codex.ts:57-121`
  (`collectCodexResultWith`, exported with an injectable `read`): warnings at
  `:109-120` in the order given under R2.
- Codex parsing: `packages/local-machine/src/internal/codex-history.ts`
  `visit` (`:1660-1688`) takes `codexLinePrefix` (`:668`, first 300
  characters), drops lines the prefix gate rejects (`:695-704`) without a
  parse, and consults the top-level `type` only for `session_meta` and
  `turn_context` (`:1635-1641`). The parse result is cached in the disposable
  `codex-session-cache.sqlite` under `CODEX_SESSION_CACHE_VERSION = 30`
  (`packages/local-collectors/src/codex-history.ts:233`) and kept in the
  resident index of the incremental collector.
- Claude's counter, the model to follow: `CLAUDE_KNOWN_RECORD_TYPES`
  (`claude-session-facts.ts:74-114`), counted per file, at most eight type
  names kept (`claude-cache.ts:107`, `UNRECOGNIZED_TYPE_NAME`), emitted last
  through `unrecognizedHistoryRecordWarning` (`metric-validation.ts:153-165`).
- OpenCode: `packages/local-collectors/src/collectors/opencode.ts`, SQL at
  `:190-212` (legacy `message` keeps its role in `data`; `session_message`
  has a `type` column, and "synthetic and system inputs have their own
  `type`", `:202-203`); result and warnings at `:706-830`; disposable cache
  `OPENCODE_DB_CACHE_VERSION = 18` (`:148`). Test fixture builder:
  `packages/local-machine/src/testing/opencode-v2-database.ts`.

### Scope

- `packages/local-collectors/src/collectors/codex.ts`
- `packages/local-machine/src/internal/codex-history.ts` (or the Codex
  reading module plan 146 C1 created)
- `packages/local-collectors/src/codex-history.ts` (cache field and version)
- `packages/local-collectors/src/collectors/opencode.ts`
- `packages/local-collectors/src/collector-cache.ts` and
  `collector-cache.test.ts`: the OpenCode cache entry (`DbRowCacheEntry`,
  `:361-371`) and its warm-pass projection (`cachedDbCollection`, `:482-518`)
  name their fields one by one, so the two new counts are added, persisted
  and read back there
- tests: `packages/local-collectors/src/codex-history.test.ts`,
  `codex-incremental-collection.test.ts`, the OpenCode collector test
  (`rg -l "collectOpenCodeResult" packages/local-collectors/src --glob '*.test.ts'`),
  a new `packages/local-collectors/src/codex-collector-warnings.test.ts`
- `packages/local-collectors/src/metric-validation.ts`: the message line of
  `unrecognizedHistoryRecordWarning` only (`:162`, design decision 3).
  Packet B edits the same file (it sets a field on the builders), so B and D
  run one after the other, in either order.
- Out of scope: the rest of `metric-validation.ts` (packet B), Claude, Cursor.

### Steps

1. **Codex order (test first).** In the new test, call
   `collectCodexResultWith` with a `read` effect returning a result that
   triggers all ten warnings; assert the order unreadable, file budget,
   unlisted directory, deferred ownership, thread metadata, malformed,
   oversized, metric validation, skill validation, skill truncation. Then
   reorder `codex.ts:109-120` to match (design decision 2). **Verify**:
   `cd packages/local-collectors && bun test src/codex-collector-warnings.test.ts` → fails, then passes.
2. **Codex census (counting step).** Read-only, outside the repository: for
   every rollout under `$HOME/.codex/sessions` and `$HOME/.codex/archived_sessions`
   (decompress `.jsonl.zst` as a stream), apply
   `^\{"timestamp":"[^"]*","type":"([A-Za-z0-9._-]{1,64})"` to the first 300
   characters of each line; report the count per captured type and the number
   of lines that do not match. Report counts only. The script keeps, per
   line, only the captured record type name (a structural field the harness
   writes, the same metadata the plan 130 O2 census counted on real Claude
   histories, `plans/README.md` row 130) or a mismatch tally; it prints,
   stores and logs no other part of a line. **STOP** if more than 0.1 %
   of lines do not match (design decision 3 is wrong for this history), or if a
   type other than `session_meta`, `turn_context`, `response_item`,
   `event_msg` and `compacted` appears: list it in the report and ask whether
   it carries usage before going on.
3. **Codex counter (tests first).** In `codex-history.test.ts`, a rollout
   with three extra lines: one of type `future_kind` that the prefix gate
   drops; one `response_item` line the gate drops (an assistant message, no
   gate word in its first 300 characters) with its keys reordered
   (`{"type":…,"timestamp":…`); and one `event_msg` `token_count` line with
   its keys reordered. Assert: its rows equal the rows of the same rollout
   with the first two lines removed and the `token_count` line in the usual
   key order (whole-row comparison, so the reordered line's usage is
   collected); its result reports `unrecognizedRecords: 2` and
   `unrecognizedTypes: ['future_kind']` (the reordered dropped line is
   counted without a name; the reordered `token_count` line is not counted);
   a warm pass from the session cache reports the same; the incremental
   collector reports the same after a restart. In
   `codex-collector-warnings.test.ts`, assert the warning message (design
   decision 3): a read result with `unrecognizedRecords: 2` and
   `unrecognizedTypes: ['future_kind']` gives "Ignored 2 codex history
   record(s) of a type or layout this reader does not recognize (types:
   future_kind); nothing collected depends on them."; one with
   `unrecognizedRecords: 1` and `unrecognizedTypes: []` (only a reordered
   dropped line) gives "Ignored 1 codex history record(s) of a type or
   layout this reader does not recognize; nothing collected depends on
   them." (no parentheses); both fail against today's wording. Then
   implement: in `visit`,
   decide after the prefix gate, counting only a line the gate drops and that
   is not a skill-catalogue line (design decision 3); known types from step 2
   in one `ReadonlySet`; at most eight names, filtered by the Claude name
   pattern; carry both fields in the cached session payload; raise
   `CODEX_SESSION_CACHE_VERSION` by one; emit
   `unrecognizedHistoryRecordWarning('codex', …)` last in `codex.ts`; reword
   its message line in `metric-validation.ts:162` as design decision 3 says.
   **Verify**: `cd packages/local-collectors && bun test src/codex-history.test.ts src/codex-incremental-collection.test.ts src/codex-collector-warnings.test.ts` → pass.
4. **Codex cost check.** In a scratch script outside the repository, time the
   parser over a synthetic 50,000-line rollout before and after step 3 (five
   runs each, median). **STOP** if the median grows by more than 5 %.
5. **OpenCode census (counting step).** On a copy of each OpenCode database
   (`VACUUM INTO` into an owner-only scratch directory, source opened
   read-only): first list its tables (`SELECT name FROM sqlite_master WHERE type = 'table'`),
   then run `SELECT type, count(*) FROM session_message GROUP BY type` only
   when `session_message` exists and
   `SELECT json_extract(data, '$.role'), count(*) FROM message WHERE json_valid(data) GROUP BY 1`
   only when `message` exists (a database may hold either schema or both,
   `collectors/opencode.ts:281-285`). Report counts only, with the schema
   kinds each database holds; delete the copies. Classify each type as read by the
   collector or ignored by design, with the line that decides it. **STOP** if
   a type the collector ignores carries token columns: that is missed usage,
   a data finding for the operator, not a counter.
6. **OpenCode counter (tests first).** With the fixture builder, a database
   holding one `session_message` of an unknown type and one legacy message of
   an unknown role: rows equal the database without them, and the result has
   one `unrecognizedRecordType` warning, last, counting 2 and naming both. A
   warm pass from the cache reports the same. Add the same assertions for a
   legacy-only database (one unknown role, counting 1) and a v2-only database
   (one unknown type, counting 1), each comparing whole rows with the database
   without the unknown record and asserting the warning; neither may fail
   with "no such table" or lose its rows. Implement one grouped query per
   schema kind, held in `OpenCodeTableSet` beside `malformedMessageSql`
   (`collectors/opencode.ts:212-215`) so it runs only for the kinds
   `openCodeSchemaKinds(tables)` detected (`:281-285`), sum the counts
   across kinds, carry them in the cache entry (`collector-cache.ts`), raise
   `OPENCODE_DB_CACHE_VERSION` by one. **Verify**: the OpenCode collector
   test and `cd packages/local-collectors && bun test src/collector-cache.test.ts` → pass.

### Done criteria

- [ ] `rg -n "unrecognizedHistoryRecordWarning\('(codex|opencode)'" packages/local-collectors/src` → two matches.
- [ ] The step 1, 3 and 6 tests pass; every "rows equal without the unknown records" assertion compares whole rows.
- [ ] Census reports (counts only) and the step 4 timing are in the packet report.
- [ ] `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.

---

## Packet E: Price the Codex models the catalogue misses (DATA)

### Current state

- `packages/report-core/src/pricing.ts:24-51`: OpenAI rates with "checked"
  comments (`:25-30`); `priceFor` returns `known: false` for a model with no
  rate (`:341-364`). `gpt-6.2-sol` and `codex-auto-review` have none.
- Codex computes cost at collection (`internal/codex-history.ts:1872,1914,2128`),
  so a Codex row of these models is stored with an unknown cost. A new rate
  reaches stored rows only when the session is parsed again: raise
  `CODEX_SESSION_CACHE_VERSION` (`codex-history.ts:233`). Packet D raises it
  too; rebase on D and raise it once more, or share one raise when both land
  in one branch.
- Codex is not the only harness that prices from this catalogue and caches
  the result. OpenCode prices at collection (`priceFor` in
  `packages/local-machine/src/opencode-session-facts.ts:433`, `costKnown`
  from `pricing.known`) and serves those rows from `opencode-db-cache.json`,
  keyed by database stat, whose version comment says "Rows include calculated
  costs; invalidate them when newly priced models land"
  (`collectors/opencode.ts:134`, `OPENCODE_DB_CACHE_VERSION = 18` at `:148`).
  Cursor's database cache carries the same comment
  (`collectors/cursor.ts:63`, `CURSOR_DB_CACHE_VERSION = 9` at `:66`), its
  rows priced through `report-core/src/usage-row.ts:191`. Without a raise, a
  warm pass keeps serving a `gpt-6.2-sol` OpenCode or Cursor row unpriced
  until that database changes, while a cold pass prices it. Claude also
  prices at collection (`claude-session-facts.ts:562,591,1078`) behind
  `CLAUDE_CACHE_VERSION`, which this plan never touches; a Claude transcript
  names Anthropic models, so step 0 checks that it holds neither name.
  Cursor CSV rows (`collectors/cursor-csv.ts:268`) are priced on every pass
  with no cache.
- The shape tool keeps a model name only when the catalogue knows it
  (`tools/harness-record-shapes.ts:16-17`); that is expected to change for
  `gpt-6.2-sol`.

### Scope

- `packages/report-core/src/pricing.ts` and `pricing.test.ts`
- `packages/local-collectors/src/codex-history.ts` (the version constant)
- `packages/local-collectors/src/collectors/opencode.ts` and
  `collectors/cursor.ts` (the version constants only; D also raises
  OpenCode's, share one raise when both land in one branch)
- one Codex collector test that asserts a priced cost for `gpt-6.2-sol`, and
  one OpenCode collector test that asserts a warm pass re-costs it

### Steps

0. **Confirm (counting step).** Count sessions per model for the two names
   in the real history metadata of Codex, OpenCode (on a `VACUUM INTO` copy),
   Cursor (database copy and CSV exports) and Claude (counts only). Zero
   sessions for both names in every harness: record it and stop the packet
   (nothing stored to price). **STOP** if Claude counts any: its cache version
   is not this plan's to raise.
1. **Rates per OD-1.** Test first in `pricing.test.ts`: `priceFor('gpt-6.2-sol')`
   is known with the literal rates of the source; `priceFor('codex-auto-review')`
   is unknown (option A). Add the rates with the "checked <date> at <url>"
   comment; add the comment for `codex-auto-review`. **Verify**:
   `cd packages/report-core && bun test src/pricing.test.ts` → pass.
2. **Re-cost.** Raise `CODEX_SESSION_CACHE_VERSION`,
   `OPENCODE_DB_CACHE_VERSION` and `CURSOR_DB_CACHE_VERSION` by one each, each
   with a comment naming the newly priced model. Add a collector test whose
   rollout uses `gpt-6.2-sol` and asserts `costKnown` and the literal cost,
   and an OpenCode collector test that writes a cache entry under the old
   version for a `gpt-6.2-sol` session and asserts the next pass returns it
   priced. **Verify**: `cd packages/local-collectors && bun test src/codex-history.test.ts`
   and the OpenCode collector test
   (`rg -l "collectOpenCodeResult" packages/local-collectors/src --glob '*.test.ts'`) → pass.
3. **Operator step after the merge.** On the operator's go-ahead: back up the
   store, update the checkout, compare totals per harness and model before
   and after on store copies. Only Codex, OpenCode and Cursor rows of the two
   models may change, and only their cost.

### Done criteria

- [ ] Steps 1–2 pass; `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.
- [ ] The pull request says DATA and waits for the operator's merge.

---

## Packet F: An older merge bundle cannot silently undo a retirement (OD-2 option B)

Under OD-2 (A) or (C) this packet is not executed (see OD-2).

### Current state

- `packages/usage-store/src/local-rows.ts:125`: `MergeRowClassification` is
  `inserted | updated | unchanged | superseded | deleted`; an incoming active
  row whose stored copy is `deleted` or `superseded` classifies as `updated`
  (`:343-358`).
- `packages/usage-store/src/index.test.ts:3400-3411`: "known limit: importing
  the older bundle after the retirement reactivates the row" expects preview
  and result `{ deleted: 0, unchanged: 1, updated: 1 }`.
- The counts come from `summarizeClassifications` (`local-rows.ts:406-415`),
  shared by local collection (`importLocalRows`, `:494`) and the peer merge
  (`peer-merge.ts:224,291`), as `ImportResult` (`local-rows.ts:30-38`). The
  peer merge returns it from `importPeerMergeBundle`, `previewPeerMergeBundle`
  (`PreviewPeerMergeBundleResult`, `peer-merge.ts:35`) and
  `confirmPeerMergeBundle` (`:56,255`); the merge service wraps it
  (`packages/usage-merge/src/index.ts:17,31`).
- The control plane carries one merge count type,
  `UsageEngineMergeImportResult` (`packages/usage-engine-control/src/contracts.ts:1163-1171`),
  inside the merge preview output (`:1181`). Its parser accepts exact keys
  (`:1458-1477`), and `assertMergeResultRows` (`:1479-1484`) requires the five
  classifications to sum to `rows`. The engine builds that result field by
  field in the `preview-merge` mapper
  (`packages/usage-engine-runtime/src/live.ts:775-783`), so a new count
  reaches the contract only if that mapper copies it. A confirmed merge
  returns no count type over the control plane: it returns the diagnostic
  `UsageEngineMergeConfirmTrace` (`usage-engine-runtime/src/runtime.ts:114-124`),
  built field by field by `mergeConfirmTrace` (`live.ts:419-433`) and recorded on
  the `engine.command` wide event. The `/sync` import summary is built from
  the preview output (`apps/web/src/lib/features/sync/manual-transfer-model.ts:62-65`).
  There is no separate web contract schema for these counts: the web uses
  the control contract's type.
- Merge result literals that a required count would break, at `fe3dfec1`
  (`rg -l "fleetChanged" apps packages tools`): `usage-engine-runtime/src/live.test.ts`
  (`:1148-1172`, `:1108-1125`), `runtime.test.ts` (`:170-198`),
  `usage-engine-control/src/contracts.test.ts`, `apps/web/src/server/e2e/sync-fixture.server.ts`
  (`mergeResultFor`, `:51`), `apps/web/src/server/manual-merge-upload.server.test.ts`,
  `apps/web/src/lib/features/sync/manual-transfer-client.test.ts`,
  `manual-transfer-model.test.ts`, `apps/web/e2e/dashboard.spec.ts`
  (`:1153-1160`, `:1264`) and `apps/web/e2e/atelier-management.spec.ts:179`.
  `source-adapters.ts:267-275` (`emptyLocalImport`) is a local-collection
  `ImportResult` and stays untouched.
- The protocol version is pinned as the literal 4 in two tests:
  `packages/usage-engine-control/src/contracts.test.ts:454` and
  `tools/usage-engine-public-exports.test.ts:27`.

### Scope

- `packages/usage-store/src/local-rows.ts` (a per-row flag and the count
  only), `peer-merge.ts` (the three merge result types), `writer.ts` (export
  the new type), `index.test.ts`
- `packages/usage-merge/src/index.ts` (`ManualMergePreviewResult` and
  `ManualMergeConfirmResult` take the new type) and `index.test.ts` if a
  literal there breaks
- `packages/usage-engine-control/src/contracts.ts` (the merge result, its
  parser and the protocol version) and `contracts.test.ts`;
  `tools/usage-engine-public-exports.test.ts` (the literal version pin only);
  `apps/usage-engine/src/control-server.test.ts` (the previous-version refusal)
- `packages/usage-engine-runtime/src/live.ts` (the `preview-merge` mapper,
  `:775-783`, and `mergeConfirmTrace`, `:419-433`, only), `runtime.ts` (the
  `UsageEngineMergeConfirmTrace` type only), `live.test.ts` and
  `runtime.test.ts`. Packet G also edits `live.ts` (`quiesceStore`) and
  `live.test.ts`: F and G do not run at the same time
- the `/sync` preview component and its SSR or unit test, and every other
  merge result literal listed under "Current state" (add `reactivated`
  only): `apps/web/src/server/e2e/sync-fixture.server.ts`,
  `manual-merge-upload.server.test.ts`, `manual-transfer-client.test.ts`,
  `manual-transfer-model.test.ts`, `apps/web/e2e/dashboard.spec.ts`,
  `apps/web/e2e/atelier-management.spec.ts`. Re-run
  `rg -l "fleetChanged" apps packages tools` after the drift check; a new
  literal it finds is in scope for the same one-key change
- `docs/adr/0089-collector-declared-row-retirement.md` (one dated amendment line under "Known limit")

### Steps

1. **Store (test first).** Extend the known-limit test: preview and result
   also report `reactivated: 1`. Add: an ordinary update of an active row
   reports `reactivated: 0`; a superseded row brought back reports 1. Count,
   among rows classified `updated`, those whose stored status is `deleted` or
   `superseded` and whose incoming status is `active` (a boolean on
   `ClassifiedMergeRow`, set beside the classification at `local-rows.ts:343-358`).
   The classification and the rows written do not change. The count belongs
   to the merge only: add `export interface MergeImportResult extends ImportResult { reactivated: number }`
   in `local-rows.ts`, returned by the three peer-merge functions
   (`peer-merge.ts:35,56,255`) and exported from `writer.ts`; `ImportResult`
   and local collection keep their keys. Switch
   `packages/usage-merge/src/index.ts:9,17,31` to the new type. **Verify**:
   `cd packages/usage-store && bun test src/index.test.ts` and
   `cd packages/usage-merge && bun test` → pass.
2. **Contract (test first).** Add `reactivated` (a required count, parsed
   like the others) to `UsageEngineMergeImportResult` and to
   `parseMergeImportResult` (`contracts.ts:1458-1477`), and refuse a value
   above `updated` (it is a part of `updated`). `assertMergeResultRows`
   (`:1479-1484`) keeps summing the five classifications only; adding
   `reactivated` to that sum would reject every valid preview. Contract tests
   in `contracts.test.ts`: a missing, negative or above-`updated` value fails.
   The parser accepts exact keys only, so an engine and a client of different
   builds would both negotiate the same version and every merge preview would
   fail on "unknown or missing fields". Raise
   `USAGE_ENGINE_PROTOCOL_VERSION` by one (`contracts.ts:82`; 4 at this
   tree, so 5 unless another plan raised it first) and extend the comment
   above it (`:79-81`) with one sentence: this version adds `reactivated` to
   the merge preview result. That follows the rule the comment
   states (a version is never reused, a long-running engine of the previous
   version fails closed) and turns a mixed pair into the existing typed
   version refusal at the handshake (`contracts.ts:300`,
   `apps/usage-engine/src/control-server.ts:268`). The tests that pin the
   version must fail without the raise, so they use literals, not the
   constant:
   - `contracts.test.ts:454`: change `toBe(4)` to the new literal (5), and add
     beside the protocol-3 case (`:456-457`) that
     `parseUsageEngineProtocolVersion(4)` throws `protocol`, with a comment
     that protocol 4 lacks `reactivated`;
   - `tools/usage-engine-public-exports.test.ts:27`: change `toBe(4)` to the
     same literal;
   - `apps/usage-engine/src/control-server.test.ts:370-393`: in the
     protocol-mismatch case, a request carrying the literal header `'4'`
     (the version every build before this packet sends) is refused with
     status 426. Keep the existing `'999'` case; a relative case
     (`USAGE_ENGINE_PROTOCOL_VERSION - 1`) may stay as an extra check, but it
     passes with or without the raise and so does not count as the test.
   Run the three before raising the constant and see each fail. **Verify**:
   `cd packages/usage-engine-control && bun test`,
   `cd apps/usage-engine && bun test` and
   `bun test tools/usage-engine-public-exports.test.ts` → pass.
2b. **Engine (test first).** In `live.test.ts`, with the fake merge service
   pattern of `:1148-1172` returning `reactivated: 1` (and `updated: 1`,
   `rows: 1`), the `preview-merge` output passed through
   `parseUsageEngineMergePreviewOutput` (`contracts.ts:1524`) reports
   `result.reactivated: 1`; it fails before the mapper copies the count (the
   parser reports missing fields). Then copy `reactivated` in the mapper
   (`live.ts:775-783`). Add `mergeReactivated` to
   `UsageEngineMergeConfirmTrace` (`runtime.ts:114-124`) and to
   `mergeConfirmTrace` (`live.ts:419-433`), and assert it in the
   `engine.command` confirmation test (`live.test.ts:1108-1125`, value 0 for
   those fresh peers). Add the key to the merge literals of `live.test.ts`
   and `runtime.test.ts`. **Verify**:
   `cd packages/usage-engine-runtime && bun test src/live.test.ts src/runtime.test.ts` → pass.
2c. **Fixtures.** Add `reactivated` (0 unless the case is about it) to every
   other merge result literal in scope, so the web unit tests, the e2e sync
   fixture and the two mocked browser specs still parse. **Verify**:
   `rg -l "fleetChanged" apps packages tools` lists no file whose merge
   result literal lacks `reactivated` (`source-adapters.ts` and `local-rows.ts`
   build local `ImportResult`s and are expected to).
3. **`/sync`.** When `reactivated > 0`, the preview states, before the confirm
   button: "`{n}` of the updated rows were retired or superseded here and
   become active again. If this bundle is older than one you already merged,
   cancel." Test through the component's SSR or model test. **Verify**: the
   web unit test → pass; the relevant dev browser spec → pass; axe stays clean.
4. **ADR.** Add one dated line to the ADR 0089 "Known limit" paragraph: the
   preview now names the reactivated rows (plan 159 F); the ordering itself
   stays open.

### Done criteria

- [ ] The known-limit test still passes with the same `updated` count and now asserts `reactivated: 1`.
- [ ] The step 2 version tests fail on the unraised constant and pass after the raise; the step 2b test shows `reactivated` in the parsed preview output.
- [ ] `bun run verify` → exit 0; screenshots of the `/sync` preview before and after in the pull request.

---

## Packet G: Machine config: lock owner check, typed read, startup cleanup

### Current state

- `packages/local-machine/src/machine-config.ts`: `removeStaleConfigLock`
  (`:121-145`) opens the lock, judges it stale (owner exited on this host, or
  older than `configLockHardExpirationMs`, 60 s), then calls
  `removeConfigLockIfUnchanged(lockPath, lockStat)` (`:73-84`), which compares
  `dev` and `ino` only. File systems reuse a freed inode at once
  (`configLockHeld` says so, `:145-150`), so: writers B and C both judge X
  stale; C unlinks X and creates Y on the same inode; B's identity check
  passes and B unlinks C's live lock. Usually C's `assertLockHeld` then throws
  a spurious `ConfigLockLostError`; rarely one config update is lost.
- `machine-config.ts:675-685`: `readAiUsageConfig` calls
  `assertPrivateAuthoritativeFile` and `JSON.parse` inside `Effect.gen`, so a
  malformed file dies with a defect. Callers: startup config validation
  through `readMergedAiUsageConfigFrom` (`machine-config.ts:717-724`, called at
  `usage-engine-runtime/src/live.ts:1226`), `live.ts:663`, `:1008`;
  `local-machine/src/campaign-label-config.ts:8`,
  `routing-config.ts:60`, `source-policy-config.ts:15`.
- `packages/usage-engine-runtime/src/live.ts:1151-1164`: `quiesceStore` calls
  `reviewAttempts.shutdown()` then `delegation.shutdown()`; both read
  `options.machine()` (`review-attempts.ts:746-758`, `delegation.ts:1599`
  onward), and `requireMachine` throws while the machine is unset
  (`live.ts:930-935`). A start that fails in config validation therefore
  rejects with an `AggregateError`. `live.test.ts:1876-1881` unwraps it and
  expects the cause to be a `SyntaxError`.

### Scope

- `packages/local-machine/src/machine-config.ts`, `machine-config.test.ts`
- `packages/usage-engine-runtime/src/live.ts`, `live.test.ts` (`quiesceStore`
  and the config-validation case only). Packet F also edits these two files
  (the merge mappers and their tests): G and F do not run at the same time
- the three `local-machine` callers above only if their tests need the new
  error type

### Steps

1. **Lock (test first).** In the "config lock hard age" describe of
   `machine-config.test.ts`, add: a stale lock is judged stale, then, before
   removal, rewritten in place (same inode) with a new owner id and a fresh
   mtime; the removal must leave it and the second writer's update must
   succeed. Reach the gap through an internal hook called between judgement
   and removal, exported from the module for tests only and defaulting to a
   no-op (the pattern of `servedReportReadFaultInjector` in the usage store).
   Implement design decision 6, and state the remaining check-to-unlink
   window in the comment above `removeConfigLockIfUnchanged` as decision 6
   words it (narrowed, not closed). **Verify**:
   `cd packages/local-machine && bun test src/machine-config.test.ts` → fails, then passes.
2. **Typed read (test first).** A malformed `config.json`, and an unsafe one
   (a hard link), make `readAiUsageConfig` fail (`Exit` is a failure, not a
   defect) with a `LocalHistoryError` of operation `readAiUsageConfig` whose
   message holds no file content. Wrap the safety check and the parse in one
   `Effect.try` with `catch: machineConfigError('readAiUsageConfig', filePath)`,
   exactly as `readMachineConfigIfPresent` does (`machine-config.ts:462-478`).
   Run the three callers' tests. **Verify**: same command and `cd packages/local-machine && bun test` → pass.
3. **Startup cleanup (test first).** Change `live.test.ts:1876-1881` to expect
   `failure` itself to be the `UsageEngineStartupError` (phase
   `config-validation`), its cause the typed `LocalHistoryError` of step 2,
   and no message holding the root. Then, in `quiesceStore`, run both
   shutdowns only when the machine was set (design decision 7). **Verify**:
   `cd packages/usage-engine-runtime && bun test src/live.test.ts` → fails, then passes.

### Done criteria

- [ ] `rg -n "AggregateError" packages/usage-engine-runtime/src/live.test.ts` → no match near the config-validation case (the other `AggregateError` assertion at `:1224` is unrelated and stays).
- [ ] `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.

---

## Packet H: Unreadable delegation and review rows release their reservation (DATA)

A DATA packet: it writes the release of a stored delegation or review row
that today's code leaves untouched, so its pull request says DATA and waits
for the operator's merge (operator answers of 2026-12-06).

### Current state

- `packages/usage-store/src/delegation-store.ts:1160-1180`
  (`queryDelegationJobs`) and `review-attempt-store.ts:681-700`
  (`queryReviewAttempts`) count a row that fails `jobFromRecord` /
  `attemptFromRecord` (`delegation-store.ts:466`, `review-attempt-store.ts:313`)
  in `skipped` and return nothing else about it. Column decode failures fail
  the read as `corrupt` (`delegation-store.ts:454-464`), with the comment that
  a skipped row "could never be marked lost and would hold its target and
  pool slot for good"; shape-check failures still skip.
- Startup: `markDelegationJobsLost` marks every live row lost by SQL
  (`delegation-store.ts:855-890`), so the unreadable row becomes `lost`. But
  `recoverLost` (`usage-engine-runtime/src/delegation.ts:1548-1590`) scans the
  launch markers of the parsed live jobs only (`liveJobs`, `:1536`), and
  releases only jobs whose scan says `absent`; the unreadable one keeps its
  reservation. `settleLostDelegationJobs` (`:540-556`) re-reads lost reserving
  jobs through the same parsing query and never sees it. Review attempts have
  the same shape: `recoverLost` (`review-attempts.ts:694-721`) and
  `markReviewAttemptsLost` (`review-attempt-store.ts:~575`). A review attempt
  stores `executor_harness` and `launch_session_id`, not a launch marker
  (`review-attempt-store.ts:246,251`), and recovery scans the process table
  only when `attempt.executorHarness !== 'codex' && attempt.launchSessionId !== null`
  (`review-attempts.ts:703`; settlement `:282`; the operator release command
  `:816`): a Codex attempt has no
  verifiable process marker and stays reserved until the operator's
  `releaseReservation` (`review-attempts.ts:791-834`) releases it as
  `operator-declared-ended`. That command finds the attempt in
  `queryReviewAttempts(...).attempts` (`:803-809`), the parsed rows only, so
  for an unreadable attempt it answers `not-held` and nothing can free it.
  The refusal for a held attempt names `lostAt: attempt.endedAt`
  (`settleLostReservation`, `:264-276`).
- The process scanner (`review-attempts-process.ts:149-170`) answers `absent`
  when no command line contains the key it is given; it does not validate
  the key. The parsers do: a launch marker must pass `optionalLine` with
  `DELEGATION_JOB_BOUNDS.maxIdCharacters` (`report-core/src/delegation-job.ts:576`),
  a launch session id the UUID test (`report-core/src/work-attempts.ts:913`).
  A raw column copied from an unreadable row skips both.
- The operator's only way to send `release-review-reservation` is the
  "Declare the review ended" button
  (`apps/web/src/lib/features/work/attempts/work-attempts.svelte:136-146`,
  drawn for a listed `lost` attempt whose reservation is held), which posts
  the attempt id (`apps/web/src/server/work-attempts.server.ts:436`); no CLI
  or MCP command sends it. The list read maps `read.attempts`, the parsed
  rows, only (`work-attempts.server.ts:304-314`); an unreadable row appears
  only in the `skipped` count (`packages/web-contract/src/work-attempts.ts:213-219`,
  shown at `work-attempts.svelte:211-216`). The refusal for a held
  reservation tells the operator to use that button "on that attempt in the
  Work view" (`describeUnresolvedReviewReservation`,
  `report-core/src/work-attempts.ts:1051-1066`). The launch-time settlement
  loop that builds that refusal reads the parsed lost rows of the target only
  (`review-attempts.ts:470-473`).

### Scope

- `packages/usage-store/src/delegation-store.ts`, `review-attempt-store.ts`
  and their tests
- `packages/usage-engine-runtime/src/delegation.ts`, `review-attempts.ts` and
  their tests
- `packages/report-core/src/delegation-job.ts` and `work-attempts.ts`: one
  new export each, beside its parser, that turns the plain columns of a
  skipped row into its cleaned tuple, or `null` when the row is left out
  (design decision 8). It is built on the parser's own private checks
  (`isLineText`, `optionalLine`, `optionalInstant`, `isOneOf` in
  `delegation-job.ts:106,117,129,75`; `isBoundedText`, `optionalInstant`,
  `isOneOf`, `UUID` in `work-attempts.ts:170,617,167,594`), so no check is
  copied and none of them becomes public: one export per family rather than
  five predicates, because the rule is the tuple, not the single checks, and
  `parseDelegationJob` / `parseReviewAttempt` cannot serve, since they refuse
  the whole row. No other change there; covered through the store seam test
  of step 1
- user-visible, the operator release of an unreadable attempt (step 3):
  `packages/web-contract/src/work-attempts.ts` and its test (a new
  `unreadable` list in `workAttemptsListDataSchema`, built on the schemas the
  module already has; no new predicate);
  `apps/web/src/server/work-attempts.server.ts` (map the store's unreadable
  rows, which arrive cleaned, through the release command's byte bound and
  `holdsReviewReservation`, both already imported or exported; `EMPTY_READ`
  gains `unreadable: []`) and its test;
  `apps/web/src/lib/features/work/attempts/work-attempts.svelte` and
  `work-attempts.ssr.test.ts`; and every test that builds a list output
  literal, which gains `unreadable: []` only (at `fe3dfec1`:
  `work-attempts-model.test.ts`, `work/routing/work-routing.ssr.test.ts`,
  `apps/web/src/lib/rpc/work-attempts-client.test.ts`,
  `apps/web/src/lib/query/options/work-attempts.test.ts`,
  `apps/web/src/lib/server/rpc/work-attempts.test.ts`; re-run
  `rg -l "WorkAttemptsList|parseWorkAttemptsListOutput" apps packages` after
  the drift check). No other packet edits these files

### Steps

1. **Store (test first).** In `delegation-store.test.ts`: write a live job,
   then corrupt one JSON column with valid JSON of the wrong shape (for
   example `request_json = '{"x":1}'`) through a test-only writable
   `bun:sqlite` handle; `queryDelegationJobs` returns it in a new
   `unreadable` list as `{ jobId, launchMarker, state, releasedAt }` and
   still counts it in `skipped`. Same for review attempts, as
   `{ attemptId, executorHarness, launchSessionId, state, releasedAt, endedAt }`
   (the real column names; there is no launch marker on a review attempt;
   `endedAt` is the `lostAt` of the refusal). This step is the one place
   the rule of design decision 8 is applied: the tuple carries only values
   the parser's own checks accept, or `null`, or the row is left out of
   `unreadable`; no later step cleans a field again. Then one table-driven
   test per family, at the store seam, in which every row carries the
   wrong-shape JSON column above (for a review attempt
   `scope_json = '{"x":1}'`; so it is unreadable whatever its plain
   columns hold) and one hostile plain column, planted through the writable
   handle (with `PRAGMA ignore_check_constraints = ON` for the two values
   the table's CHECKs refuse), asserting what the tuple carries:

   | Planted value | Review attempt tuple | Delegation job tuple |
   | --- | --- | --- |
   | `ended_at = '2026-12-06T09:\u000100:00.000Z'` (U+0001 inside the time digits) | listed, `endedAt: null` | (no such field) |
   | `ended_at = 'yesterday'` | listed, `endedAt: null` | (no such field) |
   | `ended_at = '2026-12-06T10:00:00+01:00'` (non-canonical) | listed, `endedAt: '2026-12-06T09:00:00.000Z'` | (no such field) |
   | U+0001 inside the id (`attempt_id` / `job_id`) | left out, counted in `skipped` | left out, counted in `skipped` |
   | id one character over its bound (`REVIEW_ATTEMPT_BOUNDS.maxId`, `DELEGATION_JOB_BOUNDS.maxIdCharacters`) | left out, counted in `skipped` | left out, counted in `skipped` |
   | U+0001 inside the scan key (`launch_session_id` / `launch_marker`), or `'broken\nmarker'` for the marker | listed, `launchSessionId: null` | listed, `launchMarker: null` |
   | scan key over its bound (a 37-character session id; a marker one over `maxIdCharacters`) | listed, `launchSessionId: null` | listed, `launchMarker: null` |
   | `executor_harness = 'unknown'` (CHECK ignored), valid UUID session id | listed, `executorHarness: null`, `launchSessionId: null` | (no such field) |
   | `state = 'unknown'` (CHECK ignored) | left out, counted in `skipped` | left out, counted in `skipped` |
   | `released_at = 'not a time'` on a `lost` row | left out, counted in `skipped` | left out, counted in `skipped` |
   | `released_at = '2026-12-06T09:00:00.000Z'` (valid) on a `running` row | left out, counted in `skipped` | left out, counted in `skipped` |
   | `released_at = '2026-12-06T09:00:00.000Z'` (valid) on a `lost` row | listed, `releasedAt: '2026-12-06T09:00:00.000Z'` | listed, `releasedAt: '2026-12-06T09:00:00.000Z'` |

   A row with only the JSON damage is listed with its valid plain values
   unchanged (`releasedAt: null` for SQL `NULL`). The timestamp check is a
   canonical re-parse (`optionalInstant` → `normalizeIsoTimestamp`, which
   builds a `Date`), not a control-character check, so some strings with a
   control character parse to a valid instant. The one combination check
   the tuple applies is the parser's own: a non-null `releasedAt` on a state
   other than `lost` leaves the row out (design decision 8). Implement: the store reads
   those columns from each skipped record and passes them to the new
   report-core function of its family (scope), which applies the parser's
   checks field by field, then that row check.
   **Verify**:
   `cd packages/usage-store && bun test src/delegation-store.test.ts src/review-attempt-store.test.ts` → fails, then passes.
2. **Engine (test first).** In `delegation.test.ts`: an unreadable live job
   whose launch marker no process carries is released (`process-absent`) by
   `recoverLost`; one whose marker a process still carries stays held; a later
   `startJob` on the same target is admitted after the release. Same for
   review attempts in `review-attempts.test.ts`, with a non-Codex harness and
   a launch session id no process carries. Add, for review attempts: an
   unreadable live **Codex** attempt stays reserved at startup recovery and at
   later settlement, and the process scanner is never called for it (assert
   through the injected `findProcesses`); a second review on its target is
   still refused. Add, for both: an unreadable live row whose key step 1
   returned as `null` (the malformed marker, the malformed session id) stays
   reserved at startup recovery and at settlement, the scanner is never
   called for it, and a second `startJob` or review on its target is still
   refused. Add, for the operator release: an unreadable lost **Codex**
   attempt passed to `releaseReservation` is released as
   `operator-declared-ended` (not `not-held`), and a second review on its
   target is admitted afterwards; an unreadable lost non-Codex attempt whose
   session id a process still carries answers `process-found` and stays held.
   Include `unreadable` rows in `recoverLost`, `settleLostDelegationJobs`, the
   review-attempt equivalent and `releaseReservation`
   (`review-attempts.ts:791-834`, keeping its tracked-run check and its scan
   rule), through the same scan rule as parsed rows (one shared predicate over
   the scan fields, not a copy; the refusal reads `attemptId` and `endedAt`
   from the tuple as its `attemptId` and `lostAt`). Include the target's
   unreadable lost rows in the launch-time settlement
   loop too (`review-attempts.ts:470-473`), so a second review on the target
   of an unreadable Codex attempt is refused as `attempt-unresolved` with a
   message naming that attempt id (assert it in the "still refused" test).
   Every consumer here receives the tuple step 1 cleaned and uses it as
   given: none re-checks a field, and none reads a raw column. The
   regression of the refusal path, written first: an unreadable lost Codex
   attempt whose `ended_at` is `'2026-12-06T09:\u000100:00.000Z'` (step
   1's planted value) still yields an `attempt-unresolved` refusal on the
   next launch on its target; the refusal row is inserted (no storage
   failure), a later `queryReviewAttempts` returns it
   among the parsed `attempts` with a `failureReason` that starts with
   `attempt-unresolved:` and contains `attempt <id> lost contact, and`
   (no `lost contact at`, since `lostAt` is `null`;
   `describeUnresolvedReviewReservation`, `report-core/src/work-attempts.ts:1052`),
   and `skipped` still counts only the planted row.
   Without step 1's rule the same launch fails instead of being refused.
   **Verify**: `cd packages/usage-engine-runtime && bun test src/delegation.test.ts src/review-attempts.test.ts` → pass.
3. **Operator release in the Work view (test first, user-visible).** In
   `packages/web-contract/src/work-attempts.test.ts`: the list data accepts
   `unreadable: [{ attemptId, state, endedAt, reservationHeld }]` (id and
   state with the schemas the attempt row uses, `endedAt` a nullable
   timestamp, at most `REVIEW_ATTEMPT_BOUNDS.maxListLimit` entries) and
   rejects an extra key or a missing list. The server receives the
   unreadable rows already cleaned by step 1, so it does not check the id
   bound (`idSchema`, `work-attempts.ts:60`), the timestamp (`:51-59`) or
   the state again: a cleaned id passes `isBoundedText(…, REVIEW_ATTEMPT_BOUNDS.maxId)`,
   which is stricter than `idSchema`; a cleaned `endedAt` is `null` or the
   output of `normalizeIsoTimestamp` (`report-core/src/provider-status.ts:138`,
   `toISOString` form), which the contract's canonical timestamp check
   accepts; and a cleaned state is one of `REVIEW_ATTEMPT_STATES`. If a
   regression in step 1 ever let through a non-canonical `endedAt` or a
   state outside the list, `parseWorkAttemptsListOutput` would throw inside
   the list read and its catch would answer `Unavailable` for the whole list
   (`work-attempts.server.ts:304`, `:322-334`): visible, not silent. An id
   regression is hidden here (the byte filter below drops what `idSchema`
   would refuse, and `idSchema` has no control-character check); only step
   1's store-seam test catches it. One check stays here because it belongs
   to this consumer only: the release path checks the id against the engine
   command's bound, which counts UTF-8 bytes
   (`parseWebUsageEngineCommand` at `work-attempts.server.ts:436`, outside
   its try; `maxReviewIdentityBytes = 512`,
   `usage-engine-control/src/contracts.ts:87`, `:844`), while the parser's id
   check counts characters; so the server passes each unreadable id through
   that same command parser (inside a try, not a copy of the bound) and
   leaves a row it refuses out of `unreadable` (it could not be released
   from the view: the release input, `workAttemptsReleaseInputSchema` at
   `work-attempts.ts:266`, would pass it, and the command would refuse it);
   that row is still counted in `skipped`. In the server test: beside one
   parsed attempt, the store returns four cleaned unreadable rows: a lost
   Codex attempt with `releasedAt: null` and a canonical `endedAt`, which is
   listed with `reservationHeld: true`; a lost Codex attempt with
   `releasedAt: null` and `endedAt: null` (what step 1 returns for
   `ended_at = 'yesterday'`), which is listed with `endedAt: null` and
   `reservationHeld: true`; a `refused` attempt with `releasedAt: null`,
   which is listed with `reservationHeld: false`; and an attempt whose id is
   300 `é` characters (under 512 characters, so step 1 keeps it; 600
   bytes), which is not listed. The output is `ok: true`, the parsed
   attempt is unchanged, and `skipped` counts all four (without the byte
   check the `é` row is listed). In `work-attempts.ssr.test.ts`, the line of an
   unreadable attempt depends on its state, and each variant is pinned:
   a `lost` attempt with an `endedAt` renders "Attempt `<id>` could not be
   read; contact lost at `<endedAt>`."; a `lost` attempt with
   `endedAt: null` renders "Attempt `<id>` could not be read; contact lost
   at an unknown time."; any other state renders "Attempt `<id>` could not
   be read; its state is `<state>`.". A `lost` attempt whose reservation is
   held also renders the same "Declare the review ended" button and caution
   text as a parsed held attempt, with the same `data-work-attempt-release`
   attribute; an unreadable attempt whose reservation is released, or whose
   state is not `lost`, renders its line without the button. Then
   implement: the schema field, the server
   mapping from the store's `unreadable` review rows (the byte check above;
   `reservationHeld` is
   `holdsReviewReservation({ releasedAt, state })`,
   `report-core/src/work-attempts.ts:97`, the rule a parsed row uses at
   `work-attempts.server.ts:218` and the store's `RESERVING_SQL`), and the
   component, which reuses the existing
   `release` handler and its pending and result messages. The server
   release path (`work-attempts.server.ts:425-460`) needs no change: it
   sends the attempt id, and step 2 makes the engine find the unreadable
   row. **Verify**:
   `cd packages/web-contract && bun test src/work-attempts.test.ts` and the
   web unit tests of the files in scope (the "One web unit test" command)
   → pass. No browser spec is named, by choice: the dev e2e runtime lists no
   attempts and refuses every release (`work-attempts.server.ts:257-259`,
   `:433-435`). The production attempt fixture
   (`apps/web/e2e/work-attempt-fixture.ts`) does initialize the store and
   could seed one corrupt `review_attempts` row, but a held unreadable row
   on the fixture's only review target would make step 2's launch-time
   settlement refuse the spec's own launch, so it would need a second
   target and test; and no browser spec presses the release button or runs
   axe over it for a parsed held attempt today either. This packet defers
   that browser and axe check deliberately; the pull request names it as a
   residual. The SSR test shows the markup (line, button, caution text,
   attribute); that the component passes an unreadable row to the existing
   `release` handler is a reading of the diff, not a test result.
   Another residual the pull request names: the list read applies its
   limit (20 by default, `work-attempts.server.ts:104`, `:266`) in SQL,
   newest first, before it tells parsed rows from unreadable ones
   (`review-attempt-store.ts:682-699`), and each refused launch on the
   target writes a newer `refused` row; so after enough newer rows on the
   same target a held attempt, parsed (as today) or unreadable, drops out
   of the list and its button with it, while the refusal still names it.
   A third residual the pull request names: a reserving row whose id fails
   its check (design decision 8) is left out of every consumer, so nothing
   releases it, neither recovery nor settlement nor the operator (the
   release command bounds the id it carries); at startup
   `markDelegationJobsLost` / `markReviewAttemptsLost` still mark it lost by
   SQL, and the loss reason they write says no marker could be looked for
   (`delegation.ts:1559-1562`, `review-attempts.ts:707-710`). It stays
   reserved exactly as it does today; freeing it needs a store repair this
   packet does not write. And, as today, when that id holds a C0 or C1
   control other than TAB, LF or CR, a launch it reserves against is not
   refused but fails: the shared reservation admission prints its raw id
   into the refusal text, and the refusal row then fails its own re-read
   (design decision 8, `review-reservations.ts:203`, `:233-234`,
   `review-attempt-store.ts:518-521`). Cleaning that admission text is a
   change of its own, outside this packet.
   A fourth residual the pull request names: a live row (requested,
   starting or running) with a non-null `released_at` is unreadable (the
   parser refuses a release instant on a live row) and is left out of the
   tuple, whether the instant is valid (step 1's row check) or not (its
   field check), but that is not what frees it: startup marks it `lost` by SQL
   and keeps its `released_at`, so it stops reserving, without release
   evidence, while its worker may still run, a Codex attempt included
   (`review-attempt-store.ts:573-581`, `delegation-store.ts:862-870`). This
   is today's behaviour, and H does not change it.

### Done criteria

- [ ] No raw value of an unreadable row leaves the store read that builds its tuple: each field of the delegation and review tuples is accepted by the parser's own check, `null`, or its row is left out, exactly as design decision 8 lists (the step 1 table-driven tests, one per family).
- [ ] An unreadable lost Codex attempt with step 1's planted `ended_at` still yields an `attempt-unresolved` refusal on the next launch, and the refusal row parses (the step 2 regression).
- [ ] An unreadable live row can no longer hold a reservation once its process is gone, an unreadable Codex review attempt whose `released_at` is SQL `NULL` stays reserved until the operator's release frees it (a live row with a non-null `released_at` is the fourth residual below), and a row with a malformed scan key is never scanned (the step 1 and 2 tests).
- [ ] The Work attempts list renders an unreadable held attempt with a state-dependent line and the "Declare the review ended" button, with the same `data-work-attempt-release` attribute as a parsed attempt (the step 3 SSR test; the component reuses the existing `release` handler, which the diff shows and no test presses); the server lists the cleaned rows step 1 returns without checking them again, a row whose id the release command would refuse (by its byte bound) is not listed, and an unreadable terminal row is listed as not holding a reservation (the step 3 server test); the engine releases an unreadable attempt from its id (the step 2 `releaseReservation` test). The pull request quotes the SSR-rendered held-row HTML and names four residuals: the deferred browser and axe check of that row, a held attempt pushed out of the list by its limit, a reserving row whose id fails its check, which nothing releases and which, when the id holds a C0 or C1 control other than TAB, LF or CR, makes a launch it reserves against fail instead of being refused, and a live row with a non-null `released_at`, which startup frees without release evidence.
- [ ] The pull request says DATA and waits for the operator's merge.
- [ ] `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.

---

## Packet I: A failure during `once` is not called a startup failure

### Current state

- `apps/usage-engine/src/main.ts:132`:
  `UsageEngineStartupFailureKind = 'startup-failure' | 'writer-lock-contended'`;
  `usageEngineStartupFailureKind` (`:182-183`) answers `startup-failure` for
  anything that is not a contended lock; the line is written at `:201-208`.
- `apps/usage-engine/src/process.ts:397-450` (`runOnce`): starts the runtime,
  executes the command, waits for completion and status, then disposes; any
  throw reaches `main.ts` as a startup failure. A completed command whose
  state is `failed` exits 1 without a throw.
- `apps/usage-engine/src/process-crash-recovery.test.ts:249-295`: the
  `RLIMIT_FSIZE` run asserts a non-zero exit, not its stderr. The plan 142
  executor saw `startupFailureKind=startup-failure` there.

### Scope

- `apps/usage-engine/src/main.ts`, `process.ts`, their tests
  (`main.test.ts`, `process.test.ts`), `process-crash-recovery.test.ts`
- Out of scope: `docs/local-store-upgrade.md` (packet O)

### Steps

0. **Where.** Capture the stderr of the limited run in
   `process-crash-recovery.test.ts` and print the diagnostic lines once.
   **STOP** (record and drop this packet) if the line carries a
   `startupPhase=`: the failure happened during start and the label is right.
1. **Tests first.** In `process.test.ts` (dependency-injected runtime): a
   runtime whose `start()` resolves and whose `executeCommand`,
   `waitForCommand` or `status` rejects makes the process fail with a
   `UsageEngineCommandError` carrying the cause; a `start()` rejection keeps
   today's behaviour. In `main.test.ts`: the diagnostic for such an error is
   `{ kind: 'command-failure' }`, with `reason` from the store's closed list
   when the cause is a `UsageEngineError` with a reason. In
   `process-crash-recovery.test.ts`: the limited run prints
   `startupFailureKind=command-failure` (with a store reason when one is
   present).
2. **Fix.** Add the class (in `process.ts`, beside `ProcessTerminated`) and
   the kind (design decision 9); `runOnce` wraps failures after `start()`
   resolved; `findStartupCause` finds it like the others. **Verify**:
   `cd apps/usage-engine && bun test src/main.test.ts src/process.test.ts src/process-crash-recovery.test.ts` → pass.

### Done criteria

- [ ] The step 1 tests pass; `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.
- [ ] The packet report gives the stderr line seen in step 0 before and after.

---

## Packet J: Sync the directory after the Skills write and the store directory creation

### Current state

- `packages/skills/src/filesystem.ts:331-353` (`writeExclusiveFile`) syncs
  the temporary file; `atomicWriteFile` (`:361-370`) renames it and never
  syncs the directory, so a power loss after the rename can lose the new name
  of a `SKILL.md` journal or a source-state file. Callers:
  `skill-markdown-io.ts:190`, `source-state.ts:184`. The `SKILL.md` publish
  uses `link` (`skill-markdown-io.ts:530`) and is not synced either.
- `packages/usage-store/src/private-storage.ts:93-102`
  (`preparePrivateStoreFile`): `mkdirSync(directory, { recursive: true })`
  with no parent sync; `backup.ts:110` has `syncParentsOfCreatedDirectories`,
  and `local-machine` does the same in `ensurePrivateDirectory`
  (`local-machine/src/private-storage.ts:36-46`).
- Plan 133 tested the order of syncs through a file-system port
  (`machine-config.test.ts:999`, "syncs the new file before the rename and the
  directory after it").

### Scope

- `packages/skills/src/filesystem.ts`, `skill-markdown-io.ts` (the `link`
  publish only), a new `filesystem.test.ts`, `skill-markdown-io.test.ts`
- `packages/usage-store/src/private-storage.ts` (and `backup.ts` if the helper
  moves to be shared inside the package), a new `private-storage.test.ts`

### Steps

1. **Skills (test first).** Give `atomicWriteFile` an optional last parameter,
   a small port `{ rename, syncDirectory }` defaulting to the real calls, and
   assert in `filesystem.test.ts` the order: file synced, renamed, directory
   synced; a failing directory sync rejects. Same after the `link` publish.
   `syncDirectory` opens the directory read-only and `fsync`s it; Windows
   skips it, as `local-machine` does. **Verify**:
   `cd packages/skills && bun test` → pass.
2. **Store directory (test first).** `preparePrivateStoreFile` on a path whose
   two parent directories do not exist syncs each created directory's parent
   (assert through the same kind of port, or by spying on the shared helper
   passed in). Reuse `syncParentsOfCreatedDirectories` with the first created
   path that `mkdirSync` returns. **Verify**:
   `cd packages/usage-store && bun test src/private-storage.test.ts` → pass.

### Done criteria

- [ ] The step 1 and 2 tests pass; `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.

---

## Packet K: Failures carry their cause: git `stdio-held`, web RPC

### Current state

- `packages/local-collectors/src/git-runner.ts:15`:
  `GitRunFailureKind` has no `stdio-held`; `:96-100` maps every `failed`
  except `undecodable` to `signalled`. `claude-review-scope.ts:362-363` then
  says "killed by a signal". `delegation-checkout.ts` prints `kind` in its
  messages (`:135`, `:325`, `:358`, `:413`, `:484`).
- Web RPC (design decision 12): `apps/web/src/lib/server/rpc/session.ts:54-88`
  (`runExactQuery`, `runLocalRead` catch and call a factory with no argument);
  `sync.ts:81-84` and `:113-116`; `work-routing.ts:44-47`; `delegation.ts`
  `relay` (`:159-176`, the thrown-dependency catch and the schema `catch {}`).
  `report.ts:131-134` is the model (`cause: error`, never serialized).
- `apps/web/src/lib/server/rpc/handler.server.ts:70-74`: a failure creating
  the router dependencies logs with `console.error` and answers 500 with no
  wide event. `observeUnexpectedServerError`
  (`procedure-observation.server.ts:155-180`) emits `web.unexpected-error`
  with the route pattern and the projected cause.
- `apps/web/src/server/work-threads.server.ts:44-46`:
  `WorkThreadServiceUnavailableError` keeps the default `name`, so it projects
  as `Error` (`web-read-observability.server.ts:39`).

### Scope

- `packages/local-collectors/src/git-runner.ts`, `claude-review-scope.ts`,
  a new `git-runner.test.ts`, `claude-review-scope.test.ts`
- `apps/web/src/lib/server/rpc/session.ts`, `sync.ts`, `work-routing.ts`,
  `delegation.ts`, `handler.server.ts`, `procedure-observation.server.test.ts`
  (or each router's test)
- `apps/web/src/server/work-threads.server.ts`,
  `web-read-observability.server.ts` and its test

### Steps

1. **Git (test first).** A fake `git` script that starts a background child
   holding stdout and exits 0 makes `runGit` fail with kind `stdio-held`
   (model: `local-machine/src/bounded-process.test.ts:237-279`);
   `claude-review-scope` turns it into "git `<sub>` exited but a child process
   kept its output open". Add the kind and map it. **Verify**:
   `cd packages/local-collectors && bun test src/git-runner.test.ts src/claude-review-scope.test.ts` → pass.
2. **RPC causes (tests first).** For one procedure per file (session detail,
   sync fleet, work-routing context, a delegation read), a dependency that
   rejects with a `UsageStoreError` yields a `web.rpc` failure event whose
   projected cause is `{ tag: 'UsageStoreError', operation, code }`, and the
   answer bytes are unchanged (model: "a mapped service rejection keeps its
   response bytes and carries the projected cause"). Pass `cause` at every
   catch site. **Verify**: the web unit tests of those files → pass.
3. **Router setup failure (test first).** `createWebRpcHttpHandler` with a
   `createDependencies` that rejects answers 500 as today and emits one
   `web.unexpected-error` event with route `/rpc/[...rest]` and the projected
   cause; reuse `observeUnexpectedServerError` with `kind: 'unknown'`.
   **Verify**: the handler test → pass.
4. **Name.** Set `override readonly name = 'WorkThreadServiceUnavailableError'`,
   add its row to `webFailureCauseRules` (no reason field), delete the note at
   `:39`, and add a projection test. **Verify**: the observability test → pass.

### Done criteria

- [ ] `rg -n "catch \{" apps/web/src/lib/server/rpc/delegation.ts` → no match in `relay`.
- [ ] Every `errors.` call inside a `catch (error)` block of the four RPC files passes `cause` (reviewer reads the diff; each file has a step 2 test).
- [ ] `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.

---

## Packet L: One notation and truthful bars (user-visible)

Runs after plans 137, 138 and 139, which edit the Work page, the quota rail
and provider presentation; re-locate everything by name.

### Current state

See R14, R15, DEBT-09 and R16 in "Findings covered". Callers of the formatters
to delete: `threadAge` at `work/threads/work-thread-compact-row.svelte:140`;
`formatTransferBytes` at `sync/manual-transfer-progress.svelte:73,76` and
`sync/manual-transfer.svelte:171,334`; `fmtBytes` is also used by
`work/attempts/work-attempts-model.ts:172-173` and
`work/delegations/work-delegations-model.ts:181`. `remainingOf` is used once
(`delegation-qualification.ts:232`). The Work timeline dataset is assembled in
`readWorkTimeline` (`timeline/work-timeline-load.ts:43-101`), rendered by
`work-timeline-view.svelte`; the list count is summed at
`work-threads-page.svelte:144`.

### Scope

- `apps/web/src/lib/features/report/overview/provider-status.svelte` and
  `provider-status.ssr.test.ts`
- `apps/web/src/lib/features/work/timeline/work-timeline-load.ts`,
  `work-timeline-view.svelte`, their tests; `work-threads-page.svelte` only if
  the sentence moves
- `apps/web/src/lib/foundation/presentation/format.ts`, `format.test.ts`
- `report/actions/quota-history-series.svelte`,
  `campaigns/campaign-agent-map.svelte`, `work/work-thread-model.ts`,
  `work/threads/work-thread-compact-row.svelte`,
  `sync/manual-transfer-model.ts`, `sync/manual-transfer-progress.svelte`,
  `sync/manual-transfer.svelte`, and their tests
- `packages/report-core/src/delegation-qualification.ts` and its test
- `apps/cli/src/render/table.ts` and its test (or `report.test.ts`)

### Steps

1. **Provider bar (test first).** SSR: a window with `usedPercent: null` and
   `remainingPercent: 40` renders a determinate `progress` with value 60.
   Feed `providerProgressState` with `limitWindowUsedPercent(window)`.
2. **Timeline sentence (test first).** `readWorkTimeline` sums
   `data.skippedEvents` over every page it read into a new `skippedEvents`
   field; the timeline view renders the list page's sentence when it is above
   zero (SSR test). The page keeps its list sentence for the other views.
3. **Formatters (tests first).** `format.test.ts`: `fmtBytes` for 0, 1023,
   1536, 2 MiB, 1.5 GiB (`0 B`, `1023 B`, `1.5 KB`, `2 MB`, `1.5 GB`). Then:
   gap label → `fmtMeasuredDuration`; agent map → `value === null ? 'Not
   recorded' : fmtMeasuredDuration(value)`; `threadAge` → `fmtAge`;
   `formatTransferBytes` → `fmtBytes`; delete the two local functions and
   update their tests to the shared notation (design decision 11).
4. **Remaining share.** `remainingOf` → `limitWindowRemainingPercent`
   (`report-core/src/provider-status.ts`); its test keeps the same values.
5. **CLI cost (test first).** A partially priced session prints
   `≥ $<known subtotal>`, an unpriced one `?`, a usage-unavailable one `n/a`,
   through `usageRowApiPriceMeasurement`, as `render/analytics.ts:14` does.
6. **Screens.** Before and after screenshots of the overview provider card
   (remaining-only window), the Work timeline with a skipped entry, a Work
   compact row, the `/sync` transfer progress and the campaign agent map, for
   the pull request. If a committed visual reference changes, take the new
   Linux reference from the CI artifact, never from local Chrome.

### Done criteria

- [ ] `rg -n "const threadAge|formatTransferBytes|const remainingOf|toFixed\(1\)\}h" apps/web/src packages/report-core/src --glob '!*.test.ts'` → no match.
- [ ] `rg -n "providerProgressState\(window\.usedPercent\)" apps/web/src` → no match.
- [ ] `bun run verify` → exit 0; the dev browser specs of the touched pages pass; axe clean.

---

## Packet M: Hermetic CLI integration tests; drop the dead dev-watch list

### Current state

- `apps/cli/src/main.integration.test.ts:350,530,548,625,655,697,794,896`
  build `PATH` as `${binaryDirectory}:${process.env.PATH ?? ''}`; the engine
  started there can find the host's `gh`, `acli`, `opencode`, `claude`
  (detection by `Bun.which`, `usage-engine-runtime/src/source-adapters.ts`).
  `withCliSandbox` hands each test an `environment` whose `PATH` is the
  curated directory (`apps/cli/src/test-support/run-cli.ts:72-89,96-120`).
- `turbo.json:98-122`: the `@ai-usage/usage-engine#dev` task keeps a
  hand-written `inputs` list (no `local-machine`), dead under `turbo watch`
  because the task is `interruptible: false`; `apps/usage-engine/src/dev.ts`
  derives the real closure (`dev.test.ts:165-210`).
  `tools/start-production.test.ts:604-608` pins two entries of the list.
  Local branch `plan-140-truthful-gates-stopped-C3` holds the fix at
  `c046f069` ("build: drop the dead watch inputs of the engine dev task"),
  whose parent `d53c4959` is on `main`.

### Scope

- `apps/cli/src/main.integration.test.ts`
- `turbo.json`, `tools/start-production.test.ts`

### Steps

1. **Curated PATH.** At each of the eight sites, use the sandbox's
   `environment.PATH` after the fake binary directory (destructure
   `environment` from `withCliSandbox`; pass it into `failingCodexPath`).
   A fake binary that needs a host command other than the curated ones
   (`bun git sh ps mktemp rm`) gets an absolute path or its own fake. **Verify**:
   `cd apps/cli && bun test src/main.integration.test.ts` → pass;
   `rg -n "process\.env\.PATH" apps/cli/src/main.integration.test.ts` → no match.
2. **Dead list.** `git cherry-pick c046f069` if the branch still exists and
   applies; otherwise delete the `inputs` key of the task and change the pin
   to assert that the task declares no `inputs`, `cache: false` and
   `interruptible: false`. **Verify**: `bun test tools/start-production.test.ts` → pass;
   `bun x turbo run dev --dry=json --filter=@ai-usage/usage-engine` → exit 0.

### Done criteria

- [ ] `rg -n "process\.env\.PATH" apps/cli/src/main.integration.test.ts` → no match.
- [ ] `bun test tools/start-production.test.ts` → pass (its pin asserts the engine dev task declares no `inputs`); `bun run verify` → exit 0.
- [ ] The packet report says whether the cherry-pick applied. Never delete the side branch.

---

## Packet N: OpenCode and Cursor shape samples (operator review before commit)

### Current state

- `tools/harness-record-shapes.ts` (436 lines) prints the shape of one JSONL
  session file through three allowlists (keys, kept discriminator values,
  time shift), for `--harness claude|codex`; its test is
  `tools/harness-record-shapes.test.ts`.
- Samples and test: `packages/local-machine/src/test-fixtures/shapes/` (six
  files), `packages/local-machine/src/harness-record-shapes.test.ts:58-154`
  (zero rejections and literal hand-counted totals, derivation tables in
  comments).
- OpenCode keeps sessions in SQLite (legacy `session`/`message`/`part`, and
  `session_v2`/`session_message`, `local-machine/src/opencode-schema.ts`);
  Cursor in SQLite (`cursorDiskKV`, composer data and bubbles) plus usage CSV
  exports. The only OpenCode fixture says every value is invented
  (`testing/opencode-v2-database.ts:13`).

### Scope

- `tools/harness-record-shapes.ts` (or a sibling `tools/harness-database-shapes.ts`
  if the file would pass 1,000 lines) and its test
- new samples under `packages/local-machine/src/test-fixtures/shapes/`, named
  `opencode-<yyyy-mm>….sql` and `cursor-<yyyy-mm>….sql` (or `.csv`), like the
  existing `<harness>-<yyyy-mm>` samples
- `packages/local-machine/src/harness-record-shapes.test.ts` (or an
  OpenCode/Cursor sibling test) and the Cursor CSV reader's test fixtures if
  a CSV sample is added

### Steps

1. **Tool (test first).** Add `--harness opencode|cursor`: read a SQLite file
   read-only, keep the table and column names the collectors read, and for
   each JSON column apply the same three allowlists, keyed by
   `<table>.<column>.<json path>`. Plain columns the collectors filter or
   slice on get rules of their own, because the existing rule would turn
   them into `s<n>` and the sample would collect nothing:
   - the kept-values allowlist also applies to plain columns, keyed
     `<table>.<column>` (for example `session_message.type`, which the v2
     queries compare with `'user'` and `'assistant'`,
     `collectors/opencode.ts:204-210`);
   - `cursorDiskKV.key` keeps its prefix: `composerData:` and `bubbleId:`
     stay, and each id segment after them is replaced with the same
     placeholder the tool gives that id inside the values, so the
     `LIKE 'composerData:%'` / `LIKE 'bubbleId:%'` filters and the id
     slice still work (`collectors/cursor.ts:52-54,341`). A key with any
     other prefix is scrubbed whole.
   Every other value follows the existing scrubbing rules; output a SQL
   script that recreates the scrubbed rows. For a Cursor CSV, the privacy
   rule comes first: the reader reads `User`, `Date`, `Kind`, `Model`, the
   four token columns and `Cost` (`REQUIRED_HEADERS`,
   `collectors/cursor-csv.ts:103-113`; `rowToTurn`, `:236-268`), and `User`
   holds the account value (usually an email) that `rowToTurn` compares with
   the configured `user` (`:237`). So no input cell is copied unless a rule
   below keeps it:
   - header: the nine required column names stay; any other column name
     prints as `k<n>` and its cells as `s<n>`;
   - `User`: every value is replaced with `user-<n>` (one placeholder per
     distinct value, so the reader's user filter still selects the same
     rows); the account value is never printed, kept or logged;
   - `Date`: moved by the tool's whole-second time shift (the first row to
     the start of its month), never copied;
   - `Model`: kept only when the price catalogue knows it (the existing
     model rule), otherwise `s<n>`;
   - `Kind`: kept only when it is `On-Demand` or `Included` (the values the
     reader compares, `:266-267`), otherwise `s<n>`;
   - the four token columns and `Cost`: kept as numbers (the reader checks
     and sums them); a cell that is not a number prints as `s<n>`.
   Tests use synthetic inputs only, and before any real run: the tool test
   loads the scrubbed output of a synthetic OpenCode database (each schema
   kind) and of a synthetic Cursor database into a temporary database and
   asserts that the collector returns the same nonzero session and token
   totals as from the unscrubbed synthetic database; and a synthetic Cursor
   CSV whose `User` is `operator@example.invalid`, with an extra column
   holding a path and a row of an unknown model, scrubs to an output that
   contains neither that address, nor the path, nor the model name, nor any
   original date, and that the CSV collector, given `user: 'user-1'`, reads
   with the same nonzero token totals as the unscrubbed CSV given
   `user: 'operator@example.invalid'`.
2. **Run (counting step).** The executor runs the tool on one OpenCode
   database copy and one Cursor database copy (and one CSV export if
   present), in an owner-only scratch directory; the scripted privacy check of
   plan 142 G3 (every non-placeholder key and string listed) runs on the
   output.
3. **Operator review.** Show the operator the outputs and the privacy-check
   listing; commit nothing before the operator's approval (answer 142 OD-1 (a)).
4. **Tests.** Load each approved sample into a temporary database and assert
   zero rejections and literal hand-counted totals per collector, with the
   derivation in comments (model: `harness-record-shapes.test.ts:58-154`).
   A CSV sample is read with `user: 'user-1'`, the placeholder of step 1.

### Done criteria

- [ ] The operator approved the samples (recorded in the packet report).
- [ ] `rg -n --glob 'opencode-*' --glob 'cursor-*' '@|/home/|/Users/|[A-Za-z0-9_-]{32,}' packages/local-machine/src/test-fixtures/shapes` → no match, or only names on the tool's key or column allowlist, each listed in the packet report with its allowlist entry. The scan covers N's new samples only: the approved Codex samples already match it 69 times, every match the allowlisted key `internal_chat_message_metadata_passthrough` (plan 142 row of `plans/README.md`).
- [ ] The step 2 privacy check (every non-placeholder key and string listed against the structured allowlists, plan 142 G3) lists nothing outside them for the committed samples.
- [ ] `bun run check && bun run lint && bun run typecheck && bun run test` → exit 0.

---

## Packet O: Documents in phase with waves A and B

Documentation only: reference and diff checks, no `verify`.

### Current state

- `README.md:64`: `bun run verify` is "everything a pull request must pass:
  checks, lint, typecheck, tests, build". `package.json` `verify` also runs
  the client manifest and bundle checks, and CI runs production and browser
  jobs that `verify` does not (`AGENTS.md` Commands).
- `docs/development.md:54`: the same old list. `:186` gives "the README
  checks of `first-run.test.ts`" as a reason Stryker needs `--inPlace` for
  `apps/web`; plan 142 E deleted those checks.
- `docs/architecture.md` (Usage engine `:144`, Control plane `:174`,
  `local-machine` `:418`, `local-collectors` `:448`): nothing on ADR 0097's
  bounded publication retry (1 s doubling to 60 s, six automatic retries, then
  only on new demand), on source control's terminal outcome per request (plan
  132 F), on the CLI collection wait (source run timeout plus two minutes,
  `usage-engine-control/src/completion.ts:13-30`), on per-file degraded
  collection (ADR 0095), on the stopped worker's bounded end
  (`review-worker-process.ts:28-30`, `bounded-process.ts:85-87`) or on the
  config lock's hard expiry and owner check (`machine-config.ts:30-32`).
- `docs/local-store-upgrade.md:604-625`: the `startupFailureKind=` lines
  without `startupPhase=`/`startupReason=`, and without packet I's
  `command-failure`.

### Scope

`README.md`, `docs/development.md`, `docs/architecture.md`,
`docs/local-store-upgrade.md`.

### Steps

1. `README.md:64` and `docs/development.md:54`: name the steps `verify` runs
   (check, lint, typecheck with Effect diagnostics, tests, build, client
   manifest, client bundle) and say the production, isolation and browser
   checks run in CI only, as `AGENTS.md` does; drop "everything a pull request
   must pass". `docs/development.md:186`: remove the README clause.
2. `docs/architecture.md`: one short paragraph each, citing the ADR or the
   source file, under the sections named above.
3. `docs/local-store-upgrade.md`: document the full line
   `usage-engine startupFailureKind=<kind>[ startupPhase=<phase>][ startupReason=<reason>]`,
   the three kinds (with `command-failure` if packet I landed), and what to do
   for each; under "Pre-migration snapshot", say what a `.sqlite` copy
   without its `.json` manifest is. A killed start leaves one of two things
   (`packages/usage-store/src/backup.ts:241-298`):
   - an **empty** `.sqlite` (0 bytes): the owner-only file that reserves the
     copy's name (`createCopyFile`, `:246-262`), left when the start was
     killed before the verified copy was renamed onto it, often beside a
     `<stem>.<key>.partial`. It is not a snapshot. The next snapshot of the
     same store removes it together with its `.partial`
     (`removeAbandonedCopies`, `:468-487`); one left without any `.partial`
     (the kill came before `:273` created it) is never removed automatically
     and may be deleted by hand;
   - a **non-empty** `.sqlite` with no `.partial` of the same stem: the copy
     that was verified with `quick_check` and then renamed (`:276-281`), killed
     before its manifest was written (`:295`). It is a complete snapshot
     without its marker, kept like any snapshot.
   Tell the operator to check the file size, and to run
   `bun --print 'new (require("bun:sqlite").Database)(process.argv.at(-1), { readonly: true }).query("PRAGMA quick_check").get().quick_check' <file>`
   (expected `ok`) before relying on a snapshot that has no manifest. The
   check uses Bun, which the repository already requires, because the
   `sqlite3` command line is not part of the development shell
   (`flake.nix`) and may be missing.
4. Check, do not redo: `plans/README.md` rows 129, 133, 135, 136, 138, 142,
   147, 156 and the 0096/0099 note in `docs/adr/README.md` were corrected by
   the change that recorded the 2026-12-06 operator answers. Report anything still stale.

### Done criteria

- [ ] The link scan and the stale-phrase scan of plan 141 (its "Commands" section) print nothing.
- [ ] `rg -n "checks, lint, typecheck, tests, build$|README checks of" README.md docs/development.md` → no match.
- [ ] `git diff --check` → no output; `bun run check` → exit 0.

---

## Test plan (summary)

| Packet | New or changed tests | Model after |
|---|---|---|
| A | per the packet rules | — |
| B | `source-warnings.test.ts` (one case per code, privacy, bounds) | its existing cases |
| C | `claude-session-analysis.test.ts`; `codex-quota-history.test.ts` if needed | `local-history.test.ts` budget cases |
| D | `codex-collector-warnings.test.ts`, `codex-history.test.ts`, `codex-incremental-collection.test.ts`, OpenCode collector test | `claude-collector-cache.test.ts:890` |
| E | `pricing.test.ts`, one Codex collector case | existing `pricing.test.ts` |
| F | `index.test.ts` known-limit case, `contracts.test.ts`, `usage-engine-public-exports.test.ts`, `control-server.test.ts`, `live.test.ts` preview case, merge fixtures, `/sync` preview test | `index.test.ts:3265-3411` |
| G | `machine-config.test.ts`, `live.test.ts:1876` | "config lock hard age" describe |
| H | `delegation-store.test.ts`, `review-attempt-store.test.ts`, `delegation.test.ts`, `review-attempts.test.ts`, web-contract `work-attempts.test.ts`, the Work attempts server test, `work-attempts.ssr.test.ts` | `delegation.test.ts:888-938` |
| I | `main.test.ts`, `process.test.ts`, `process-crash-recovery.test.ts` | `process-child-stores.test.ts:35-40` |
| J | new `filesystem.test.ts` (skills), new `private-storage.test.ts` (usage store) | `machine-config.test.ts:999` |
| K | new `git-runner.test.ts`, `claude-review-scope.test.ts`, RPC router tests, handler test, observability test | `procedure-observation.server.test.ts:174` |
| L | `provider-status.ssr.test.ts`, `work-timeline-load.test.ts`, `work-timeline.ssr.test.ts`, `format.test.ts`, CLI table test | existing SSR tests |
| M | `main.integration.test.ts`, `start-production.test.ts` | `run-cli.test.ts` |
| N | tool test, sample tests | `harness-record-shapes.test.ts` |

## Done criteria (plan)

- [ ] Every executed packet's done criteria hold; packet A's result is recorded.
- [ ] `bun run verify` → exit 0 after the last code packet.
- [ ] `bun run build && bun run test:e2e-production` → exit 0 after packets A, F and L.
- [ ] E and H, if executed, merged by the operator; E's real-store comparison done on the operator's go-ahead.
- [ ] `plans/README.md` status row updated, with the operator step "degraded peer row on the other machine" until done.

## STOP conditions

- The drift check shows a packet's defect still present but in a shape its
  steps no longer fit.
- D step 2: more than 0.1 % of Codex lines miss the layout, or an unknown
  Codex record type appears. D step 4: the parser is more than 5 % slower.
  D step 5: an ignored OpenCode type carries tokens.
- D: any stored row differs with the drift counters in place (the counters
  must change no row).
- E: OD-1 is (C), step 0 counts no session, or step 0 counts a Claude
  session of either model.
- I step 0: the failure carries a `startupPhase=`.
- H: a release needs a JSON column of the unreadable row.
- N: the privacy check lists a value outside the allowlists, or the operator
  does not approve.
- Any step needs a usage schema change, a change to a row key or content hash
  outside packet E, an out-of-scope file, or a new `legacy, plan 127`
  suppression.

## Maintenance notes

- Packet B's table is the one place that decides what a warning says on the
  control plane. A collector or the engine that adds a fixed warning code adds
  its sentence there, or the code publishes the generic fallback;
  `source-warnings.test.ts` carries one case per fixed code. Warnings built
  from a `LocalHistoryError` carry its operation, an open set of read
  failures, and keep the fallback by design. An engine-added warning that
  must survive the cap joins the partition of step B3b.
- Packet D's known type lists are the drift signal: a harness upgrade that
  adds a record type shows as `unrecognizedRecordType` until someone decides
  whether the new type matters and adds it to the list with a comment.
- Two cache versions move in D (Codex, OpenCode) and three in E (Codex,
  OpenCode, Cursor). They are disposable caches; none is
  `CLAUDE_CACHE_VERSION`, which this plan never touches. A later price added
  to the catalogue needs the same raises for every harness whose cache holds
  rows of that model.
- OD-2 (A), ordering imports by origin bundle time, stays open after F. It
  needs a stored per-origin watermark (a usage schema change) and a DATA plan
  of its own.
- After plan 158 packet D has run on every machine, ADR 0098's prefix rebuild
  and its 64-input cap may be retired (plan 158 maintenance note); that is
  where the dropped NUM-02 limits end.

## Execution notes

### Packet C, steps 1 to 3 (2026-12-07)

- The Claude transcript search counts only regular `*.jsonl` files against
  `HISTORY_SCAN_MAX_VISITED_FILES`, the unit the collection walk counts
  (`walkNewestFiles` visits only the files its include callback accepts), and
  fails with `readClaudeSessionAnalysis.completenessLimit` past it. Directory
  breadth is deliberately not bounded, as in the collection walk
  (`visitHistoryFiles`); the depth bound still applies. A breadth bound, if
  one is ever wanted, belongs to both walks at once.
- Step 3: done by plan 146 packet E (no `walkFiles(` left in
  `codex-quota-history.ts`).

### Packet E (2026-12-07)

- OD-1 answered (A). `gpt-6.2-sol` is priced at the Standard short-context
  rates read on 2026-12-07 at https://developers.openai.com/api/docs/pricing:
  $2.00 input, $0.10 cached input, $2.50 cache write (the 30-minute write; the
  page also lists a 12-hour write, as it does for `gpt-6.1-sol`), $10.00 output
  per million tokens. `codex-auto-review` is not on that page and stays unpriced,
  with a comment in the catalogue.
- Raised: `OPENCODE_DB_CACHE_VERSION` 18 to 19, `CURSOR_DB_CACHE_VERSION` 9 to 10.
  `CODEX_SESSION_CACHE_VERSION` stays at 30: the Codex session cache holds token
  counts, not costs (`codexModelSegments` prices every row again on each pass),
  so a cached session is priced by the current catalogue without a re-read. The
  "Current state" sentence that Codex reaches stored rows only when parsed again
  was not true at this tree.
- Tests: `pricing.test.ts` (the three spellings known at the read rates);
  `codex-history.test.ts` (a cold pass prices a rollout; a session served from
  the cache is priced at the current rates); `db-collectors.test.ts` (an OpenCode
  and a Cursor cache entry written under the previous version with the model
  unpriced are not served). Each raise reverted alone fails its test.
- Step 0 counts were taken on this machine (harness metadata and read-only
  copies, deleted after use); Claude counts neither name. The numbers are in the
  untracked campaign report, not here.
- Step 3 (the operator's before-and-after comparison on store copies after the
  merge) is still to do.

### Follow-up res3-config-state: a run that cannot use the config (2026-12-07)

Not a plan packet: the follow-up recorded when the typed config failures
merged (#149).

- `SourceRunError` has an optional `kind: 'config-invalid'`, set only by
  `configFailure` (`collection-source.ts`): a `LocalHistoryError` naming the
  config file becomes "The ai-usage config is invalid: <path>"; any other
  cause stays `sourceFailure`. `readAiUsageConfigForRun` is the runs' config
  read through it.
- `collectionSource` owns the run's detection (`detectForRun`): a source names
  the read behind its `misconfigured` answer (`misconfiguredRead`); the run
  reads it again and fails with its cause, detects again when it reads, and
  fails as a plain source failure when the input flips while the run reads it.
  Cursor (its adapter build), GitHub pull requests and Jira (the config read)
  use it; the session family's own copy is gone.
- The completion carries `failureKind: 'config-invalid'` for a marked error,
  and `reasonAfterCompletion` takes `reasonForAvailability('misconfigured')`.
- Cursor, GitHub pull requests and Jira: a run that cannot use the config now
  records `lastOutcome: failed`, `reason: misconfigured` ("The source
  configuration is invalid."), availability as admitted, stored data kept.
  Before: `run-failed` for Cursor; `not-detected` with `run-unavailable`
  (GitHub) or `skipped` with the misconfigured reason (Jira). Every other
  failure still records `run-failed`.
- Tests: `source-control-state.test.ts` (both failure kinds),
  `source-adapters.test.ts` (the GitHub and Jira runs fail as config failures
  and the other sources run; a repaired config runs as detected; the `kind`
  of the Cursor failures; the plan 127 characterization of the old
  unavailable answer now expects the failure), `source-control.test.ts` (a
  Jira run against a broken config publishes the misconfigured reason and a
  `failureKind=config-invalid` wide event).

### Execution note (2026-12-07, follow-up of packet H)

Four residuals the packet H reviews recorded, fixed without a schema, a cache or
a control contract change. Each test below fails on `8d6aa164`.

- A review launch's store failure carries its own cause. `requestReviewAttempt`
  committed before its contract checks, so a failed check ended in a `ROLLBACK`
  outside any transaction ("no transaction is active") and an inserted row that
  could not be read back stayed committed. Every check now runs before `COMMIT`.
  Test: `review-attempt-store.test.ts`, "an insert whose row cannot be read back
  fails with the contract error as its cause and leaves no row".
- A launch whose idempotency key matches a reserving row the store cannot read is
  refused as `target-reserved` naming that row (the holder read from its plain
  columns, the one the Work view offers to release), instead of a storage
  failure; through the engine, the ordinary `refused` row is recorded. A same-key
  row that is no holder of the machine fails as `corrupt`, naming it. Tests: the
  three "requestReviewAttempt" cases of "a review store answer names what the
  store holds", and the engine case "a launch whose identity matches a reserving
  row the store cannot read is refused naming it". The delegation sibling
  (`requestDelegationJob`, same machine, key and digests, unreadable job) fails as
  `corrupt` naming the job: `delegation-store.test.ts`, "a request matched to a
  stored job the store cannot read".
- A held attempt stays in its list. `queryReviewAttempts` keeps every reserving
  row of its filter (up to the limit) in the page, in the same order; the page's
  oldest rows that hold nothing give their place. Tests: "a held attempt stays
  listed however many newer refusals follow it" (parsed and unreadable).
- "Declare the review ended" answers the pair the store holds after the write.
  `releaseReviewAttemptReservation` returns that pair (`RETURNING`) and whether
  this write recorded or completed it; the engine answers `not-held` when a
  settlement or a late worker recorded a complete pair while it looked, and
  `released` with the stored instant when it completed an instant stored without
  evidence. Tests: the two "releaseReviewAttemptReservation" cases of that block
  and the engine block "the operator release answers the pair the store holds
  after the write". `releaseDelegationJobReservation` is unchanged: no caller
  answers the operator with its pair.

Left open: a reserving row whose id fails its own check is never released (a
release keyed by something other than the id would be a new write path); Work
view focus and status after a release (ADR 0013) is a web item. When the
`ROLLBACK` of the shared transaction helper itself throws while the transaction
is still open, that error replaces the original cause and the connection stays
in the transaction (mitigated today: the writer connection is closed per call);
what the helper answers then is to be decided once, together with moving the
other hand-written transaction blocks of the usage store onto the helper. A
lost row holding a release instant without evidence is not reserving, so a new
launch inserts beside it and the engine's release never completes its evidence
(only corrupt or legacy data reaches that state).

### Packet F (2026-12-07)

- OD-2 was answered (B). `local-rows.ts` stood at 996 lines, so a first
  move-only commit put the supersession block (ADR 0098, 0100) into
  `row-supersession.ts`; `local-rows.ts` is now well under the 1,000-line cap (821 lines at the squash).
- The classifier sets `reactivated` on a row it classifies `updated` over a
  stored `deleted` or `superseded` row; the classification and the rows
  written are unchanged. Only the peer merge (preview, confirmation, import)
  returns `MergeImportResult`; local collection keeps `ImportResult`.
- The control contract requires `reactivated` (at most `updated`, outside the
  row sum), the engine copies it and traces it as `mergeReactivated`, and the
  engine control protocol moved from 4 to 5. `/sync` names the rows before
  the Confirm button when the count is above 0.

### Packet L, step 2 execution note (2026-12-10)

- **What a page counts.** A served list page's `skippedEvents` is
  `events.skipped + combined.skippedEvents` (`packages/report-data/src/work-thread-read.ts`,
  `readWorkThreadList`): the history entries of that page's own rows, and of the members combined into
  them, that no longer decode (`queryWorkThreadEvents` in `packages/usage-store/src/work-thread-reads.ts`
  reads only the thread ids it is given). It is a per-page count, not a whole-read figure, so the sum over
  the pages counts each page's unread entries; a task that two pages both return is counted once per
  page (see Known limit).
- **Dataset.** `WorkTimelineDataset.skippedEvents` (`timeline/work-timeline-load.ts`): `readWorkTimeline`
  adds up `data.skippedEvents` of every page it reads, over both tabs. A failed page still fails the
  whole read.
- **One sentence.** `apps/web/src/lib/features/work/work-skipped-history.svelte` renders "N history
  entry could not be read and is not shown." / "N history entries could not be read and are not shown."
  above zero and nothing at zero. The page renders it for the views other than Timeline (the list's
  wording unchanged); the timeline view renders it with its own dataset's count, above the board. A new
  module because a child cannot import a snippet from the page that imports it.
- **Tests.** `work-timeline-load.test.ts` (two pages counting 2 and 3, and an empty page, add up to 5;
  a clean read is 0); `work-timeline.ssr.test.ts` renders the timeline view with a seeded Query answer
  (`timeline/work-timeline-view.fixture.svelte`): singular, plural, nothing at zero, above the status
  line; `e2e/work-lenses.spec.ts` serves pages that count entries they could not read: the Timeline
  states the sum of both tabs, the Lanes list its own tab's count, axe clean. A task returned by three pages is kept once and its
  page counts of 4 add to 12; the browser row returns from Lanes to the Timeline and finds exactly one
  sentence, the timeline's.
- **Known limit.** A task returned by two pages (the list moved between two page reads) is kept once,
  but its page-level count is added once per page that returns it; a page does not say which of its rows its count belongs to.
  The list's own sum has the same limit. A repeat needs a store write between two page requests of the
  same read that moves the task backwards or across tabs; the excess is bounded by that task's own
  unread entries, once per extra page.

### Closing step 2 (2026-12-10): one owner for the sentence, one fixture

- The task detail (`threads/work-thread-detail.svelte`) now renders `WorkSkippedHistory` with
  `data.skippedEvents` instead of writing the sentence inline. Its markup was already the
  component's (a bare `<p>`, same words, nothing at zero, same place above the journal), so the
  detail looks and reads as before; `work-skipped-history.svelte` is the sentence's only owner.
- Fixture: the timeline SSR row now uses the existing `threads/work-query-client.fixture.svelte`,
  which takes an optional `seed` (a Query key and answer set on its client before the view renders);
  `timeline/work-timeline-view.fixture.svelte` is deleted. Its three other users (`work-threads`,
  `work-thread-pilot`, `work-disk` SSR tests) pass no seed and get the same unseeded client as before.

### Packet L, step 3, later part (2026-12-10)

Item `r9-159-L-units`. Branch `plan-159-l-one-size-notation` (renamed from
`plan-159-l-one-size-and-age-notation` once the age half stopped), cut from main
`4a0c60605dec19352758038bb25f9a1097a004ba`.

#### Done

- `fmtBytes` (`apps/web/src/lib/foundation/presentation/format.ts`) prints KB, MB, GB and TB to one decimal
  and drops a trailing `.0`.
  - It rounds before it picks the unit, so 1 048 575 B reads `1 MB`, never `1024 KB`.
  - TB is the largest unit: 1024 TB and above stay in TB (`2560 TB`).
- `/sync`: the private `formatTransferBytes` and its `BYTES_PER_UNIT` and `SIZE_UNITS` constants are
  deleted. Upload progress, the merge preview and the export notice now use `fmtBytes`.
  - Whole sizes lose the `.0`: `3.0 MB` reads `3 MB`.
  - Main's `formatTransferBytes` picked the unit before rounding. Just under a unit boundary it printed
    `1024.0 KB`, `1024.0 MB` or `1024.0 GB`. These now read `1 MB`, `1 GB` and
    `1 TB`.
  - A render test pins the upload line (`Uploading 1.5 KB / 2 MB`, `peer.json · 2 MB`).
- Work attempt and delegation lines already printed through `fmtBytes`. None of their test expectations
  printed a size above 1 MiB, so none moved.

#### Stopped: the Work compact row age (`threadAge` → `fmtAge`)

The assignment's stop condition is met: "fmtAge cannot express a value the compact row needs (for example
the row needs weeks for width)".

The age track is 40 px wide at 320, 375 and 768 px and beside the side pane at 1680 px. It is 36 px at
1024 px and 44 px at 1440 px. The text is 11 px (`.wt-row-age { font-size: 11px }` in
`work-thread-pilot.css`). The widest value of the compact notation is `12 min` (38.3 px).

Widths measured in the synthetic fixture with local Chrome, and how far each value overflows the 40 / 36 /
44 px track:

| Value | Width | Overflow (40 / 36 / 44 px track) |
|---|---|---|
| `5d ago` | 37.9 px | fits the 40 and 44 px tracks; +1.9 on the 36 px track |
| `43h ago`, `47h ago`, `13d ago`, `99d ago` | 44.9 px | +4.9 / +8.9 / +0.9 |
| `just now` | 46.3 px | +6.3 / +10.3 / +2.3 |
| `59m ago` | 48.7 px | +8.7 / +12.7 / +4.7 |
| `120d ago` and longer | 51.9 px | +11.9 / +15.9 / +7.9 |

- Text that overflows is start-aligned, so the column loses its right alignment. This already shows in
  the synthetic fixture (`5d ago` above `43h ago`).
- From `120d ago` on, the text also crosses the row edge by 1.9 px and the `.wt-pilot-board` clip by
  0.9 px, at every width except 1440 px.

Design decision 11 chose `fmtAge` for the row. The two options are:

- (a) widen the age column so that `fmtAge` fits. This touches `work-thread-pilot.css` and
  `work-task-pane.css`, which are outside this item's scope.
- (b) keep the row's short form as a documented exception to decision 11.

Decision needed: the operator chooses (a) widen the Work row's age column so it fits `fmtAge`, or (b) keep
the row's short age form as a documented exception to design decision 11.

The finished change for (a) is kept on an unpublished side branch. It holds:

- the row on `fmtAge`, with `threadAge` deleted and `elapsedBetween` exported;
- the screen-reader prefix "PR status changed" for the pull-request source;
- the SSR and model tests.

It does not widen the column.

The plan's done criterion (`rg "const threadAge|formatTransferBytes|…"`) still matches `const threadAge` on
the item branch. It passes on the side branch.

### Execution note (2026-12-10, follow-up of the review-attempt-store item: the usage-store transaction helper everywhere)

Every hand-written write transaction of the usage store but the peer merge
confirmation and the served report publication (which already keep their
cause) now runs through one helper, `inTransaction` (`packages/usage-store/src/sqlite-database.ts`), and
its rule is written once there: when a write transaction fails, the error that
leaves is the failure that ended the work (or the failing `COMMIT`), unchanged
and with its identity, never an error of the cleanup. A `ROLLBACK` runs only
while the connection still holds the transaction (SQLite has already rolled
back by itself after a full disk, an I/O error, out of memory, an interrupt or a
trigger's `RAISE(ROLLBACK)`), and a `ROLLBACK` that itself fails is dropped: the
original is rethrown, nothing attached, no wrapping. This is the rule the
read and preview blocks already wrote as "the ... failure remains
authoritative". The transaction such a failed `ROLLBACK` leaves open is
contained at the connection seams: a per-call writer connection closes after
its write, and a write unit refuses its next write on a connection still inside
a transaction (`withUsageStoreWriteTarget`). The helper stays `BEGIN IMMEDIATE`:
a write called inside another transaction fails on its `BEGIN`, before its work
runs, so no write joins and commits with another.

Moved onto the helper, each with the same statements between the same
`BEGIN IMMEDIATE` and `COMMIT` as before (statement preparation and input checks
stay before the call; every outer `Effect.try` `catch` is unchanged), and each
pinned by a test that fails before the move with "cannot rollback - no
transaction is active" (a trigger raising `ROLLBACK` inside the write):
`importClaudeDesktopSessions`, `importCodexWorkObservations`,
`upsertRtkSavingsContributions`, `importExecutorObservations`,
`importMergeRows` (behind `importLocalRows`), `updateUsageMachineLabel`,
`retireLocalRows`, `supersedeReproducedLocalRows`, `importPeerMergeBundle`,
`migrate` (the writer open fails `migration-failure` naming the cause),
`importProviderQuotaBatch`, `recordProviderQuotaSourceAttempt`,
`markReviewAttemptsLost`, `retainServedReportRevisions`,
`importSessionLaunchEvidence`, `importSkillObservations`, the source-turn pass
(`inImmediateTransaction`, behind `supersedeHeldSourceTurnRows`),
`importPullRequestObservations`, `importCheckoutStatusObservations`,
`importJiraIssueObservations`, and the Work thread `write` (its private
`immediate` is deleted). The two writes that run in a write unit
(`importPullRequestObservations`, Work thread `write`) also show the unit's next
write still runs after the failure. In every write case but one the trigger
fires after an earlier write of the same transaction (a second input, or the
step that follows the rows), and the case shows that earlier write is gone:
each such case fails when the helper runs the work without a transaction, and
eight sites were also taken off the helper one at a time (retiring and
superseding rows, the pull request, checkout and Jira imports, the Claude
Desktop sessions import, lost review attempts and the store upgrade), each
failing its own case. The
exception is `recordProviderQuotaSourceAttempt`, a single statement: there is
no earlier write to undo, so only its cause is pinned.

Three read sites that opened a raw `BEGIN` now use `withinReadTransaction`
(standalone a savepoint opens and ends a deferred transaction like
`BEGIN`/`COMMIT`; inside a read snapshot it nests instead of failing with
"cannot start a transaction within a transaction"):
`queryDelegationModelTally` and `queryDelegationCatalogTally` (the private
`inOneSnapshot` is deleted), `queryLatestLocalProviderQuotaObservations`,
`querySessionLaunchEdges`. Each is pinned by a case that reads inside a
`withUsageStoreReadSnapshot` of the same store and answers what it answers
alone; no caller composes them into a snapshot today. Their "one snapshot"
property is pinned as well: the delegation tally already had a case with a
write landing between its two statements; the local quota heads (the local
machine, then its heads) and the launch edges (the coverage, then the edges)
now have the same kind of case, and each of these two fails when the read runs
its statements without a transaction.

Left as they are; in each the original failure already wins (each swallows a
failing `ROLLBACK`), and each has its own reason the helper does not fit:
- the merge preview (`readStorePreview`, `peer-merge.ts`) always rolls back on
  a preview connection: it never commits;
- `confirmPeerMergeBundle` (`peer-merge.ts`) keeps its own handling of a stale
  preview, its `BEGIN IMMEDIATE` inside the guarded block;
- `readServedReportRevision` (`served-report-store.ts`),
  `withUsageStoreReadSnapshot` and `withinReadTransaction` (`connections.ts`)
  are reads: a `query_only` reader cannot take `BEGIN IMMEDIATE`;
- `publishServedReportRevision` (`served-report-store.ts`: an awaited assembly
  inside the transaction, three commit points and a post-failure
  reconciliation) and the Effect-shaped reads `queryLocalMergeBundle`,
  `queryStoredReportCapture` (`report-rows.ts`) and `queryUsageSyncFleet`
  (`machine-fleet.ts`, an awaited fault injector inside the transaction): the
  synchronous helper cannot hold them.

What a person sees: the Sources page shows the pull request source's warning
"Branch reconciliation failed: <cause>"
(`packages/usage-engine-runtime/src/pull-request-source.ts`, from
`reconcileWorkBranches`, which writes through the Work thread `write`). After
such a failure that warning now ends with the real cause instead of "cannot
rollback - no transaction is active". No engine stderr line and no wide event
prints a store error message (the start-up line uses a closed vocabulary); the
real cause reaches the store error.

Failure kinds: every write keeps the reason its outer `catch` gave, with one
place where the kind is not the same as before. `migrationFailureReason`
(`connections.ts`) types a busy cause as `storage-failure` and anything else as
`migration-failure`: a store upgrade that SQLite rolled back on `SQLITE_BUSY`
surfaced as "cannot rollback ..." before, hence `migration-failure`, and now
surfaces as its real cause, hence `storage-failure`. Likewise any of the three
reads, rolled back by SQLite itself, now gets the reason of its real cause
through `usageStoreReadError` instead of `storage-failure`. Intended; neither
was produced in a test.

Where the cases live, against the assignment: the retention case is in
`served-revision.test.ts` (the assignment named `served-report-store.test.ts`,
which tests fingerprints only and has no store or publication fixture), and the
local quota read cases are in `quota-reader.test.ts`, where that read was
already tested.

Mutants of the helper, run on a scratch copy of the final head against 28
cases: the 23 new write cases, the new helper case, and four cases that existed
before this item (the review launch case of the previous item, and the
helper's earlier commit, failure-in-the-work and `RAISE(ROLLBACK)` cases):
- an unconditional `ROLLBACK` that is not swallowed (the old blocks) fails 26:
  the 23 write cases, the new helper case, the helper's earlier
  `RAISE(ROLLBACK)` case and the earlier review launch case;
- a failing `ROLLBACK` that replaces the original (the previous helper) fails
  1: the new helper case "a ROLLBACK that fails while the transaction is still
  open leaves with the original error";
- a helper without its transaction fails 25: three helper cases (the new one,
  the earlier failure-in-the-work and `RAISE(ROLLBACK)` cases) and 22 of the 23
  write cases (all but the single-statement source attempt);
- "always `ROLLBACK` and swallow its error" (no guard) fails none and needs no
  test: under this rule it answers the same error, leaves the same rows and the
  same connection state as the helper.

Not covered: no run on a real store (fixtures and temporary stores only); a
read cannot be made to roll back by itself in a test, so the reads' cause on
such a failure is not pinned, only their nesting in a read snapshot and their
one snapshot.

### 2026-12-09 — Packet D: Codex order done; both drift counters stopped at their census

Executed on branch `plan-159-d-format-drift-counters`, cut from the plan 146 data branch at `c2d6fafa` (packets A,
B, C1, C2, Fa and Fb). Packet status: D PARTIAL (step 1 done; steps 3, 4 and 6 stopped by the STOP conditions of
steps 2 and 5).

**Drift.** The Codex parser kept its names after plan 146 C1 and C2 (`codexLinePrefix`, `shouldParseCodexPrefix`,
`visit`, `visitEvent`, `visitDatedEvent` in `packages/local-machine/src/internal/codex-history.ts`); the warnings of
`collectCodexResultWith` sat in the order the plan describes. The Codex cache stays at 30 and the OpenCode cache at
Fa's 19: no entry changed.

**Step 1 (done).** The Codex collector orders its warnings by design decision 2 (loss first, then dropped lines,
then validation, then skill evidence): unreadable files, file budget, unlisted archive directory, deferred
ownership, thread metadata, malformed lines, oversized lines, metric validation, skill validation, skill truncation. `packages/local-collectors/src/codex-collector-warnings.test.ts` drives
`collectCodexResultWith` with a read that raises all ten warnings, and with a subset; both failed on the base and
pass. No row, cache entry or cache version changes.

**Step 2 (stopped).** The census found a Codex rollout layout that puts an `ordinal` key between `timestamp` and
`type`, so the plan's anchored expression misses that layout (the step's STOP):
design decision 3's "the record type is the second key of every line" no longer holds. With an optional `ordinal`
key allowed, the census found three record types outside the known set: `world_state`,
`inter_agent_communication_metadata` and `token_usage_record`. The last carries usage fields (`usage`,
`turn_token_usage`, `thread_token_usage`), and the prefix gate never admits it. Whether it carries usage the
`token_count` events miss is the operator's question the step asks; steps 3 and 4 wait for that answer and for a
decision on the expression (allow the `ordinal` key, or read the type another way).

**Step 5 (stopped).** The legacy `message` roles are `assistant`
(read, `OPENCODE_LEGACY_MESSAGE_SQL`) and `user` (read for turns, `OPENCODE_LEGACY_TURN_SQL`). The `session_message`
types are `assistant` (read, `OPENCODE_V2_MESSAGE_SQL`), `user` (read for turns, `OPENCODE_V2_TURN_SQL`), and
`synthetic`, `system`, `idle`, `compaction`, `agent-switched`, `model-switched`, ignored by those two `type =`
filters. The census found that the `compaction` type can carry a `tokens` object (input, output, reasoning,
cache) and a model, so a type the collector ignores carries token columns: the step's STOP. Whether those tokens are usage the assistant
messages do not already hold is a data finding for the operator; step 6 waits for it.

**Not done for that reason.** No drift counter, no change to `unrecognizedHistoryRecordWarning`'s message, no cache
version raise, no `docs/local-store-upgrade.md` change. The done criterion `rg -n
"unrecognizedHistoryRecordWarning\('(codex|opencode)'"` gives no match.

### Packet D, the drift counters (2026-12-10)

Executed on branch `plan-159-d-history-drift-counters`, cut from the plan 146 data branch at `5e602ab9` (with packet
D step 1, the Codex warning order, already in it from the first run `r9-159-D`). Steps 3, 4 and 6 are done here, with
the answers to the step 2 and step 5 censuses as input. Packet status: D DONE (this note stands in for the status
table, which stays as planned).

**Rule.** A record the reader cannot place is counted and named in one warning, emitted last, and never changes a
collected row; warnings that report lost usage come first. Reason: design decisions 2 and 3, the operator sees format
drift before it becomes missed usage, and a counter must not change what is collected.

**Codex (step 3).** `visit` counts a line only when the prefix gate drops it (so a line the gate admits, whatever its
key order, is parsed and collected as before and is never counted). The type is read from the 300-character prefix
with design decision 3's expression, widened to the layout the census found: Codex writes an `ordinal` key between
`timestamp` and `type` in most rollouts:
`^\{"timestamp":"[^"]*",(?:"ordinal":[0-9]{1,16},)?"type":"([A-Za-z0-9._-]{1,64})"`. A dropped line counts when that
type is outside the known set or the prefix does not match (then it has no name). The known set is
`session_meta`, `turn_context`, `response_item`, `event_msg`, `compacted`, plus the three types the census found:
`token_usage_record`, `inter_agent_communication_metadata` and `world_state`, each with a comment
saying why it is not read. At most eight names are kept per session and per pass. The counts are fields of the
session, so they ride the Codex session cache (version 30 → 31) and the resident index; `codex.ts` emits
`unrecognizedHistoryRecordWarning('codex', …)` last.

**OpenCode (step 6).** One grouped count per schema kind, held in `OpenCodeTableSet` beside `malformedMessageSql`, so
it runs only for the kinds `openCodeSchemaKinds` detected: `session_message` types outside `assistant`, `user`,
`idle`, `synthetic`, `system`, `model-switched`, `agent-switched` and `compaction`; legacy `message` roles outside
`assistant` and `user` (rows whose payload is not valid JSON stay counted as lost records, not here). Names are reduced
to `[a-zA-Z0-9._-]` and 64 characters, at most eight. The counts join the database reading
(`CountedDatabaseReading` in `collector-cache.ts`, which Cursor does not use: it has no counter, design decision 4),
persisted and read back under OpenCode cache version 20, the raise the data branch (merged as #222) already holds over main.

**Warning text (design decision 3).** "Ignored N <harness> history record(s) of a type or layout this reader does not
recognize (types: a, b); nothing collected depends on them.", without the parenthesis when no name was kept. Claude's
warning takes the same wording.

**Known, not read.** Two known types hold usage the collectors do not read; reading it changes rows and is a separate
item with its own decision and data pull request:
- Codex `token_usage_record`: it repeats per response the usage `token_count` gives, except the context-compaction
  response, which no `token_count` reports. The unread usage is the `token_usage_record` whose `response_id` equals a
  later `compacted` record's `compaction_response_id`.
- OpenCode `compaction`: a `compaction` row with a `tokens` object is a summarisation call whose usage is not read.

**Censuses.** Step 2 (Codex): the `ordinal` key is allowed;
three types outside the plan's list, all now known (above). Step 5 (OpenCode): the types above; `compaction` can carry
a `tokens` object (the "known, not read" case).

**Step 4 timing.** A synthetic 50,000-line rollout, the parser of the base (with C2's reading) and of this change
alternated in one process, five runs each per round: the median change stayed under the 5 % line. A first version
that read the type with the capturing expression on every dropped line cost about 10 %; the known types are now tested
first with one anchored expression without a capture, and only a line it rejects pays for reading the name.

**Rows.** No stored row changes: the step 3 and step 6 tests compare whole rows with the same history without the
unknown records (Codex cold, warm and an incremental collector after a restart; OpenCode cold and warm, for a database
with both schemas, legacy only and `session_v2` only), and the C2 snapshot of row digests is unchanged. Only the cache
entry digests of that snapshot changed, by the two new fields alone.

**Operator.** The first start on the data branch (merged as #222) reads every Codex rollout once (version 31), in addition to the
OpenCode and Cursor re-read the branch already causes; `docs/local-store-upgrade.md` ("Claude sub-agent sidecars",
points 5 and 6 and the Rollback) says so. The OpenCode counts ride that re-read.

- **Step 4 budget, as decided.** The 5 % budget of step 4 is read on a rollout that mixes
  parsed and dropped lines, which is what the step's synthetic holds: there the parser is 2 to 5 % slower than the base (medians 2.8 to 3.6 % over two
  independent measurements). On a synthetic made only of short dropped lines, the worst case for
  the classifier, it is 6 to 9 % slower: the whole excess is the classifier, about 24 ns per
  dropped line, the cheapest exact test found (a fixed-offset shortcut measured slower;
  caching the offset would drop the layout check of design decision 3; sampling would make the
  count inexact). The packet is kept: the cost is paid only when a rollout is parsed (a first
  read or a changed file), never on a pass served from the cache.

### Packet J, the two leftovers #138 lists (2026-12-11)

Cut from main at `e2257b72`. Packet status: J's store half done as #238; the Skills half stopped.

**The empty database file (done).** `preparePrivateStoreFile` (`packages/usage-store/src/private-storage.ts`) created
the empty database file with `O_CREAT | O_EXCL` and synced nothing after it: the parent syncs it runs
(`syncParentsOfCreatedDirectories`) cover the directories it creates, not the file's name in the store directory. It
now syncs the store directory through the `sync` parameter it already takes (default `syncDirectory`)
right after it creates the file, and only then. Tests in `private-storage.test.ts`, written first and seen failing
(three failures) before the sync: the recorded syncs of a fresh store end with the store directory; with the directory
present and the file absent, one sync of the store directory, made after the file exists; with both present, no sync;
a failing sync after the file is created fails the preparation. The first test's expected list gains the store
directory and the former "syncs nothing when the store directory already exists" case now creates the file first. The
open, lock and migration order of `connections.ts` is unchanged: the sync is inside `preparePrivateStoreFile`.

**The `skill-markdown-io` renames (stopped).** The only `rename` in `packages/skills/src/skill-markdown-io.ts` is the
claim, `SKILL.md` to `.SKILL.md.ai-usage.claim` (`claimSkillMarkdown`, called from the write after the `prepared`
journal). The journal writes go through `atomicWriteFile`, which syncs the directory after its rename (#138), and
#149 covers the restoring links. No directory sync follows the claim before the `claimed` journal is written: the next
sync is the one inside that journal's `atomicWriteFile`, after the journal's own rename, and none runs when that write
fails before its rename. Read from the code, not reproduced: if the `claimed` journal reached the disk without the
claim rename, recovery would find a `claimed` journal, no claim and the base `SKILL.md`, and answer `blocked`. Adding
the sync through the write's publish port (`publish.syncDirectory`) after the claim was tried and reverted: six
existing tests of `skill-markdown-io.test.ts` fail, three of them because their always-failing sync would now fail at
the claim instead of after the publishing link (the publishing-link sync and its failure, the recovery of an unsynced
publication, the two "restore after a failed change" cases, and the restoring link that finds `SKILL.md` present).
That changes more than a sync and its test, so it waits for an owner.

### Packet J, durable Skills claim (2026-12-13)

The save now syncs the directory immediately after renaming the original
`SKILL.md` to the claim. Only then can the journal advance from `prepared`
to `claimed`. On a sync failure, the operation rejects and the next read
restores the original from the claim using the prepared journal. The
existing directory sync policy still applies on Windows.

The failure tests distinguish the claim from the later publication and
rollback links. They inject the latter failures only after a link attempt.
The new failure case checks the original bytes, the prepared journal and
recovery on the next read. The order test checks both directory syncs.
All 40 tests in `skill-markdown-io.test.ts` passed on temporary files.

### Packet L, compact Work age (2026-12-13)

The operator chose option (b). The compact row keeps `threadAge` as an
exception to design decision 11. The common notation would clip long ages
or take width from the title. The existing time element still carries the
timestamp and a title with the date. The stopped widening change is superseded.
The deletion search for step 3 now permits this single age formatter.
