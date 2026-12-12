import { describe, expect, test } from 'bun:test';
import { CODEX_WORK_BOUNDS } from '@ai-usage/report-core/codex-work-observation';
import { WORK_ATTENTION_BOUNDS } from '@ai-usage/report-core/work-attention';
import { ORPCError } from '@orpc/client';
import { syntheticWorkAttentionDataset } from '../features/work/attention/work-attention-synthetic';
import { nativeQuestionRoot } from '../features/work/attention/work-native.fixture';
import {
  createWorkAttentionClient,
  parseWorkAttentionDataset,
  resolveWorkAttentionClient,
  WorkAttentionQueryError,
  type WorkAttentionRpc,
} from './work-attention-client';

const dataset = syntheticWorkAttentionDataset();
const rpcAnswering = (answer: () => Promise<unknown>): WorkAttentionRpc => ({ work: { attention: answer } });
const serialized = (): unknown => JSON.parse(JSON.stringify(dataset));
const failureOf = async (read: Promise<unknown>): Promise<WorkAttentionQueryError> => {
  try {
    await read;
  } catch (error) {
    if (error instanceof WorkAttentionQueryError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the read to reject; no failure is ever answered as a value.');
};

describe('Work attention client narrowing', () => {
  test('accepts a well-formed dataset and returns it typed by the shared contract', async () => {
    const calls: unknown[] = [];
    const client = createWorkAttentionClient(
      rpcAnswering((...input) => {
        calls.push(input);
        return Promise.resolve(serialized());
      }),
    );
    const result = await client.attention({ limit: 100, machineId: null });
    expect(result.roots).toHaveLength(dataset.roots.length);
    expect(result.roots[0]?.session).toEqual(dataset.roots[0]?.session ?? null);
    expect(result.coverage.desktopSessions.filesParsed).toBe(39);
    expect(calls).toEqual([[{ limit: 100, machineId: null }, {}]]);
  });
  test('the rpc receives the normalized request and the abort signal', async () => {
    const seen: unknown[] = [];
    const controller = new AbortController();
    const client = createWorkAttentionClient(rpcAnswering(() => Promise.resolve(serialized())));
    const spy: WorkAttentionRpc = {
      work: {
        attention: (input, options) => {
          seen.push(input, options?.signal === controller.signal);
          return Promise.resolve(serialized());
        },
      },
    };
    await createWorkAttentionClient(spy).attention({ limit: 50 }, { signal: controller.signal });
    expect(seen).toEqual([{ limit: 50 }, true]);
    await expect(client.attention({ limit: 0 })).rejects.toBeInstanceOf(RangeError);
    await expect(client.attention({ limit: 201 })).rejects.toBeInstanceOf(RangeError);
  });
  test('a request outside the contract throws before any request, never as a read failure', async () => {
    let calls = 0;
    const client = createWorkAttentionClient(
      rpcAnswering(() => {
        calls += 1;
        return Promise.resolve(serialized());
      }),
    );
    for (const request of [
      { sinceDays: 0 },
      { scope: { checkoutPaths: ['relative'], kind: 'checkouts' } },
      { unknownField: 1 } as never,
    ] as const) {
      const failure = await client.attention(request).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(WorkAttentionQueryError);
    }
    expect(calls).toBe(0);
  });
  test.each([
    ['not an object', 'nope'],
    ['a legacy success envelope', { data: dataset, ok: true }],
    ['a legacy failure envelope', { error: { message: 'Demo serves no store.', tag: 'ForbiddenDemo' }, ok: false }],
    ['data without roots', { ...dataset, roots: undefined }],
    ['root with an unknown attention', { ...dataset, roots: [{ ...dataset.roots[0], attention: 'urgent' }] }],
    [
      'root with an unknown fact kind',
      {
        ...dataset,
        roots: [
          {
            ...dataset.roots[0],
            facts: [{ id: 'x', kind: 'rumour', provenance: dataset.roots[0]?.facts[0]?.provenance }],
          },
        ],
      },
    ],
    ['total below the served roots', { ...dataset, totalRoots: 1 }],
    ['root without the reconsidered flag', { ...dataset, roots: [{ ...dataset.roots[0], reconsidered: undefined }] }],
    ['too many roots', { ...dataset, roots: Array.from({ length: 201 }, () => dataset.roots[0]) }],
  ])('rejects a malformed answer (%s) as a typed failure without inventing data', async (_label, response) => {
    const client = createWorkAttentionClient(rpcAnswering(() => Promise.resolve(response)));
    const failure = await failureOf(client.attention({}));
    expect([failure.tag, failure.message]).toEqual([
      'MalformedResponse',
      'The Work attention response did not match the shared contract.',
    ]);
  });
  test('a defined oRPC error rejects with its tag and message', async () => {
    for (const code of ['ForbiddenDemo', 'IncompatibleStore', 'Unavailable'] as const) {
      const defined = new ORPCError(code, { defined: true, message: `Answer: ${code}.` });
      const failure = await failureOf(
        createWorkAttentionClient(rpcAnswering(() => Promise.reject(defined))).attention({}),
      );
      expect([failure.tag, failure.message]).toEqual([code, `Answer: ${code}.`]);
      expect(failure.cause).toBe(defined);
    }
    // A code the procedure does not declare is not trusted: one generic unavailability.
    const undeclared = await failureOf(
      createWorkAttentionClient(
        rpcAnswering(() => Promise.reject(new ORPCError('Conflict', { defined: true, message: 'Changed.' }))),
      ).attention({}),
    );
    expect([undeclared.tag, undeclared.message]).toEqual([
      'Unavailable',
      'Work attention observations are unavailable.',
    ]);
  });
  test('maps transport failures to one generic unavailability without the transport message', async () => {
    const client = createWorkAttentionClient(rpcAnswering(() => Promise.reject(new Error('ECONNREFUSED 127.0.0.1'))));
    const failure = await failureOf(client.attention({}));
    expect(failure.tag).toBe('Unavailable');
    expect(failure.message).not.toContain('ECONNREFUSED');
  });
  test('an aborted call rejects with the abort reason instead of a result', async () => {
    const controller = new AbortController();
    controller.abort();
    const client = createWorkAttentionClient(rpcAnswering(() => Promise.resolve(serialized())));
    await expect(client.attention({}, { signal: controller.signal })).rejects.toBeDefined();
  });
  test('the integration seam reads work.attention through the contract client', async () => {
    const calls: unknown[] = [];
    const rpc = {
      work: {
        attention: (input: unknown) => {
          calls.push(input);
          return Promise.resolve(serialized());
        },
      },
    };
    const result = await resolveWorkAttentionClient(rpc as never).attention({ limit: 20 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ limit: 20 });
    expect(result.roots.length).toBe(dataset.roots.length);
  });
});

describe('parseWorkAttentionDataset', () => {
  test('round-trips the synthetic dataset through JSON', () => {
    expect(parseWorkAttentionDataset(serialized())).toEqual(dataset);
  });
  test('refuses text over the shared bounds instead of truncating it', () => {
    const oversized = { ...(serialized() as Record<string, unknown>) };
    const roots = (oversized.roots as Record<string, unknown>[]).map((root, index) =>
      index === 0 ? { ...root, title: 'x'.repeat(257) } : root,
    );
    expect(parseWorkAttentionDataset({ ...oversized, roots })).toBeUndefined();
  });
});

describe('parseWorkAttentionDataset: Jira facts and coverage', () => {
  const withJira = () => {
    const value = serialized() as { coverage: Record<string, unknown>; roots: Record<string, unknown>[] };
    const root = value.roots.find((candidate) =>
      (candidate.facts as { kind: string }[]).some((fact) => fact.kind === 'jira-issue'),
    );
    if (root === undefined) {
      throw new Error('the synthetic dataset must carry a Jira fact');
    }
    return { root, value };
  };
  test('narrows the Jira fact and the jira coverage of the synthetic dataset', () => {
    const parsed = parseWorkAttentionDataset(withJira().value);
    expect(parsed?.coverage.jira).toEqual(dataset.coverage.jira);
    expect(parsed?.roots.flatMap((root) => root.facts).some((fact) => fact.kind === 'jira-issue')).toBe(true);
  });
  test('refuses a Jira fact with a non-null url, a malformed key or an unknown category, and a coverage without jira', () => {
    const corrupt = (patch: Record<string, unknown>) => {
      const { root, value } = withJira();
      const facts = (root.facts as Record<string, unknown>[]).map((fact) =>
        fact.kind === 'jira-issue' ? { ...fact, ...patch } : fact,
      );
      return parseWorkAttentionDataset({ ...value, roots: value.roots.map((r) => (r === root ? { ...r, facts } : r)) });
    };
    expect(corrupt({ url: 'https://example.atlassian.net/browse/XYZ-2090' })).toBeUndefined();
    expect(corrupt({ key: 'xyz-2090' })).toBeUndefined();
    expect(corrupt({ statusCategory: 'open' })).toBeUndefined();
    expect(corrupt({ outcome: 'ok' })).toBeUndefined();
    const { value } = withJira();
    const { jira: _jira, ...coverage } = value.coverage;
    expect(parseWorkAttentionDataset({ ...value, coverage })).toBeUndefined();
  });
});

test('native Codex facts survive the browser narrowing with exact question status', () => {
  const root = nativeQuestionRoot();
  const value = { ...dataset, roots: [root] };
  expect(parseWorkAttentionDataset(JSON.parse(JSON.stringify(value)))).toEqual(value);
  const request = root.facts[0];
  if (request?.kind !== 'codex-user-request') {
    throw new Error('Native request fixture missing');
  }
  expect(
    parseWorkAttentionDataset({
      ...value,
      roots: [
        {
          ...root,
          facts: [
            {
              ...request,
              request: {
                ...request.request,
                questions: [{ id: null, text: 'Question', textTruncated: false, answeredAt: request.request.askedAt }],
              },
            },
          ],
        },
      ],
    }),
  ).toBeUndefined();
});

/**
 * Characterization of every outcome of a `work.attention` answer, recorded through the client on the hand
 * narrowing before the client decoded the contract's own dataset schema (plan 148 packet C4). `same` is the
 * answer itself, deep-equal; `malformed` the typed `MalformedResponse` failure. `refusedByContract` marks the
 * outcomes that changed when the client started decoding the contract's schema: values the contract refuses,
 * so values the server, which decodes its answer with that schema first, cannot send; its argument is the
 * dataset the hand narrowing returned for them.
 */
describe('Work attention client outcomes (characterization)', () => {
  type Json = Record<string, unknown>;
  type Expected = 'malformed' | 'same' | { readonly dataset: unknown };
  const refusedByContract = (_handNarrowing: { readonly dataset: unknown }): Expected => 'malformed';
  /**
   * An answer the browser refused after the contract decode and now shows (plan 148): the server's read
   * path can produce it (a served row id or label the store does not check, a declared question quoted in
   * a longer sentence, a resolved proposal whose registry key is blank), so the rule did not join the
   * contract and the browser no longer holds it alone.
   */
  const shownSinceTheServerMaySendIt = (_before: 'malformed'): Expected => 'same';
  const answer = (): Json => JSON.parse(JSON.stringify(dataset)) as Json;
  const rootsOf = (value: Json): Json[] => value.roots as Json[];
  const changed = (change: (value: Json) => void): Json => {
    const value = answer();
    change(value);
    return value;
  };
  const root = (value: Json, index: number): Json => rootsOf(value)[index] as Json;
  const fact = (value: Json, rootIndex: number, factIndex: number): Json =>
    (root(value, rootIndex).facts as Json[])[factIndex] as Json;
  const coverage = (value: Json): Json => value.coverage as Json;
  const drop = (record: Json, key: string): void => {
    Reflect.deleteProperty(record, key);
  };
  const nativeAnswer = (change: (request: Json) => void = () => undefined): Json => {
    const value = answer();
    value.roots = [JSON.parse(JSON.stringify(nativeQuestionRoot())) as Json];
    change((root(value, 0).facts as Json[])[0]?.request as Json);
    return value;
  };
  const questionsOf = (request: Json): Json[] => request.questions as Json[];
  /** An answer whose root 2 carries one more fact (kinds the synthetic dataset does not hold). */
  const withFact = (extra: Json): Json =>
    changed((v) => {
      root(v, 2).facts = [...(root(v, 2).facts as Json[]), extra];
    });
  const provenance = {
    coverage: 'complete',
    machineId: 'machine-a',
    observedAt: '2026-06-11T11:00:00.000Z',
    source: 'claude-desktop',
  };
  const codexContext = (patch: Json): Json => ({
    executionSource: null,
    forkedFromId: null,
    id: 'codex-context',
    kind: 'codex-session-context',
    originator: 'codex_cli',
    provenance: { ...provenance, source: 'codex-rollout' },
    sourceSessionId: 'session-1',
    threadSource: null,
    ...patch,
  });
  const spawnedFrom = (patch: Json): Json => ({
    desktopSessionId: 'desktop-1',
    id: 'spawned-from',
    kind: 'spawned-from',
    provenance,
    taskId: null,
    title: 'Parent task',
    ...patch,
  });
  // The synthetic dataset: root 0 has interpretations and child titles, root 1 a Jira fact (index 2), root 2 a
  // declared pull request (1), a pull request (2) and a checkout status (3).
  const cases: readonly (readonly [string, Json, Expected])[] = [
    ['the synthetic dataset', answer(), 'same'],
    ['a native Codex request', nativeAnswer(), 'same'],
    ['an extra key at the root', changed((v) => Object.assign(v, { extra: 1 })), refusedByContract({ dataset })],
    ['an extra key in a root', changed((v) => Object.assign(root(v, 0), { extra: 1 })), refusedByContract({ dataset })],
    [
      'an extra key in a fact',
      changed((v) => Object.assign(fact(v, 2, 2), { extra: 1 })),
      refusedByContract({ dataset }),
    ],
    [
      'an extra key in an interpretation',
      changed((v) => Object.assign((root(v, 0).interpretations as Json[])[0] as Json, { extra: 1 })),
      refusedByContract({ dataset }),
    ],
    [
      'an extra key in the coverage',
      changed((v) => Object.assign(coverage(v), { extra: 1 })),
      refusedByContract({ dataset }),
    ],
    [
      'an extra key in a coverage section',
      changed((v) => Object.assign(coverage(v).jira as Json, { extra: 1 })),
      refusedByContract({ dataset }),
    ],
    [
      'an extra key in a provenance',
      changed((v) => Object.assign(fact(v, 2, 2).provenance as Json, { extra: 1 })),
      refusedByContract({ dataset }),
    ],
    ['a missing generatedAt', changed((v) => drop(v, 'generatedAt')), 'malformed'],
    [
      'a missing machineId at the root',
      changed((v) => drop(v, 'machineId')),
      refusedByContract({ dataset: { ...dataset, machineId: null } }),
    ],
    ['a missing root title', changed((v) => drop(root(v, 0), 'title')), 'malformed'],
    ['a missing fact provenance', changed((v) => drop(fact(v, 2, 2), 'provenance')), 'malformed'],
    [
      'a missing interpretation uncertainty',
      changed((v) => drop((root(v, 0).interpretations as Json[])[0] as Json, 'uncertainty')),
      'malformed',
    ],
    ['a missing coverage window', changed((v) => drop(coverage(v), 'window')), 'malformed'],
    ['a missing coverage', changed((v) => drop(v, 'coverage')), 'malformed'],
    ['a missing roots', changed((v) => drop(v, 'roots')), 'malformed'],
    ['a missing totalRoots', changed((v) => drop(v, 'totalRoots')), 'malformed'],
    ['a missing truncated', changed((v) => drop(v, 'truncated')), 'malformed'],
    [
      'a missing nullable root desktopSessionId',
      changed((v) => drop(root(v, 0), 'desktopSessionId')),
      refusedByContract({ dataset: changed((v) => Object.assign(root(v, 0), { desktopSessionId: null })) }),
    ],
    [
      'a missing nullable fact url',
      changed((v) => drop(fact(v, 2, 2), 'url')),
      refusedByContract({ dataset: changed((v) => Object.assign(fact(v, 2, 2), { url: null })) }),
    ],
    [
      `${WORK_ATTENTION_BOUNDS.maxRoots} roots`,
      changed((v) => {
        v.roots = Array.from({ length: WORK_ATTENTION_BOUNDS.maxRoots }, () => root(v, 0));
        v.totalRoots = WORK_ATTENTION_BOUNDS.maxRoots;
      }),
      'same',
    ],
    [
      `${WORK_ATTENTION_BOUNDS.maxRoots + 1} roots`,
      changed((v) => {
        v.roots = Array.from({ length: WORK_ATTENTION_BOUNDS.maxRoots + 1 }, () => root(v, 0));
        v.totalRoots = WORK_ATTENTION_BOUNDS.maxRoots + 1;
      }),
      'malformed',
    ],
    [
      `${WORK_ATTENTION_BOUNDS.maxFacts} facts`,
      changed((v) => {
        root(v, 2).facts = Array.from({ length: WORK_ATTENTION_BOUNDS.maxFacts }, () => fact(v, 2, 2));
      }),
      'same',
    ],
    [
      `${WORK_ATTENTION_BOUNDS.maxFacts + 1} facts`,
      changed((v) => {
        root(v, 2).facts = Array.from({ length: WORK_ATTENTION_BOUNDS.maxFacts + 1 }, () => fact(v, 2, 2));
      }),
      'malformed',
    ],
    [
      `${WORK_ATTENTION_BOUNDS.maxInterpretations + 1} interpretations`,
      changed((v) => {
        const [first] = root(v, 0).interpretations as Json[];
        root(v, 0).interpretations = Array.from({ length: WORK_ATTENTION_BOUNDS.maxInterpretations + 1 }, () => first);
      }),
      'malformed',
    ],
    [
      `${WORK_ATTENTION_BOUNDS.maxChildrenTitles + 1} child titles`,
      changed((v) => {
        (root(v, 0).children as Json).titles = Array.from(
          { length: WORK_ATTENTION_BOUNDS.maxChildrenTitles + 1 },
          () => 'child',
        );
      }),
      'malformed',
    ],
    [
      `${WORK_ATTENTION_BOUNDS.maxFacts + 1} evidence entries`,
      changed((v) => {
        ((root(v, 0).interpretations as Json[])[0] as Json).evidence = Array.from(
          { length: WORK_ATTENTION_BOUNDS.maxFacts + 1 },
          () => 'fact-1',
        );
      }),
      'malformed',
    ],
    [
      `${CODEX_WORK_BOUNDS.maxQuestions + 1} Codex questions`,
      nativeAnswer((request) => {
        const [first] = questionsOf(request);
        request.questions = Array.from({ length: CODEX_WORK_BOUNDS.maxQuestions + 1 }, () => first);
      }),
      'malformed',
    ],
    ['one bad root among good ones', changed((v) => Object.assign(root(v, 27), { attention: 'urgent' })), 'malformed'],
    ['one bad fact among good ones', changed((v) => Object.assign(fact(v, 2, 3), { outcome: 'maybe' })), 'malformed'],
    [
      'a generatedAt with an offset',
      changed((v) => Object.assign(v, { generatedAt: '2026-10-24T12:00:00+02:00' })),
      refusedByContract({ dataset: { ...dataset, generatedAt: '2026-10-24T10:00:00.000Z' } }),
    ],
    [
      'a generatedAt in epoch milliseconds',
      changed((v) => Object.assign(v, { generatedAt: Date.parse('2026-10-24T10:00:00.000Z') })),
      refusedByContract({ dataset: { ...dataset, generatedAt: '2026-10-24T10:00:00.000Z' } }),
    ],
    // Values the browser has always refused: the contract now refuses them too, the server never sends them.
    ['fewer total roots than served roots', changed((v) => Object.assign(v, { totalRoots: 1 })), 'malformed'],
    ['a blank declared pull request host', changed((v) => Object.assign(fact(v, 2, 1), { host: ' ' })), 'malformed'],
    ['an empty pull request repository', changed((v) => Object.assign(fact(v, 2, 2), { repository: '' })), 'malformed'],
    [
      'an empty checkout path in a fact',
      changed((v) => Object.assign(fact(v, 2, 3), { checkoutPath: '' })),
      'malformed',
    ],
    [
      'a blank provenance machine',
      changed((v) => Object.assign(fact(v, 2, 2).provenance as Json, { machineId: ' ' })),
      'malformed',
    ],
    ['a blank fact id', changed((v) => Object.assign(fact(v, 2, 2), { id: ' ' })), 'malformed'],
    ['an empty root harness', changed((v) => Object.assign(root(v, 0).key as Json, { harness: '' })), 'malformed'],
    [
      'a blank evidence entry',
      changed((v) => Object.assign((root(v, 0).interpretations as Json[])[0] as Json, { evidence: [' '] })),
      'malformed',
    ],
    [
      `a project label of ${WORK_ATTENTION_BOUNDS.maxShortText + 1} characters`,
      changed((v) =>
        Object.assign(root(v, 0).project as Json, { label: 'p'.repeat(WORK_ATTENTION_BOUNDS.maxShortText + 1) }),
      ),
      shownSinceTheServerMaySendIt('malformed'),
    ],
    [
      `an interpretation of ${WORK_ATTENTION_BOUNDS.maxDetailText + 1} characters`,
      changed((v) =>
        Object.assign((root(v, 0).interpretations as Json[])[0] as Json, {
          text: 't'.repeat(WORK_ATTENTION_BOUNDS.maxDetailText + 1),
        }),
      ),
      shownSinceTheServerMaySendIt('malformed'),
    ],
    [
      'an answered Codex question without an id',
      nativeAnswer((request) => {
        request.questions = [{ ...questionsOf(request)[0], answeredAt: request.askedAt, id: null }];
      }),
      'malformed',
    ],
    [
      'a Codex request acknowledged before it was asked',
      nativeAnswer((request) => Object.assign(request, { acknowledgedAt: '2020-01-01T00:00:00.000Z' })),
      'malformed',
    ],
    [
      'a Codex request both acknowledged and rejected',
      nativeAnswer((request) =>
        Object.assign(request, { acknowledgedAt: request.askedAt, rejectedAt: request.askedAt }),
      ),
      'malformed',
    ],
    [
      'a Codex request rejected before it was asked',
      nativeAnswer((request) => Object.assign(request, { rejectedAt: '2020-01-01T00:00:00.000Z' })),
      'malformed',
    ],
    [
      'a Codex question answered before it was asked',
      nativeAnswer((request) => {
        request.questions = [{ ...questionsOf(request)[0], answeredAt: '2020-01-01T00:00:00.000Z', id: 'q-1' }];
      }),
      'malformed',
    ],
    [
      'a blank Codex question text',
      nativeAnswer((request) => Object.assign(questionsOf(request)[0] as Json, { text: ' ' })),
      'malformed',
    ],
    ['a blank Codex call id', nativeAnswer((request) => Object.assign(request, { callId: ' ' })), 'malformed'],
    [
      'a blank Codex request session',
      changed((v) => {
        v.roots = [JSON.parse(JSON.stringify(nativeQuestionRoot())) as Json];
        Object.assign(fact(v, 0, 0), { sourceSessionId: ' ' });
      }),
      'malformed',
    ],
    ['a Codex session context', withFact(codexContext({})), 'same'],
    ['a blank Codex session context session', withFact(codexContext({ sourceSessionId: ' ' })), 'malformed'],
    ['a spawned-from fact', withFact(spawnedFrom({})), 'same'],
    ['a blank spawned-from desktop session', withFact(spawnedFrom({ desktopSessionId: ' ' })), 'malformed'],
    [
      'a blank declared turn desktop session',
      changed((v) => Object.assign(fact(v, 0, 0), { desktopSessionId: ' ' })),
      'malformed',
    ],
    ['a blank written branch', changed((v) => Object.assign(fact(v, 0, 2), { branch: ' ' })), 'malformed'],
    ['an empty proposal title', changed((v) => Object.assign(fact(v, 9, 1), { title: '' })), 'malformed'],
    [
      'a blank proposal suggestion',
      changed((v) => Object.assign(fact(v, 9, 1), { suggestionId: ' ' })),
      shownSinceTheServerMaySendIt('malformed'),
    ],
    ['a blank side note session', changed((v) => Object.assign(fact(v, 24, 1), { sessionId: ' ' })), 'malformed'],
    [
      'a blank declared pull request repository',
      changed((v) => Object.assign(fact(v, 2, 1), { repository: ' ' })),
      'malformed',
    ],
    ['an empty declared pull request state', changed((v) => Object.assign(fact(v, 2, 1), { state: '' })), 'malformed'],
    ['a blank pull request host', changed((v) => Object.assign(fact(v, 2, 2), { host: ' ' })), 'malformed'],
    ['a blank root machine', changed((v) => Object.assign(root(v, 0).key as Json, { machineId: ' ' })), 'malformed'],
    [
      'a blank root session id',
      changed((v) => Object.assign(root(v, 0).key as Json, { sourceSessionId: ' ' })),
      'malformed',
    ],
    [
      'a blank session row',
      changed((v) => Object.assign(root(v, 0), { session: { campaignKey: null, rowId: ' ' } })),
      shownSinceTheServerMaySendIt('malformed'),
    ],
    [
      `a served label of ${WORK_ATTENTION_BOUNDS.maxShortText + 1} characters`,
      changed((v) =>
        Object.assign(root(v, 0).project as Json, { servedLabel: 's'.repeat(WORK_ATTENTION_BOUNDS.maxShortText + 1) }),
      ),
      shownSinceTheServerMaySendIt('malformed'),
    ],
    [
      `a project label of ${WORK_ATTENTION_BOUNDS.maxShortText} characters`,
      changed((v) =>
        Object.assign(root(v, 0).project as Json, { label: 'p'.repeat(WORK_ATTENTION_BOUNDS.maxShortText) }),
      ),
      'same',
    ],
  ];
  test.each(cases)('%s', async (_name, response, expected) => {
    const read = createWorkAttentionClient(rpcAnswering(() => Promise.resolve(response))).attention({});
    if (expected === 'malformed') {
      const failure = await failureOf(read);
      expect([failure.tag, failure.message]).toEqual([
        'MalformedResponse',
        'The Work attention response did not match the shared contract.',
      ]);
      return;
    }
    expect(await read).toEqual((expected === 'same' ? response : expected.dataset) as never);
  });
});

test('project scope and exploration window reach the transport instead of being dropped', async () => {
  const seen: unknown[] = [];
  const client = createWorkAttentionClient({
    work: {
      attention: (received) => {
        seen.push(received);
        return Promise.resolve(dataset);
      },
    },
  });
  const input = { limit: 100, scope: { kind: 'project-label' as const, projectLabel: 'ai-usage' }, sinceDays: 180 };
  expect((await client.attention(input)).roots).toHaveLength(dataset.roots.length);
  expect(seen).toEqual([input]);
});
