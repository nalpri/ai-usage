/**
 * Store-level characterization of the stored Work thread guards (plan 148, packet E2, Work threads), recorded on
 * the hand guards before their conversion to Effect Schema. Planted rows (the store's CHECK constraints set aside,
 * as an older or damaged store could hold) are read back through `queryWorkThreadById`, `queryWorkThreadsPage`,
 * `queryWorkThreadLinks` and `queryWorkThreadEvents`, and recorded command results are replayed through
 * `applyWorkThreadCommand`. Each policy is pinned: a thread or link that fails its guard fails the read, an event
 * that fails is counted in `skipped` (the list still dates its task by it), a recorded result that does not decode
 * fails the replay. Each outcome is the digest of the exact value read, or the failure's tag, reason and message.
 */
import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { usageContentHash } from '@ai-usage/report-core/merge-bundle';
import { Effect, Result } from 'effect';
import type { UsageStoreError } from './errors';
import { queryWorkThreadById, queryWorkThreadEvents, queryWorkThreadLinks, queryWorkThreadsPage } from './reader';
import { applyWorkThreadCommand } from './work-thread-commands';
import { initializeUsageStore } from './writer';

const THREAD_ID = '0b5f8e0e-3c1a-4c8e-9a51-6f1d2b3c4d5e';
const LINK_ID = '7d2c9a10-5e4b-4f3a-8b21-0c9d8e7f6a5b';
const EVENT_ID = '2e4f6a8c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
const VALID_EVENT_ID = '3f5a7b9d-2c4e-4f6a-9b0c-1d2e3f4a5b6c';
const COMMAND_ID = '4a6b8c0e-3d5f-4a7b-8c1d-2e3f4a5b6c7d';
const PULL_REQUEST_KEY = 'github.com/fixture/repo#42';
const WAIT = { kind: 'pull-request-review', linkKey: PULL_REQUEST_KEY, since: '2026-10-24T09:30:00.000Z' };

let root = '';
let dbPath = '';
/** One planting connection for the whole file: closing the last connection would checkpoint on every case. */
let planter: Database | undefined;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'usage-store-work-thread-guards-'));
  dbPath = path.join(root, 'usage.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  planter = new Database(dbPath);
  planter.exec('PRAGMA ignore_check_constraints = ON');
  planter.exec('PRAGMA foreign_keys = OFF');
});

afterAll(async () => {
  planter?.close();
  await rm(root, { force: true, recursive: true });
});

/** Each table plants and reads back dozens of cases; a loaded runner needs more than the default 5 s. */
const STORE_TABLE_TIMEOUT_MS = 60_000;

type Row = Readonly<Record<string, unknown>>;

const WAITING_THREAD_ROW: Row = {
  created_at: '2026-10-24T09:00:00.000Z',
  done_at: null,
  done_reason: null,
  follow_revision: 3,
  follow_state: 'waiting',
  intent: 'change',
  last_activity_at: '2026-10-24T10:00:00.000Z',
  machine_id: 'machine-one',
  note: 'a note',
  objective: 'an objective',
  origin: 'pull-request',
  origin_key: PULL_REQUEST_KEY,
  project_label: 'fixture/repo',
  thread_id: THREAD_ID,
  title: 'A task',
  updated_at: '2026-10-24T10:00:00.000Z',
  waiting_for: 'a review',
  waiting_on_json: JSON.stringify(WAIT),
};

const LINK_ROW: Row = {
  created_at: '2026-10-24T09:00:00.000Z',
  detached_at: null,
  kind: 'pull-request',
  link_id: LINK_ID,
  link_key: PULL_REQUEST_KEY,
  provenance: 'declared',
  thread_id: THREAD_ID,
};

const VALID_EVENT = {
  acknowledgedRemainders: [],
  at: '2026-10-24T09:10:00.000Z',
  eventId: VALID_EVENT_ID,
  fromState: 'following',
  kind: 'follow-state',
  linkKey: null,
  reason: null,
  threadId: THREAD_ID,
  toState: 'waiting',
};

const insert = (db: Database, table: string, row: Row): void => {
  const columns = Object.keys(row);
  db.query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(
    ...(Object.values(row) as (string | number | null)[]),
  );
};

