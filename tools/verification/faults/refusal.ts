import type { JsonValue } from '../digest';
import { engineCommandRefusal } from '../scenarios/engine-command-refusal';
import type { Mutation } from './mutation';

const CONTROL = 'apps/usage-engine/src/control-server.ts';

/** What a refused command stored stays in the store. Every later action that writes shows it, and every reading. */
const STORED_FROM_THE_REFUSAL_ON = [
  ...['refused', 'served-with-web', 'refused-by-web', 'accepted-once', 'accepted', 'accepted-by-web'].flatMap(
    (action) => [action, `store-${action}`],
  ),
  'store-refused-once',
  'store-refused-option',
  'settled-again',
  'publish-again',
  'between-1',
  'between-2',
];

const reportingSuccess = (answer: JsonValue): JsonValue => ({
  ...(answer as Readonly<Record<string, JsonValue>>),
  exitCode: 0,
});

/** An engine that carries a command out as it should, and says something else of its end to whoever listens. */
const tellingOtherwise = (
  id: string,
  tell: string,
  { invariants = [], results = ['accepted'] }: { readonly invariants?: string[]; readonly results?: string[] } = {},
): Mutation => ({
  fault: {
    file: 'packages/usage-engine-runtime/src/runtime-command-coordinator.ts',
    from: '    dependencies.onCompletion(completion);',
    kind: 'source',
    to: tell,
  },
  id,
  invariants,
  parity: { 'parity.result': results },
  scenario: engineCommandRefusal,
});

/** The page server waits for the end of a command as well, and answers with it. */
const HEARD_BY_PAGES = { invariants: ['accepted-controls'], results: ['accepted', 'accepted-by-web'] };

export const REFUSAL_MUTATIONS: readonly Mutation[] = [
  // All that was seen before it, and all that comes after, is still compared. It is waited for, so it comes first here.
  // Only the harness gives its commands such names: the page server would wait for the end of its own as long again.
  tellingOtherwise(
    'command-that-is-carried-out-never-ends',
    `    if (!completion.commandId.startsWith('20000000-')) dependencies.onCompletion(completion);`,
  ),
  tellingOtherwise(
    'command-that-is-carried-out-ends-as-failed',
    `    const { command, commandId, completedAt } = completion;
    const error = { code: 'command-failed' as const, message: 'It failed.' };
    dependencies.onCompletion({ command, commandId, completedAt, error, state: 'failed' });`,
    HEARD_BY_PAGES,
  ),
  tellingOtherwise(
    'command-ends-twice',
    `    dependencies.onCompletion(completion);
    dependencies.onCompletion(completion);`,
  ),
  {
    fault: {
      file: 'apps/usage-engine/src/control-event-stream.ts',
      from: '        cancel: () => subscriber.close(),',
      kind: 'source',
      // Once whoever waited for the end listens no more, however long that took, and before all ends are read again.
      to: `        cancel: () => {
          subscriber.close();
          const told = eventBuffer.findLast(({ event }) => event === 'command-completed') as any;
          if (told?.completion.state === 'succeeded' && told.completion.commandId.startsWith('20000000-')) {
            const { output: _, ...ended } = told.completion;
            const error = { code: 'command-failed', message: 'It failed.' };
            const sequence = parseUsageEngineEventSequence(Number(eventBuffer.at(-1)?.sequence) + 1);
            const eventId = usageEngineEventIdFor('engine', sequence);
            publish({ ...told, completion: { ...ended, error, state: 'failed' }, eventId, sequence });
          }
        },`,
    },
    id: 'command-ends-again-later-as-failed',
    invariants: [],
    parity: { 'parity.result': ['accepted'] },
    scenario: engineCommandRefusal,
  },
  {
    fault: {
      file: CONTROL,
      from: 'commandRequest = parseUsageEngineCommandRequest(parseBodyJson(bytes));',
      kind: 'source',
      to: `const { command: { unknown: _, ...command }, ...rest } = parseBodyJson(bytes) as any;
        commandRequest = parseUsageEngineCommandRequest({ ...rest, command });`,
    },
    id: 'unknown-property-is-ignored',
    invariants: ['engine-answers', 'store-while-serving', 'effects-while-serving', 'accepted-controls', 'public-files'],
    parity: {
      'parity.files': ['refused'],
      'parity.result': ['refused'],
      'parity.stored': STORED_FROM_THE_REFUSAL_ON,
    },
    scenario: engineCommandRefusal,
  },
  {
    fault: { file: CONTROL, from: "'cache-control': 'no-store',", kind: 'source', to: "'cache-control': 'no-cache'," },
    id: 'engine-lets-its-answers-be-kept',
    invariants: [],
    parity: { 'parity.result': ['refused', 'accepted'] },
    scenario: engineCommandRefusal,
  },
  {
    fault: {
      file: 'apps/usage-engine/src/rendezvous-file.ts',
      from: 'protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION, targetId,',
      kind: 'source',
      to: "protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION, targetId: 'a'.repeat(64),",
    },
    id: 'engine-is-found-under-another-name',
    // The page server looks for its engine by the same document, and does not ask one of another installation.
    invariants: ['public-files', 'accepted-controls'],
    parity: {
      'parity.files': ['accepted-by-web'],
      'parity.result': [
        ...['first-served', 'settled', 'served', 'refused', 'settled-again'],
        ...['served-with-web', 'refused-by-web', 'accepted', 'accepted-by-web'],
      ],
      'parity.stored': ['accepted-by-web', 'store-accepted-by-web'],
    },
    scenario: engineCommandRefusal,
  },
  {
    fault: {
      action: 'refused-once',
      kind: 'excess',
      program: `Bun.spawn([process.execPath, '-e', 'setInterval(() => undefined, 1000)'],
        { detached: true, stderr: 'ignore', stdin: 'ignore', stdout: 'ignore' }).unref();
        process.exit(0);`,
    },
    id: 'refused-command-leaves-a-process',
    invariants: ['left-running', 'process-effects'],
    parity: { 'parity.left-running': ['refused-once'] },
    scenario: engineCommandRefusal,
  },
  {
    fault: { action: 'refused-once', change: reportingSuccess, kind: 'answer' },
    id: 'refusal-reports-success',
    invariants: ['endings'],
    parity: { 'parity.result': ['refused-once'] },
    scenario: engineCommandRefusal,
  },
  {
    fault: {
      action: 'refused-by-web',
      kind: 'excess',
      program: "require('node:fs').writeFileSync(process.env.HOME + '/.config/ai-usage/refused.json', '{}')",
    },
    id: 'refused-request-leaves-a-file',
    invariants: ['effects-while-serving', 'public-files'],
    parity: { 'parity.files': ['refused-by-web'] },
    scenario: engineCommandRefusal,
  },
  {
    fault: {
      action: 'refused',
      kind: 'excess',
      program: `const { Database } = require('bun:sqlite');
        const store = new Database(process.env.HOME + '/.config/ai-usage/usage-store.sqlite');
        store.run("UPDATE usage_local_machine SET machine_label = 'renamed-machine'");
        store.close();`,
    },
    id: 'refused-command-is-stored',
    invariants: ['store-while-serving'],
    parity: { 'parity.stored': STORED_FROM_THE_REFUSAL_ON },
    scenario: engineCommandRefusal,
  },
];
