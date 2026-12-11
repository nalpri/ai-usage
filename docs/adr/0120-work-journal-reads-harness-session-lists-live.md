# ADR 0120: The Work Journal reads harness session lists live in the web server and stores nothing

- **Status**: Proposed
- **Date**: 2026-12-11

## Context

The Work page answers "which task needs me" from the usage store's Work model.
It does not answer a simpler question: what did my harness sessions write a
moment ago, and what did they write over the last days? That answer changes
every few seconds. The store is published by the engine on its own cadence, so
a page built on the store would show a stale picture of exactly the thing it is
meant to make current.

The facts are already on disk. The Claude Desktop registry
(`claude-code-sessions/**/local_*.json`) holds each desktop session's title,
working directory, archive flag, pull requests and its own "needs action" and
status text. The transcripts under `~/.claude/projects` carry a modification
time, and each sub-agent writes its own transcript with a `meta.json` beside
it. Terminal sessions that the desktop app never saw only have their
transcript.

The web server already reads local files directly for session detail through
the hardened `LocalHistoryStorage` of `@ai-usage/local-machine`. ADR 0009 keeps
report data off the control plane and keeps the usage store read-write only in
the engine; it does not forbid a bounded, read-only file read in the web
server.

## Decision

1. `/work/journal` is a sub-route of Work, reached by a "Journal →" link in the
   Work header. It is not a Work lens and does not change the Work views.
2. The web server reads the sources on each request through one procedure,
   `work.journal` (GET, query transport, `bounded-json` answer, `Unavailable`
   as its only declared error). Nothing is written: no store table, no cache
   file, no engine involvement.
3. One reader in `@ai-usage/local-machine` (`work-journal-sources.ts`) owns the
   file reads. It uses `LocalHistoryStorage` and the collectors' path
   resolution (`resolvePathCandidates`) against the web runtime's home
   (`AI_USAGE_HOME`, else `HOME`), so it reads the same roots as the
   collectors. Every read has a byte or count bound. A failure becomes a typed
   `WorkJournalSourceError` and is reported per source, as words without a
   path. A source that fails does not hide the others. When a count bound
   cuts a listing (project directories, transcripts, sub-agents, registry
   files), the most recently modified entries are kept.
4. The pure assembly lives in `@ai-usage/report-core/work-journal`. It applies
   the 14-day window, drops archived desktop sessions, takes terminal
   transcripts from the last 3 days only, splits workers into a folded count,
   and sorts newest first. It reuses the Claude Desktop parser of
   `work-attention-native`. A worker is decided by a heuristic, on terminal
   sessions only: a session without a custom title whose first prompt starts
   with "You are " or whose first line is a markdown H1 (`# `). Desktop
   sessions are never workers. A Codex agent role would count once Codex is
   read.