/** Replaces every Work thread row with the given ones, the store's CHECK constraints set aside. */
const plant = (rows: {
  readonly commands?: readonly Row[];
  readonly events?: readonly Row[];
  readonly links?: readonly Row[];
  readonly thread?: Row;
}): void => {
  const db = planter;
  if (db === undefined) {
    throw new Error('The planting connection is not open');
  }
  db.transaction(() => {
    for (const table of ['work_thread_commands', 'work_thread_events', 'work_thread_links', 'work_threads']) {
      db.exec(`DELETE FROM ${table}`);
    }
    insert(db, 'work_threads', rows.thread ?? WAITING_THREAD_ROW);
    for (const link of rows.links ?? []) {
      insert(db, 'work_thread_links', link);
    }
    for (const event of rows.events ?? []) {
      insert(db, 'work_thread_events', event);
    }
    for (const command of rows.commands ?? []) {
      insert(db, 'work_thread_commands', command);
    }
  })();
};

const digest = (value: unknown): string => usageContentHash(JSON.stringify(value) ?? 'undefined').slice(0, 12);

/** The digest of what the read returned, or its failure (tag, reason, message without the store path). */
const outcomeOf = async <A>(read: Effect.Effect<A, UsageStoreError>, summarize: (value: A) => string = digest) => {
  const result = await Effect.runPromise(Effect.result(read));
  if (Result.isSuccess(result)) {
    return `ok ${summarize(result.success)}`;
  }
  const failure = result.failure;
  return `fails ${failure._tag}, ${failure.reason}: ${failure.message.replaceAll(dbPath, '<db>')}`;
};

const recordAll = async (
  cases: readonly (readonly [name: string, run: () => Promise<string>])[],
): Promise<Record<string, string>> => {
  const outcomes: Record<string, string> = {};
  for (const [name, run] of cases) {
    outcomes[name] = await run();
  }
  return outcomes;
};

// ---------------------------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------------------------

const DONE_THREAD_ROW: Row = {
  ...WAITING_THREAD_ROW,
  done_at: '2026-10-24T11:00:00.000Z',
  done_reason: 'merged',
  follow_state: 'done',
  waiting_for: null,
  waiting_on_json: null,
};

