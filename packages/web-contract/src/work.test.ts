import { describe, expect, test } from 'bun:test';
import { type StandardSchemaLike, standardValidate } from './test-fixtures/standard-schema';
import {
  parseWorkAttentionOutput,
  parseWorkJournalOutput,
  parseWorkJournalSessionOutput,
  type WorkAttentionDatasetWire,
  type WorkAttentionOutput,
  type WorkFactWire,
  type WorkJournalEntryWire,
  type WorkJournalOutput,
  type WorkRootWire,
  workAttentionInputSchema,
  workAttentionOutputSchema,
  workContract,
  workJournalOutputSchema,
} from './work';

const AT = '2026-10-20T12:00:00.000Z';

const root = (overrides: Partial<WorkRootWire> = {}): WorkRootWire => ({
  age: { createdAt: AT, declaredAt: AT, lastActivityAt: AT, lastObservedAt: AT },
  archived: false,
  attention: 'human-request',
  children: { blocked: 0, completed: 1, count: 2, reviewReady: 1, titles: ['Enquête', 'Fixture: child'] },
  declared: { at: AT, detail: 'Stopped on a question.', needsAction: 'Decide.', status: 'blocked' },
  desktopSessionId: 'local_root',
  facts: [
    {
      declaredAt: AT,
      desktopSessionId: 'local_root',
      detail: 'Stopped on a question.',
      id: 'local_root:declared-turn',
      kind: 'declared-turn',
      needsAction: 'Decide.',
      provenance: { coverage: 'complete', machineId: 'machine-a', observedAt: AT, source: 'claude-desktop' },
      status: 'blocked',
    },
    {
      branch: 'fixture/pr',
      declaredBy: 'child',
      host: 'github.com',
      id: 'local_child:pr:github.com/fixture/project#117',
      kind: 'declared-pull-request',
      lastActivityAt: AT,
      number: 117,
      provenance: { coverage: 'complete', machineId: 'machine-a', observedAt: AT, source: 'claude-desktop' },
      repository: 'fixture/project',
      state: 'OPEN',
      url: null,
    },
    {
      commentCount: 3,
      id: 'local_root:jira:XYZ-2090@2026-10-20T12:00:00.000Z',
      key: 'XYZ-2090',
      kind: 'jira-issue',
      newCommentsSince: 1,
      newestCommentAt: AT,
      outcome: 'observed',
      provenance: { coverage: 'complete', machineId: 'machine-a', observedAt: AT, source: 'jira' },
      status: 'In Progress',
      statusCategory: 'in-progress',
      updatedAt: AT,
      url: null,
    },
    {
      createdAt: null,
      id: 'local_root:proposal:task_1',
      kind: 'proposal',
      provenance: { coverage: 'complete', machineId: 'machine-a', observedAt: AT, source: 'claude-desktop' },
      resolution: 'dismissed',
      suggestionId: 'task_1',
      title: 'task_1',
      tldr: null,
    },
  ],
  interpretations: [
    {
      evidence: ['local_root:declared-turn'],
      kind: 'request-open',
      text: 'The session stopped on a question: Decide.',
      uncertainty: 'This is the session’s own last declaration.',
    },
  ],
  key: { harness: 'claude', machineId: 'machine-a', sourceSessionId: 'cli-root' },
  project: {
    branch: 'fixture/branch',
    checkoutPath: '/home/fixture/work/project',
    label: 'project',
    servedLabel: 'project',
    worktreeName: null,
  },
  reconsidered: false,
  session: { campaignKey: null, rowId: 'row-1' },
  title: 'Fixture: root',
  titleSource: 'auto',
  ...overrides,
});

const dataset = (roots: readonly WorkRootWire[] = [root()]): WorkAttentionDatasetWire => ({
  coverage: {
    checkouts: { failed: 0, lastRunAt: null, observed: 0 },
    codexSessions: { campaignsInWindow: 0, campaignsRead: 0 },
    desktopSessions: {
      collectedAt: AT,
      filesParsed: 3,
      filesSeen: 4,
      refusedRows: 0,
      sessionsRead: 1,
      sessionsStored: 1,
      truncated: false,
      unsupported: 1,
    },
    jira: { disabled: true, failed: 0, lastRunAt: AT, observed: 0, reason: 'acli not installed' },
    pullRequests: { disabled: true, failed: 0, lastRunAt: null, observed: 0 },
    sessions: { joined: 1, revision: 'revision-1', unmatched: 0 },
    window: { excludedRoots: 0, sinceDays: 30 },
  },
  generatedAt: AT,
  machineId: 'machine-a',
  roots: [...roots],
  totalRoots: roots.length,
  truncated: false,
});

