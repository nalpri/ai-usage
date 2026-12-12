import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalInstantFromDate } from '@ai-usage/report-core/canonical-instant';
import { WORK_ATTENTION_BOUNDS } from '@ai-usage/report-core/work-attention';
import type { WorkThreadListQuery } from '@ai-usage/report-core/work-thread-view';
import { UsageStoreError, usageStoreErrorReasonFrom } from '@ai-usage/usage-store/reader';
import {
  applyWorkThreadCommand,
  initializeUsageStore,
  setUsageStoreConnectionsForTesting,
  updateUsageMachineLabel,
} from '@ai-usage/usage-store/testing';
import { Effect, type Result } from 'effect';
import {
  assembleWorkAttention,
  checkWorkAttentionBounds,
  NO_EXTERNAL_FACTS,
  NO_SERVED_REVISION,
  queryWorkAttention,
  readWorkAttention,
} from './work-attention-read';
import {
  projectWorkContext,
  queryWorkContext,
  WORK_CONTEXT_BOUNDS,
  WorkContextOverBoundError,
  type WorkContextScope,
  type WorkContextThreadRead,
  workContextFailureOf,
} from './work-context-read';
import { queryWorkThreadDetail, queryWorkThreadList } from './work-thread-read';

/**
 * The rule for every exported Work read that runs on one store snapshot: an input the caller supplies and the
 * read checks itself (the instant, the attention window, limit and staleness, the Work context scope and the
 * encoded size of its smallest answer) is refused when the read runs and before the store opens. It fails as the
 * read's own `invalid-input` whether the store exists or not, opens no reader and creates no store file. The
 * checks that live in the store package (the task list page query, the attention scope, an empty machine id)
 * still run after the store opens; this table does not cover them.
 */

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const INVALID_NOW = new Date(Number.NaN);
const DAY_MS = 86_400_000;
const DEFAULT_SINCE_DAYS = 30;
const MAX_SINCE_DAYS = 3650;
// The ends of the Date range: an instant one millisecond beyond either is not representable.
const EARLIEST_MS = -8_640_000_000_000_000;
const LATEST_MS = 8_640_000_000_000_000;
const EARLIEST_NOW = new Date(EARLIEST_MS);
const LATEST_NOW = new Date(LATEST_MS);
/** The earliest instant whose attention window of `sinceDays` days still starts at a representable instant. */
const earliestWindowNow = (sinceDays: number): Date => new Date(EARLIEST_MS + sinceDays * DAY_MS);
/** One millisecond before `earliestWindowNow`: the window would start before the Date range. */
const belowWindowNow = (sinceDays: number): Date => new Date(EARLIEST_MS + sinceDays * DAY_MS - 1);
const QUERY: WorkThreadListQuery = { cursor: null, limit: 50, project: null, search: null, tab: 'open' };
const CHECKOUT = '/fixture/home/work/fixture';
const MACHINE = 'refusal-machine';
// A quote encodes as two bytes: ten such paths at the path bound alone exceed the 64 KiB answer.
const OVERSIZED_CHECKOUTS = Array.from(
  { length: 10 },
  (_value, index) => `/fixture/${String(index)}${'"'.repeat(WORK_ATTENTION_BOUNDS.maxPath - 12)}`,
);

interface Row {
  readonly input: string;
  readonly read: string;
  readonly run: (dbPath: string) => Effect.Effect<unknown, UsageStoreError>;
}

