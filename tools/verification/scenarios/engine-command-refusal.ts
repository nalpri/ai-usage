import type { JsonValue } from '../digest';
import { type HttpRequest, type Observation, recordOf, valueAt } from '../replay/action';
import { differences } from '../replay/difference';
import type { Scenario } from '../replay/replay';
import { effectsOfActions, responsesOf, rowsOf } from './projections';
import { codexTool, engineRequest, MACHINE, machineFiles, procedureCall } from './synthetic';

const NOW = '2026-07-15T10:00:00.000Z';
const NEW_LABEL = 'renamed-machine';
const JSON_TYPE = 'application/json';
const AUTHORIZED = {
  authorization: 'Bearer {token}',
  'content-type': JSON_TYPE,
  'x-ai-usage-protocol-version': '5',
};

const rename = (sequence: number, extra: Readonly<Record<string, JsonValue>> = {}): string =>
  engineRequest(sequence, { command: 'set-machine-label', label: NEW_LABEL, ...extra });

const commands = (body: string, headers: Readonly<Record<string, string>> = AUTHORIZED): HttpRequest => ({
  body,
  headers,
  method: 'POST',
  path: '/v1/commands',
});

/** Each asks for a visible change, in a way the engine must refuse. */
const REFUSED = [
  {
    code: 'authentication-failed',
    request: commands(rename(2), { ...AUTHORIZED, authorization: 'Bearer wrong' }),
    status: 401,
  },
  {
    code: 'protocol-mismatch',
    request: commands(rename(3), { ...AUTHORIZED, 'x-ai-usage-protocol-version': '4' }),
    status: 426,
  },
  { code: 'command-rejected', request: commands(engineRequest(4, { command: 'erase-everything' })), status: 400 },
  { code: 'command-rejected', request: commands(rename(5, { unknown: true })), status: 400 },
  { code: 'command-rejected', request: commands(rename(6, { label: 7 })), status: 400 },
  { code: 'command-rejected', request: commands(rename(7).slice(0, -1)), status: 400 },
  {
    code: 'command-rejected',
    request: commands(rename(8), { ...AUTHORIZED, 'content-type': 'text/plain' }),
    status: 415,
  },
  { code: 'request-too-large', request: commands(rename(9, { label: 'x'.repeat(12 * 1024 * 1024) })), status: 413 },
] as const;

const WEB_REFUSED = [
  {
    request: {
      ...procedureCall('POST', 'sync.setMachineLabel', { label: NEW_LABEL }),
      headers: { 'content-type': JSON_TYPE, 'sec-fetch-site': 'cross-site' },
    },
    status: 403,
  },
  { request: procedureCall('GET', 'sync.setMachineLabel', { label: NEW_LABEL }), status: 405 },
  { request: procedureCall('POST', 'sync.setMachineLabel', { label: 7 }), status: 400 },
] as const;

const PROCESS_REFUSALS = ['refused-once', 'refused-option'];

const serve = (requests: readonly HttpRequest[]) => ({ kind: 'engine-http', requests }) as const;

/** A serving engine notes, at every start, which coding tools it finds. */
const STARTUP_LOG = 'executor_observations';

/** What one start of a serving engine added to the store: the tools it noted, and any other value it changed. */
const growthBetween = (observation: Observation, before: string, after: string): JsonValue => {
  const [earlier, later] = [before, after].map((action) => {
    const tables = valueAt(recordOf(observation, action).result, ['tables']) as Record<string, JsonValue[]>;
    const { [STARTUP_LOG]: startups = [], usage_store_metadata: metadata = [], ...content } = tables;
    const counters = metadata.map((row) => [valueAt(row, ['key']), valueAt(row, ['value']) ?? null]);
    return { content: { ...content, metadata: Object.fromEntries(counters) }, startups: startups.length };
  });
  const changes = differences(earlier?.content, later?.content).map(({ expected, observed, path }) => ({
    by: typeof expected === 'number' && typeof observed === 'number' ? observed - expected : 'replaced',
    path,
  }));
  return { changes, startups: Number(later?.startups) - Number(earlier?.startups) };
};

const labelsOf = (observation: Observation, action: string): JsonValue =>
  rowsOf(observation, action, 'usage_local_machine').map(({ machine_label: label }) => label ?? null);

