# Session analysis data sources

This document records what the session report and the on-demand session
analysis can truthfully derive from each local harness. The implementation
status and structural audits below are current as of **2026-07-20**.

The important distinction is:

- **report metrics** are normalized rows that may be persisted, included in
  report revisions, snapshots, merge bundles, JSON, and CSV;
- **local detail** is read from the source machine only after the user opens a
  supported session analysis. It is not part of the report revision.

## Quality vocabulary

| Quality | Meaning |
| --- | --- |
| Recorded | The harness stores the metric directly with the relevant event. |
| Derived | The metric is computed from recorded fields with a deterministic rule. |
| Partial | Only part of the history or metric is available locally. |
| Estimated | A useful approximation exists, but the source cannot support exact wording. |
| Unavailable | The local source does not expose enough information. |

An unavailable or estimated metric must not be presented as an exact zero or
as a default setting.

API-value rows preserve the subtotal of every segment whose model has known
pricing. A fully priced row is displayed as `$x`; a partially priced row is
displayed as `≥ $x`, because the subtotal is a lower bound; a row with no
priced segment is displayed as `—`. `costKnown` is true only when every
token-bearing segment is priced, while `costApprox` retains that known
subtotal even when `costKnown` is false.

Report summaries, Overview harness/model groups, breakdown groups and project
groups all total the known API-value subtotal of every visible session — a
partially priced session contributes its priced segments — and expose
priced-session coverage beside it. Means and medians (`meanCost`,
`costPerSession`, `medianCost`, `costPer100Lines`) use fully priced sessions
only. Breakdown percentages are shares of that known subtotal, not shares of an
unknown final bill.

Provenance markers have two visual levels. A neutral `i` is informational: for
example, `title-derived` means the label came from the first prompt or other
session metadata rather than an explicit AI title. An orange `!` is a real
data-quality warning, such as partial usage, unavailable counters, ambiguous
reconciliation, or missing model pricing. The marker describes the affected
metric; it does not mean that the whole source run failed.

The on-demand analysis uses the same scoping rule. A report-versus-local
divergence is the only full warning in that panel. Incomplete timing is shown
beside the affected values as a recorded lower bound (`≥`) and derived upper
bound (`≤`); incomplete prompt attribution and prompt truncation are neutral
notes in the relevant section rather than global session warnings.

## Unified drawer chronology

The session drawer has one continuous view. Its report summary remains visible,
and an explicit analysis action loads local chronology beneath it in the same
scroll. Merely opening the drawer never reads prompt bodies.

The chronology joins tasks and prompts into one ordered timeline. Each task is
one row labelled by its primary prompt preview, with time intervals in the
middle and an aligned token bar on wider screens. A prompt that cannot be
attributed remains an explicit point row instead of being attached to an
invented task. Model and effort phases use a separate band only when at least
two phases exist; a single phase is summarized as a compact legend.

Long gaps between activity blocks are compressed by default into marked breaks,
with a control for restoring the wall-clock scale. Compression changes only
positions: captions, accessible labels, break titles, and displayed durations
always retain the real values. Harness duration semantics also own the row
vocabulary: Codex uses `Task`, while OpenCode and the generic fallback use
`Turn`.

## Collection freshness

The served report has two durable steps: a source run replaces that source's
stored contribution, then publication creates an immutable report revision.
On-demand local detail is read independently from the current source after the
server resolves the selected row's machine, harness, source session, and
projection facts from the requested immutable revision. The browser sends only
the revision and report row identity; it does not choose the local provenance.
This keeps detailed prompts outside the revision while binding the comparison
to the report that the user is viewing.

The immutable revision also records a private source authority for every row.
Only `local-observed` authorizes the server to dereference that row's provenance
against local history. `portable-opaque` identifies a row obtained through a
portable snapshot or merge path: its machine and source-session identifiers are
report metadata, not proof that local detail belongs to that row. Matching
identifiers never upgrade `portable-opaque` to `local-observed`; the row remains
valid for reporting, but its on-demand local detail is denied.

The resulting consistency has three precise meanings:

- `matches-report`: every comparable projection metric, including available
  token counters, agrees with the report revision;
- `differs-from-report`: at least one comparable metric differs;
- `cannot-compare`: the row lacks enough comparable facts to claim a match,
  even though some fields may still have been checked.

A divergence does not prove that the local source is newer. It can also result
from an enriched source, a corrected parser, or comparison with an older
revision. Partial duration or turn coverage, unavailable usage, and unknown
pricing remain limitations of their individual metrics rather than a global
quality status. A successful source status with no source warnings only proves
that its adapter completed; it does not prove that an older long-lived process
loaded the newest collector implementation.