const rows: readonly Row[] = [
  {
    input: 'an invalid now',
    read: 'queryWorkThreadList',
    run: (dbPath) => queryWorkThreadList({ dbPath, now: INVALID_NOW, query: QUERY }),
  },
  {
    input: 'an invalid now',
    read: 'queryWorkThreadDetail',
    run: (dbPath) => queryWorkThreadDetail({ dbPath, now: INVALID_NOW, threadId: randomUUID() }),
  },
  { input: 'limit 0', read: 'queryWorkAttention', run: (dbPath) => queryWorkAttention({ dbPath, limit: 0 }) },
  {
    input: 'limit above the maximum',
    read: 'queryWorkAttention',
    run: (dbPath) => queryWorkAttention({ dbPath, limit: 201 }),
  },
  {
    input: 'a fractional limit',
    read: 'queryWorkAttention',
    run: (dbPath) => queryWorkAttention({ dbPath, limit: 1.5 }),
  },
  { input: 'sinceDays 0', read: 'queryWorkAttention', run: (dbPath) => queryWorkAttention({ dbPath, sinceDays: 0 }) },
  {
    input: 'sinceDays above the maximum',
    read: 'queryWorkAttention',
    run: (dbPath) => queryWorkAttention({ dbPath, sinceDays: 3651 }),
  },
  {
    input: 'an invalid now',
    read: 'queryWorkAttention',
    run: (dbPath) => queryWorkAttention({ dbPath, now: INVALID_NOW }),
  },
  {
    input: 'staleAfterMs 0',
    read: 'queryWorkAttention',
    run: (dbPath) => queryWorkAttention({ dbPath, staleAfterMs: 0 }),
  },
  {
    input: 'an empty project label',
    read: 'queryWorkContext',
    run: (dbPath) => queryWorkContext({ dbPath, scope: { kind: 'project-label', projectLabel: '' } }),
  },
  {
    input: 'a relative checkout path',
    read: 'queryWorkContext',
    run: (dbPath) => queryWorkContext({ dbPath, scope: { checkoutPath: 'relative/checkout', kind: 'checkout' } }),
  },
  {
    input: 'an invalid branch',
    read: 'queryWorkContext',
    run: (dbPath) =>
      queryWorkContext({ dbPath, scope: { branch: 'bad..branch', checkoutPath: CHECKOUT, kind: 'checkout' } }),
  },
  {
    input: 'sinceDays 0',
    read: 'queryWorkContext',
    run: (dbPath) => queryWorkContext({ dbPath, scope: { checkoutPath: CHECKOUT, kind: 'checkout' }, sinceDays: 0 }),
  },
  {
    input: 'sinceDays above the maximum',
    read: 'queryWorkContext',
    run: (dbPath) => queryWorkContext({ dbPath, scope: { checkoutPath: CHECKOUT, kind: 'checkout' }, sinceDays: 3651 }),
  },
  {
    input: 'an invalid now',
    read: 'queryWorkContext',
    run: (dbPath) =>
      queryWorkContext({ dbPath, now: INVALID_NOW, scope: { checkoutPath: CHECKOUT, kind: 'checkout' } }),
  },
  {
    input: 'a scope whose encoding alone exceeds the output bound',
    read: 'queryWorkContext',
    run: (dbPath) => queryWorkContext({ dbPath, scope: { checkoutPaths: OVERSIZED_CHECKOUTS, kind: 'checkouts' } }),
  },
  ...unrepresentableWindowRows(),
];

/**
 * The attention window starts `sinceDays` days before the instant: an instant whose window would start before the
 * Date range is refused like the other bounds, at the default and at the maximum `sinceDays`.
 */
function unrepresentableWindowRows(): Row[] {
  const cases = [
    { input: 'the earliest instant and the default sinceDays', now: EARLIEST_NOW, sinceDays: undefined },
    { input: 'the earliest instant and the maximum sinceDays', now: EARLIEST_NOW, sinceDays: MAX_SINCE_DAYS },
    {
      input: 'an instant one millisecond too early for the default window',
      now: belowWindowNow(DEFAULT_SINCE_DAYS),
      sinceDays: undefined,
    },
    {
      input: 'an instant one millisecond too early for the maximum window',
      now: belowWindowNow(MAX_SINCE_DAYS),
      sinceDays: MAX_SINCE_DAYS,
    },
  ];
  return cases.flatMap(({ input, now, sinceDays }): Row[] => {
    const window = sinceDays === undefined ? {} : { sinceDays };
    return [
      { input, read: 'queryWorkAttention', run: (dbPath) => queryWorkAttention({ dbPath, now, ...window }) },
      {
        input,
        read: 'queryWorkContext',
        run: (dbPath) =>
          queryWorkContext({ dbPath, now, scope: { kind: 'project-label', projectLabel: 'p' }, ...window }),
      },
      {
        input: `${input}, on a checkout scope`,
        read: 'queryWorkContext',
        run: (dbPath) =>
          queryWorkContext({ dbPath, now, scope: { checkoutPath: CHECKOUT, kind: 'checkout' }, ...window }),
      },
    ];
  });
}

/** A read of an accepted input; a task read reads the task it is given. */
interface AcceptedRow {
  readonly input: string;
  readonly read: string;
  readonly run: (dbPath: string, threadId: string) => Effect.Effect<unknown, UsageStoreError>;
}