5. One file never takes the Journal down. A registry time is used only when it
   is a valid instant no later than one minute after the read; otherwise that
   field is treated as absent and the next date in the chain applies. A fact
   that still cannot become a valid entry (no usable time, an id beyond the
   contract's bound) is left out and counted as a skip of its source. Registry
   files of different account or organization directories that carry the same
   Desktop session are shown once, the most recently written copy kept, and
   the others counted. Each source states how many files it read and how many
   sessions fall inside its window.
6. A registry file whose JSON parses but whose format this version rejects
   still claims its CLI sessions, so their transcripts are not shown again as
   terminal sessions. A registry file whose JSON cannot be read at all
   (unreadable, invalid, over the size bound) claims nothing: its transcript is
   shown as a Claude terminal session, and the file is counted as skipped.
7. Codex and OpenCode are listed as "not read in this version". No existing
   reader of their live session lists is safe to reuse from the web server.
8. The browser reads the procedure through the named `live-local-read` Query
   policy: every 10 seconds while the page is visible, again on focus, never
   retried automatically.
9. The isolated demo answers an empty Journal whose sources say the demo reads
   no local history, and never loads the reader (ADR 0003). The e2e runtime
   reads a disposable fixture home and never the operator's.
10. Projects get a colour from an 8-slot categorical palette in the design
    system (`project.p1`…`p8`, separate light and dark steps). The colour
    appears as a spine down each row and as a dot on the project filters; the
    project's name is always written beside it in normal ink.
    `assignProjectColours` is deterministic and does not depend on input
    order. Projects that hash to the same preferred slot are moved to the next
    free one, so up to 8 projects get distinct colours. A project's slot can
    change only when a project with a lower hash enters or leaves the set. The
    colour is used on the Journal only.
11. Each entry carries the command that resumes its session, built by the
    assembly: `claude --resume <id>`, preceded by `cd '<directory>' &&` when
    the working directory is known. The id is the Desktop session's CLI
    session whose transcript file is the most recent (the registry's latest
    one on equal file times, or when no transcript is found), or the terminal
    session's own. An id that is not a plain identifier gives no command. The
    directory is single-quoted as recorded; one holding a backslash or a
    control character is left out, because fish and POSIX shells do not read
    it the same way inside quotes. The page shows the command as text and
    copies it to the clipboard; it runs nothing and opens no application.
12. A row opens in place on what the read already holds: pull requests, the
    sub-agents written in the last three minutes, the directory, the last
    record and the command. Search, the project filter and the "Your move"
    filter are held by the page and are lost on reload; they change neither
    the read nor the URL. The rows under "Now" keep the place they were first
    shown in while they stay there, so a refresh does not reorder them.
13. An open row also shows the session's card: what the usage store holds
    about that session. It is a second procedure, `work.journalSession`,
    asked by CLI session id only while the row is open, and it is the
    Journal's one read of the store: read-only, through one read model
    (`@ai-usage/report-data/work-journal-session-read`), and it writes
    nothing. The card carries the session's volume in the served report (API
    value, tokens, calls, and its sub-agents' apart), the branches the session
    recorded with the days they were seen, each branch's pull requests with
    their last observed state and the other sessions recorded on that branch,
    and the Claude Desktop sessions launched from it or that launched it.
    Branches are taken from the session's own recorded context, not from the
    branch index, so a session the index missed still lists them; shared
    branches (`main` and the like) list no other session. The store is
    collected, so the card can lag the Journal: a session the report has no
    row for says so and keeps whatever else is known, and a failed read says
    it does not establish that nothing is known. A Desktop record this
    version refuses is counted on the card and the rest is still shown. The
    registry's own pull-request list stays in the open row until the card
    lists every pull request it names. Every list is bounded and a
    cut is said; the sub-agent count stays whole while their volume covers
    at most 4,000 rows, and the card says when it covers fewer than all. The card is a bounded
    answer under the `collection-facts-swr` Query policy, one identity per
    session. The demo refuses the procedure; the e2e runtime answers a
    synthetic card and opens no store.

## What "written N ago" claims and does not claim

It claims that the last dated record of the session's transcript, or of one of
its sub-agents' transcripts written in the last three minutes, is N old. The
record is read from a bounded tail of the file. A file's modification time
does not date a session on its own: on the operator's machine 130 transcripts
shared one modification time to the second, months after their last record.
The file's time stands only when the tail holds no dated record, when it
cannot be read, or when the record is dated after the file itself. When no
transcript can be found, the date falls back to the registry's last turn or
activity time. The "Now" group holds the sessions whose own transcript or
sub-agent transcript has a record less than three minutes older than the read.

It does not claim that a process is running, that the model is working, or
that the session will write again. A session that has stopped can still sit
in "Now" for up to three minutes. A session that is thinking for a long time
without writing leaves "Now". The page never uses the word "running". There
is no unread state, because nothing is stored to remember what was seen.

## Consequences

- The page reflects the disk at the moment of the read, independent of the
  engine's publication cadence, and costs nothing when nobody opens it.
- Every visible refresh re-reads the registry, lists the transcript
  directories and reads the tail of each transcript modified inside the
  window. The bounds cap the cost, and the provenance line reports anything
  skipped or truncated.
- The registry walk duplicates about forty lines of the collector's walk,
  because `apps/web` may not import `@ai-usage/local-collectors`. If the walk
  changes, both copies change.
- Codex and OpenCode sessions are absent until a safe reader exists for each.
- The Journal does not change ADR 0009. Its answer is report data served
  through the web server's RPC (data plane, read-only), not the engine's
  control plane. The usage store is not opened.