In development, source control lives in the persistent usage-engine task.
Web/SvelteKit HMR neither disposes nor recreates it; engine/runtime package
changes belong to the engine task. Parser cache versions are part of the same
contract:
any change to attribution or serialized session semantics must bump the cache
version so records produced by an older parser cannot be reused under the new
rules.

Portable usage snapshots and merge bundles write schema version 3. Version 3
can preserve bounded, credential-free `UsageRowSource.vcs` display facts while
the imported row becomes `portable-opaque`. Readers migrate genuine version-1
and version-2 files with VCS absent, and reject fields introduced by a newer
version when they appear under an older version number. Portable VCS never
authorizes local detail or provider resolution.

## Support matrix

| Harness | Detailed drawer | Recorded time / session span / gaps | Models and effort | Turns, tools, and prompts | Lineage | Session VCS |
| --- | --- | --- | --- | --- | --- | --- |
| Codex | Supported locally on demand | Recorded completed/aborted task-open windows plus bounded open tasks form a union; span and between-task time are derived | Ordered recorded model and effort phases | Recorded turns and tools; prompts local on demand | Recorded cross-session parents; grouped analysis is explicitly root-scoped | Recorded repository, branch, and commit from the identity-owning session metadata |
| OpenCode | Supported locally on demand | Completed assistant intervals form a union; span and outside-assistant time are derived; open intervals are unavailable | Ordered provider/model phases; recorded `variant`, otherwise effort unavailable | Assistants grouped by native parent user message; prompt-less assistants remain explicit | Native recorded session parent | Repository derived from the session's recorded directory; no historical branch, commit, or PR claim |
| Claude Code | Supported locally on demand | Recorded turn durations form a union; coverage can be recorded, partial, or unavailable; span is derived and never substituted for activity | Recorded message-model phases; effort unavailable | Direct human prompts exclude tool/meta/synthetic events; orphan assistants and untimed turns remain explicit | Agent files link to their observed root; no invented ordinary cross-root lineage | Repository derived from recorded cwd, ordered recorded branch spans, and recorded safe `pr-link` events; no commit claim |
| Cursor | Not supported | Elapsed exists only with retained timestamps; RPC and explicit turn durations are too sparse for a general promise | CSV model segments when available; DB history partial; no inferred effort | Prompt and local-token history are partial | No trustworthy cross-session parent | Unavailable: audited composer/workspace/branch evidence was sparse and non-overlapping, and commit attribution lacks a session key |

## Codex

### Source and derivation

Codex session analysis reads the matching rollout JSONL under
~/.codex/sessions through the hardened local-history reader:

- completed and aborted task-open windows use the source duration field, while
  an open task is bounded by the last locally observed event rather than
  discarded;
- model and effort changes come from turn context;
- cumulative token observations are converted into non-negative deltas and
  assigned to their model/effort phase;
- replayed parent history in forked rollouts is excluded unless a task is
  anchored by the child rollout's own context;
- prompt events are deduplicated and bounded before being returned.

For context compaction, Codex can log a separate summarization response.
The reader keeps the latest `token_usage_record` until a `compacted` event
confirms the same response ID. A regular `token_count` clears the candidate.
Only the response's own `usage` belongs to the matching local thread and
active turn. The reader counts a confirmed ID once, in its model phase,
without moving the cumulative baseline. An unpaired response or a marker
without matching evidence adds nothing. Replayed parent turns stay excluded.
A compaction that opens a turn is recorded before that turn's `turn_context`:
the reader holds it until the context names the model. A manual compaction
turn that records no context is a turn of its own. It shows the model its
response names, or the one of the last context, and no recorded effort. Before
any context, it takes the next model the session names, even when an earlier
compaction named another. Both need the turn's recorded `started_at`, which is
what tells a live turn from a copied one. Without it, a compaction before the
context stays excluded.

Forked rollouts can stamp copied `task_started` events at replay time while
preserving their original, second-resolution `started_at`. A lag over two
seconds is considered replay only when that original start also predates the
rollout itself; delayed local events inside the rollout remain local work. A
replayed token snapshot still advances the cumulative baseline, but it does not
create local tokens, phases, models, turns, tools, prompts, or task duration.
Histories without modern local token snapshots attributable to a task context
retain the legacy cumulative-snapshot fallback.

