import { Database } from 'bun:sqlite';
import { type CanonicalInstant, canonicalInstantFromDate } from '@ai-usage/report-core/canonical-instant';
import type { PullRequestObservation } from '@ai-usage/report-core/work-attention';
import { sessionLinkKey, type WorkThreadCommand, type WorkThreadLinkInput } from '@ai-usage/report-core/work-thread';
import { applyWorkThreadCommand, importPullRequestObservations } from '@ai-usage/usage-store/testing';
import { runPromise } from 'effect/Effect';
import { LOCAL_MACHINE } from './report-fixture';

const MINUTE_MS = 60 * 1000;
const HOUR = 60;
const DAY = 24 * HOUR;

export const PULL_REQUEST = 1487;
/** The page of the list holds 50 tasks, so these need two. */
export const BACKLOG = 55;

export interface TaskOf {
  /** Before now, in minutes. */
  readonly created: number;
  readonly links?: readonly WorkThreadLinkInput[];
  readonly project: string;
  readonly title: string;
  readonly to?: 'done' | 'waiting';
}

/**
 * What the store has of a command: the answers that it keeps for it, each change of the state of its task, and the
 * revision that the task has come to.
 */
export interface CommandRecord {
  readonly answers: readonly unknown[];
  readonly changes: readonly unknown[];
  readonly revisions: readonly unknown[];
}

export const sessionLink = (sessionId: string): WorkThreadLinkInput => ({
  key: sessionLinkKey({ harness: 'codex', machineId: LOCAL_MACHINE.id, sessionId }),
  kind: 'session',
});

const TASKS: readonly TaskOf[] = [
  {
    created: 4 * HOUR,
    links: [
      { key: `github.com/example/shop#${PULL_REQUEST}`, kind: 'pull-request' },
      { key: 'jira:default/SHOP-12', kind: 'jira-issue' },
      sessionLink('parser'),
      sessionLink('lexer'),
    ],
    project: 'atlas',
    title: 'Prevent duplicate payments',
  },
  { created: 3 * HOUR, project: 'beacon', title: 'Announce the release', to: 'waiting' },
  { created: 2 * DAY, project: 'atlas', title: 'Remove the old parser', to: 'done' },
  ...Array.from({ length: BACKLOG }, (_, index) => ({
    created: 10 * DAY + index * HOUR,
    project: 'backlog',
    title: `Idea ${String(index + 1).padStart(2, '0')}`,
  })),
];

const before =
  (now: Date) =>
  (minutesAgo: number): CanonicalInstant =>
    canonicalInstantFromDate(new Date(now.getTime() - minutesAgo * MINUTE_MS));

const pullRequest = (at: (minutesAgo: number) => CanonicalInstant): PullRequestObservation => ({
  accountLabel: null,
  baseRef: 'main',
  checksRollup: 'success',
  createdAt: at(3 * HOUR),
  discoveryRole: 'author',
  draft: false,
  headRef: 'one-payment-per-order',
  host: 'github.com',
  machineId: LOCAL_MACHINE.id,
  mergeable: 'MERGEABLE',
  mergedAt: null,
  number: PULL_REQUEST,
  observedAt: at(5),
  outcome: 'observed',
  outcomeMessage: null,
  repository: 'example/shop',
  reviewDecision: 'REVIEW_REQUIRED',
  state: 'OPEN',
  title: 'Take one payment for each order',
  unresolvedReviewThreads: 0,
  updatedAt: at(HOUR),
  url: `https://github.com/example/shop/pull/${PULL_REQUEST}`,
});

/** One with everything a task has, and many without. */
export const storeTasks = async (dbPath: string, now: Date): Promise<void> => {
  await runPromise(importPullRequestObservations({ dbPath, observations: [pullRequest(before(now))] }));
  await followTasks(dbPath, now, TASKS);
};

/** Stores tasks as the engine does when the operator writes them. */
export const followTasks = async (
  dbPath: string,
  now: Date,
  tasks: readonly TaskOf[],
  machineId = LOCAL_MACHINE.id,
): Promise<void> => {
  const at = before(now);
  const apply = async (command: WorkThreadCommand, minutesAgo: number): Promise<string> => {
    const result = await runPromise(applyWorkThreadCommand({ command, dbPath, machineId, now: at(minutesAgo) }));
    if (!result.ok || result.threadId === null) {
      throw new Error(`The store took in no task: ${JSON.stringify(result)}`);
    }
    return result.threadId;
  };
  for (const { created, links = [], project, title, to } of tasks) {
    const threadId = await apply(
      {
        commandId: crypto.randomUUID(),
        intent: 'change',
        links,
        objective: null,
        op: 'create',
        projectLabel: project,
        title,
      },
      created,
    );
    if (to !== undefined) {
      await apply(
        {
          acknowledgedRemainders: [],
          commandId: crypto.randomUUID(),
          expectedRevision: 1,
          op: 'set-follow-state',
          reason: null,
          threadId,
          to,
          waitingFor: to === 'waiting' ? 'The words of the team' : null,
          waitingOn: null,
        },
        created - 1,
      );
    }
  }
};

/** The store is closed again at once: an engine that ends while somebody else reads it does not end well. */
export const recordOf = (dbPath: string, commandId: string): CommandRecord => {
  const store = new Database(dbPath, { readonly: true });
  const task = "(SELECT json_extract(result_json, '$.threadId') FROM work_thread_commands WHERE command_id = ?)";
  try {
    const read = (sql: string): readonly unknown[] =>
      store
        .query<{ json: string }, [string]>(sql)
        .all(commandId)
        .map(({ json }): unknown => JSON.parse(json));
    return {
      answers: read('SELECT result_json AS json FROM work_thread_commands WHERE command_id = ?'),
      changes: read(`
        SELECT event_json AS json FROM work_thread_events
        WHERE json_extract(event_json, '$.kind') = 'follow-state' AND thread_id = ${task}
      `),
      revisions: read(`SELECT CAST(follow_revision AS TEXT) AS json FROM work_threads WHERE thread_id = ${task}`),
    };
  } finally {
    store.close(true);
  }
};