describe('Work contract', () => {
  test('carries bounded native questions without answer content or a fabricated declaration', () => {
    const fact: Extract<WorkFactWire, { kind: 'codex-user-request' }> = {
      id: 'codex-question',
      kind: 'codex-user-request',
      sourceSessionId: 'native-thread',
      provenance: { source: 'codex-rollout', coverage: 'complete', machineId: 'machine-a', observedAt: AT },
      request: {
        callId: 'call-1',
        tool: 'request_user_input_async',
        askedAt: AT,
        acknowledgedAt: AT,
        rejectedAt: null,
        questions: [{ id: null, text: 'Keep the current branch?', textTruncated: false, answeredAt: null }],
      },
    };
    const value: WorkAttentionOutput = dataset([root({ declared: null, desktopSessionId: null, facts: [fact] })]);
    expect(parseWorkAttentionOutput(value)).toEqual(value);
    expect(
      standardValidate(workAttentionOutputSchema, {
        ...value,
        roots: [{ ...value.roots[0], facts: [{ ...fact, request: { ...fact.request, answer: 'private content' } }] }],
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(workAttentionOutputSchema, {
        ...value,
        roots: [
          {
            ...value.roots[0],
            facts: [
              {
                ...fact,
                request: { ...fact.request, questions: Array.from({ length: 4 }, () => fact.request.questions[0]) },
              },
            ],
          },
        ],
      }).ok,
    ).toBe(false);
  });
  test('admits bounded explicit project history and rejects accidental unbounded reads', () => {
    expect(
      standardValidate(workAttentionInputSchema, {
        scope: { kind: 'checkouts', checkoutPaths: ['/src/repo', '/src/repo-review'] },
        sinceDays: 180,
      }).ok,
    ).toBe(true);
    expect(
      standardValidate(workAttentionInputSchema, { scope: { kind: 'project-label', projectLabel: 'ai-usage' } }).ok,
    ).toBe(true);
    for (const scope of [
      { kind: 'checkouts', checkoutPaths: ['relative'] },
      { kind: 'checkouts', checkoutPaths: Array.from({ length: 11 }, (_, i) => `/src/${i}`) },
      { kind: 'project-label', projectLabel: '/repo' },
    ]) {
      expect(standardValidate(workAttentionInputSchema, { scope }).ok).toBe(false);
    }
    expect(standardValidate(workAttentionInputSchema, { sinceDays: 3651 }).ok).toBe(false);
  });
  test('declares one POST procedure', () => {
    expect(workContract.attention['~orpc'].route).toEqual({ method: 'POST', path: '/work/attention' });
  });

  test('answers the dataset only: a failure envelope is not an answer, failures are declared errors', () => {
    expect(parseWorkAttentionOutput(dataset())).toEqual(dataset());
    for (const tag of ['ForbiddenDemo', 'IncompatibleStore', 'Unavailable'] as const) {
      const failure = { error: { message: 'Work attention is unavailable.', tag }, ok: false };
      expect(standardValidate(workAttentionOutputSchema, failure).ok).toBe(false);
      expect(Object.keys(workContract.attention['~orpc'].errorMap)).toContain(tag);
    }
    expect(standardValidate(workAttentionOutputSchema, { data: dataset(), ok: true }).ok).toBe(false);
  });

  test('carries a Codex root whose attention is not observable and the Codex campaign counts (ADR 0059)', () => {
    const codex = root({ attention: 'not-observable', declared: null, desktopSessionId: null });
    const base = dataset([codex]);
    const ok = {
      ...base,
      coverage: { ...base.coverage, codexSessions: { campaignsInWindow: 204, campaignsRead: 20 } },
    };
    expect(parseWorkAttentionOutput(ok)).toEqual(ok);
    const unknownKind = dataset([{ ...codex, attention: 'unknown' as never }]);
    expect(standardValidate(workAttentionOutputSchema, unknownKind).ok).toBe(false);
    const { codexSessions: _codexSessions, ...withoutCodex } = base.coverage;
    expect(standardValidate(workAttentionOutputSchema, { ...base, coverage: withoutCodex }).ok).toBe(false);
  });

  test('refuses unknown keys, non-canonical instants and out-of-bound collections', () => {
    const accepts = (value: unknown) => standardValidate(workAttentionOutputSchema, value).ok;
    expect(accepts(dataset())).toBe(true);
    expect(accepts({ ...dataset(), extra: 1 })).toBe(false);
    expect(accepts(dataset([root({ generatedAt: AT } as never)]))).toBe(false);
    expect(accepts({ ...dataset(), generatedAt: '2026-10-20T12:00:00Z' })).toBe(false);
    expect(accepts(dataset([root({ age: { ...root().age, declaredAt: 'yesterday' } })]))).toBe(false);
    const fact = root().facts[0];
    if (fact === undefined) {
      throw new Error('fixture root must carry a fact');
    }
    expect(accepts(dataset([root({ facts: Array.from({ length: 65 }, () => fact) })]))).toBe(false);
    expect(accepts(dataset([root({ facts: Array.from({ length: 64 }, () => fact) })]))).toBe(true);
    expect(accepts(dataset(Array.from({ length: 201 }, () => root())))).toBe(false);
    expect(accepts(dataset([root({ children: { ...root().children, titles: ['a', 'b', 'c', 'd', 'e', 'f'] } })]))).toBe(
      false,
    );
    expect(accepts(dataset([root({ title: 't'.repeat(257) })]))).toBe(false);
    expect(accepts(dataset([root({ declared: { ...root().declared!, needsAction: 'n'.repeat(513) } })]))).toBe(false);
    expect(accepts(dataset([root({ attention: 'urgent' as never })]))).toBe(false);
    expect(
      accepts(
        dataset([root({ facts: [{ ...fact, kind: 'declared-turn', prompt: 'leak' } as unknown as typeof fact] })]),
      ),
    ).toBe(false);
  });

  test('the server may not answer what the browser refuses: blank names, served roots past the total', () => {
    // These rules were the browser's alone until plan 148 moved them into the contract the server checks
    // its answer against; each value is non-blank or ordered by construction on the read path.
    const accepts = (value: unknown) => standardValidate(workAttentionOutputSchema, value).ok;
    const [turn, declaredPr, jira, proposal] = root().facts as [WorkFactWire, WorkFactWire, WorkFactWire, WorkFactWire];
    const withFacts = (...facts: WorkFactWire[]) => dataset([root({ facts })]);
    const blank = ' ';
    expect(accepts({ ...dataset([root(), root()]), totalRoots: 1 })).toBe(false);
    expect(accepts({ ...dataset([root()]), totalRoots: 2 })).toBe(true);
    expect(accepts(dataset([root({ key: { ...root().key, harness: blank } })]))).toBe(false);
    expect(accepts(dataset([root({ key: { ...root().key, machineId: blank } })]))).toBe(false);
    expect(accepts(dataset([root({ key: { ...root().key, sourceSessionId: blank } })]))).toBe(false);
    expect(accepts(withFacts({ ...turn, id: blank }))).toBe(false);
    expect(accepts(withFacts({ ...turn, provenance: { ...turn.provenance, machineId: blank } }))).toBe(false);
    expect(accepts(withFacts({ ...turn, desktopSessionId: blank } as WorkFactWire))).toBe(false);
    for (const key of ['host', 'repository', 'state'] as const) {
      expect(accepts(withFacts({ ...declaredPr, [key]: blank } as WorkFactWire))).toBe(false);
    }
    expect(accepts(withFacts(jira))).toBe(true);
    expect(accepts(dataset([root({ interpretations: [{ ...root().interpretations[0]!, evidence: [blank] }] })]))).toBe(
      false,
    );
    // What the read path can produce stays accepted: a blank resolved proposal id (its title is the id),
    // a blank served row id, labels and interpretation texts longer than the browser used to allow.
    expect(accepts(withFacts({ ...proposal, suggestionId: blank, title: blank } as WorkFactWire))).toBe(true);
    expect(accepts(withFacts({ ...proposal, title: '' } as WorkFactWire))).toBe(false);
    expect(accepts(dataset([root({ session: { campaignKey: null, rowId: blank } })]))).toBe(true);
    expect(accepts(dataset([root({ project: { ...root().project, label: 'p'.repeat(257) } })]))).toBe(true);
    expect(
      accepts(dataset([root({ interpretations: [{ ...root().interpretations[0]!, text: 't'.repeat(513) }] })])),
    ).toBe(true);
  });

  test('a Codex request keeps the order of its moments', () => {
    const accepts = (value: unknown) => standardValidate(workAttentionOutputSchema, value).ok;
    const request = {
      acknowledgedAt: null,
      askedAt: AT,
      callId: 'call-1',
      questions: [{ answeredAt: null, id: 'q-1', text: 'Which branch?', textTruncated: false }],
      rejectedAt: null,
      tool: 'request_user_input',
    };
    const asked = (patch: object, question: object = {}) =>
      dataset([
        root({
          facts: [
            {
              id: 'codex:request',
              kind: 'codex-user-request',
              provenance: { coverage: 'complete', machineId: 'machine-a', observedAt: AT, source: 'codex-rollout' },
              request: { ...request, ...patch, questions: [{ ...request.questions[0], ...question }] },
              sourceSessionId: 'session-1',
            } as WorkFactWire,
          ],
        }),
      ]);
    const before = '2026-10-20T11:00:00.000Z';
    const after = '2026-10-20T13:00:00.000Z';
    expect(accepts(asked({ acknowledgedAt: after }, { answeredAt: after }))).toBe(true);
    expect(accepts(asked({ rejectedAt: after }))).toBe(true);
    expect(accepts(asked({ acknowledgedAt: before }))).toBe(false);
    expect(accepts(asked({ rejectedAt: before }))).toBe(false);
    expect(accepts(asked({ acknowledgedAt: after, rejectedAt: after }))).toBe(false);
    expect(accepts(asked({}, { answeredAt: before }))).toBe(false);
    expect(accepts(asked({}, { answeredAt: after, id: null }))).toBe(false);
    expect(accepts(asked({ callId: ' ' }))).toBe(false);
    expect(accepts(asked({}, { text: ' ' }))).toBe(false);
  });

  test('a Jira fact needs an issue key, a known outcome and a null url; coverage needs its jira section', () => {
    const accepts = (value: unknown) => standardValidate(workAttentionOutputSchema, value).ok;
    const jira = root().facts.find((fact) => fact.kind === 'jira-issue');
    if (jira === undefined || jira.kind !== 'jira-issue') {
      throw new Error('fixture root must carry a Jira fact');
    }
    expect(accepts(dataset([root({ facts: [{ ...jira, key: 'xyz-2090' }] })]))).toBe(false);
    expect(accepts(dataset([root({ facts: [{ ...jira, outcome: 'ok' as never }] })]))).toBe(false);
    expect(accepts(dataset([root({ facts: [{ ...jira, statusCategory: 'open' as never }] })]))).toBe(false);
    expect(accepts(dataset([root({ facts: [{ ...jira, url: 'https://example.atlassian.net' as never }] })]))).toBe(
      false,
    );
    expect(accepts(dataset([root({ facts: [{ ...jira, newCommentsSince: -1 }] })]))).toBe(false);
    const { jira: _jira, ...withoutJira } = dataset().coverage;
    expect(accepts({ ...dataset(), coverage: withoutJira })).toBe(false);
  });

  test('bounds the input and refuses unknown fields', () => {
    expect(standardValidate(workAttentionInputSchema, {}).ok).toBe(true);
    expect(standardValidate(workAttentionInputSchema, { limit: 200, machineId: null }).ok).toBe(true);
    expect(standardValidate(workAttentionInputSchema, { limit: 1, machineId: 'machine-a' }).ok).toBe(true);
    expect(standardValidate(workAttentionInputSchema, { limit: 0 }).ok).toBe(false);
    expect(standardValidate(workAttentionInputSchema, { limit: 201 }).ok).toBe(false);
    expect(standardValidate(workAttentionInputSchema, { limit: 1.5 }).ok).toBe(false);
    expect(standardValidate(workAttentionInputSchema, { machineId: '' }).ok).toBe(false);
    expect(standardValidate(workAttentionInputSchema, { unknownField: 30 }).ok).toBe(false);
  });
});

// Plan 148 packet B4: recorded on the former schemas before the Effect Schema conversion. An
// accepted case pins the whole decoded value; a refused one pins the faulty paths. The cases marked
// "Effect Schema" changed with the conversion, each a malformed value still refused: unknown keys
// are all reported (the former schemas stopped at the first), and an array is refused at the root
// (the former schemas read it as an object).
describe('Work attention contract characterization', () => {
  type Expected =
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly paths: readonly string[] };
  const same = (value: unknown): Expected => ({ ok: true, value });
  const refused = (...paths: string[]): Expected => ({ ok: false, paths });
  const fact = root().facts[0];
  const interpretation = root().interpretations[0];
  if (fact === undefined || interpretation === undefined) {
    throw new Error('fixture root must carry a fact and an interpretation');
  }
  const withRoot = (patch: Record<string, unknown>) => ({ ...dataset(), roots: [{ ...root(), ...patch }] });
  const withCoverage = (patch: Record<string, unknown>) => ({
    ...dataset(),
    coverage: { ...dataset().coverage, ...patch },
  });
  const outputCases: readonly (readonly [string, unknown, Expected])[] = [
    ['a whole dataset', dataset(), same(dataset())],
    ['an empty dataset', dataset([]), same(dataset([]))],
    ['an extra key at the root', { ...dataset(), zz: 1 }, refused('zz')],
    // Effect Schema: the former schema answered `zy` only.
    ['two extra keys at the root', { ...dataset(), zy: 1, zz: 1 }, refused('zy', 'zz')],
    ['an extra key inside a root', withRoot({ zz: 1 }), refused('roots.0.zz')],
    ['an extra key inside a fact', withRoot({ facts: [{ ...fact, zz: 1 }] }), refused('roots.0.facts.0.zz')],
    [
      'an extra key inside a fact provenance',
      withRoot({ facts: [{ ...fact, provenance: { ...fact.provenance, zz: 1 } }] }),
      refused('roots.0.facts.0.provenance.zz'),
    ],
    [
      'an extra key inside an interpretation',
      withRoot({ interpretations: [{ ...interpretation, zz: 1 }] }),
      refused('roots.0.interpretations.0.zz'),
    ],
    [
      'an extra key inside a coverage block',
      withCoverage({ jira: { ...dataset().coverage.jira, zz: 1 } }),
      refused('coverage.jira.zz'),
    ],
    ['an extra key inside the coverage', withCoverage({ zz: 1 }), refused('coverage.zz')],
    ['roots one over the bound', dataset(Array.from({ length: 201 }, () => root())), refused('roots')],
    ['facts one over the bound', withRoot({ facts: Array.from({ length: 65 }, () => fact) }), refused('roots.0.facts')],
    [
      'interpretations one over the bound',
      withRoot({ interpretations: Array.from({ length: 17 }, () => interpretation) }),
      refused('roots.0.interpretations'),
    ],
    [
      'child titles one over the bound',
      withRoot({ children: { ...root().children, titles: ['a', 'b', 'c', 'd', 'e', 'f'] } }),
      refused('roots.0.children.titles'),
    ],
    ['a non-canonical instant', { ...dataset(), generatedAt: '2026-10-20T12:00:00Z' }, refused('generatedAt')],
    ['an infinite count', { ...dataset(), totalRoots: Number.POSITIVE_INFINITY }, refused('')],
    ['a NaN deep inside a root', withRoot({ children: { ...root().children, count: Number.NaN } }), refused('')],
    ['a fractional count', { ...dataset(), totalRoots: 1.5 }, refused('totalRoots')],
    ['an unknown fact kind', withRoot({ facts: [{ ...fact, kind: 'zz-kind' }] }), refused('roots.0.facts.0.kind')],
    ['a missing fact kind', withRoot({ facts: [{ ...fact, kind: undefined }] }), refused('')],
    [
      'a fact without a kind',
      withRoot({ facts: [{ ...fact, kind: null }].map(({ kind: _kind, ...rest }) => rest) }),
      refused('roots.0.facts.0.kind'),
    ],
    [
      'a known fact kind with a faulty field',
      withRoot({ facts: [{ ...fact, status: 'zz' }] }),
      refused('roots.0.facts.0.status'),
    ],
    ['two faulty fields', { ...dataset(), totalRoots: -1, truncated: 'no' }, refused('totalRoots', 'truncated')],
    // Effect Schema: the former schema read the array as an object, every required key missing and `0` extra.
    ['an array at the root', [dataset()], refused('')],
    ['null', null, refused('')],
    [
      'a failure envelope',
      { data: dataset(), ok: true },
      // Effect Schema: the former schema answered the six missing keys, then `data` only.
      refused('data', 'ok', 'coverage', 'generatedAt', 'machineId', 'roots', 'totalRoots', 'truncated'),
    ],
  ];
  test.each(outputCases)('output: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workAttentionOutputSchema, value)).toEqual(expected);
  });
  test('parseWorkAttentionOutput returns the whole dataset and throws on a refused one', () => {
    expect(parseWorkAttentionOutput(dataset())).toEqual(dataset());
    expect(() => parseWorkAttentionOutput({ ...dataset(), zz: 1 })).toThrow();
  });

  const checkouts = { kind: 'checkouts', checkoutPaths: ['/src/repo'] };
  const inputCases: readonly (readonly [string, unknown, Expected])[] = [
    ['an empty input', {}, same({})],
    [
      'every field',
      { limit: 200, machineId: null, scope: checkouts, sinceDays: 3650 },
      same({ limit: 200, machineId: null, scope: checkouts, sinceDays: 3650 }),
    ],
    [
      'a project label scope',
      { scope: { kind: 'project-label', projectLabel: 'p' } },
      same({ scope: { kind: 'project-label', projectLabel: 'p' } }),
    ],
    ['an extra key at the root', { zz: 1 }, refused('zz')],
    ['an extra key inside the scope', { scope: { ...checkouts, zz: 1 } }, refused('scope.zz')],
    ['an unknown scope kind', { scope: { kind: 'zz' } }, refused('scope.kind')],
    ['a scope without a kind', { scope: { checkoutPaths: ['/src/repo'] } }, refused('scope.kind')],
    ['a scope that is not an object', { scope: 'checkouts' }, refused('scope')],
    [
      'a scope with a faulty field',
      { scope: { kind: 'checkouts', checkoutPaths: '/src/repo' } },
      refused('scope.checkoutPaths'),
    ],
    [
      'a relative checkout path',
      { scope: { kind: 'checkouts', checkoutPaths: ['relative'] } },
      refused('scope.checkoutPaths.0'),
    ],
    [
      'checkout paths one over the bound',
      { scope: { kind: 'checkouts', checkoutPaths: Array.from({ length: 11 }, (_, i) => `/src/${i}`) } },
      refused('scope.checkoutPaths'),
    ],
    ['no checkout path', { scope: { kind: 'checkouts', checkoutPaths: [] } }, refused('scope.checkoutPaths')],
    [
      'a project label with a slash',
      { scope: { kind: 'project-label', projectLabel: '/repo' } },
      refused('scope.projectLabel'),
    ],
    ['a dot project label', { scope: { kind: 'project-label', projectLabel: '..' } }, refused('scope.projectLabel')],
    ['sinceDays one over the bound', { sinceDays: 3651 }, refused('sinceDays')],
    ['a fractional limit', { limit: 1.5 }, refused('limit')],
    ['a zero limit', { limit: 0 }, refused('limit')],
    ['limit one over the bound', { limit: 201 }, refused('limit')],
    ['an empty machine id', { machineId: '' }, refused('machineId')],
    ['two faulty fields', { limit: 0, sinceDays: 0 }, refused('sinceDays', 'limit')],
    // Effect Schema: the former schema read the empty array as an empty object and accepted it as `{}`.
    ['an array at the root', [], refused('')],
  ];
  test.each(inputCases)('input: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workAttentionInputSchema, value)).toEqual(expected);
  });
  test('the scope refusals keep their messages', () => {
    const messages = (value: unknown) => {
      const result = workAttentionInputSchema['~standard'].validate(value);
      if (result instanceof Promise) {
        throw new Error('Contract schemas must validate synchronously.');
      }
      return (result.issues ?? []).map((issue) => issue.message);
    };
    expect(messages({ scope: { kind: 'checkouts', checkoutPaths: ['relative'] } })).toEqual([
      'An absolute checkout path is required.',
    ]);
    expect(messages({ scope: { kind: 'project-label', projectLabel: '/repo' } })).toEqual([
      'Use an exact project label.',
    ]);
  });

  // Every object of an accepted value refuses a key it does not declare, at that key's path.
  const codexQuestion: WorkFactWire = {
    id: 'codex-question',
    kind: 'codex-user-request',
    provenance: { coverage: 'complete', machineId: 'machine-a', observedAt: AT, source: 'codex-rollout' },
    request: {
      acknowledgedAt: AT,
      askedAt: AT,
      callId: 'call-1',
      questions: [{ answeredAt: null, id: null, text: 'Keep the current branch?', textTruncated: false }],
      rejectedAt: null,
      tool: 'request_user_input_async',
    },
    sourceSessionId: 'native-thread',
  };
  const walked: readonly (readonly [
    string,
    typeof workAttentionOutputSchema | typeof workAttentionInputSchema,
    unknown,
  ])[] = [
    ['output', workAttentionOutputSchema, dataset([root({ facts: [...root().facts, codexQuestion] })])],
    [
      'input with checkouts',
      workAttentionInputSchema,
      { limit: 200, machineId: null, scope: checkouts, sinceDays: 30 },
    ],
    ['input with a project label', workAttentionInputSchema, { scope: { kind: 'project-label', projectLabel: 'p' } }],
  ];
  test.each(walked)('%s: every object refuses an undeclared key at its path', (_name, schema, value) => {
    // `unknown`: inferring the output from a union of two schemas picks one member by type order, which
    // moves when other modules are checked first.
    expect(standardValidate<unknown>(schema, value).ok).toBe(true);
    const answers = objectPaths(value).map((path) => {
      const result = standardValidate<unknown>(schema, withExtraKey(value, path));
      return [path.join('.'), result.ok ? 'accepted' : result.paths] as const;
    });
    expect(answers.length).toBeGreaterThan(1);
    expect<unknown>(answers).toEqual(answers.map(([at]) => [at, [at === '' ? 'zz' : `${at}.zz`]]));
  });
});

