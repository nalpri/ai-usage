# Work Journal and session card: hand-off (2026-12-12)

This branch is parked as a draft pull request. It is not meant to be merged as
it stands. This note says what was built, what was explored, what the operator
thought of it, and what is left, so the work can be picked up later.

It is a working note, not an executable plan: it has no row in
`plans/README.md`. Before anything here is merged, delete this file or turn
what remains into a numbered plan.

## Why this exists

The operator found `/work` unusable as an overview. The stated need, in order:

1. "An overview of what I am doing right now." The acceptance case is a
   multi-day session that was running the whole time and did not appear at the
   top of `/work`.
2. Open a session and see its branches, its worktrees, the other sessions that
   worked on the same branches, the branches created from that one session,
   when each happened, a link, and the cost in tokens. The purpose is to
   identify quickly which session matches what the operator has in mind.
3. Go beyond AI sessions towards a real work view built on what the
   application already collects: pull-request state, reviews to do, commented
   pull requests that need an action, drafts to mark ready, later Jira
   tickets. One integrated view in the end, not one view per tool.

## Verdicts so far

- Three throwaway layouts were shown on real data; the operator preferred the
  chronological "Journal" (a "Now" group, then one group per day). The
  prototype is not in this branch.
- First integration (commit 1): readable, but "the small labels look cheap",
  something in "Now" flickered, and a read-only list loses what `/work` could
  do.
- Second pass (commit 2, rows that open, filters, resume command): more
  legible than `/work`, but it "loses the whole point of the view" (need 2).
- Session card (commit 2): "a bit better, still not great". Work stopped here
  at the operator's request. No direction was chosen for a next attempt.

Treat the layout as unsettled. The read paths and their tests are the durable
part; the page is a draft.

## What the branch contains

Commit 1, `feat(work): a Journal page reads the harness session lists live;
project colours (ADR 0120)`:

- `/work/journal`, reached from `/work`. The web server reads the Claude
  Desktop registry and the Claude terminal transcripts on each request and
  stores nothing (`work.journal`, GET, `live-local-read` Query policy, 10 s).
- Pure assembly in `packages/report-core/src/work-journal.ts`; the file reader
  in `packages/local-machine/src/work-journal-sources.ts`; the server module
  `apps/web/src/server/work-journal.server.ts`; the page under
  `apps/web/src/lib/features/work/journal/`.
- A categorical colour per project: eight slots in the design-system preset
  (`project.p1` to `p8`), assigned by
  `apps/web/src/lib/foundation/presentation/project-colour.ts`. Colour is
  never the only channel: the project name is always written.

Commit 2, the second pass and the session card:

- A row opens in place (`journal-entry.svelte`): pull requests from the
  registry, sub-agents written in the last three minutes, directory, last
  record, and the command that resumes the session, with "Copy resume
  command" and "Copy directory". Nothing is ever run.
- Search, a project filter and a "Your move" filter, held by the page. The
  rows under "Now" keep their place across refreshes.
- The resume command is built in `workJournalResume`
  (`packages/report-core/src/work-journal.ts`). It quotes the directory for
  POSIX shells and fish, and falls back to the plain `claude --resume <id>`
  when the directory holds a backslash or a control character.
- The session card: a second procedure, `work.journalSession` (POST, input
  `{ cliSessionId }`), asked only while a row is open. It is the Journal's one
  read of the usage store, read-only.
  - Types and bounds: `packages/report-core/src/work-journal-session.ts`.
  - SQL reads: `packages/usage-store/src/work-journal-session-store.ts`.
  - Snapshot read and pure assembly:
    `packages/report-data/src/work-journal-session-read.ts`
    (`queryWorkJournalSessionCard`, `assembleWorkJournalSessionCard`).
  - Contract: `workContract.journalSession` in
    `packages/web-contract/src/work.ts`.
  - Server: `apps/web/src/server/work-journal-session.server.ts`; the demo
    refuses the procedure, the e2e runtime answers a synthetic card.
  - Page: `journal-session-card.svelte` and `journal-session-model.ts`.
- What the card shows: output tokens first, then the other counters, calls,
  turns and span, with a link to the session's page; sub-agents apart; each
  recorded branch with its days, its directory when the Desktop registry
  recorded one, its pull requests with their last observed state in words, and
  the other sessions recorded on it; the remaining pull requests, the settled
  ones folded behind their count; the session it was launched from and the
  sessions launched from it.

Every decision is recorded in
`docs/adr/0120-work-journal-reads-harness-session-lists-live.md` (decisions 1
to 13; status Proposed).

## Explorations and what they showed

