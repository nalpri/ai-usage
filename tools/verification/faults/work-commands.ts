import { engineWorkCommands } from '../scenarios/engine-work-commands';
import type { Mutation } from './mutation';

const inCommand = (from: string, to: string) =>
  ({ file: 'packages/usage-store/src/work-thread-commands.ts', from, kind: 'source', to }) as const;

const inCombination = (from: string, to: string) =>
  ({ file: 'packages/usage-store/src/work-thread-combination.ts', from, kind: 'source', to }) as const;

/** What is left of the first commands is seen after the ones that follow, too. */
const STORED_FIRST = { 'parity.stored': ['each', 'together', 'store-together'] } as const;
const TOLD_FIRST = { ...STORED_FIRST, 'parity.result': ['each'] } as const;
const STORED_TOGETHER = { 'parity.stored': ['together', 'store-together'] } as const;
const TOLD_TOGETHER = { ...STORED_TOGETHER, 'parity.result': ['together'] } as const;

export const WORK_COMMAND_MUTATIONS: readonly Mutation[] = [
  {
    fault: inCommand(
      ': { applied: false, followRevision: result.followRevision, ok: true, threadId: result.threadId };',
      ': { applied: result.applied, followRevision: result.followRevision, ok: true, threadId: result.threadId };',
    ),
    id: 'work-command-asked-again-says-that-it-was-done',
    invariants: ['again', 'identified'],
    parity: { 'parity.result': ['each', 'again'] },
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand(
      "    db.query('INSERT INTO work_thread_commands(",
      "    if (!result.ok) {\n      return result;\n    }\n    db.query('INSERT INTO work_thread_commands(",
    ),
    id: 'work-command-that-was-refused-is-not-kept',
    invariants: ['again', 'kept'],
    parity: { 'parity.result': ['again'], 'parity.stored': ['each', 'together', 'store-together', 'again'] },
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand(
      'if (thread.followRevision !== command.expectedRevision) {',
      'if (thread.followRevision < command.expectedRevision) {',
    ),
    id: 'work-command-follows-a-state-that-somebody-else-changed',
    invariants: ['each', 'history'],
    parity: TOLD_FIRST,
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand(" || (thread.followState === 'done' && command.to !== 'following')) {", ') {'),
    id: 'work-command-lets-a-task-wait-after-its-end',
    invariants: ['each', 'tasks', 'history'],
    parity: TOLD_FIRST,
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand(
      "doneAt: command.to === 'done' ? now : null,",
      "doneAt: command.to === 'done' ? now : thread.doneAt,",
    ),
    id: 'work-command-cannot-follow-a-task-again',
    invariants: ['each', 'tasks', 'history', 'kept'],
    parity: TOLD_FIRST,
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand("waitingOn: command.to === 'waiting' ? command.waitingOn : null,", 'waitingOn: null,'),
    id: 'work-command-forgets-what-a-task-waits-for',
    invariants: ['together', 'tasks', 'links', 'history'],
    parity: { 'parity.result': ['together'], 'parity.stored': ['each', 'together', 'store-together'] },
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand('acknowledgedRemainders: command.acknowledgedRemainders,', 'acknowledgedRemainders: [],'),
    id: 'work-command-forgets-what-was-still-open-at-the-end',
    invariants: ['history'],
    parity: STORED_FIRST,
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand(
      'active.count >= WORK_THREAD_BOUNDS.maxLinksPerThread',
      'active.count > WORK_THREAD_BOUNDS.maxLinksPerThread',
    ),
    id: 'work-command-links-one-more-than-a-task-can-have',
    invariants: ['each', 'history'],
    parity: TOLD_FIRST,
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand(
      ').run(now, link.kind, canonicalLinkKey(link.kind, link.key), group);',
      ').run(now, link.kind, canonicalLinkKey(link.kind, link.key), JSON.stringify([link.threadId]));',
    ),
    id: 'work-command-leaves-the-link-of-the-other-task',
    invariants: ['together', 'tasks', 'links', 'history'],
    parity: TOLD_TOGETHER,
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand(
      '        // A session read through the branch has no stored link; the detached row is the veto.\n',
      '        return success(thread);\n',
    ),
    id: 'work-command-does-not-remember-that-a-session-does-not-belong',
    invariants: ['each', 'together', 'links', 'history'],
    parity: { ...STORED_FIRST, 'parity.result': ['each', 'together'] },
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand(
      'VALUES (?, ?, ?, 0, ?, ?)`).run(machineId, key, now, now, dismissedAt);',
      'VALUES (?, ?, ?, 1, ?, ?)`).run(machineId, key, now, now, dismissedAt);',
    ),
    id: 'work-command-takes-an-unknown-ticket-for-an-assigned-one',
    invariants: ['tickets'],
    parity: STORED_FIRST,
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand('if (thread.note === command.note) {', 'if (false) {'),
    id: 'work-command-tells-the-same-note-twice',
    invariants: ['each', 'history'],
    parity: TOLD_FIRST,
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand('if (keptId !== null) {', 'if (false) {'),
    id: 'work-command-changes-a-task-that-belongs-to-another',
    invariants: ['each', 'together', 'tasks', 'links', 'history', 'kept'],
    parity: { 'parity.result': ['each', 'together'], 'parity.stored': ['each', 'together', 'store-together'] },
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand('if (thread.followRevision !== expected.get(thread.threadId)) {', 'if (false) {'),
    id: 'work-command-combines-what-changed-since',
    invariants: ['together', 'again', 'kept'],
    parity: { 'parity.result': ['together', 'again'], 'parity.stored': ['together', 'store-together'] },
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand('if (decision.keptThreadId !== kept.threadId) {', 'if (false) {'),
    id: 'work-command-combines-into-the-task-that-was-asked',
    invariants: ['together', 'tasks', 'history', 'kept'],
    parity: TOLD_TOGETHER,
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand('if (blockers.length > 0) {', 'if (false) {'),
    id: 'work-command-combines-in-spite-of-a-wait',
    invariants: ['each', 'together', 'again', 'tasks', 'links', 'history', 'kept'],
    parity: { ...STORED_FIRST, 'parity.result': ['each', 'together', 'again'] },
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand(
      "const next = { ...member, followRevision: member.followRevision + 1, updatedAt: now };\n    saveThread(db, next);\n    addEvent(db, next, now, 'combined'",
      "const next = { ...member, updatedAt: now };\n    saveThread(db, next);\n    addEvent(db, next, now, 'combined'",
    ),
    id: 'work-command-leaves-the-revision-of-what-is-combined',
    invariants: ['together', 'tasks', 'kept'],
    parity: TOLD_TOGETHER,
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand('    wait !== null &&\n', '    wait === undefined &&\n'),
    id: 'work-command-separates-under-a-wait',
    invariants: ['together', 'tasks', 'links', 'history'],
    parity: TOLD_TOGETHER,
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand('if (kept.followRevision !== command.expectedRevision) {', 'if (false) {'),
    id: 'work-command-separates-what-changed-since',
    invariants: ['each', 'together'],
    parity: { ...STORED_FIRST, 'parity.result': ['each', 'together'] },
    scenario: engineWorkCommands,
  },
  {
    fault: {
      file: 'packages/report-core/src/work-thread.ts',
      from: 'maxTitle: 200,',
      kind: 'source',
      to: 'maxTitle: 201,',
    },
    id: 'work-command-takes-a-longer-name',
    invariants: ['no-command'],
    parity: { 'parity.result': ['refused'], 'parity.stored': ['refused'] },
    scenario: engineWorkCommands,
  },
  {
    fault: inCommand(
      "  switch (command.op) {\n    case 'combine':",
      "  if (thread.followState === 'done' && command.op !== 'set-follow-state') {\n    return failure('invalid-transition', 'This follow-state transition is not allowed', thread.followRevision);\n  }\n  switch (command.op) {\n    case 'combine':",
    ),
    id: 'work-command-changes-nothing-of-a-task-that-ended',
    invariants: ['each', 'together', 'tasks', 'links', 'history', 'kept'],
    parity: { ...STORED_FIRST, 'parity.result': ['each', 'together'] },
    scenario: engineWorkCommands,
  },
  {
    fault: inCombination('if (keys.length === 1 && key !== undefined) {', 'if (false) {'),
    id: 'work-command-does-not-know-a-ticket-by-the-branch',
    invariants: ['together', 'tasks', 'history', 'kept'],
    parity: TOLD_TOGETHER,
    scenario: engineWorkCommands,
  },
  {
    fault: inCombination('group.delete(threadId);', 'group.add(threadId);'),
    id: 'work-command-combines-a-task-that-its-ticket-was-taken-from',
    invariants: ['together', 'kept'],
    parity: TOLD_TOGETHER,
    scenario: engineWorkCommands,
  },
  {
    fault: {
      file: 'packages/report-core/src/work-thread.ts',
      from: '    threads.toSorted(\n      (left, right) => left.createdAt.localeCompare(right.createdAt) || left.threadId.localeCompare(right.threadId),\n    )[0];',
      kind: 'source',
      to: '    threads[0];',
    },
    id: 'work-command-combines-into-the-first-that-was-named',
    invariants: ['together', 'tasks', 'links', 'history', 'kept'],
    parity: TOLD_TOGETHER,
    scenario: engineWorkCommands,
  },
];