/**
 * Instants at the edges a Work read accepts: the earliest whose window still starts in the Date range, and the
 * latest instant, since no Work read computes an instant after the one it is given. The task reads take no
 * window and derive no instant from theirs, so both ends of the Date range are theirs to accept.
 */
const acceptedEdgeRows: readonly AcceptedRow[] = [
  ...[
    { input: 'the earliest instant of the default window', now: earliestWindowNow(DEFAULT_SINCE_DAYS) },
    {
      input: 'the earliest instant of the maximum window',
      now: earliestWindowNow(MAX_SINCE_DAYS),
      sinceDays: MAX_SINCE_DAYS,
    },
    { input: 'the latest instant', now: LATEST_NOW },
    { input: 'the latest instant and the maximum sinceDays', now: LATEST_NOW, sinceDays: MAX_SINCE_DAYS },
  ].flatMap(({ input, now, sinceDays }): AcceptedRow[] => {
    const window = sinceDays === undefined ? {} : { sinceDays };
    return [
      { input, read: 'queryWorkAttention', run: (dbPath) => queryWorkAttention({ dbPath, now, ...window }) },
      {
        input,
        read: 'queryWorkContext',
        run: (dbPath) =>
          queryWorkContext({ dbPath, now, scope: { kind: 'project-label', projectLabel: 'p' }, ...window }),
      },
      {
        input: `${input}, on a checkout scope`,
        read: 'queryWorkContext',
        run: (dbPath) =>
          queryWorkContext({ dbPath, now, scope: { checkoutPath: CHECKOUT, kind: 'checkout' }, ...window }),
      },
    ];
  }),
  ...[
    { input: 'the earliest instant', now: EARLIEST_NOW },
    { input: 'the latest instant', now: LATEST_NOW },
  ].flatMap(({ input, now }): AcceptedRow[] => [
    { input, read: 'queryWorkThreadList', run: (dbPath) => queryWorkThreadList({ dbPath, now, query: QUERY }) },
    {
      input,
      read: 'queryWorkThreadDetail',
      run: (dbPath, threadId) => queryWorkThreadDetail({ dbPath, now, threadId }),
    },
  ]),
];

/** Each read built with a valid instant that the caller then invalidates before running it. */
const lateInvalidNowRows: readonly {
  readonly read: string;
  readonly run: (dbPath: string, now: Date) => Effect.Effect<unknown, UsageStoreError>;
}[] = [
  { read: 'queryWorkThreadList', run: (dbPath, now) => queryWorkThreadList({ dbPath, now, query: QUERY }) },
  {
    read: 'queryWorkThreadDetail',
    run: (dbPath, now) => queryWorkThreadDetail({ dbPath, now, threadId: randomUUID() }),
  },
  { read: 'queryWorkAttention', run: (dbPath, now) => queryWorkAttention({ dbPath, now }) },
  {
    read: 'queryWorkContext',
    run: (dbPath, now) => queryWorkContext({ dbPath, now, scope: { checkoutPath: CHECKOUT, kind: 'checkout' } }),
  },
];

/** Each read built on a caller's input object whose `now` the caller then replaces before running it. */
const reassignedNowRows: readonly {
  readonly read: string;
  readonly run: (input: { dbPath: string; now?: Date }) => Effect.Effect<unknown, UsageStoreError>;
}[] = [
  { read: 'queryWorkThreadList', run: (input) => queryWorkThreadList(Object.assign(input, { query: QUERY })) },
  {
    read: 'queryWorkThreadDetail',
    run: (input) => queryWorkThreadDetail(Object.assign(input, { threadId: randomUUID() })),
  },
  { read: 'queryWorkAttention', run: (input) => queryWorkAttention(input) },
  {
    read: 'queryWorkContext',
    run: (input) =>
      queryWorkContext(Object.assign(input, { scope: { checkoutPath: CHECKOUT, kind: 'checkout' as const } })),
  },
];

const temporaryRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'work-read-input-refusal-'));
  roots.push(root);
  return root;
};

/** Counts reader opens of `dbPath`; a missing store fails as the real reader does, without touching the disk. */
const countReaderOpens = (dbPath: string, present: boolean) => {
  const counter = { opens: 0 };
  const dispose = setUsageStoreConnectionsForTesting(dbPath, {
    withUsageStoreReader: (storePath, use) =>
      Effect.acquireUseRelease(
        Effect.suspend(() => {
          counter.opens += 1;
          if (!present) {
            return Effect.fail(
              new UsageStoreError({ message: 'missing', operation: 'openUsageStoreReader', reason: 'store-missing' }),
            );
          }
          const db = new Database(storePath, { readonly: true });
          db.exec('PRAGMA query_only = ON');
          return Effect.succeed(db);
        }),
        (db) => use(db as unknown as Parameters<typeof use>[0]),
        (db) => Effect.sync(() => db.close(true)),
      ),
  });
  return { counter, dispose };
};