- **Audit of `/work`.** The view ranks durable Work threads; nothing puts the
  session that is writing right now first, and nothing dates a session by its
  last record.
- **A reference dashboard the operator pointed at (N2).** It mirrors each
  work tool in its own tab, which made it usable from the first day. Its "to
  do" list is a pure function over the loaded sources: review requested, own
  pull request blocked or ready, ticket and pull request out of step. Its
  "activity" is the messages of other people since the reader's last message
  in each thread, not the GitHub notification inbox. It reads GitHub through
  search queries (authored, reviewed, commented, review requested) and Jira
  through its command-line client, tying a ticket to a pull request by the
  key in the title.
- **What the usage store already holds** (checked on a real store, read-only):
  served session rows with tokens, calls, turns and the branch spans a session
  recorded (`source.vcs`); the branch index `work_session_branches`; the
  Claude Desktop registry copy with written branches and the launching
  session; pull-request observations with state, draft, review decision,
  checks roll-up and unresolved review threads, refreshed every ten minutes.
- **What is not collected today:** comments waiting for the operator's reply;
  whether a requested review is still pending; `git worktree list`; Jira; the
  fork or resume lineage of terminal sessions.

## Verification state at the last commit

Run from the worktree root unless a directory is named:

- `bun run check`, `bun run lint`, `bun run typecheck`: exit 0.
- `bun test` per package: report-core 2117 pass, usage-store 1278,
  report-data 376, web-contract 1325, local-machine 717, design-system 114.
- `apps/web`: `bun test src ./*.test.ts bundle/initial-closure.test.ts
  bundle/closure-delta.test.ts`: 3473 pass.
- `apps/web`: `bun --bun playwright test e2e/work-journal.spec.ts`: 1 passed,
  axe included.
- Not run: `bun run verify`, the full browser suite, the production smoke.
- Observed by hand on a real store, read-only: the acceptance session opens on
  its branches, pull requests, launched sessions and tokens; no horizontal
  overflow at 1400, 900 and 375 px.

One independent review round ran on the session card. Fixed: the registry's
pull-request list was hidden as soon as the card listed any pull request, so
one declared since the last collection could vanish; a Desktop record this
version refuses failed the whole card; one pull request reached through two
host spellings could be listed twice; "the N most recent" was wrong when a
launched record was refused. Not changed, on purpose: pull requests attached
to a branch are matched on repository and head, not on host, so a remote
cloned under an SSH alias still finds them. The fixes were not reviewed a
second time.

## Known gaps

- A Journal session with no known CLI session id has no card.
- The card reads the collected report, so it can lag the Journal; it says so.
- No automated test covers the 10 s refresh with a row open (checked by hand).
- The session's own served row is found by a scan of the current revision
  (the same predicate as `querySessionRowsBySourceSessionIds`); its cost on a
  very large revision was not measured.
- Codex and OpenCode sessions are listed as "not read in this version".
- The clipboard path is proven only by the browser test.

## What is left, in the order it was proposed

None of this is authorized; each needs the operator's go.

1. **Decide the shape of the view.** The open question is product, not code:
   what the first screen must answer. Two leads from the operator's words: the
   running session is line one, and the view should be about work, not about
   AI sessions.
2. **A "to do" band derived from what is already stored**, in the manner of
   the reference dashboard: own pull requests with failing checks, with
   changes requested, with unresolved threads, drafts whose checks pass. It
   needs no new collection.
3. **New collections** for what the store does not hold: comments awaiting a
   reply, pending review requests, `git worktree list`, Jira.
4. **Worktrees on the card.** The card shows directories the Desktop registry
   recorded, not the worktrees that exist now.

## Resuming

- A new worktree needs `bun install --frozen-lockfile --ignore-scripts` before
  any gate.
- After a style change, run `bun run dev:prepare` in `apps/web` and restart
  the dev server: the generated styles are read at start.
- Never start an engine against a real store from this branch; the page and
  the card only need read access.

## Pitfalls met

- In `served_report_rows` the `harness` column holds the display name
  (`Claude Code`); the harness key is in the row JSON (`source.harnessKey`).
- A session can be missing from `work_session_branches` while its served row
  records its branches; the card reads the row, not the index, for that
  reason.
- A long session can have thousands of sub-agent rows: the card counts them
  all and sums at most 4,000, and says when it sums fewer than all.
- Sessions on a model with no published price have no API value: the card
  leads with tokens and writes what the value leaves out.
- The Journal rows are server-rendered: a `<details>` opened before hydration
  has already fired its `toggle` event. The row reads `details.open` when it
  mounts; `bind:open` closes the row instead.