type ObjectPath = readonly (string | number)[];
/** Every plain-object path of a JSON value, the root included (`[]`). */
const objectPaths = (value: unknown, path: ObjectPath = []): ObjectPath[] => {
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => objectPaths(item, [...path, index]));
  }
  return [path, ...Object.entries(value).flatMap(([key, item]) => objectPaths(item, [...path, key]))];
};
/** A copy of `value` whose object at `path` carries the undeclared key `zz`. */
const withExtraKey = (value: unknown, path: ObjectPath): unknown => {
  const [head, ...rest] = path;
  if (head === undefined) {
    return { ...(value as object), zz: 1 };
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown, index) => (index === head ? withExtraKey(item, rest) : item));
  }
  const record = value as Record<string, unknown>;
  return { ...record, [head]: withExtraKey(record[head], rest) };
};

describe('Work Journal contract (ADR 0120)', () => {
  const entry = (overrides: Partial<WorkJournalEntryWire> = {}): WorkJournalEntryWire => ({
    harness: 'claude',
    id: 'claude-desktop:local_one',
    lastWriteAt: AT,
    lastWriteSource: 'transcript',
    project: 'ai-usage',
    pullRequests: {
      merged: [{ number: 9, url: null }],
      open: [{ number: 12, url: 'https://github.com/o/r/pull/12' }],
      other: 0,
    },
    resume: {
      cliSessionId: 'abc-123',
      command: "cd '/home/operator/src/ai-usage' && claude --resume abc-123",
      directory: '/home/operator/src/ai-usage',
    },
    status: { kind: 'your-move', text: 'Approve the merge' },
    subAgents: [{ agentType: 'implementer', description: 'Write the reader', writtenAt: AT }],
    surface: 'desktop',
    title: 'Port the journal',
    writtenNow: true,
    ...overrides,
  });
  const journal = (overrides: Partial<WorkJournalOutput> = {}): WorkJournalOutput => ({
    entries: [entry()],
    generatedAt: AT,
    nowWindowSeconds: 180,
    omittedEntries: 0,
    sources: [
      {
        filesRead: 3,
        key: 'claude-desktop',
        label: 'Claude Desktop',
        outcome: 'read',
        sessions: 1,
        skipped: [{ count: 1, reason: 'duplicate-session' }],
        windowDays: 14,
      },
      {
        key: 'claude-terminal',
        label: 'Claude terminal',
        message: 'Listing Claude transcripts failed.',
        outcome: 'failed',
      },
      { key: 'codex', label: 'Codex', message: 'Not read in this version of the Journal.', outcome: 'not-read' },
    ],
    windowDays: 14,
    workers: [],
    ...overrides,
  });

  test('declares one GET procedure the demo may answer from synthetic data', () => {
    expect(workContract.journal['~orpc'].route).toEqual({ method: 'GET', path: '/work/journal' });
    expect(workContract.journal['~orpc'].meta).toMatchObject({ demo: 'synthetic-only', transport: 'query' });
    expect(Object.keys(workContract.journal['~orpc'].errorMap)).toEqual(['Unavailable']);
  });

  test('accepts a journal whose sources answer apart, each with its own outcome', () => {
    expect(parseWorkJournalOutput(journal())).toEqual(journal());
  });

  test('refuses an unknown source outcome, a blank title and a negative count', () => {
    const unknownOutcome = {
      ...journal(),
      sources: [{ key: 'codex', label: 'Codex', message: 'x', outcome: 'running' }],
    };
    expect(standardValidate(workJournalOutputSchema, unknownOutcome).ok).toBe(false);
    expect(standardValidate(workJournalOutputSchema, journal({ entries: [entry({ title: '' })] })).ok).toBe(false);
    expect(standardValidate(workJournalOutputSchema, journal({ omittedEntries: -1 })).ok).toBe(false);
  });

  test('a read source says how many files it read and its window; an id stays inside the identifier bound', () => {
    const [read] = journal().sources;
    const withoutCounts = { ...journal(), sources: [{ ...read, filesRead: undefined, windowDays: undefined }] };
    expect(standardValidate(workJournalOutputSchema, withoutCounts).ok).toBe(false);
    const longId = journal({ entries: [entry({ id: `claude-desktop:${'x'.repeat(512)}` })] });
    expect(standardValidate(workJournalOutputSchema, longId).ok).toBe(false);
  });

  test('refuses a liveness claim the Journal never makes', () => {
    const claimed = { ...journal(), entries: [{ ...entry(), running: true }] };
    expect(standardValidate(workJournalOutputSchema, claimed).ok).toBe(false);
  });
});

