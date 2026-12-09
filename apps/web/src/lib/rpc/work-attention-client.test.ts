import { describe, expect, test } from 'bun:test';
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