Task-open time is the union of bounded local task windows: completed tasks use
their recorded durations, aborted tasks use the terminal `turn_aborted`
duration, and open tasks end at the last observed local event. Overlapping
windows are counted once. The metric includes time a request remains open while
Codex waits for tools or subagents, so it must not be described as model
runtime. Session span is the first local task start to the last observed local
task event, and between-task time is the remainder. A grouped campaign displays
the root rollout's task-open time rather than summing overlapping children.
Tokens remain observed counters and API cost remains an estimate from the
pricing table, not an invoice.

Codex does not expose an equivalent of OpenCode's unresolved parent-message
signal. Missing captured prompt text is therefore never reinterpreted as failed
turn attribution. Timing coverage, conservative report coverage, and prompt
attribution are derived independently.

### Sanitized audit observation

One real rollout used to validate the parser contained seven terminal turns
(including an interrupted turn) and seven deduplicated prompts. It changed from
one GPT-5.6 variant at ultra
effort to another at high effort, with 94,279,695 observed tokens. Its recorded
task-open time was 16,361,730 ms, compared with a 31,009,000 ms session span and
14,647,270 ms between tasks. The segmented API-value estimate was about $68.09.

The same sanitized campaign contained 16 rollouts. After replay snapshots were
used only as baselines, it contained 157,086,669 attributable tokens and 37
local turns, with a fully priced API-value estimate of about $125.84. The child
that exposed the bug retained one local GPT-5.6 Sol phase, 1,326,997 tokens,
one turn, 25 tools, 317,750 ms of task-open time, and about $1.21 of API value;
the copied placeholder-model and task history disappeared.

The same audit also contained guardian approval sessions whose recorded model
was `codex-auto-review`. They carry observed tokens, but that internal model has
no public API-price entry. Their API value therefore remains unknown (`—` with
a warning) instead of borrowing the Sol or Terra price. A separate interrupted
rollout emitted `token_count` with `info: null`; its `usage-unavailable`
warning is likewise intentional.

This observation validates the parsing rules; it is not a benchmark or a
billing statement.

## OpenCode

### Source and derivation

OpenCode stores sessions, messages, and parts in its local SQLite databases.
The analysis uses a read-only transaction and derives:

- assistant time from the union of completed assistant intervals, preventing
  overlapping messages from being double-counted;
- session span and outside-assistant time from the session event span;
- ordered phases from the provider/model pair and recorded variant on assistant
  messages;
- token and reported-cost totals from assistant messages and v2 compaction
  calls with token counters;
- report token buckets and API-value estimates segmented by provider/model at
  each assistant message timestamp;
- tools and user prompt text from message parts;
- lineage from the native session parent ID.

In v2, a `compaction` message with a `tokens` object records a separate
summarization call. Tokenless markers add nothing. These calls use the same
message identity and provider rules as assistant messages, including the
exclusion of usage owned by Claude Agent SDK. They can contribute to the
preceding prompt's turn without adding a user prompt or tool invocation.
OpenCode records no completion time for them: duration coverage is partial,
while the session's counters stay complete. A failed call can also lack its
model and provider. It is excluded when every identified call of the session
belongs to Claude Agent SDK. Anywhere else it is a call of an unrecorded model,
with no known price.

Reasoning-token counters are usage metrics, not an effort level. When an
assistant message has no `variant`, the analysis displays effort as unavailable
instead of inferring it from reasoning tokens or undocumented fields. Multiple
assistant messages sharing a parent user message form one displayed turn; the
model and effort on that turn are token-weighted summaries while the phase
timeline preserves the exact changes. The activity timeline keeps each merged
assistant interval as a separate segment, so pauses inside a logical turn stay
visible.

Assistant messages associated with an internal user-role parent remain visible
as prompt-less turns. Their tokens, tools, and intervals therefore reconcile
with the phase and activity timelines, while turn attribution is marked partial
because no human prompt association is available. Legacy OpenCode 0.15.x
records can also lack a resolvable assistant-to-parent association; they remain
visible without an invented prompt association and are likewise marked partial.

### Sanitized audit observations

The live database audit found 519 sessions, 18,871 messages, and 83,513 parts;
the stable database contained 219 sessions, 8,248 messages, and 40,998 parts.
Of 25,053 assistant records across both databases, 25,006 had completed
intervals and 47 remained open.

There were 626 sessions eligible for active-duration derivation: 422 in the
live database and 204 in the stable database. For 148 of them, elapsed time was
more than twice active time. The elapsed/active ratio at the 90th percentile
was 5.85× in the live database and 7.31× in the stable database. Twenty-four
sessions used multiple models and fifteen used multiple providers.

