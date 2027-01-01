import type { JsonValue } from '../digest';
import { NO_EFFECTS, type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { allTold, answerTo, greeting, SPOKEN_VERSION, talk, toldBy, usesTool } from './conversations';
import { effectsOfActions, pick, type Row } from './projections';
import { sharedCases } from './shared-cases';
import { atOnce, cli, stepsOf } from './step-results';
import { codexTool, machineFiles } from './synthetic';
import { ALL_WORK, CHECKOUT_SCOPE, collectsWork, collectWork, WORK, workHistoryFiles, workIn } from './work-history';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

const UNKNOWN = '50000000-0000-4000-8000-000000000001';

const REQUEST = {
  action: 'read-only-review',
  checkout: { path: WORK.checkout },
  constraints: [],
  criteria: [],
  objective: 'Check the synthetic change.',
  schemaVersion: 1,
  scope: { commit: 'HEAD', kind: 'commit' },
  taskCategory: 'correctness',
};
const CHOICE = { kind: 'choice', qualificationId: UNKNOWN, routeId: 'synthetic', selectorVersion: 'synthetic/1' };
const START = { idempotencyKey: 'synthetic-key', request: REQUEST, selection: CHOICE };
const VERIFICATION = { evaluation: { kind: 'verification', verdict: 'confirmed' }, jobId: UNKNOWN };

/** One question to each tool of delegation, about a job and a route nobody knows. */
const DELEGATIONS = [
  usesTool('delegation.list', {}),
  usesTool('delegation.status', { jobId: UNKNOWN }),
  usesTool('delegation.cancel', { jobId: UNKNOWN }),
  usesTool('delegation.qualify', { request: REQUEST }),
  usesTool('delegation.start', START),
  usesTool('delegation.evaluate', VERIFICATION),
];

/** Inputs of `work.context` that name no scope, two of them, or something else. */
const UNUSABLE = {
  'a branch without a checkout': { branches: ['main'], projectLabel: 'repository' },
  'a field nobody knows': { checkout: WORK.checkout },
  'a label too long': { projectLabel: 'x'.repeat(257) },
  'a relative checkout': { checkoutPath: 'repository' },
  'more than it reads': Object.fromEntries(Array.from({ length: 65 }, (_, index) => ['x'.repeat(index + 1), index])),
  'no scope': {},
  'two scopes': { checkoutPath: WORK.checkout, projectLabel: 'repository' },
};

/** What each refusal is about. How it is said belongs to the library that says it, and is only compared. */
const REFUSED_FOR: Readonly<Record<keyof typeof UNUSABLE, string>> = {
  'a branch without a checkout': 'invalid-input',
  'a field nobody knows': 'checkout',
  'a label too long': 'projectLabel',
  'a relative checkout': 'invalid-input',
  'more than it reads': '64',
  'no scope': 'invalid-input',
  'two scopes': 'invalid-input',
};

const QUESTIONS = {
  answers: talk(
    usesTool('work.context', { branches: [WORK.branch], checkoutPath: WORK.checkout }),
    usesTool('work.context', { projectLabel: 'repository', sinceDays: 7 }),
  ),
  'checkout on the command line': cli(
    'work',
    'context',
    '--checkout',
    WORK.checkout,
    '--branch',
    WORK.branch,
    '--json',
  ),
  // The client is gone before it is answered.
  'client gone': { ...talk(...DELEGATIONS.slice(0, 2)), hangsUp: true },
  'label on the command line': cli('work', 'context', '--project-label', 'repository', '--since-days', '7', '--json'),
  misunderstood: {
    kind: 'mcp',
    messages: [
      'nothing a server could read',
      { jsonrpc: '2.0' },
      ...greeting('1999-01-01'),
      { id: 1, jsonrpc: '2.0', method: 'synthetic/unknown', params: {} },
      { id: 2, jsonrpc: '2.0', method: 'resources/list', params: {} },
      { id: 3, jsonrpc: '2.0', method: 'tools/call', params: { arguments: {}, name: 'work.unknown' } },
      { id: 4, jsonrpc: '2.0', method: 'ping' },
    ],
  },
  'nothing said': { kind: 'mcp', messages: [] },
  'unusable input': talk(...Object.values(UNUSABLE).map((input) => usesTool('work.context', input))),
  'without an engine': talk(...DELEGATIONS),
} as const;

const isRefusal = (conversation: JsonValue | undefined, id: number): JsonValue =>
  valueAt(answerTo(conversation, id), ['isError']) ?? false;

const CONVERSATIONS = [
  'discovery',
  'answers',
  'client gone',
  'misunderstood',
  'nothing said',
  'unusable input',
  'without an engine',
  'client',
  'worker',
];
/** Every conversation there was, by its name. */
const conversationsOf = (observation: Observation): Readonly<Record<string, JsonValue>> => {
  const all = {
    discovery: recordOf(observation, 'discovery').result,
    ...stepsOf(observation, 'questions'),
    ...stepsOf(observation, 'beside-engine'),
  };
  return Object.fromEntries(Object.entries(all).filter(([name]) => CONVERSATIONS.includes(name)));
};

const refusalOf = (told: JsonValue): JsonValue => valueAt(told, ['refusal', 'reason']) ?? null;

/** What a client may think of each tool before it asks anybody. */
const toolsIn = (observation: Observation): JsonValue => {
  const tools = valueAt(answerTo(recordOf(observation, 'discovery').result, 1), ['tools']);
  return (Array.isArray(tools) ? tools : []).map((declared) => {
    const at = (...keys: readonly string[]): JsonValue => valueAt(declared, keys) ?? null;
    return {
      changesNothing: at('annotations', 'readOnlyHint'),
      isDescribed: typeof at('description') === 'string' && at('description') !== '',
      isDestructive: at('annotations', 'destructiveHint'),
      name: at('name'),
      // A field that is not declared is refused, and the client can know it.
      otherFields: at('inputSchema', 'additionalProperties'),
      reachesOutside: at('annotations', 'openWorldHint'),
      required: at('inputSchema', 'required') ?? [],
    };
  });
};

const tool = (name: string, required: readonly string[], hints: Readonly<Record<string, boolean>> = {}): JsonValue => ({
  changesNothing: false,
  isDescribed: true,
  isDestructive: false,
  name,
  otherFields: false,
  reachesOutside: false,
  required,
  ...hints,
});

/** A client over standard input and output, as an assistant that uses the application has one. */
export const mcpConversation: Scenario = {
  cases: [
    ...sharedCases('mcp.conversation'),
    {
      expected: {
        agreedOn: SPOKEN_VERSION,
        // A client that speaks another version is told one that the server does.
        offeredInstead: '2025-11-25',
        saysWhatItReturns: true,
        server: 'ai-usage',
      },
      id: 'mcp.conversation/greeting',
      project: (observation) => {
        const met = answerTo(recordOf(observation, 'discovery').result, 0);
        const instructions = valueAt(met, ['instructions']);
        return {
          agreedOn: valueAt(met, ['protocolVersion']) ?? null,
          offeredInstead:
            valueAt(answerTo(stepsOf(observation, 'questions').misunderstood, 0), ['protocolVersion']) ?? null,
          saysWhatItReturns: typeof instructions === 'string' && instructions.startsWith('Retrieved data only.'),
          server: valueAt(met, ['serverInfo', 'name']) ?? null,
        };
      },
    },
    {
      expected: [
        tool('work.context', [], { changesNothing: true }),
        tool('delegation.qualify', ['request']),
        tool('delegation.start', ['idempotencyKey', 'request', 'selection'], { reachesOutside: true }),
        tool('delegation.status', ['jobId'], { changesNothing: true }),
        tool('delegation.list', [], { changesNothing: true }),
        tool('delegation.cancel', ['jobId'], { isDestructive: true }),
        tool('delegation.evaluate', ['evaluation', 'jobId']),
      ],
      id: 'mcp.conversation/tools',
      project: toolsIn,
    },
    {
      // A tool that reads finds no store and makes none. One that acts finds no engine and starts none.
      expected: [
        'Work context retrieval failed (store-missing).',
        'Delegation list failed (store-missing).',
        'Delegation status failed (store-missing).',
        'Delegation cancel failed (engine-unavailable).',
      ],
      id: 'mcp.conversation/without-a-store',
      project: (observation) =>
        [2, 3, 4, 5].map((question) => toldBy(recordOf(observation, 'discovery').result, question)),
    },
    {
      // An assistant is told what there is to know, and what the command line prints of it to the last note.
      expected: {
        checkout: { ...ALL_WORK, isWhatIsPrinted: true, scope: CHECKOUT_SCOPE },
        label: {
          ...ALL_WORK,
          isWhatIsPrinted: true,
          scope: { kind: 'project-label', match: 'exact', projectLabel: 'repository' },
          sinceDays: 7,
          tasks: [],
        },
      },
      id: 'mcp.conversation/work-context',
      project: (observation) => {
        const steps = stepsOf(observation, 'questions');
        const compared = (question: number, line: keyof typeof QUESTIONS): JsonValue => {
          const told = valueAt(toldBy(steps.answers, question), ['workContext']) ?? null;
          const printed = valueAt(steps[line] ?? null, ['stdout']) ?? null;
          return { ...workIn(told), isWhatIsPrinted: Bun.deepEquals(told, printed, true) };
        };
        return {
          checkout: compared(1, 'checkout on the command line'),
          label: compared(2, 'label on the command line'),
        };
      },
    },
    {
      expected: Object.fromEntries(
        Object.entries(REFUSED_FOR).map(([input, about]) => [input, { about, isError: true }]),
      ),
      id: 'mcp.conversation/unusable-input',
      project: (observation) => {
        const conversation = stepsOf(observation, 'questions')['unusable input'];
        return Object.fromEntries(
          Object.entries(REFUSED_FOR).map(([input, about], index) => {
            const told = toldBy(conversation, index + 1);
            const isAbout = typeof told === 'string' && told.includes(about);
            return [input, { about: isAbout ? about : told, isError: isRefusal(conversation, index + 1) }];
          }),
        );
      },
    },
    {
      // Whatever else a program has to say does not belong on its standard output.
      expected: [],
      id: 'mcp.conversation/nothing-but-messages',
      project: (observation) =>
        Object.values(conversationsOf(observation))
          .flatMap((conversation) => valueAt(conversation, ['messages']) ?? [])
          .filter((message) => valueAt(message, ['jsonrpc']) !== '2.0'),
    },
    {
      // Each question has one answer, once it is asked, and each line has its end.
      expected: Object.fromEntries(
        CONVERSATIONS.map((name) => [name, { isLastLineEnded: true, unanswered: [], unasked: [] }]),
      ),
      id: 'mcp.conversation/one-answer-to-each-question',
      project: (observation) =>
        Object.fromEntries(
          Object.entries(conversationsOf(observation)).map(([name, conversation]) => [
            name,
            pick(conversation as Row, ['isLastLineEnded', 'unanswered', 'unasked']),
          ]),
        ),
    },
    {
      // What it cannot read is passed over, and what comes after is answered all the same: a method nobody knows, one
      // the server has not, a tool nobody knows, and a question that has an answer.
      expected: [-32_601, -32_601, -32_602, 'answered'],
      id: 'mcp.conversation/misunderstood',
      project: (observation) => {
        const { misunderstood = null } = stepsOf(observation, 'questions');
        return [1, 2, 3, 4].map((question) => {
          const answer = answerTo(misunderstood, question);
          return valueAt(answer, ['code']) ?? (answer === null ? null : 'answered');
        });
      },
    },
    {
      // It ends when its client does, once everything it was asked is answered.
      expected: { answered: [0, 1, 2], ending: 'exited', exitCode: 0 },
      id: 'mcp.conversation/client-gone',
      project: (observation) => {
        const gone = stepsOf(observation, 'questions')['client gone'] ?? null;
        const messages = valueAt(gone, ['messages']);
        return {
          answered: (Array.isArray(messages) ? messages : []).map((message) => valueAt(message, ['id']) ?? null),
          ending: valueAt(gone, ['ending']) ?? null,
          exitCode: valueAt(gone, ['exitCode']) ?? null,
        };
      },
    },
    {
      expected: {
        acting: ['cancel', 'qualify', 'start', 'evaluate'].map(
          (operation) => `Delegation ${operation} failed (engine-unavailable).`,
        ),
        jobs: [],
        status: 'Delegation status failed (not-found).',
      },
      id: 'mcp.conversation/without-an-engine',
      project: (observation) => {
        const [list = null, status = null, ...acting] = allTold(
          stepsOf(observation, 'questions')['without an engine'],
          DELEGATIONS.length,
        );
        return { acting, jobs: valueAt(list, ['jobs']) ?? null, status };
      },
    },
    {
      expected: [NO_EFFECTS],
      id: 'mcp.conversation/questions-change-nothing',
      project: (observation) => effectsOfActions(observation, ['questions']),
    },
    {
      expected: {
        cancel: { jobId: UNKNOWN, result: 'not-found', state: null },
        evaluate: 'not-found',
        jobs: [],
        qualify: 'checkout-unavailable',
        start: { reason: 'qualification-unknown', state: 'refused' },
        status: 'Delegation status failed (not-found).',
        // Refused on the way, before the engine is asked.
        unsupported: ['action-unsupported', 'scope-unsupported'],
      },
      id: 'mcp.conversation/refused-by-the-engine',
      project: (observation) => {
        const conversation = stepsOf(observation, 'beside-engine').client;
        const [list = null, status = null, cancel = null, qualify = null, start = null, evaluate = null, ...others] =
          allTold(conversation, DELEGATIONS.length + 2);
        return {
          cancel,
          evaluate: refusalOf(evaluate),
          jobs: valueAt(list, ['jobs']) ?? null,
          qualify: refusalOf(qualify),
          start: { reason: refusalOf(start), state: valueAt(start, ['job', 'state']) ?? null },
          status,
          unsupported: others.map(refusalOf),
        };
      },
    },
    {
      // What a delegated worker starts may look, but it never delegates in turn.
      expected: { reads: [], refused: ['recursive-delegation', 'recursive-delegation'] },
      id: 'mcp.conversation/worker',
      project: (observation) => {
        const [list = null, ...refused] = allTold(stepsOf(observation, 'beside-engine').worker, 3);
        return { reads: valueAt(list, ['jobs']) ?? null, refused: refused.map(refusalOf) };
      },
    },
  ],
  collects: collectsWork,
  fixture: {
    files: {
      ...machineFiles,
      ...workHistoryFiles,
      // The application asks the tool itself for its quotas otherwise, in a conversation that no fake tool has.
      '.config/ai-usage/config.json': {
        content: JSON.stringify({ sourcePolicies: { 'claude.usage-limits': { enabled: false } } }),
      },
    },
    id: 'mcp.conversation',
    tools: {
      claude: { code: 1, kind: 'exit', stderr: '', stdout: '' },
      codex: codexTool(20, new Date(Date.UTC(2026, 6, 15, 13)).toISOString()),
    },
    version: 1,
  },
  id: 'mcp.conversation',
  perform: async ({ play }) => {
    await play(
      'discovery',
      talk(['tools/list', {}], usesTool('work.context', { projectLabel: 'repository' }), ...DELEGATIONS.slice(0, 3)),
      instant(0),
    );
    await play('collect', collectWork, instant(1));
    await play('questions', atOnce(QUESTIONS), instant(2));
    await play(
      'beside-engine',
      {
        besideEngine: true,
        kind: 'steps',
        steps: {
          client: talk(
            ...DELEGATIONS,
            usesTool('delegation.qualify', { request: { ...REQUEST, action: 'publish' } }),
            usesTool('delegation.qualify', { request: { ...REQUEST, scope: { kind: 'working-tree' } } }),
          ),
          worker: {
            ...talk(
              usesTool('delegation.list', { limit: 1, liveOnly: true }),
              usesTool('delegation.qualify', { request: REQUEST }),
              usesTool('delegation.start', START),
            ),
            env: { AI_USAGE_DELEGATION_DEPTH: '1' },
          },
        },
      },
      instant(10),
    );
  },
};
