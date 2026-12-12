# ADR 0095: Collection degrades per history file

- **Status**: Accepted
- **Date**: 2026-12-05
- **Extends**: 0016 (collect everything), 0017 (absence is a gap), 0047 (Codex
  per-file failure, decision 4), 0089 (collector-declared retirement)

## Context

ADR 0047 decision 4 made an unreadable Codex rollout cost only itself: the
collector keeps the typed error, reports one counted warning, weakens the
skill observation tiers, writes no cache entry and retries the file on the
next pass. The Claude collector had no such rule. One Claude history file that
could not be read (a damaged tail that is not UTF-8, a file deleted between
the listing and the read) failed the whole Claude collection on every pass,
so every Claude session stopped updating until someone repaired the file by
hand. The shared directory listing had the same weakness one level up: an
entry removed between `readdir` and its `lstat`, or a subdirectory removed
between its parent's listing and its own read, failed the whole walk.

ADR 0089 makes skipping a file safe for the store: a row the pass does not
emit stays active, and only an explicit collector declaration retires one.
What skipping must not do is emit a smaller row for a session whose fuller
copy went unread, or declare a retirement the pass did not observe.

## Decision

The per-file rule of ADR 0047 decision 4 applies to every file-based
collector, starting with Claude.

1. **A failed file costs itself.** A Claude history file whose read fails
   with a `LocalHistoryError` is kept as that typed failure. The pass reports
   one `claude` warning with the count (operation `unreadableHistoryFile`,
   `rejectedRecords` = count, the first failure's operation and path for local
   diagnosis), adds one rejected source per file to the Claude invocation
   tier (not to the malformed skill record count), writes no cache entry for
   the file and retries it on the next pass. Defects are not caught: the
   collector uses `Effect.result` on the typed failure, never a catch-all.
2. **A failed file blocks retirement and replacement.** The failed file stays
   in the walked list, so the prompt-history fallback never replaces it by a
   zero-token "usage unavailable" row. It enters copy selection as a result
   with no row that never parsed without usage, so its Session id can neither
   be retired nor have the failed copy preferred over a readable one. The rows
   of a Session id with a failed copy are withheld from the pass even when
   another copy was read: the unread copy may be the fuller one, and a shorter
   row would overwrite the stored one. The stored row stays active and the
   Session is read again on the next pass that reads every copy. The
   `unreadableHistoryFile` message counts the Sessions withheld this way.
3. **The shared reader is unchanged.** A truncated multi-byte tail is still a
   read failure of that file. The decoder is shared by every harness and by
   the archive path; per-file isolation already bounds the cost to the file.
4. **A vanished entry is skipped, not failed.** In `readDir`, an entry whose
   `lstat` fails with `ENOENT` is omitted. In the walk, a directory other than
   the root whose read fails with `ENOENT` is skipped. Any other error, and
   any failure of the root directory, still fails as before.

Warnings for loss come first in the Claude warning list, because the control
plane keeps at most eight warnings per source: `unreadableHistoryFile`, then
the existing validation warnings, then lineage.

## Consequences

- A damaged Claude history file no longer stops Claude collection; the pass
  says how many files it skipped, and the skill observation producer of that
  pass is recorded as partial.
- A transient failure (a file deleted mid-pass) produces one warning for one
  pass; the next pass no longer lists the file.
- The Claude collector's cache and walk moved to their own modules
  (`collectors/claude-cache.ts`, `local-machine/src/history-walk.ts`) to make
  room under the 1,000-line cap; `walkFiles` is still exported from
  `@ai-usage/local-machine/local-history`.

## Record budget (2026-12-05)

A Claude history file over `MAX_CLAUDE_RECORDS` (100,000) records was refused
whole: it yielded no usage row and only a skill-observation truncation
warning, so a very long session froze or never appeared.

1. **The records within the budget are read and the row is a lower bound**
   (ADR 0016). The parser reads the first `MAX_CLAUDE_RECORDS` records. When
   they make a session, its projection is `partial`, the session detail's
   `grouping` coverage carries reason `record-budget` with status `partial`
   and an unknown omitted count (`null`), and the report facts carry
   `omittedRecords`, the count left unread. When they make no session, the
   transcript is rejected with reason `record-budget` and the slice's
   rejected usage count, never observed empty, so it is never retired. A
   usage reply past the budget is not counted: the row is a lower bound, not
   a guess. Skill extraction reads the same records and reports itself
   truncated.
2. **One counted warning.** The Claude collector caches a
   `recordBudgetTruncated` flag per file (cache version 26) and reports one
   `claude` warning (operation `historyRecordBudget`, `rejectedRecords` = the
   number of files) after `unreadableHistoryFile` and before the existing
   warnings, on cold and warm passes alike.

The collector still holds every record of the file in memory before parsing;
bounding that is left to the collection-seams work (plan 146).

## File budget (2026-12-05)

Over `HISTORY_SCAN_MAX_FILES` (50,000) history files the strict walk fails
with `walkFiles.completenessLimit`, so Claude collection failed outright, and
the retention advice the product gives (raise `cleanupPeriodDays`) brings that
cliff closer.

