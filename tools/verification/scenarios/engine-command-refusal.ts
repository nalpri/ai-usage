import { canonicalJson, type JsonValue } from '../digest';
import { type Action, type HttpRequest, NO_EFFECTS, type Observation, recordOf, valueAt } from '../replay/action';
import { differences } from '../replay/difference';
import { procedureRequest } from '../replay/procedures';
import type { Scenario } from '../replay/replay';
import { effectsOfActions, responsesOf, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { codexTool, engineRequest, MACHINE, machineFiles } from './synthetic';

const LABELS = { command: 'renamed-by-command', once: 'renamed-once', page: 'renamed-by-page' } as const;
const NEW_LABEL = LABELS.command;
const BETWEEN = ['renamed-between-1', 'renamed-between-2'] as const;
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

const renameByPage = (method: 'GET' | 'POST', label: JsonValue): HttpRequest =>
  procedureRequest(method, { input: { label }, procedure: 'sync.setMachineLabel' });

const WEB_REFUSED = [
  {
    request: {
      ...renameByPage('POST', NEW_LABEL),
      headers: { 'content-type': JSON_TYPE, 'sec-fetch-site': 'cross-site' },
    },
    status: 403,
  },
  { request: renameByPage('GET', NEW_LABEL), status: 405 },
  { request: renameByPage('POST', 7), status: 400 },
] as const;

/** How a process says no. The words tell a refusal from a crash, which also ends with 1 and also changes nothing. */
const PROCESS_REFUSALS = {
  'refused-once':
    'Usage engine failed to start or complete its command.\nusage-engine startupFailureKind=startup-failure',
  'refused-option': 'Error: Unknown option for quota: --no-such-option',
} as const;
const REFUSING_PROCESSES = Object.keys(PROCESS_REFUSALS);

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

const serve = (requests: readonly HttpRequest[]) => ({ kind: 'engine-http', requests }) as const;

/** A serving engine notes, at every start, which coding tools it finds. */
const STARTUP_LOG = 'executor_observations';

/** What serving alone added to the store: the tools each start noted, and any other value it changed. */
const growthBetween = (observation: Observation, before: string, after: string): JsonValue => {
  const [earlier, later] = [before, after].map((action) => {
    // A store that is missing has no table. That is told by its own case, and shows here as every row replaced.
    const tables = (valueAt(recordOf(observation, action).written ?? null, ['tables']) ?? {}) as Record<
      string,
      JsonValue[]
    >;
    const { [STARTUP_LOG]: startups = [], usage_store_metadata: metadata = [], ...content } = tables;
    const counters = metadata.map((row) => [valueAt(row, ['key']), valueAt(row, ['value']) ?? null]);
    return { content: { ...content, metadata: Object.fromEntries(counters) }, startups };
  });
  const changes = differences(earlier?.content, later?.content).map(({ expected, observed, path }) => ({
    by: typeof expected === 'number' && typeof observed === 'number' ? observed - expected : 'replaced',
    path,
  }));
  const kept = new Set(later?.startups.map(canonicalJson));
  return {
    changes,
    startupsAdded: Number(later?.startups.length) - Number(earlier?.startups.length),
    startupsLost: Number(earlier?.startups.filter((row) => !kept.has(canonicalJson(row))).length),
  };
};

/** Exactly what serving alone does: a start counts itself and notes both coding tools. */
const ONE_START = { changes: [{ by: 1, path: '/metadata/generation' }], startupsAdded: 2, startupsLost: 0 };

const labelsOf = (observation: Observation, action: string): JsonValue =>
  rowsOf(observation, action, 'usage_local_machine').map(({ machine_label: label }) => label ?? null);

/** What one action changed that another, which only served, did not. */
const effectsBeyond = (observation: Observation, served: string, asked: string): JsonValue => {
  const [alone, answering] = [served, asked].map((name) => {
    const { calls, files, leftRunning, stored } = recordOf(observation, name);
    return { calls, files, leftRunning, stored } as unknown as JsonValue;
  });
  return differences(alone, answering).map(({ path }) => path);
};

const renamed = (label: string) => ({
  change: 'modified',
  content: { id: MACHINE.id, label },
  kind: 'file',
  mode: '600',
  path: '<home>/.config/ai-usage/machine.json',
});

/** A command that is refused changes nothing, whichever way it is refused. The last actions show each way could have. */
export const engineCommandRefusal: Scenario = {
  cases: [
    ...sharedCases('engine.command-refusal', {
      endings: REFUSING_PROCESSES.map((action) => ({ action, ending: 'exited 1', process: 'command' })),
      files: [
        { action: 'between-1', ...renamed(BETWEEN[0]) },
        { action: 'accepted-once', ...renamed(LABELS.once) },
        { action: 'accepted', ...renamed(LABELS.command) },
        { action: 'between-2', ...renamed(BETWEEN[1]) },
        { action: 'accepted-by-web', ...renamed(LABELS.page) },
      ],
    }),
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
      expected: Object.entries(PROCESS_REFUSALS).map(([action, stderr]) => ({ action, stderr, stdout: '' })),
      id: 'engine.command-refusal/process-answers',
      project: (observation) =>
        REFUSING_PROCESSES.map((action) => {
          const { result } = recordOf(observation, action);
          return { action, stderr: valueAt(result, ['stderr']) ?? null, stdout: valueAt(result, ['stdout']) ?? null };
        }),
    },
    {
      expected: { refused: ONE_START, 'refused-by-web': ONE_START },
      id: 'engine.command-refusal/store-while-serving',
      project: (observation) => ({
        refused: growthBetween(observation, 'store-served', 'store-refused'),
        'refused-by-web': growthBetween(observation, 'store-served-with-web', 'store-refused-by-web'),
      }),
    },
    {
      expected: { refused: [], 'refused-by-web': [] },
      id: 'engine.command-refusal/effects-while-serving',
      project: (observation) => ({
        refused: effectsBeyond(observation, 'served', 'refused'),
        'refused-by-web': effectsBeyond(observation, 'served-with-web', 'refused-by-web'),
      }),
    },
    {
      expected: REFUSING_PROCESSES.map(() => NO_EFFECTS),
      id: 'engine.command-refusal/process-effects',
      project: (observation) => effectsOfActions(observation, REFUSING_PROCESSES),
    },
    {
      // The same change, once asked for properly, is made and seen by each way.
      expected: {
        answers: { accepted: [200], 'accepted-by-web': [200] },
        labels: [[MACHINE.label], [LABELS.once], [LABELS.command], [LABELS.page]],
      },
      id: 'engine.command-refusal/accepted-controls',
      project: (observation) => ({
        answers: Object.fromEntries(
          ['accepted', 'accepted-by-web'].map((action) => [
            action,
            responsesOf(observation, action).map(({ status }) => status),
          ]),
        ),
        labels: ['store-refused-by-web', 'store-accepted-once', 'store-accepted', 'store-accepted-by-web'].map(
          (action) => labelsOf(observation, action),
        ),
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
    const perform = async (name: string, action: Action, minute: number): Promise<void> => {
      const at = instant(minute);
      await play(name, action, at);
      await play(`store-${name}`, { kind: 'store' }, at);
    };
    const web = (requests: readonly HttpRequest[]) => ({ besideEngine: true, kind: 'web', requests }) as const;
    const once = (request: string) => ({ kind: 'engine-once', request }) as const;
    await perform('publish', once(engineRequest(1, { command: 'publish' })), 0);
    // Serving makes the engine collect. Refused requests come at the instant it last did, in a store it knows: serving
    // alone then changes next to nothing, and a refusal that dates an older row again is seen. A port publishes a quota
    // reading at the next start, so a start that reads one comes before the start that is compared.
    await perform('first-served', serve([]), 1);
    await play('publish-reading', once(engineRequest(16, { command: 'publish' })), instant(2));
    await play('settled', serve([]), instant(3));
    await perform('served', serve([]), 3);
    await perform('refused', serve(REFUSED.map(({ request }) => request)), 3);
    await perform('refused-once', once(rename(10, { unknown: true })), 4);
    await perform('refused-option', { arguments: ['quota', '--no-such-option'], kind: 'cli' }, 4);
    await play('settled-again', serve([]), instant(5));
    await perform('served-with-web', web([]), 5);
    await perform('refused-by-web', web(WEB_REFUSED.map(({ request }) => request)), 5);
    // The store keeps the three latest revisions, and chooses between two of one instant by their random identifiers.
    // A serving engine publishes twice at each of its instants. These publish once, so that only the action declared
    // undecided meets that choice.
    await play('publish-again', once(engineRequest(11, { command: 'publish' })), instant(6));
    await play('between-1', once(rename(12, { label: BETWEEN[0] })), instant(7));
    await perform('accepted-once', once(rename(13, { label: LABELS.once })), 8);
    await perform('accepted', serve([commands(rename(14))]), 9);
    await play('between-2', once(rename(15, { label: BETWEEN[1] })), instant(10));
    await perform('accepted-by-web', web([renameByPage('POST', LABELS.page)]), 11);
  },
  undecided: { 'between-1': ['served_report_local_context', 'served_report_revisions', 'served_report_support'] },
};
