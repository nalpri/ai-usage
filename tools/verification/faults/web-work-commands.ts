import { webWorkCommands } from '../scenarios/web-work-commands';
import type { Mutation } from './mutation';
import { inBuilt } from './work';

/** Something else reaches the engine than what the page asked. */
const handedOn = (command: string) =>
  inBuilt(
    'work-threads.server',
    'const result = await ports.executeCommand(command);',
    `const result = await ports.executeCommand(${command});`,
  );

export const WEB_WORK_COMMAND_MUTATIONS: readonly Mutation[] = [
  {
    fault: inBuilt(
      'work-threads.server',
      'const result = await ports.executeCommand(command);',
      'const result = await ports.executeCommand(command);\n\tif (!result.ok) throw new Error(result.message);',
    ),
    id: 'page-hears-that-a-refused-command-failed',
    invariants: ['told'],
    parity: { 'parity.result': ['asked'] },
    scenario: webWorkCommands,
  },
  {
    fault: handedOn('{ ...command, commandId: crypto.randomUUID() }'),
    id: 'page-command-counts-each-time-it-is-sent',
    invariants: ['told', 'stored'],
    parity: { 'parity.result': ['asked'], 'parity.stored': ['asked', 'store'] },
    scenario: webWorkCommands,
  },
  {
    fault: handedOn("command.op === 'set-follow-state' ? { ...command, waitingOn: null } : command"),
    id: 'page-command-loses-the-review-that-is-awaited',
    invariants: ['stored'],
    parity: { 'parity.stored': ['asked', 'store'] },
    scenario: webWorkCommands,
  },
  {
    fault: handedOn("command.op === 'set-note' ? { ...command, note: command.note?.trim() ?? null } : command"),
    id: 'page-command-takes-the-blanks-around-a-note-away',
    invariants: ['stored'],
    parity: { 'parity.stored': ['asked', 'store'] },
    scenario: webWorkCommands,
  },
  {
    fault: inBuilt(
      'work-thread',
      'maximum: WORK_THREAD_BOUNDS.maxCombinedThreads,\n\t\tminimum: 2',
      'maximum: WORK_THREAD_BOUNDS.maxCombinedThreads,\n\t\tminimum: 1',
    ),
    id: 'page-command-combines-a-task-with-itself',
    invariants: ['told'],
    parity: { 'parity.result': ['asked'] },
    scenario: webWorkCommands,
  },
];