1. **Read the newest files.** `walkNewestFiles`
   (`@ai-usage/local-machine/local-history`) visits the whole tree with the
   strict walk's depth bound, symlink exclusion and vanished-entry rule, and
   keeps the `maxFiles` most recently modified matching files (`mtimeMs` from
   the directory listing, ties by path), in walk order. It returns them with
   the count of omitted files and the caller-supplied key of each omitted file
   (the Claude Session id; never the omitted paths). It holds at most twice
   `maxFiles` candidates at once and still fails with
   `walkFiles.completenessLimit` past `HISTORY_SCAN_MAX_VISITED_FILES`
   (1,000,000) matching files, so the work stays bounded. `walkFiles` keeps its
   fail-closed contract for the callers that need the whole tree or nothing.
2. **A pass with omitted files claims nothing it did not see.** An omitted
   file is indistinguishable from a pruned one, so such a Claude pass declares
   no retirement, emits no prompt-history fallback row, withholds the rows of
   every Session id among the omitted keys (the omitted copy may be the
   fuller one, decision 2), adds the omitted count to the invocation tier's
   rejected sources, and reports one `claude` warning (operation
   `historyFileBudget`, `rejectedRecords` = omitted files, the withheld
   Sessions counted in its message) after `unreadableHistoryFile` and before
   `historyRecordBudget`.

## Codex listing (2026-12-05)

The Codex listing applies the file budget rule to both rollout directories
(ADR 0047, amendment of 2026-12-05): each walk keeps its most recently changed
rollout files, and a list with omitted files is incomplete the way one without
`archived_sessions` is. Such a pass declares no retirement, including import
retirements, and withholds every session whose id the file name of an omitted
or unreadable rollout may carry, counting them in the `historyFileBudget` or
`unreadableHistoryFile` warning.

## Codex quota backfill listing (2026-12-07)

The rollout quota backfill (`collectCodexRolloutQuotaBatch`, plan 146 packet
E) lists `~/.codex/sessions` through `walkNewestFiles` instead of the strict
walk, which failed every backfill past 50,000 rollout files. It keeps the most
recently changed rollouts and still lists only the active directory (ADR 0047,
amendment of 2026-12-05). The backfill only adds Quota observations, so an
omitted rollout retires and withholds nothing; and it reads from its window
start, so an omitted rollout, changed before every kept one, matters only when
more than 50,000 rollouts changed inside the window. Such an omission is
reported: the batch carries `unlistedFiles`, and the quota refresh turns a
non-zero count into a warning on its result, so a truncated listing is never
taken for the whole history. Each rollout is read from the copy ADR 0047 picks
among all its copies on disk (the plain file over its archive): when the budget
kept that copy it is read, whatever happened to the other one; when the budget
cut it, the rollout is left out whole and counted once there, so a kept archive
never stands in for a cut plain file. Two copies of one kind are ordered by
their paths, which the listing does not keep for a cut copy, so a kept copy
beside a cut copy of the same kind is not read either: that rollout is left out
and counted rather than guessed. `unlistedFiles` counts the files the backfill
would have read, one per rollout left out.

## Unrecognized record types (2026-12-05)

A Claude Code format change used to pass silently: a record of a new type was
ignored like housekeeping. The parser now knows its record types
(`CLAUDE_KNOWN_RECORD_TYPES`: the ones it consults, the housekeeping it
ignores, and the types a census of real transcripts found) and counts every
object record of another declared type, keeping up to eight distinct names
reduced to `[a-zA-Z0-9._-]` and 64 characters. The count is informational: it
changes no classification, no retirement and no `partial` flag. The collector
caches it per file (the same cache version 26) and reports one `claude`
warning (operation `unrecognizedRecordType`, `rejectedRecords` = the count,
the names in the local message) last, after lineage.

## Evidence

- `packages/local-collectors/src/collectors/claude.ts`
  (`readClaudeFileOrFailure`, `claudeRecordBudgetTruncated`,
  `collectClaudeResultWith`), `packages/local-collectors/src/collectors/claude-copies.ts`
  (`withholdClaudeSessions`),
  `packages/local-machine/src/history-walk.ts` (`walkNewestFiles`),
  `packages/local-machine/src/claude-session-facts.ts`
  (`parseClaudeTranscript`, `extractClaudeSkillObservations`)
- `packages/local-machine/src/local-history.ts` (`readDir`),
  `packages/local-machine/src/history-walk.ts` (`readWalkedDirectory`)
- Tests: `packages/local-collectors/src/claude-collector-cache.test.ts`
  (unreadable file, retry, no fallback row, no retirement, withheld shorter
  copy, over the record budget, unknown record types, past the file budget)
  and
  `packages/local-machine/src/local-history.test.ts` (vanished subdirectory,
  root and non-`ENOENT` failures, vanished entry, newest files past the
  budget, visited-file bound),
  `packages/local-machine/src/claude-session-facts.test.ts` (over the record
  budget, unrecognized record types).