const threadCases: readonly (readonly [name: string, row: Row])[] = [
  ['the waiting thread', WAITING_THREAD_ROW],
  ['the done thread', DONE_THREAD_ROW],
  [
    'a user thread with every optional column null',
    {
      ...WAITING_THREAD_ROW,
      follow_state: 'following',
      intent: null,
      note: null,
      objective: null,
      origin: 'user',
      origin_key: null,
      project_label: null,
      waiting_for: null,
      waiting_on_json: null,
    },
  ],
  ['an unknown intent', { ...WAITING_THREAD_ROW, intent: 'maybe' }],
  ['a blank title', { ...WAITING_THREAD_ROW, title: '  ' }],
  ['a title of 200 characters', { ...WAITING_THREAD_ROW, title: 't'.repeat(200) }],
  ['a title of 201 characters', { ...WAITING_THREAD_ROW, title: 't'.repeat(201) }],
  ['an unknown follow state', { ...WAITING_THREAD_ROW, follow_state: 'paused' }],
  ['a follow revision of 0', { ...WAITING_THREAD_ROW, follow_revision: 0 }],
  ['a follow revision past the safe integers', { ...WAITING_THREAD_ROW, follow_revision: 2 ** 53 }],
  ['a follow revision as text', { ...WAITING_THREAD_ROW, follow_revision: '3' }],
  ['a follow revision of 1.5', { ...WAITING_THREAD_ROW, follow_revision: 1.5 }],
  ['a created instant without milliseconds', { ...WAITING_THREAD_ROW, created_at: '2026-10-24T09:00:00Z' }],
  ['a created instant with an offset', { ...WAITING_THREAD_ROW, created_at: '2026-10-24T11:00:00.000+02:00' }],
  ['an unreadable created instant', { ...WAITING_THREAD_ROW, created_at: 'not an instant' }],
  ['a done thread without its instant', { ...DONE_THREAD_ROW, done_at: null }],
  ['a done instant on a waiting thread', { ...WAITING_THREAD_ROW, done_at: '2026-10-24T11:00:00.000Z' }],
  ['a done reason on a waiting thread', { ...WAITING_THREAD_ROW, done_reason: 'merged' }],
  ['a user thread with an origin key', { ...WAITING_THREAD_ROW, origin: 'user' }],
  ['a pull request thread without an origin key', { ...WAITING_THREAD_ROW, origin_key: null }],
  ['an upper-case pull request origin key', { ...WAITING_THREAD_ROW, origin_key: 'GitHub.com/Fixture/Repo#42' }],
  ['a blank machine', { ...WAITING_THREAD_ROW, machine_id: '' }],
  ['a note of 2001 characters', { ...WAITING_THREAD_ROW, note: 'n'.repeat(2001) }],
  ['a blank objective', { ...WAITING_THREAD_ROW, objective: ' ' }],
  ['a thread id that is not a uuid', { ...WAITING_THREAD_ROW, thread_id: 'thread-one' }],
  ['a wait on a done thread', { ...DONE_THREAD_ROW, waiting_on_json: JSON.stringify(WAIT) }],
  ['a waiting label on a done thread', { ...DONE_THREAD_ROW, waiting_for: 'a review' }],
  ['a waiting thread without a wait', { ...WAITING_THREAD_ROW, waiting_on_json: null }],
  ['a wait that is not JSON', { ...WAITING_THREAD_ROW, waiting_on_json: '{"kind":' }],
  ['a wait stored as the text null', { ...WAITING_THREAD_ROW, waiting_on_json: 'null' }],
  ['a wait stored as a list', { ...WAITING_THREAD_ROW, waiting_on_json: '[]' }],
  ['a wait with an unknown key', { ...WAITING_THREAD_ROW, waiting_on_json: JSON.stringify({ ...WAIT, extra: 1 }) }],
  ['a wait with an unknown kind', { ...WAITING_THREAD_ROW, waiting_on_json: JSON.stringify({ ...WAIT, kind: 'ci' }) }],
  [
    'a wait with a blank link key',
    { ...WAITING_THREAD_ROW, waiting_on_json: JSON.stringify({ ...WAIT, linkKey: ' ' }) },
  ],
  [
    'a wait with a non-canonical instant',
    { ...WAITING_THREAD_ROW, waiting_on_json: JSON.stringify({ ...WAIT, since: '2026-10-24T09:30:00Z' }) },
  ],
  [
    'a wait with an instant as a number',
    { ...WAITING_THREAD_ROW, waiting_on_json: JSON.stringify({ ...WAIT, since: 1_761_298_200_000 }) },
  ],
];