describe('Work Journal session contract (ADR 0120)', () => {
  const volume = {
    apiValue: { knownCost: 12.5, state: 'measured', unpricedFreshTokens: 0 },
    calls: 42,
    tokens: { cacheRead: 2_400_000, cacheWrite: 180_000, input: 900, output: 31_000 },
  } as const;
  const pullRequest = {
    checks: 'failure',
    draft: true,
    number: 12,
    observedAt: AT,
    repository: 'o/r',
    reviewDecision: 'changes-requested',
    state: 'open',
    tie: 'session',
    title: 'Port the journal',
    unresolvedReviewThreads: 2,
    url: 'https://github.com/o/r/pull/12',
  } as const;
  const card = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    branches: [
      {
        directory: '/home/operator/src/ai-usage',
        firstSeenAt: AT,
        lastSeenAt: AT,
        name: 'port-the-journal',
        peerCount: 3,
        peers: [{ harness: 'Codex', rowId: 'row-2', startedAt: AT, title: 'Review the journal' }],
        pullRequests: [pullRequest],
        shared: false,
      },
    ],
    branchesPartial: false,
    desktopRefused: 0,
    cliSessionId: 'abc-123',
    launched: [{ cliSessionId: null, createdAt: AT, lastActivityAt: null, title: 'Side session' }],
    launchedCount: 4,
    launchedFrom: null,
    omittedBranches: 0,
    pullRequests: [],
    report: {
      endedAt: AT,
      own: volume,
      rowId: 'row-1',
      startedAt: AT,
      subAgents: { count: 2, measured: 2, volume },
      turns: 6,
    },
    reportGeneratedAt: AT,
    repository: 'o/r',
    ...overrides,
  });
  const input = (value: unknown) =>
    standardValidate(workContract.journalSession['~orpc'].inputSchema as StandardSchemaLike, value);

  test('declares one POST procedure the demo may not call', () => {
    expect(workContract.journalSession['~orpc'].route).toEqual({ method: 'POST', path: '/work/journal/session' });
    expect(workContract.journalSession['~orpc'].meta).toMatchObject({ transport: 'query' });
    expect(Object.keys(workContract.journalSession['~orpc'].errorMap)).toEqual([
      'ForbiddenDemo',
      'IncompatibleStore',
      'Unavailable',
    ]);
  });

  test('is asked by a plain CLI session id only', async () => {
    expect((await input({ cliSessionId: '6f2c1d4e-1111-4222-8333-944455556666' })).ok).toBe(true);
    for (const cliSessionId of ['', 'a b', "x'y", '-rf', '../etc', 'a'.repeat(129)]) {
      expect((await input({ cliSessionId })).ok, cliSessionId).toBe(false);
    }
    expect((await input({ cliSessionId: 'abc', machineId: 'other' })).ok).toBe(false);
  });

  test('accepts a whole card, one with no row in the report, and one the store knows nothing about', () => {
    expect<unknown>(parseWorkJournalSessionOutput(card())).toEqual(card());
    expect<unknown>(parseWorkJournalSessionOutput(card({ report: null }))).toEqual(card({ report: null }));
    const unknown = card({
      branches: [],
      launched: [],
      launchedCount: 0,
      report: null,
      reportGeneratedAt: null,
      repository: null,
    });
    expect<unknown>(parseWorkJournalSessionOutput(unknown)).toEqual(unknown);
  });

  test('refuses a state GitHub does not have, a negative volume and an unknown key', () => {
    const withPullRequest = (overrides: Record<string, unknown>) =>
      card({ pullRequests: [{ ...pullRequest, ...overrides }] });
    expect(() => parseWorkJournalSessionOutput(withPullRequest({ state: 'running' }))).toThrow();
    expect(() => parseWorkJournalSessionOutput(withPullRequest({ tie: 'created' }))).toThrow();
    expect(() => parseWorkJournalSessionOutput(withPullRequest({ number: 0 }))).toThrow();
    expect(() =>
      parseWorkJournalSessionOutput(
        card({
          report: {
            endedAt: AT,
            own: { ...volume, calls: -1 },
            rowId: 'r',
            startedAt: AT,
            subAgents: { count: 0, measured: 0, volume },
            turns: null,
          },
        }),
      ),
    ).toThrow();
    expect(() => parseWorkJournalSessionOutput(card({ running: true }))).toThrow();
  });
});
