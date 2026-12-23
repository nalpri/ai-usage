import type { JsonValue } from '../digest';
import { type Action, valueAt } from '../replay/action';
import type { Fixture } from '../sandbox/fixture';
import { codexThread } from './histories';
import { claudeTranscript, engineRequest, MACHINE } from './synthetic';

/** A session that stopped on a question, and another one on the same branch, which makes a task of it. */
export const WORK = {
  branch: 'feat/total',
  checkout: '/work/repository',
  otherSession: '40000000-0000-4000-8000-000000000002',
  question: 'Say which total is right.',
  session: '40000000-0000-4000-8000-000000000001',
  startedAt: '2026-07-15T09:00:00.000Z',
  stoppedAt: '2026-07-15T09:30:00.000Z',
} as const;

/** What Claude Desktop writes of it. */
const DESKTOP_SESSION = {
  branch: WORK.branch,
  cliSessionId: WORK.session,
  completedTurns: 1,
  createdAt: Date.parse(WORK.startedAt),
  cwd: WORK.checkout,
  isArchived: false,
  lastActivityAt: Date.parse(WORK.stoppedAt),
  lastAssistantUuid: 'answer-1',
  lastTurnReport: 'Changed the total.',
  originCwd: WORK.checkout,
  postTurnSummary: {
    needs_action: WORK.question,
    status_category: 'blocked',
    status_detail: 'Two totals are possible.',
    summarizes_uuid: 'answer-1',
  },
  postTurnSummaryFor: 'answer-1',
  prs: [],
  sessionId: 'local_first',
  title: 'Change the total',
  titleSource: 'auto',
};

export const workHistoryFiles: Fixture['files'] = {
  ...codexThread({
    at: WORK.startedAt,
    branch: { name: WORK.branch, repository: 'https://github.com/synthetic/repository.git' },
    cachedTokens: 0,
    id: WORK.otherSession,
    inputTokens: 100,
    outputTokens: 10,
  }),
  ...claudeTranscript({ at: WORK.stoppedAt, id: WORK.session, inputTokens: 100, outputTokens: 10 }),
  '.config/Claude/claude-code-sessions/account/organization/local_first.json': {
    content: JSON.stringify(DESKTOP_SESSION),
    modifiedAt: WORK.stoppedAt,
  },
};

const HISTORIES = ['claude.sessions', 'claude.desktop-sessions', 'codex.sessions'];
export const collectsWork = HISTORIES.map((source) => `collection.source/${source}` as const);

/** The engine reads that history, and makes a task of the branch that somebody works on. */
export const collectWork: Action = {
  kind: 'engine-http',
  requests: HISTORIES.map((sourceId, index) => ({
    body: engineRequest(index + 1, { command: 'run-source', sourceId }),
    headers: {
      authorization: 'Bearer {token}',
      'content-type': 'application/json',
      'x-ai-usage-protocol-version': '5',
    },
    method: 'POST',
    path: '/v1/commands',
  })),
};

const listed = (context: JsonValue, ...at: readonly string[]): readonly JsonValue[] => {
  const items = valueAt(context, at);
  return Array.isArray(items) ? items : [];
};
const sessionOf = (root: JsonValue): JsonValue =>
  ['machineId', 'harness', 'sourceSessionId'].map((part) => valueAt(root, ['key', part]) ?? null);

/** What a context says of that history: what was asked for, and which sessions, tasks and questions it found. */
export const workIn = (context: JsonValue): { readonly [key: string]: JsonValue } => ({
  read: valueAt(context, ['coverage', 'roots', 'read']) ?? null,
  scope: valueAt(context, ['scope']) ?? null,
  sessions: listed(context, 'sessions').map((session) => sessionOf(valueAt(session, ['root']) ?? null)),
  sinceDays: valueAt(context, ['coverage', 'attention', 'window', 'sinceDays']) ?? null,
  tasks: listed(context, 'threads', 'items').map((task) => [
    valueAt(task, ['title']) ?? null,
    listed(task, 'links').map((link) => valueAt(link, ['key']) ?? null),
  ]),
  waiting: listed(context, 'waiting').map((wait) => [
    sessionOf(valueAt(wait, ['root']) ?? null),
    valueAt(wait, ['declared', 'needsAction']) ?? null,
  ]),
});

const DESKTOP = [MACHINE.id, 'claude', WORK.session];
const TERMINAL = [MACHINE.id, 'codex', WORK.otherSession];

/** All of it, as whoever asks for the checkout or for the project is told. */
export const ALL_WORK = {
  read: 2,
  sessions: [DESKTOP, TERMINAL],
  sinceDays: 30,
  tasks: [[WORK.branch, [`branch:github.com/synthetic/repository@${WORK.branch}`]]],
  waiting: [[DESKTOP, WORK.question]],
};
export const CHECKOUT_SCOPE = {
  branch: WORK.branch,
  checkoutPath: WORK.checkout,
  kind: 'checkout',
  match: 'same-or-inside',
};