const THREAD_OUTCOMES: Readonly<Record<string, string>> = {
  'the waiting thread: by id': 'ok bdd99b592364',
  'the waiting thread: open page': 'ok eefbd957eb2d',
  'the waiting thread: done page': 'ok 78d7e75580a7',
  'the done thread: by id': 'ok f85345604ee8',
  'the done thread: open page': 'ok 78d7e75580a7',
  'the done thread: done page': 'ok 0fc779a67803',
  'a user thread with every optional column null: by id': 'ok e11603a79492',
  'a user thread with every optional column null: open page': 'ok 942bfcdc1389',
  'a user thread with every optional column null: done page': 'ok 78d7e75580a7',
  'an unknown intent: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'an unknown intent: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'an unknown intent: done page': 'ok 78d7e75580a7',
  'a blank title: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a blank title: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a blank title: done page': 'ok 78d7e75580a7',
  'a title of 200 characters: by id': 'ok 35eca8f3376f',
  'a title of 200 characters: open page': 'ok 24674715fefd',
  'a title of 200 characters: done page': 'ok 78d7e75580a7',
  'a title of 201 characters: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a title of 201 characters: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a title of 201 characters: done page': 'ok 78d7e75580a7',
  'an unknown follow state: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'an unknown follow state: open page': 'ok 78d7e75580a7',
  'an unknown follow state: done page': 'ok 78d7e75580a7',
  'a follow revision of 0: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a follow revision of 0: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a follow revision of 0: done page': 'ok 78d7e75580a7',
  'a follow revision past the safe integers: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a follow revision past the safe integers: open page':
    'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a follow revision past the safe integers: done page': 'ok 78d7e75580a7',
  'a follow revision as text: by id': 'ok bdd99b592364',
  'a follow revision as text: open page': 'ok eefbd957eb2d',
  'a follow revision as text: done page': 'ok 78d7e75580a7',
  'a follow revision of 1.5: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a follow revision of 1.5: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a follow revision of 1.5: done page': 'ok 78d7e75580a7',
  'a created instant without milliseconds: by id': 'ok bdd99b592364',
  'a created instant without milliseconds: open page':
    'fails UsageStoreError, storage-failure: queryWorkThreadsPage <db>: timestamp must be a canonical ISO timestamp',
  'a created instant without milliseconds: done page': 'ok 78d7e75580a7',
  'a created instant with an offset: by id': 'ok bdd99b592364',
  'a created instant with an offset: open page':
    'fails UsageStoreError, storage-failure: queryWorkThreadsPage <db>: timestamp must be a canonical ISO timestamp',
  'a created instant with an offset: done page': 'ok 78d7e75580a7',
  'an unreadable created instant: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'an unreadable created instant: open page':
    'fails UsageStoreError, storage-failure: queryWorkThreadsPage <db>: timestamp must be a canonical ISO timestamp',
  'an unreadable created instant: done page': 'ok 78d7e75580a7',
  'a done thread without its instant: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a done thread without its instant: open page': 'ok 78d7e75580a7',
  'a done thread without its instant: done page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a done instant on a waiting thread: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a done instant on a waiting thread: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a done instant on a waiting thread: done page': 'ok 78d7e75580a7',
  'a done reason on a waiting thread: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a done reason on a waiting thread: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a done reason on a waiting thread: done page': 'ok 78d7e75580a7',
  'a user thread with an origin key: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a user thread with an origin key: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a user thread with an origin key: done page': 'ok 78d7e75580a7',
  'a pull request thread without an origin key: by id':
    'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a pull request thread without an origin key: open page':
    'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a pull request thread without an origin key: done page': 'ok 78d7e75580a7',
  'an upper-case pull request origin key: by id': 'ok bdd99b592364',
  'an upper-case pull request origin key: open page': 'ok eefbd957eb2d',
  'an upper-case pull request origin key: done page': 'ok 78d7e75580a7',
  'a blank machine: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a blank machine: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a blank machine: done page': 'ok 78d7e75580a7',
  'a note of 2001 characters: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a note of 2001 characters: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a note of 2001 characters: done page': 'ok 78d7e75580a7',
  'a blank objective: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a blank objective: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a blank objective: done page': 'ok 78d7e75580a7',
  'a thread id that is not a uuid: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a thread id that is not a uuid: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a thread id that is not a uuid: done page': 'ok 78d7e75580a7',
  'a wait on a done thread: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a wait on a done thread: open page': 'ok 78d7e75580a7',
  'a wait on a done thread: done page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a waiting label on a done thread: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a waiting label on a done thread: open page': 'ok 78d7e75580a7',
  'a waiting label on a done thread: done page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a waiting thread without a wait: by id': 'ok 80c7eaa6705f',
  'a waiting thread without a wait: open page': 'ok 5a6e67a9f9f1',
  'a waiting thread without a wait: done page': 'ok 78d7e75580a7',
  'a wait that is not JSON: by id':
    'fails UsageStoreError, corrupt: work-thread: stored JSON column work_threads.waiting_on_json is unparseable',
  'a wait that is not JSON: open page':
    'fails UsageStoreError, corrupt: work-thread: stored JSON column work_threads.waiting_on_json is unparseable',
  'a wait that is not JSON: done page': 'ok 78d7e75580a7',
  'a wait stored as the text null: by id':
    'fails UsageStoreError, corrupt: work-thread: stored JSON column work_threads.waiting_on_json is invalid',
  'a wait stored as the text null: open page':
    'fails UsageStoreError, corrupt: work-thread: stored JSON column work_threads.waiting_on_json is invalid',
  'a wait stored as the text null: done page': 'ok 78d7e75580a7',
  'a wait stored as a list: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a wait stored as a list: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a wait stored as a list: done page': 'ok 78d7e75580a7',
  'a wait with an unknown key: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a wait with an unknown key: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a wait with an unknown key: done page': 'ok 78d7e75580a7',
  'a wait with an unknown kind: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a wait with an unknown kind: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a wait with an unknown kind: done page': 'ok 78d7e75580a7',
  'a wait with a blank link key: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a wait with a blank link key: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a wait with a blank link key: done page': 'ok 78d7e75580a7',
  'a wait with a non-canonical instant: by id': 'ok bdd99b592364',
  'a wait with a non-canonical instant: open page': 'ok eefbd957eb2d',
  'a wait with a non-canonical instant: done page': 'ok 78d7e75580a7',
  'a wait with an instant as a number: by id': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a wait with an instant as a number: open page': 'fails UsageStoreError, corrupt: Invalid stored work thread row',
  'a wait with an instant as a number: done page': 'ok 78d7e75580a7',
};