These duration observations are reproducible from aggregate metadata alone.
For each session with non-zero active time, elapsed time is the span between
the earliest and latest valid created/completed timestamps across all messages;
active time is the union of valid completed assistant intervals. Each
database's P90 uses the nearest-rank value at `ceil(0.9 × session_count)`.

The audit found 1,925 direct, non-synthetic user text parts. A separate
message-level query found 1,921 distinct direct user messages with at least one
eligible text or file part; those two units are not interchangeable. The
largest single prompt part was about 55 KB, which is why prompt count,
per-prompt size, and total response budgets are required. It also found 651
legacy assistant records without a resolvable parent, all from observed 0.15.x
formats.

## Claude Code

### Source and derivation

Claude project JSONL is parsed by one pure semantic owner shared by report
collection and local detail. The bounded detail reader opens the exact root or
agent transcript only after the server has authorized the row against an
immutable revision. It derives:

- the session's own records only: the records a forked or resumed session
  replays from its origin (marked by `forkedFrom`, or by the origin's
  `sessionId` kept on a top-level copy) are not read, so that session's
  prompts, calls, rounds and window start at its first own record, and the
  replayed rounds belong to the origin session's analysis;
- direct human prompts from eligible user events, excluding tool results,
  metadata, and synthetic messages;
- usage-bearing assistant responses by stable message/request identity, so
  duplicated JSONL observations do not duplicate tokens or tools. Content-block
  records repeat message-level input/cache counts while output can grow during
  streaming: retain input/cache from the first valid usage and the maximum valid
  output for that identity, never the sum of its observations. Repeated or
  out-of-order snapshots cannot reduce output. Invalid metrics and unsafe merged
  totals are rejected and counted without losing earlier valid usage;
- tool uses across every content-block record of one identity: a `tool_use`
  block usually arrives in a later record than the thinking or text that opened
  the message, so it counts toward the first valid observation's call and round
  even when that later record's usage is absent or rejected. Tool-use ids are
  counted once, so a replayed record adds nothing; an id-less block counts only
  in the first observation, because a later one cannot be told apart from a
  replay. Spawn and message tool calls, the tool results that answer them, and
  recorded turn durations below them join the same round. Tool uses in a
  record whose usage is rejected before any valid observation of its identity
  are not counted;
- ordered recorded model phases, token buckets, tools, prompt association,
  root/agent lineage, branch spans, and recorded pull requests;
- recorded `system.turn_duration` intervals where present, kept separate from
  the derived first-to-last session span.

Claude collection reports `claude.lineage-conflict` when parent links form a
cycle, even when every agent recorded its parent directly. It keeps recorded
links for diagnosis and skips inferred links that would lead into a cycle.
Each session in the cycle or missing an inferred link due to that cycle counts
once in the warning.

Timing is explicit per metric. Complete recorded turn coverage is `recorded`;
some timed and some untimed turns are `partial`; no usable duration records is
`unavailable`. Partial activity is displayed as a lower bound and its
unattributed span as an upper bound. An untimed turn is a point, never a zero-
duration activity block. Effort remains unavailable because no explicit effort
field was found, and thinking blocks are not reinterpreted as effort.

Repository identity is derived locally from the recorded cwd through the
bounded no-follow Git reader. Branches retain their ordered recorded spans.
Safe `pr-link` events are portable recorded facts; malformed, credential-
bearing, cross-repository, or non-HTTPS URLs are rejected. Claude does not
claim a session commit. Current API-versus-subscription configuration remains
an inference about the present setup, not historical per-session evidence.

### Sanitized audit observations

The structural audit covered 107 JSONL files (about 135.6 MB) and 24,136
records: 61 root files and 46 agent files. It identified 403 candidate direct
user prompts without retaining their text.

Only 21 source turn-duration records were present, across seven root sessions.
Seventeen of the 61 root sessions contained a silent event gap longer than one
hour, five exceeded eight hours, and the largest exceeded eight days. Treating
the whole span as active time therefore produces visibly misleading results.

Six of 53 root sessions with real model observations changed model. Pricing all
their tokens at the dominant model produced a combined estimate of $97.99,
versus $83.78 when segmented by model: a 17.0% overstatement for that audited
set. The report collector now applies the segmented rule. No explicit effort
field was found.

A later sanitized branch/PR audit covered 451 JSONL files: 159 root sessions
and 292 agent files, about 51,000 events. All 159 roots contained recorded cwd
and branch observations, 32 observed more than one branch, and 48 `pr-link`
events appeared across five sessions. Only 187 recorded turn-duration events
appeared across 54 sessions, with later trace activity in some files. These
counts support branch spans, recorded PRs, and partial timing; they do not
support treating whole-session span as active time.