/** A present store whose machine identity is published and that holds one task, linked to nothing. */
const storeWithOneTask = async (): Promise<{ readonly dbPath: string; readonly threadId: string }> => {
  const dbPath = path.join(await temporaryRoot(), 'usage-store.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: { id: MACHINE, label: 'Refusal fixture' } }));
  const result = await Effect.runPromise(
    applyWorkThreadCommand({
      command: {
        commandId: randomUUID(),
        intent: null,
        links: [],
        objective: null,
        op: 'create',
        projectLabel: 'p',
        title: 'A task',
      },
      dbPath,
      machineId: MACHINE,
      now: canonicalInstantFromDate(EDGE_NOW),
    }),
  );
  if (!result.ok) {
    throw new Error(result.failure);
  }
  return { dbPath, threadId: result.threadId };
};

const failureReason = async (effect: Effect.Effect<unknown, UsageStoreError>): Promise<string | undefined> => {
  const result = await Effect.runPromise(Effect.result(effect));
  return result._tag === 'Failure' ? usageStoreErrorReasonFrom(result.failure) : 'succeeded';
};

describe('a Work read refuses an invalid input before it opens the store', () => {
  for (const row of rows) {
    test(`${row.read} with ${row.input}, on a missing store`, async () => {
      const dbPath = path.join(await temporaryRoot(), 'never-created', 'usage-store.sqlite');
      const { counter, dispose } = countReaderOpens(dbPath, false);
      try {
        expect(await failureReason(row.run(dbPath))).toBe('invalid-input');
        expect(counter.opens).toBe(0);
      } finally {
        dispose();
      }
      // The real reader too: the answer is the input's, and no store file appears.
      expect(await failureReason(row.run(dbPath))).toBe('invalid-input');
      expect(await Bun.file(dbPath).exists()).toBe(false);
    });

    test(`${row.read} with ${row.input}, on a present store`, async () => {
      const dbPath = path.join(await temporaryRoot(), 'usage-store.sqlite');
      await Effect.runPromise(initializeUsageStore({ dbPath }));
      const { counter, dispose } = countReaderOpens(dbPath, true);
      try {
        expect(await failureReason(row.run(dbPath))).toBe('invalid-input');
        expect(counter.opens).toBe(0);
      } finally {
        dispose();
      }
    });
  }
});

describe('a Work read accepts every instant whose derived instants are representable', () => {
  for (const row of acceptedEdgeRows) {
    test(`${row.read} with ${row.input} opens a missing store`, async () => {
      const dbPath = path.join(await temporaryRoot(), 'never-created', 'usage-store.sqlite');
      const { counter, dispose } = countReaderOpens(dbPath, false);
      try {
        expect(await failureReason(row.run(dbPath, randomUUID()))).toBe('store-missing');
        expect(counter.opens).toBe(1);
      } finally {
        dispose();
      }
    });

    test(`${row.read} with ${row.input} is read on a present store`, async () => {
      const { dbPath, threadId } = await storeWithOneTask();
      expect(await failureReason(row.run(dbPath, threadId))).toBe('succeeded');
    });
  }

  test('the bounds check names the window start it refuses', () => {
    expect(checkWorkAttentionBounds({ now: belowWindowNow(DEFAULT_SINCE_DAYS) })).toBe(
      'now must leave the start of the sinceDays window a valid date',
    );
    expect(typeof checkWorkAttentionBounds({ now: earliestWindowNow(DEFAULT_SINCE_DAYS) })).toBe('object');
  });
});

describe('a Work read checks its inputs when it runs, not when it is built', () => {
  for (const row of lateInvalidNowRows) {
    test(`${row.read} refuses an instant invalidated after the read was built`, async () => {
      const dbPath = path.join(await temporaryRoot(), 'never-created', 'usage-store.sqlite');
      const { counter, dispose } = countReaderOpens(dbPath, false);
      try {
        const now = new Date('2026-01-01T00:00:00.000Z');
        const effect = row.run(dbPath, now);
        now.setTime(Number.NaN);
        expect(await failureReason(effect)).toBe('invalid-input');
        expect(counter.opens).toBe(0);
      } finally {
        dispose();
      }
    });
  }

  for (const row of reassignedNowRows) {
    test(`${row.read} refuses an instant reassigned after the read was built`, async () => {
      const dbPath = path.join(await temporaryRoot(), 'never-created', 'usage-store.sqlite');
      const { counter, dispose } = countReaderOpens(dbPath, false);
      try {
        const input: { dbPath: string; now?: Date } = { dbPath, now: new Date('2026-01-01T00:00:00.000Z') };
        const effect = row.run(input);
        input.now = new Date(Number.NaN);
        expect(await failureReason(effect)).toBe('invalid-input');
        expect(counter.opens).toBe(0);
      } finally {
        dispose();
      }
    });
  }
});

describe('the attention read without its wrapper', () => {
  test('takes only bounds the attention bounds check produced', () => {
    // Every field of the checked bounds, well-formed: the missing brand is the only error left to expect.
    const wellFormed = {
      limit: 10,
      nowMs: Date.parse('2026-01-01T00:00:00.000Z'),
      sinceDays: 30,
      staleAfterMs: 60_000,
    };
    const unchecked = () =>
      // @ts-expect-error a plain object is not a checked bounds value
      readWorkAttention({ dbPath: 'unused' }, wellFormed);
    expect(typeof unchecked).toBe('function');
  });

  test('runs on one store snapshot when called directly', async () => {
    const dbPath = path.join(await temporaryRoot(), 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const bounds = checkWorkAttentionBounds({});
    if (typeof bounds === 'string') {
      throw new Error(bounds);
    }
    const { counter, dispose } = countReaderOpens(dbPath, true);
    try {
      await Effect.runPromise(readWorkAttention({ dbPath }, bounds));
      expect(counter.opens).toBe(1);
    } finally {
      dispose();
    }
  });

  test('takes checked bounds that cannot be changed after the check', () => {
    const bounds = checkWorkAttentionBounds({ now: new Date('2026-01-01T00:00:00.000Z') });
    if (typeof bounds === 'string') {
      throw new Error(bounds);
    }
    expect(Object.isFrozen(bounds)).toBe(true);
    expect(() => {
      (bounds as { limit: number }).limit = 0;
    }).toThrow(TypeError);
    // The instant is a number, not a Date a caller could still set to an invalid time.
    expect(bounds.nowMs).toBe(Date.parse('2026-01-01T00:00:00.000Z'));
  });
});

describe('a Work context scope too large for the output bound', () => {
  test('is the typed scope-too-large failure on a missing store too', async () => {
    const dbPath = path.join(await temporaryRoot(), 'never-created', 'usage-store.sqlite');
    const result = await Effect.runPromise(
      Effect.result(queryWorkContext({ dbPath, scope: { checkoutPaths: OVERSIZED_CHECKOUTS, kind: 'checkouts' } })),
    );
    expect(result._tag === 'Failure' ? workContextFailureOf(result.failure).code : 'succeeded').toBe('scope-too-large');
  });
});

const EDGE_NOW = new Date('2026-01-01T00:00:00.000Z');
// The room a path keeps after `/fixture/<index>` under the path bound; a quote encodes as two bytes.
const QUOTE_ROOM = WORK_ATTENTION_BOUNDS.maxPath - '/fixture/0'.length;
const MAX_QUOTES = WORK_CONTEXT_BOUNDS.maxScopeCheckouts * QUOTE_ROOM;

/** The most checkout paths a scope takes, holding `quotes` quotes in all, filled in order. */
const grownScope = (quotes: number): WorkContextScope => ({
  checkoutPaths: Array.from(
    { length: WORK_CONTEXT_BOUNDS.maxScopeCheckouts },
    (_value, index) =>
      `/fixture/${String(index)}${'"'.repeat(Math.min(QUOTE_ROOM, Math.max(0, quotes - index * QUOTE_ROOM)))}`,
  ),
  kind: 'checkouts',
});

/** Whether the smallest answer of the scope fits: no root, linked fact, thread or resolution, every count at zero. */
const smallestAnswerFits = (scope: WorkContextScope): boolean => {
  const empty = assembleWorkAttention({
    collectionStates: [],
    externalFacts: NO_EXTERNAL_FACTS,
    now: EDGE_NOW,
    observations: [],
    sessions: NO_SERVED_REVISION,
  });
  const noThread: WorkContextThreadRead = {
    omitted: 0,
    threads: { applicability: 'checkout-scope', index: { builtAt: null, state: 'built' }, items: [], resolutions: [] },
  };
  try {
    projectWorkContext(empty, scope, 'already-scoped', noThread);
    return true;
  } catch (error) {
    if (error instanceof WorkContextOverBoundError) {
      return false;
    }
    throw error;
  }
};

/** The largest grown scope whose smallest answer fits, and the next one, whose smallest answer does not. */
const edgeScopes = (): { readonly fits: WorkContextScope; readonly overflows: WorkContextScope } => {
  let fits = 0;
  let overflows = MAX_QUOTES;
  if (!smallestAnswerFits(grownScope(fits)) || smallestAnswerFits(grownScope(overflows))) {
    throw new Error('the grown scopes must start inside the bound and end outside it');
  }
  while (overflows - fits > 1) {
    const middle = Math.floor((fits + overflows) / 2);
    if (smallestAnswerFits(grownScope(middle))) {
      fits = middle;
    } else {
      overflows = middle;
    }
  }
  return { fits: grownScope(fits), overflows: grownScope(overflows) };
};

/** The failure of a scope too large for its answer, the same before the store opens and after the read. */
const SCOPE_TOO_LARGE = {
  causeIsOverBound: true,
  code: 'scope-too-large',
  message: 'queryWorkContext: the scope does not fit the output bound',
  reason: 'invalid-input',
  tagged: true,
} as const;
const scopeFailureOf = (result: Result.Result<unknown, UsageStoreError>) =>
  result._tag === 'Failure'
    ? {
        causeIsOverBound: result.failure.cause instanceof WorkContextOverBoundError,
        code: workContextFailureOf(result.failure).code,
        message: result.failure.message,
        reason: usageStoreErrorReasonFrom(result.failure),
        tagged: result.failure instanceof UsageStoreError,
      }
    : 'succeeded';

const readEdge = (dbPath: string, scope: WorkContextScope) =>
  Effect.runPromise(Effect.result(queryWorkContext({ dbPath, now: EDGE_NOW, scope })));

describe('a Work context scope at the edge of the output bound', () => {
  test('whose smallest answer does not fit is refused before a missing store opens', async () => {
    const { overflows } = edgeScopes();
    const dbPath = path.join(await temporaryRoot(), 'never-created', 'usage-store.sqlite');
    const { counter, dispose } = countReaderOpens(dbPath, false);
    try {
      expect(scopeFailureOf(await readEdge(dbPath, overflows))).toEqual(SCOPE_TOO_LARGE);
      expect(counter.opens).toBe(0);
    } finally {
      dispose();
    }
    expect(scopeFailureOf(await readEdge(dbPath, overflows))).toEqual(SCOPE_TOO_LARGE);
    expect(await Bun.file(dbPath).exists()).toBe(false);
  });

  test('whose smallest answer does not fit is refused before a present store opens', async () => {
    const { overflows } = edgeScopes();
    const dbPath = path.join(await temporaryRoot(), 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const { counter, dispose } = countReaderOpens(dbPath, true);
    try {
      expect(scopeFailureOf(await readEdge(dbPath, overflows))).toEqual(SCOPE_TOO_LARGE);
      expect(counter.opens).toBe(0);
    } finally {
      dispose();
    }
  });

  test('whose smallest answer fits is read on a missing store', async () => {
    const { fits } = edgeScopes();
    const dbPath = path.join(await temporaryRoot(), 'never-created', 'usage-store.sqlite');
    const { counter, dispose } = countReaderOpens(dbPath, false);
    try {
      expect(await failureReason(queryWorkContext({ dbPath, now: EDGE_NOW, scope: fits }))).toBe('store-missing');
      expect(counter.opens).toBe(1);
    } finally {
      dispose();
    }
  });

  test('whose smallest answer fits is read on a present store, which can still push it over', async () => {
    const { fits } = edgeScopes();
    const dbPath = path.join(await temporaryRoot(), 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const { counter, dispose } = countReaderOpens(dbPath, true);
    try {
      // The store answers one resolution per scope path: the answer outgrows its smallest form after the read.
      expect(scopeFailureOf(await readEdge(dbPath, fits))).toEqual(SCOPE_TOO_LARGE);
      expect(counter.opens).toBe(1);
    } finally {
      dispose();
    }
  });
});