describe('stored Work threads through the store reads (recorded on the hand guards)', () => {
  test(
    'each planted thread reads back through queryWorkThreadById and queryWorkThreadsPage as recorded',
    async () => {
      const outcomes = await recordAll(
        threadCases.flatMap(([name, row]) => [
          [
            `${name}: by id`,
            async () => {
              plant({ thread: row });
              return await outcomeOf(queryWorkThreadById({ dbPath, threadId: String(row.thread_id) }));
            },
          ],
          ...(['open', 'done'] as const).map(
            (tab) =>
              [
                `${name}: ${tab} page`,
                async () => {
                  plant({ thread: row });
                  return await outcomeOf(
                    queryWorkThreadsPage({
                      dbPath,
                      query: { cursor: null, limit: 50, project: null, search: null, tab },
                    }),
                  );
                },
              ] as const,
          ),
        ]),
      );
      expect(outcomes).toEqual(THREAD_OUTCOMES);
    },
    STORE_TABLE_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------

const linkCases: readonly (readonly [name: string, links: readonly Row[]])[] = [
  ['no link', []],
  ['the pull request link', [LINK_ROW]],
  ['a detached link', [{ ...LINK_ROW, detached_at: '2026-10-24T10:00:00.000Z' }]],
  ['a detached link with an offset', [{ ...LINK_ROW, detached_at: '2026-10-24T12:00:00.000+02:00' }]],
  ['an unreadable detached instant', [{ ...LINK_ROW, detached_at: 'later' }]],
  ['an unknown kind', [{ ...LINK_ROW, kind: 'issue' }]],
  ['a jira key on a pull request link', [{ ...LINK_ROW, link_key: 'jira:default/ABC-12' }]],
  ['a jira link', [{ ...LINK_ROW, kind: 'jira-issue', link_key: 'jira:default/ABC-12' }]],
  ['a lower-case jira link', [{ ...LINK_ROW, kind: 'jira-issue', link_key: 'jira:default/abc-12' }]],
  ['a session link', [{ ...LINK_ROW, kind: 'session', link_key: 'session:machine-one/codex/session-one' }]],
  ['a branch link', [{ ...LINK_ROW, kind: 'branch', link_key: 'branch:GitHub.com/Fixture/Repo@Topic/One' }]],
  ['an upper-case pull request key', [{ ...LINK_ROW, link_key: 'GitHub.com/Fixture/Repo#42' }]],
  ['a key of 641 characters', [{ ...LINK_ROW, kind: 'session', link_key: `session:m/h/${'s'.repeat(629)}` }]],
  ['an unknown provenance', [{ ...LINK_ROW, provenance: 'inferred' }]],
  ['an unreadable created instant', [{ ...LINK_ROW, created_at: 'earlier' }]],
  ['a link id that is not a uuid', [{ ...LINK_ROW, link_id: 'link-one' }]],
];

const LINK_OUTCOMES: Readonly<Record<string, string>> = {
  'no link': 'ok b3283bf184bb',
  'the pull request link': 'ok a634bcfbb5a1',
  'a detached link': 'ok 413122736a9a',
  'a detached link with an offset': 'ok 413122736a9a',
  'an unreadable detached instant': 'fails UsageStoreError, corrupt: Invalid stored work thread link',
  'an unknown kind': 'fails UsageStoreError, corrupt: Invalid stored work thread link',
  'a jira key on a pull request link': 'fails UsageStoreError, corrupt: Invalid stored work thread link',
  'a jira link': 'ok 77fb6d68fe47',
  'a lower-case jira link': 'fails UsageStoreError, corrupt: Invalid stored work thread link',
  'a session link': 'ok 08ff22d1a09d',
  'a branch link': 'ok d18b904628ee',
  'an upper-case pull request key': 'ok a634bcfbb5a1',
  'a key of 641 characters': 'fails UsageStoreError, corrupt: Invalid stored work thread link',
  'an unknown provenance': 'fails UsageStoreError, corrupt: Invalid stored work thread link',
  'an unreadable created instant': 'fails UsageStoreError, corrupt: Invalid stored work thread link',
  'a link id that is not a uuid': 'fails UsageStoreError, corrupt: Invalid stored work thread link',
};

describe('stored Work thread links through queryWorkThreadLinks (recorded on the hand guards)', () => {
  test(
    'each planted link reads back as recorded',
    async () => {
      const outcomes = await recordAll(
        linkCases.map(([name, links]) => [
          name,
          async () => {
            plant({ links });
            return await outcomeOf(queryWorkThreadLinks({ dbPath, threadIds: [THREAD_ID] }));
          },
        ]),
      );
      expect(outcomes).toEqual(LINK_OUTCOMES);
    },
    STORE_TABLE_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------

const eventRow = (json: string, at = '2026-10-24T09:20:00.000Z'): Row => ({
  at,
  event_id: EVENT_ID,
  event_json: json,
  thread_id: THREAD_ID,
});
const eventJson = (changes: Readonly<Record<string, unknown>>): string =>
  JSON.stringify({ ...VALID_EVENT, eventId: EVENT_ID, at: '2026-10-24T09:20:00.000Z', ...changes });

const eventCases: readonly (readonly [name: string, eventJson: string])[] = [
  ['a second valid event', eventJson({})],
  [
    'a note event with every optional key absent',
    JSON.stringify({ at: '2026-10-24T09:20:00.000Z', eventId: EVENT_ID, kind: 'note', threadId: THREAD_ID }),
  ],
  ['text that is not JSON', '{"kind":"note"'],
  ['the text null', 'null'],
  ['a list', '[]'],
  ['an unknown key', eventJson({ extra: 1 })],
  ['an unknown kind', eventJson({ kind: 'archived' })],
  ['a non-canonical instant', eventJson({ at: '2026-10-24T09:20:00Z' })],
  ['an unreadable instant', eventJson({ at: 'soon' })],
  ['an event id that is not a uuid', eventJson({ eventId: 'event-one' })],
  ['17 acknowledged remainders', eventJson({ acknowledgedRemainders: Array.from({ length: 17 }, () => 'entry') })],
  ['16 acknowledged remainders', eventJson({ acknowledgedRemainders: Array.from({ length: 16 }, () => 'entry') })],
  ['a blank acknowledged remainder', eventJson({ acknowledgedRemainders: [' '] })],
  ['a null acknowledged remainder', eventJson({ acknowledgedRemainders: [null] })],
  ['a reason of 2001 characters', eventJson({ reason: 'r'.repeat(2001) })],
  ['an unknown to-state', eventJson({ toState: 'paused' })],
];

const EVENT_OUTCOMES: Readonly<Record<string, string>> = {
  'a second valid event': 'ok events 2, skipped 0, f730835873dc; ok listed at 2026-10-24T09:20:00.000Z',
  'a note event with every optional key absent':
    'ok events 2, skipped 0, 91742d5b3adf; ok listed at 2026-10-24T09:20:00.000Z',
  'text that is not JSON': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:10:00.000Z',
  'the text null': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:10:00.000Z',
  'a list': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:10:00.000Z',
  'an unknown key': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:20:00.000Z',
  'an unknown kind': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:10:00.000Z',
  'a non-canonical instant': 'ok events 2, skipped 0, f730835873dc; ok listed at 2026-10-24T09:20:00.000Z',
  'an unreadable instant': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:20:00.000Z',
  'an event id that is not a uuid': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:20:00.000Z',
  '17 acknowledged remainders': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:20:00.000Z',
  '16 acknowledged remainders': 'ok events 2, skipped 0, 523e091f02fc; ok listed at 2026-10-24T09:20:00.000Z',
  'a blank acknowledged remainder': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:20:00.000Z',
  'a null acknowledged remainder': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:20:00.000Z',
  'a reason of 2001 characters': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:20:00.000Z',
  'an unknown to-state': 'ok events 1, skipped 1, a108669fdbc1; ok listed at 2026-10-24T09:20:00.000Z',
};

describe('stored Work thread events through queryWorkThreadEvents (recorded on the hand guards)', () => {
  test(
    'each planted event is served or counted as recorded, and the list still dates its task by it',
    async () => {
      const outcomes = await recordAll(
        eventCases.map(([name, json]) => [
          name,
          async () => {
            plant({
              events: [
                eventRow(JSON.stringify(VALID_EVENT), VALID_EVENT.at),
                eventRow(json, '2026-10-24T09:20:00.000Z'),
              ].map((row, index) => (index === 0 ? { ...row, event_id: VALID_EVENT_ID } : row)),
              thread: { ...WAITING_THREAD_ROW, last_activity_at: '2026-10-24T09:00:00.000Z' },
            });
            const events = await outcomeOf(
              queryWorkThreadEvents({ dbPath, threadId: THREAD_ID }),
              (value) => `events ${value.events.length}, skipped ${value.skipped}, ${digest(value.events)}`,
            );
            const listed = await outcomeOf(
              queryWorkThreadsPage({
                dbPath,
                query: { cursor: null, limit: 50, project: null, search: null, tab: 'open' },
              }),
              (value) => `listed at ${value.rows.map((row) => row.lastActivityAt).join(', ')}`,
            );
            return `${events}; ${listed}`;
          },
        ]),
      );
      expect(outcomes).toEqual(EVENT_OUTCOMES);
    },
    STORE_TABLE_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------------------------
// Command replays
// ---------------------------------------------------------------------------------------------

const replayCases: readonly (readonly [name: string, resultJson: string])[] = [
  ['an applied task result', JSON.stringify({ applied: true, followRevision: 4, ok: true, threadId: THREAD_ID })],
  ['an intake result', JSON.stringify({ applied: true, followRevision: 1, ok: true, threadId: null })],
  ['an intake result of revision 7', JSON.stringify({ applied: false, followRevision: 7, ok: true, threadId: null })],
  [
    'a task result with an unknown key',
    JSON.stringify({ applied: true, extra: 1, followRevision: 4, ok: true, threadId: THREAD_ID }),
  ],
  ['a task result without its thread', JSON.stringify({ applied: true, followRevision: 4, ok: true })],
  [
    'a task result with a thread id that is not a uuid',
    JSON.stringify({ applied: true, followRevision: 4, ok: true, threadId: 'thread-one' }),
  ],
  ['a task result of revision 0', JSON.stringify({ applied: true, followRevision: 0, ok: true, threadId: THREAD_ID })],
  [
    'a task result of an unsafe revision',
    JSON.stringify({ applied: true, followRevision: 2 ** 53, ok: true, threadId: THREAD_ID }),
  ],
  [
    'a task result with applied as text',
    JSON.stringify({ applied: 'true', followRevision: 4, ok: true, threadId: THREAD_ID }),
  ],
  [
    'a task result with ok as text',
    JSON.stringify({ applied: true, followRevision: 4, ok: 'true', threadId: THREAD_ID }),
  ],
  [
    'a failure',
    JSON.stringify({
      currentRevision: 3,
      failure: 'revision-conflict',
      message: 'The follow state changed',
      ok: false,
    }),
  ],
  [
    'a failure without a revision',
    JSON.stringify({ currentRevision: null, failure: 'not-found', message: 'No such task', ok: false }),
  ],
  [
    'a failure with an empty message and an unknown key',
    JSON.stringify({ currentRevision: null, extra: 1, failure: 'stale-preview', message: '', ok: false }),
  ],
  ['a failure missing its revision', JSON.stringify({ failure: 'not-found', message: 'No such task', ok: false })],
  [
    'a failure of revision 0',
    JSON.stringify({ currentRevision: 0, failure: 'not-found', message: 'No such task', ok: false }),
  ],
  [
    'an unknown failure',
    JSON.stringify({ currentRevision: null, failure: 'gone', message: 'No such task', ok: false }),
  ],
  ['a failure without a message', JSON.stringify({ currentRevision: null, failure: 'not-found', ok: false })],
  [
    'a failure that also reads as a success',
    JSON.stringify({
      applied: true,
      currentRevision: null,
      failure: 'not-found',
      followRevision: 4,
      message: 'x',
      ok: false,
      threadId: THREAD_ID,
    }),
  ],
  ['text that is not JSON', '{"ok":'],
  ['the text null', 'null'],
  ['a list', '[]'],
  ['a number', '1'],
  ['an empty object', '{}'],
];

const REPLAY_OUTCOMES: Readonly<Record<string, string>> = {
  'an applied task result':
    'ok {"applied":false,"followRevision":4,"ok":true,"threadId":"0b5f8e0e-3c1a-4c8e-9a51-6f1d2b3c4d5e"}',
  'an intake result': 'ok {"applied":false,"followRevision":1,"ok":true,"threadId":null}',
  'an intake result of revision 7': 'ok {"applied":false,"followRevision":1,"ok":true,"threadId":null}',
  'a task result with an unknown key':
    'ok {"applied":false,"followRevision":4,"ok":true,"threadId":"0b5f8e0e-3c1a-4c8e-9a51-6f1d2b3c4d5e"}',
  'a task result without its thread': 'fails UsageStoreError, corrupt: Invalid stored work thread command result',
  'a task result with a thread id that is not a uuid':
    'fails UsageStoreError, corrupt: Invalid stored work thread command result',
  'a task result of revision 0': 'fails UsageStoreError, corrupt: Invalid stored work thread command result',
  'a task result of an unsafe revision': 'fails UsageStoreError, corrupt: Invalid stored work thread command result',
  'a task result with applied as text': 'fails UsageStoreError, corrupt: Invalid stored work thread command result',
  'a task result with ok as text': 'fails UsageStoreError, corrupt: Invalid stored work thread command result',
  'a failure': 'ok {"currentRevision":3,"failure":"revision-conflict","message":"The follow state changed","ok":false}',
  'a failure without a revision':
    'ok {"currentRevision":null,"failure":"not-found","message":"No such task","ok":false}',
  'a failure with an empty message and an unknown key':
    'ok {"currentRevision":null,"failure":"stale-preview","message":"","ok":false}',
  'a failure missing its revision': 'fails UsageStoreError, corrupt: Invalid stored work thread command result',
  'a failure of revision 0': 'fails UsageStoreError, corrupt: Invalid stored work thread command result',
  'an unknown failure': 'fails UsageStoreError, corrupt: Invalid stored work thread command result',
  'a failure without a message': 'fails UsageStoreError, corrupt: Invalid stored work thread command result',
  'a failure that also reads as a success':
    'ok {"currentRevision":null,"failure":"not-found","message":"x","ok":false}',
  'text that is not JSON':
    'fails UsageStoreError, corrupt: work-thread: stored JSON column work_thread_commands.result_json is unparseable',
  'the text null':
    'fails UsageStoreError, corrupt: work-thread: stored JSON column work_thread_commands.result_json is invalid',
  'a list': 'fails UsageStoreError, corrupt: Invalid stored work thread record',
  'a number': 'fails UsageStoreError, corrupt: Invalid stored work thread record',
  'an empty object': 'fails UsageStoreError, corrupt: Invalid stored work thread command result',
};

describe('recorded Work thread command results through a replay (recorded on the hand guard)', () => {
  test(
    'each recorded result replays as recorded',
    async () => {
      const outcomes = await recordAll(
        replayCases.map(([name, resultJson]) => [
          name,
          async () => {
            plant({
              commands: [{ command_id: COMMAND_ID, recorded_at: '2026-10-24T10:00:00.000Z', result_json: resultJson }],
            });
            return await outcomeOf(
              applyWorkThreadCommand({
                command: { commandId: COMMAND_ID, op: 'rename', threadId: THREAD_ID, title: 'Renamed' },
                dbPath,
                machineId: 'machine-one',
                now: '2026-10-24T12:00:00.000Z',
              }),
              (value) => JSON.stringify(value),
            );
          },
        ]),
      );
      expect(outcomes).toEqual(REPLAY_OUTCOMES);
    },
    STORE_TABLE_TIMEOUT_MS,
  );
});