## Cursor

### Feasible data and limits

Cursor's local state database can retain composer metadata, some bubble
history, prompt text, model observations, token counters, RPC intervals, and
occasional explicit turn durations. Availability differs substantially by
session and over time.

The optional dashboard CSV is the more trustworthy source for historical
model, token, and cost rows. Its report rows preserve per-model token and API
value segments. The export also contains Max Mode, but the current CSV parser
does not retain that field. A numeric thinking-style field has no stable
documented meaning and must not be mapped to an effort label.

Cursor remains unsupported by the detailed drawer because whole-session active
and idle time cannot currently be stated authoritatively. Any future adapter
must carry partial coverage per metric and reconcile local bubble data with CSV
without duplicating usage.

### Sanitized audit observations

The audited local state database was about 144 MB and contained 342 composer
records. Bubble history remained for 85 sessions, including user prompts in 83
sessions: 402 prompt rows in total, 342 with timestamps. Seventy of those 85
groups retained usable event timestamps.

Model information was observed for 52 groups, including 16 multi-model groups.
The audit found 397 valid client RPC send/end intervals but only five explicit
turn-duration values. Local non-zero token counters existed on 331 bubbles and
ended on 2026-01-26; only two token-bearing rows overlapped usable model
metadata. No configured CSV file was available during the probe.

The Plan 027 VCS ownership audit covered 342 `composerData` records, 338 of
which were valid JSON. Only five had a `workspaceIdentifier`, two had
`activeBranch`, fifteen had `createdOnBranch`, none had a commit hash or
repository field, and no record combined workspace identity with either branch
field. Nine `trackedGitRepos` values were empty arrays. A separate AI-tracking
database contained 369 scored commits across twelve branches, but its schema
had no composer or conversation key. Joining those datasets by branch or time
would be proximity inference, so Cursor VCS was explicitly rejected.

## Prompt confidentiality and portability

Detailed prompt bodies for supported harnesses are read only after the user
requests local analysis. JSONL reads are bounded, reject symlinked history
inputs, and use strict UTF-8 decoding; SQLite adapters use read-only database
transactions and parameter-bound session lookups. Every response is bounded
and resolves the requested source machine and session before returning data.
The response travels to the local browser and remains in client memory until
the analysis is closed or another row is selected.

The detailed prompt collection is separate from report publication and is not
written to report revisions, snapshots, merge bundles, sync payloads, JSON, or
CSV. Per-prompt and total-response budgets can truncate the returned text, so
documentation should say **detailed prompt bodies**, not promise that every
body is complete.

This boundary does not mean portable reports contain no prompt-derived text.
Some collectors, notably Cursor, can use prompt-derived fallback titles.
Session names are normal report fields and can therefore appear in revisions,
snapshots, merge bundles, JSON, and CSV. Claude now uses source-provided titles
or technical session identifiers and does not persist a detailed prompt as its
fallback title. Treat exported reports as potentially containing prompt-
derived titles from other harnesses even though the detailed prompt list is
local-only.

Provider resolution follows the same authority boundary. Recorded safe URLs
may be displayed immediately. Any missing GitHub PR lookup requires an
explicit user action; the server then re-resolves repository and branch from
the trusted exact-revision anchor and invokes bounded `gh` without a shell.
Results and sanitized failures stay in memory and are absent from the store,
initial HTML, snapshots, merge bundles, JSON, and CSV.

## Maintenance checklist

When adding or changing a harness adapter:

1. Record whether every metric is recorded, derived, partial, estimated, or
   unavailable.
2. Preserve source-reported active duration separately from elapsed span.
3. Segment tokens and API-value estimates by the model that produced them.
4. Never infer effort from reasoning tokens, thinking blocks, or undocumented
   numeric flags.
5. Keep prompt bodies behind the local on-demand endpoint with explicit item,
   byte, and response budgets.
6. Add source-appropriate fixtures for malformed metrics, open turns, repeated
   events, model changes, lineage gaps, query binding, strict UTF-8, size
   limits, and symlink rejection.
7. Verify that report revisions, snapshots, sync, merge bundles, JSON, and CSV
   contain no detailed prompt collection.
8. Bump the relevant local parser cache version whenever normalized counters,
   lineage, phases, or replay attribution can change for an unchanged source
   file.
9. Preserve repository, branch, commit, or PR only from deterministic
   session-owned evidence; never join current checkout or attribution data by
   branch/time proximity.
