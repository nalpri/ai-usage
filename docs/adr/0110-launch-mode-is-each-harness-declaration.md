# ADR 0110: Launch mode is each harness's own declaration

- **Status**: Consolidated under [ADR 0050](README.md#work-and-execution) (2026-12-12)
- **Date**: 2026-12-06
- **Extends**: 0016 (collect everything, present faithfully), 0017 (absence is a gap), 0081 (Work branch evidence)

## Context

The report's Origin says who started a session (human, delegated, automated
review). Every root Claude transcript is Human, including the `claude -p`
review workers ai-usage launches, and every `codex exec` run is Human too,
because Codex declares `thread_source: "user"` for it. Codex already records
how a session was started in the row's `source.launchMode` (`exec` or
`interactive`), and that value already reaches the browser in every Sessions
row, but nothing showed it and Claude never set it.

Claude Code writes an `entrypoint` string on its transcript records. The
installed Claude Code (2.1.337) sets it from the process: `sdk-cli` when the
run is non-interactive (`-p`/`--print`, `--init-only`, `--sdk-url`, or no
TTY on stdout), `cli` for an interactive terminal, and a host value when a
host launches it (`claude-vscode` for the editor extension, `claude-desktop`
for the Desktop app, `sdk-ts`/`sdk-py` for the Agent SDKs). A census of the
operator's history on 2026-12-06 (metadata only, counts only) found, for
root transcripts of the last 90 days:

| first `entrypoint` | root transcripts | listed by the Claude Desktop registry |
|---|---:|---:|
| `claude-desktop` | 195 | 186 |
| `sdk-ts` | 195 (64 of them forks) | 0 |
| `cli` | 8 | 0 |
| `sdk-cli` | 8 | 0 |
| `opencode` | 2 | 0 |
| absent | 1 | 0 |

Older root transcripts add `cli` 61, `sdk-ts` 76, `claude-vscode` 16 and
absent 2. Every Desktop session in the registry (186) is `claude-desktop`, so
Desktop sessions are no longer `sdk-ts`. `sdk-ts` stays shared by Agent SDK
programs and OpenCode's `claude-agent` provider (ADR 0090), which is not one
launch mode. No transcript's own first value differed from the first value of
the whole file (the replayed prefix of ADR 0099 never changed the answer).

Codex rollouts of the last 90 days declared only the `source` strings `vscode`
(434), `exec` (61) and `cli` (2), plus sub-agent objects. In the served
revision, root Codex sessions declared `exec` hold 3,941,695,582 of
31,311,852,402 root Codex tokens: 12.6 %.

## Decision

1. **`launchMode` says how the harness says the session was started, not who
   drove it.** `exec` is a non-interactive run (`codex exec`, `claude -p`);
   `interactive` is a terminal, editor or desktop session. A person can type
   `claude -p`, and a program can drive a Desktop session.
2. **Each harness maps only the values whose meaning it fixes.**
   - Codex (unchanged): `session_meta.payload.source` `exec` gives `exec`;
     another string gives `interactive`; a sub-agent object or no source
     gives nothing.
   - Claude: the session's own first string `entrypoint` in file order.
     `sdk-cli` gives `exec`; `cli` gives `interactive`. Claude Code writes
     these two only when no host set a value, and chooses between them by its
     own TTY test. A host value (`claude-desktop`, `claude-vscode`, `sdk-ts`,
     `sdk-py`, `opencode`, `mcp`, `remote*`, anything unseen) is kept even for a
     run the host starts without a TTY, so it names the host, not a launch
     mode, and gives nothing. Sub-agent files and sidechain
     transcripts give nothing: their origin already says how they started.
   - OpenCode and Cursor declare nothing that is read today.
3. **An ambiguous or unrecognised value leaves the field absent.** Absence is
   a gap (ADR 0017), never an `unknown` value, and the row keeps its exact
   shape (the key is not written).
4. **Work: a session declared `exec` joins a task but creates none,** for every
   harness. ADR 0081's rule for `codex exec` now covers Claude print-mode runs
   as well. A Claude session without a launch mode still creates tasks as
   before.
5. **The Sessions row shows "Non-interactive" when a harness declared `exec`.**
   `interactive` and absence show nothing. A launch filter or a timeline
   dimension (a served column, a usage schema change) is deferred behind a
   threshold: non-interactive root sessions at 10 % or more of root-session
   tokens for at least one harness. The 2026-12-06 census meets it for Codex
   (12.6 %), so opening that follow-up plan is the operator's decision.

## Consequences

- The Claude collector cache version 27 (shared with plans 157 and 154) makes
  the first pass re-read every Claude transcript; root transcripts whose first
  `entrypoint` maps gain `source.launchMode`. On the census figures, a few
  Claude rows become `exec` and stop creating Work tasks; the `cli` rows
  become `interactive`, which changes nothing visible or in Work. Desktop,
  editor and SDK-hosted rows, most of the history, keep no launch mode.
- Rows whose transcript was purged keep no launch mode, which is accurate.
- No validator, bundle or schema changes: `launchMode` keeps its two values,
  so an older ai-usage on another machine still reads the new rows.
- A Claude Code change to its entrypoint values needs the census again before
  the mapping grows.

## Rejected alternatives

- **Mapping `sdk-ts` to `exec`.** It would label OpenCode `claude-agent` turns
  and any SDK-hosted interactive session as non-interactive and remove them
  from task creation on an ambiguous signal.
- **Mapping `claude-desktop` and `claude-vscode` to `interactive`.** They are
  host labels like `sdk-ts`: the host keeps its value when it runs Claude Code
  without a TTY (a scheduled or headless Desktop run), so `interactive` would
  claim something the harness did not say. The Desktop registry lists every
  Desktop session as `claude-desktop`, which says where the session ran, not
  how it was launched.
- **A "Driven by: human / automated" facet.** It claims who drove the session,
  which no harness declares.

## Evidence

- Mapping: `claudeLaunchMode` in
  [`claude-session-facts.ts`](../../packages/local-machine/src/claude-session-facts.ts),
  tests under "launch mode declared by the transcript entrypoint" in
  [`claude-session-facts.test.ts`](../../packages/local-machine/src/claude-session-facts.test.ts).
- Collector: "collects the launch mode a root Claude transcript declares" in
  [`db-collectors.test.ts`](../../packages/local-collectors/src/db-collectors.test.ts).
- Work: "a Claude session declared non-interactive creates no task" in
  [`work-thread-branches.test.ts`](../../packages/report-data/src/work-thread-branches.test.ts).
- Codex mapping: [`codex-history.ts`](../../packages/local-collectors/src/codex-history.ts).
- Plan: [`plans/153-driven-by-facet.md`](../../plans/153-driven-by-facet.md).
- Sessions row: `launchLabel` in
  [`session-cell-projection.ts`](../../apps/web/src/lib/features/sessions/table/session-cell-projection.ts),
  tested in
  [`session-table-model.test.ts`](../../apps/web/src/lib/features/sessions/table/session-table-model.test.ts).