const endingOf = (observation: Observation, action: string): JsonValue => {
  const { result } = recordOf(observation, action);
  return { exitCode: valueAt(result, ['exitCode']) ?? null, stdout: valueAt(result, ['stdout']) ?? null };
};

/** A command that is refused changes nothing, whichever way it is refused. The last action shows it could have. */
export const engineCommandRefusal: Scenario = {
  cases: [
    {
      expected: REFUSED.map(({ code, status }) => ({ code, status })),
      id: 'engine.command-refusal/engine-answers',
      project: (observation) =>
        responsesOf(observation, 'refused').map(({ body, status }) => ({
          code: valueAt(body, ['error', 'code']) ?? null,
          status,
        })),
    },
    {
      expected: WEB_REFUSED.map(({ status }) => status),
      id: 'engine.command-refusal/web-answers',
      project: (observation) => responsesOf(observation, 'refused-by-web').map(({ status }) => status),
    },
    {
      expected: PROCESS_REFUSALS.map(() => ({ exitCode: 1, stdout: '' })),
      id: 'engine.command-refusal/process-endings',
      project: (observation) => PROCESS_REFUSALS.map((name) => endingOf(observation, name)),
    },
    {
      // Exactly what serving alone does: each start counts itself and notes both coding tools.
      expected: Array.from({ length: 2 }, () => ({ changes: [{ by: 1, path: '/metadata/generation' }], startups: 2 })),
      id: 'engine.command-refusal/store-while-serving',
      project: (observation) => [
        growthBetween(observation, 'store-served', 'store-served-again'),
        growthBetween(observation, 'store-served-again', 'store-refused'),
      ],
    },
    {
      expected: [],
      id: 'engine.command-refusal/effects-while-serving',
      project: (observation) => {
        const [served, refused] = ['served-again', 'refused'].map((name) => {
          const { calls, files } = recordOf(observation, name);
          return { calls, files } as unknown as JsonValue;
        });
        return differences(served, refused).map(({ path }) => path);
      },
    },
    {
      expected: [...PROCESS_REFUSALS, 'refused-by-web'].map(() => ({ calls: 0, files: [] })),
      id: 'engine.command-refusal/other-effects',
      project: (observation) => effectsOfActions(observation, [...PROCESS_REFUSALS, 'refused-by-web']),
    },
    {
      // The same command, once allowed, is seen by every one of these observations.
      expected: { accepted: [200], after: [NEW_LABEL], before: [MACHINE.label], files: ['modified'] },
      id: 'engine.command-refusal/accepted-control',
      project: (observation) => ({
        accepted: responsesOf(observation, 'accepted').map(({ status }) => status),
        after: labelsOf(observation, 'store-accepted'),
        before: labelsOf(observation, 'store-refused'),
        files: recordOf(observation, 'accepted')
          .files.filter(({ path }) => path.endsWith('machine.json'))
          .map(({ change }) => change),
      }),
    },
  ],
  fixture: {
    files: machineFiles,
    id: 'engine.command-refusal',
    tools: { codex: codexTool(20, '2026-07-15T13:00:00.000Z') },
    version: 1,
  },
  id: 'engine.command-refusal',
  perform: async ({ play }) => {
    await play('publish', { kind: 'engine-once', request: engineRequest(1, { command: 'publish' }) }, NOW);
    // Serving makes the engine collect. The second time shows what serving alone changes in a store it knows.
    await play('served', serve([]), NOW);
    await play('store-served', { kind: 'store' }, NOW);
    await play('served-again', serve([]), NOW);
    await play('store-served-again', { kind: 'store' }, NOW);
    await play('refused', serve(REFUSED.map(({ request }) => request)), NOW);
    await play('store-refused', { kind: 'store' }, NOW);
    await play('refused-once', { kind: 'engine-once', request: rename(10, { unknown: true }) }, NOW);
    await play('refused-option', { arguments: ['quota', '--no-such-option'], kind: 'cli' }, NOW);
    await play('refused-by-web', { kind: 'web', requests: WEB_REFUSED.map(({ request }) => request) }, NOW);
    await play('accepted', serve([commands(rename(11))]), NOW);
    await play('store-accepted', { kind: 'store' }, NOW);
  },
};
