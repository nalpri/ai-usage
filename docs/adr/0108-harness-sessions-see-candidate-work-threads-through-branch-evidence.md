# ADR 0108: Harness sessions see candidate Work threads through branch evidence

- **Status**: Consolidated under [ADR 0058](README.md#work-and-execution) (2026-12-12)
- **Date**: 2026-12-06
- **Extends**: [ADR 0058](0058-harness-sessions-read-work-context-through-one-bounded-projection.md)
  (one bounded Work context projection), [ADR 0063](0063-durable-work-threads-and-personal-follow-up.md)
  (Work threads and the operator's follow state), [ADR 0081](0081-work-branch-evidence.md)
  (branch evidence)
- **Cites**: [ADR 0078](0078-work-association-evidence-and-activity.md)

## Context

A Claude Code or Codex session that resumes work in a checkout asks the Work
context (`work.context` over MCP, `ai-usage work context` on the CLI) what is
going on there. Until now the answer carried the Work attention model only:
waits, decisions and linked facts. No Work thread appeared in it, so the agent
could not know which task the operator thinks the checkout belongs to, its
objective and note, or that the operator already marked it Done. The only
callers of the Work thread reads were the web server's.

Step 1 of plan 151 counted, on a copy of the operator's store (2026-12-06), the
ten checkouts whose root sessions (interactive, exec, unknown) recorded a branch
most recently. None resolved to exactly one thread when narrowed by the
checkout's last observed branch. Six had no usable observation (no observation,
or a removed worktree), and the four observed ones were on a branch no thread
holds or no session recorded (three on the default branch). Taking each
checkout's most recently recorded branch as the caller's current branch, six of
the ten resolved to exactly one thread and the other four to none. The branch
index held one revision and no row without a source path.

## Decision

1. **A lookup, never a link.** For a checkout scope, the Work context lists
   **candidate Work threads**. The read writes nothing, creates no link, never
   changes follow state, and never presents a candidate as the checkout's task.
2. **The evidence is branch evidence.** A thread is a candidate for a scope
   path when it holds an active `branch` link equal to a branch index key
   (`work_session_branches.link_key`) of a root session (role interactive, exec
   or unknown) on the local machine whose recorded source path is the scope path
   or inside it. Paths compare literally with a directory boundary, without
   `LIKE`; a non-absolute recorded path never matches. The operator's session
   veto applies per candidate exactly as the Work view applies it
   (`branchSessionVetoSql`). A thread left with no unvetoed evidence is not a
   candidate.
3. **Narrowing never falls back.** The checkout's latest status observation of
   any outcome is read. When it read a branch, only keys on that branch remain;
   if no session recorded it, the answer is no candidate
   (`observed-branch-not-recorded`), never an older branch. A caller may supply
   its current branch per checkout path (`--branch` on the CLI, `branches` on
   MCP); it is used instead of the observation, with the same rule
   (`supplied-branch-not-recorded`). The observation's branch, outcome and date
   are always reported.
4. **Combined tasks** read as their kept thread, which lists its members'
   active links (ADR 0080).
5. **Every follow state is listed.** A Done thread holding the branch is a
   candidate; its `followState` and `doneAt` say the operator ended the
   follow-up. Open threads come first, then the latest evidence, then the id.
6. **Never choose.** Each scope path resolves to `one-candidate`,
   `several-candidates` (all listed up to the bound) or `no-candidate` with a
   reason (`no-branch-evidence`, `observed-branch-not-recorded`,
   `supplied-branch-not-recorded`, `no-thread-holds-branch`). The branch index
   state is reported once; an index the engine has not built yields no
   candidate anywhere. A store whose local machine is not published yet
   cannot attribute any recorded session to this machine: every path says
   `local-machine-unknown`, never that no branch was recorded.
7. **A project label resolves nothing**: `threads.applicability` is
   `not-applicable-for-project-label`. A projection of a supplied dataset that
   did not read the threads says `not-read`.
8. **Bounds**: at most 5 threads per answer, 20 active links and 3 evidence
   entries per thread, each cut counted. Threads are cut for bytes after
   decisions and before waits; a cut thread keeps its id in the resolutions.
   Resolutions and evidence name a scope path by `scopeIndex`, never by copy,
   and a supplied branch appears once, in the scope (a resolution only says
   `branchSupplied`), so ten paths at the path bound still fit the 64 KiB
   answer. A scope whose own encoding leaves no room under the ceiling for the
   parts that are never cut is refused with the typed code `scope-too-large`,
   never answered past the bound. The CLI prints its message, which says the
   scope is too large to answer within the bound and to pass fewer or shorter
   checkout paths, or no branches; `work.context` carries the code only, like
   its other failures. Neither names a path, because stored data (observed
   branches, kept thread ids) can cause it too.
9. **`schemaVersion` 2.** Before, the absence of threads meant "not read"; now
   an empty candidate list for a checkout scope is an assertion. A consumer
   pinned to version 1 can tell.

The fields that cross are the operator's continuation fields: id, title,
objective, note, follow state, waiting reason and target, intent, project
label, done and update dates, and the active links (kind, key, provenance).
Thread titles may come from GitHub or Jira; they travel inside the existing
retrieved-data envelope, which is not doubled.

The store query `queryWorkThreadCheckoutCandidates`
(`packages/usage-store/src/work-thread-reads.ts`) runs on one read-only
connection; the projection `packages/report-data/src/work-context-threads.ts`
is internal to `report-data`. The thread read opens its own connection after
the attention read, so the two sections may come from different snapshots
(plan 137 owns a shared snapshot). A store failure of the thread read fails the
whole read with the existing typed codes. No table, column or index is added.

### Why this is not a working-directory match (ADR 0078)

ADR 0078 says: "Shared checkout identity is not task identity. We reject
guessing associations from titles, working directories or arbitrary mentions."
This read keeps that rule:

- (a) The evidence is the repository and branch a harness recorded, already
  canonicalized by the engine's branch index and equal to a branch link the
  thread holds (ADR 0081). The checkout path only chooses which recorded
  branches to look at; a checkout whose sessions recorded no branch yields no
  candidate.
- (b) A shared checkout that held several branches yields several candidates,
  listed and never chosen; the observed or supplied branch narrows them without
  falling back.
- (c) The result is never stored, linked or used to change follow state, so
  ADR 0078's rule about associations is untouched.
- (d) A project label, a directory name, is not resolved at all.

## Rejected alternatives

- **Run `git` from the edges** to read the checkout's branch and remote: the
  CLI and MCP server would start processes, and the host-alias
  canonicalization that makes branch keys comparable lives in the engine; a
  second copy would drift.
- **Choose one candidate** among several (most recent, most sessions): a guess
  presented as the task.
- **Resolve a project label** to threads: a directory name is not evidence.
- **Let agents write** notes, follow state or links: rejected by ADR 0063.
- **A separate `work.threads` tool**: a second tool to register and discover
  for what one call can answer.

## Consequences

- An agent sees its candidate task, its objective and the operator's note, and
  that a task is Done, without the operator restating them.
- Without a usable observation, an agent that supplies its current branch gets
  an exact answer; without either, it gets every candidate the checkout's
  recorded branches name.
- The Work context consumers move to `schemaVersion` 2.

Evidence: `packages/usage-store/src/work-thread-checkout-candidates.test.ts`,
`packages/report-data/src/work-context-read.test.ts`,
`apps/cli/src/work-context.test.ts`, `apps/cli/src/cli.test.ts`,
`apps/mcp/src/main.test.ts`, `packages/mcp-adapter/src/index.test.ts`.
