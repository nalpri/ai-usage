/**
 * Inputs of the session detail characterization table (plan 148, packet C2); the recorded outcomes live
 * in `session-detail.characterization.test.ts`. The anchors carry what the served revision stores: the
 * projection facts of a serialized usage row and its source-control context.
 */
import {
  type CharacterizationCase,
  casesFor,
  editAt,
  outcomeOf,
  pairedFaults,
  resultReplacementValues,
  singleFaults,
} from './parser-characterization.test-fixture';
import { serializeUsageRow } from './report-data';
import {
  parseSessionDetail,
  parseSessionDetailAnchorResult,
  parseSessionDetailResponse,
  type SessionDetailRequest,
  sessionDetailCoverageReasons,
  sessionDetailRequestFingerprint,
  sessionProjectionFactsForSerializedRow,
} from './session-detail';
import type { UsageRow } from './types';

type Input = readonly [string, unknown];
type Path = readonly (number | string)[];

const at = (root: unknown, path: Path, value: unknown): unknown => editAt(root, path, () => value);

const tokens = { cacheRead: 60, cacheWrite: 0, input: 30, output: 10, total: 100 };
const complete = () => ({ omittedCount: 0, reasons: [], status: 'complete' });

const detail = {
  activeDurationMs: 90_000,
  children: [
    {
      agentType: 'reviewer',
      evidence: 'claude-agent-link',
      label: 'Review',
      sourceSessionId: 'child-1',
      spawnTurnIndex: 0,
    },
    { agentType: null, evidence: 'codex-thread-edge', label: null, sourceSessionId: 'child-2', spawnTurnIndex: null },
  ],
  coverage: {
    childDiscovery: complete(),
    grouping: { omittedCount: 2, reasons: ['turn-budget', 'record-budget'], status: 'partial' },
    interactionAttribution: { omittedCount: null, reasons: ['unattributed-activity'], status: 'unavailable' },
    promptBodies: complete(),
    recordedTiming: complete(),
  },
  durationStatus: 'recorded',
  efforts: ['ultra', 'high'],
  elapsedDurationMs: 3_720_000,
  endedAt: '2026-07-18T11:02:00.000Z',
  idleDurationMs: 3_630_000,
  interactions: [
    {
      at: '2026-07-18T10:00:30.000Z',
      childSourceSessionId: 'child-1',
      kind: 'spawn',
      label: 'Review',
      toolUseId: 'tool-1',
      turnIndex: 0,
    },
    {
      at: '2026-07-18T11:01:30.000Z',
      childSourceSessionId: null,
      kind: 'message',
      label: null,
      toolUseId: 'tool-2',
      turnIndex: null,
    },
  ],
  models: ['gpt-5.6-sol', 'gpt-5.6-terra'],
  observedAt: '2026-07-18T11:02:01.000Z',
  phases: [
    {
      cost: 1.2,
      costKind: 'approximate',
      effort: 'ultra',
      effortKind: 'recorded',
      endAt: '2026-07-18T10:01:00.000Z',
      model: 'gpt-5.6-sol',
      startAt: '2026-07-18T10:00:00.000Z',
      tokens,
    },
    {
      cost: null,
      costKind: 'unknown',
      effort: null,
      effortKind: 'default',
      endAt: '2026-07-18T11:02:00.000Z',
      model: 'gpt-5.6-terra',
      startAt: '2026-07-18T11:01:00.000Z',
      tokens,
    },
  ],
  prompts: [
    { id: 'prompt-1', text: 'Build the report', timestamp: '2026-07-18T10:00:00.000Z', truncated: false },
    { id: 'prompt-2', text: '', timestamp: '2026-07-18T11:01:00.000Z', truncated: true },
  ],
  promptsTruncated: true,
  sourceSessionId: 'session-1',
  startedAt: '2026-07-18T10:00:00.000Z',
  turns: [
    {
      calls: 2,
      cost: 1.2,
      costKind: 'approximate',
      durationMs: 60_000,
      effort: 'ultra',
      effortKind: 'recorded',
      endAt: '2026-07-18T10:01:00.000Z',
      index: 0,
      intervals: [{ endAt: '2026-07-18T10:01:00.000Z', startAt: '2026-07-18T10:00:00.000Z' }],
      model: 'gpt-5.6-sol',
      promptIds: ['prompt-1'],
      startAt: '2026-07-18T10:00:00.000Z',
      timingStatus: 'recorded',
      tokens,
      tools: 3,
    },
    {
      calls: null,
      cost: 0.4,
      costKind: 'reported',
      durationMs: 30_000,
      effort: null,
      effortKind: 'unavailable',
      endAt: '2026-07-18T11:02:00.000Z',
      index: 4,
      intervals: [
        { endAt: '2026-07-18T11:01:20.000Z', startAt: '2026-07-18T11:01:00.000Z' },
        { endAt: '2026-07-18T11:01:30.000Z', startAt: '2026-07-18T11:01:10.000Z' },
      ],
      model: 'gpt-5.6-terra',
      promptIds: ['prompt-2'],
      startAt: '2026-07-18T11:01:00.000Z',
      timingStatus: 'recorded',
      tokens,
      tools: 0,
    },
  ],
  turnsStatus: 'partial',
};

const unavailableTiming = {
  ...detail,
  activeDurationMs: null,
  coverage: {
    ...detail.coverage,
    recordedTiming: { omittedCount: null, reasons: ['timing-not-recorded'], status: 'unavailable' },
  },
  durationStatus: 'unavailable',
  idleDurationMs: null,
  turns: detail.turns.map((turn) => ({ ...turn, durationMs: null, intervals: [], timingStatus: 'unavailable' })),
};

const partialTiming = {
  ...detail,
  activeDurationMs: 60_000,
  durationStatus: 'partial',
  idleDurationMs: 3_660_000,
  turns: [detail.turns[0], { ...detail.turns[1], durationMs: null, intervals: [], timingStatus: 'unavailable' }],
};

const detailOfBytes = (bytes: number) => {
  const prompt = (index: number, text: string) => ({
    id: `p-${index}`,
    text,
    timestamp: '2026-07-18T10:00:00.000Z',
    truncated: false,
  });
  const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
  const prompts: unknown[] = [];
  let candidate = { ...detail, prompts };
  for (let index = 0; size(candidate) < bytes; index += 1) {
    const room = bytes - size(candidate) - size(prompt(index, '')) - 1;
    const euros = Math.max(0, Math.min(Math.floor(room / 3), 32 * 1024));
    prompts.push(
      prompt(
        index,
        `${'€'.repeat(euros)}${room - euros * 3 > 0 && euros < 32 * 1024 ? 'a'.repeat(Math.min(room - euros * 3, 2)) : ''}` ||
          'a',
      ),
    );
    candidate = { ...detail, prompts };
  }
  return { detail: candidate, exact: size(candidate) === bytes };
};

const detailInputs = (): Input[] => {
  const exact = detailOfBytes(2 * 1024 * 1024);
  const over = detailOfBytes(2 * 1024 * 1024 + 1);
  return [
    ['the detail', detail],
    ['unavailable timing', unavailableTiming],
    ['partial timing', partialTiming],
    [`a detail at the result budget (exact: ${exact.exact})`, exact.detail],
    [`a detail one byte over the result budget (exact: ${over.exact})`, over.detail],
    ['a prompt text at 32768', at(detail, ['prompts', 0, 'text'], 'a'.repeat(32 * 1024))],
    ['a prompt text at 32769', at(detail, ['prompts', 0, 'text'], 'a'.repeat(32 * 1024 + 1))],
    [
      'a prompt text of astral characters at the UTF-16 bound',
      at(detail, ['prompts', 0, 'text'], '😀'.repeat(16 * 1024)),
    ],
    ['an empty prompt text not truncated', at(detail, ['prompts', 1, 'truncated'], false)],
    ['a model of 256', at(detail, ['models', 0], 'm'.repeat(256))],
    ['a model of 257', at(detail, ['models', 0], 'm'.repeat(257))],
    ['a model of astral characters at 256 units', at(detail, ['models', 0], '😀'.repeat(128))],
    ['a sourceSessionId of 512', at(detail, ['sourceSessionId'], 's'.repeat(512))],
    ['a sourceSessionId of 513', at(detail, ['sourceSessionId'], 's'.repeat(513))],
    [
      '257 efforts',
      at(
        detail,
        ['efforts'],
        Array.from({ length: 257 }, () => 'e'),
      ),
    ],
    ['an unknown coverage reason', at(detail, ['coverage', 'grouping', 'reasons'], ['not-a-reason'])],
    ['repeated coverage reasons', at(detail, ['coverage', 'grouping', 'reasons'], ['turn-budget', 'turn-budget'])],
    [
      '17 coverage reasons',
      at(
        detail,
        ['coverage', 'grouping', 'reasons'],
        Array.from({ length: 17 }, () => 'turn-budget'),
      ),
    ],
    ['complete coverage with a reason', at(detail, ['coverage', 'childDiscovery', 'reasons'], ['child-budget'])],
    ['complete coverage with an unknown omission', at(detail, ['coverage', 'childDiscovery', 'omittedCount'], null)],
    ['partial coverage without a reason', at(detail, ['coverage', 'grouping', 'reasons'], [])],
    ['ends before it starts', { ...detail, endedAt: '2026-07-18T09:00:00.000Z' }],
    ['an elapsed duration off by one', { ...detail, elapsedDurationMs: 3_720_001 }],
    ['repeated prompt identities', at(detail, ['prompts', 1, 'id'], 'prompt-1')],
    ['a repeated turn index', at(detail, ['turns', 1, 'index'], 0)],
    ['a turn naming an unknown prompt', at(detail, ['turns', 0, 'promptIds'], ['nope'])],
    ['two turns owning one prompt', at(detail, ['turns', 1, 'promptIds'], ['prompt-1'])],
    ['a repeated child', at(detail, ['children', 1, 'sourceSessionId'], 'child-1')],
    ['a child naming an unknown turn', at(detail, ['children', 0, 'spawnTurnIndex'], 9)],
    ['an interaction outside the session', at(detail, ['interactions', 0, 'at'], '2026-07-18T12:00:00.000Z')],
    ['an interaction naming an unknown turn', at(detail, ['interactions', 0, 'turnIndex'], 9)],
    ['an interaction naming an unlisted child', at(detail, ['interactions', 0, 'childSourceSessionId'], 'child-9')],
    ['a phase ending before it starts', at(detail, ['phases', 0, 'endAt'], '2026-07-18T09:59:00.000Z')],
    ['a phase outside the session', at(detail, ['phases', 0, 'startAt'], '2026-07-18T09:00:00.000Z')],
    ['an interval outside its turn', at(detail, ['turns', 0, 'intervals', 0, 'startAt'], '2026-07-18T09:59:00.000Z')],
    [
      'an interval ending before it starts',
      at(detail, ['turns', 0, 'intervals', 0], {
        endAt: '2026-07-18T10:00:00.000Z',
        startAt: '2026-07-18T10:00:30.000Z',
      }),
    ],
    ['a turn duration not matching its intervals', at(detail, ['turns', 0, 'durationMs'], 59_000)],
    ['recorded timing with an unavailable turn', at(detail, ['turns', 1], partialTiming.turns[1])],
    [
      'partial timing without an outside bound',
      {
        ...partialTiming,
        activeDurationMs: 60_000,
        elapsedDurationMs: 60_000,
        endedAt: '2026-07-18T10:01:00.000Z',
        idleDurationMs: 0,
        interactions: [detail.interactions[0]],
        phases: [detail.phases[0]],
        turns: [detail.turns[0]],
        children: [detail.children[0]],
        prompts: [detail.prompts[0]],
      },
    ],
    ['unavailable timing claiming active time', { ...unavailableTiming, activeDurationMs: 1 }],
    ['recorded timing without idle time', { ...detail, idleDurationMs: null }],
    ['active and idle not adding up', { ...detail, idleDurationMs: 1 }],
    ['active time not matching intervals', { ...detail, activeDurationMs: 80_000, idleDurationMs: 3_640_000 }],
    ['a cost null with a known kind', at(detail, ['phases', 0, 'cost'], null)],
    ['an effort without a recorded kind', at(detail, ['phases', 1, 'effort'], 'x')],
    ['token parts not adding up', at(detail, ['phases', 0, 'tokens', 'total'], 99)],
    ['recorded turn timing without intervals', at(detail, ['turns', 0, 'intervals'], [])],
    ['unavailable turn timing with a duration', at(unavailableTiming, ['turns', 0, 'durationMs'], 0)],
    ['several faults: keys and an item budget', { ...detail, children: null, extra: 1 }],
    ['several faults: two item budgets', { ...detail, interactions: null, phases: null }],
    [
      'several faults: a bad child and a bad interaction',
      at(at(detail, ['children', 0, 'evidence'], 'x'), ['interactions', 0, 'kind'], 'x'),
    ],
    [
      'several faults: a bad timestamp and a bad coverage',
      at(at(detail, ['endedAt'], 'x'), ['coverage', 'grouping', 'status'], 'x'),
    ],
    ['a class instance', Object.assign(Object.create({ inherited: 1 }), detail)],
    ...singleFaults('detail', detail, { maxDepth: 3 }),
    ...singleFaults('detail (deep)', detail, {
      skip: (path) => path.length <= 3,
      values: resultReplacementValues,
    }),
    ...pairedFaults('detail', detail, { limit: 200, maxDepth: 2 }),
  ];
};

const consistencies = [
  {
    checkedFields: ['calls', 'duration', 'model-attribution', 'coverage', 'tokens', 'tools', 'turns'],
    status: 'matches-report',
  },
  { checkedFields: ['coverage', 'turns'], differingFields: ['turns'], status: 'differs-from-report' },
  { checkedFields: ['coverage'], reason: 'insufficient-comparable-facts', status: 'cannot-compare' },
];

const responseInputs = (): Input[] => {
  const available = { consistency: consistencies[0], detail, revision: 'revision-a', status: 'available' };
  const unavailable = {
    lastReadFromLocalHistoryAt: '2026-07-18T11:00:00.000Z',
    message: 'Not found locally',
    reason: 'not-found',
    status: 'unavailable',
  };
  return [
    ['available', available],
    ...consistencies.map((consistency, index) => [`consistency ${index}`, { ...available, consistency }] as const),
    ['consistency out of order', at(available, ['consistency', 'checkedFields'], ['turns', 'calls'])],
    ['consistency with a repeated field', at(available, ['consistency', 'checkedFields'], ['calls', 'calls'])],
    ['consistency with an unknown field', at(available, ['consistency', 'checkedFields'], ['colour'])],
    [
      'differing fields not checked',
      { ...available, consistency: { ...consistencies[1], differingFields: ['calls'] } },
    ],
    ['differing fields empty', { ...available, consistency: { ...consistencies[1], differingFields: [] } }],
    ['consistency of an unknown status', { ...available, consistency: { checkedFields: [], status: 'other' } }],
    ['consistency as an array', { ...available, consistency: [] }],
    ['unavailable', unavailable],
    ...[
      'history-unavailable',
      'not-found',
      'not-local',
      'report-provenance-unavailable',
      'report-row-not-found',
      'revision-expired',
      'unsupported',
      'other',
    ].map((reason) => [`unavailable: ${reason}`, { message: 'm', reason, status: 'unavailable' }] as const),
    ['a last read date beside another reason', { ...unavailable, reason: 'not-local' }],
    ['a last read date undefined', { ...unavailable, lastReadFromLocalHistoryAt: undefined }],
    ['a message of 1024', { ...unavailable, message: 'm'.repeat(1024) }],
    ['a message of 1025', { ...unavailable, message: 'm'.repeat(1025) }],
    ['a message of astral characters', { ...unavailable, message: '😀'.repeat(512) }],
    ['an unknown status', { status: 'pending' }],
    ...singleFaults('available', available, { maxDepth: 2 }),
    ...singleFaults(
      'differs',
      { ...available, consistency: consistencies[1] },
      { maxDepth: 3, skip: (path) => path[0] === 'detail' },
    ),
    ...singleFaults('unavailable', unavailable),
    ...pairedFaults('available', available, { maxDepth: 1 }),
    ...pairedFaults('unavailable', unavailable),
  ];
};

const usageRow: UsageRow = {
  calls: 2,
  costActual: null,
  costApprox: 1.5,
  costKnown: true,
  date: new Date('2026-07-18T10:00:00.000Z'),
  durationMs: 120_000,
  endDate: new Date('2026-07-18T10:02:00.000Z'),
  harness: 'OpenCode',
  linesAdded: null,
  linesDeleted: null,
  model: 'openai/gpt-5',
  modelSegments: [
    { costApprox: 1, costKnown: true, model: 'openai/gpt-5', tokCr: 60, tokCw: 0, tokIn: 30, tokOut: 10 },
    { costApprox: 0.5, costKnown: true, model: 'anthropic/claude', tokCr: 20, tokCw: 4, tokIn: 15, tokOut: 11 },
  ],
  models: ['openai/gpt-5', 'anthropic/claude'],
  name: 'Projection fixture',
  partial: true,
  project: 'example-project',
  provider: 'OpenAI API',
  tokCr: 80,
  tokCw: 4,
  tokIn: 45,
  tokOut: 21,
  tools: 3,
  turns: 2,
};

const vcs = {
  branches: [
    {
      firstObservedAt: '2026-07-18T10:00:00.000Z',
      lastObservedAt: null,
      name: 'main',
      provenance: 'harness-recorded',
      webUrl: 'https://github.com/example-org/example-repo/tree/main',
    },
  ],
  headCommit: null,
  partial: false,
  pullRequests: [],
  repository: {
    host: 'github.com',
    ownerPath: 'example-org/example-repo',
    provenance: 'harness-recorded',
    webUrl: 'https://github.com/example-org/example-repo',
  },
};

const { modelSegments: _segments, models: _models, ...plainUsageRow } = { ...usageRow, partial: false };

const request: SessionDetailRequest = { revision: 'revision-a', rowId: 'session-row-v1:0123456789abcdef' };

const anchorInputs = (): Input[] => {
  const projection = sessionProjectionFactsForSerializedRow(serializeUsageRow(usageRow));
  const plainProjection = sessionProjectionFactsForSerializedRow(serializeUsageRow(plainUsageRow));
  const result = {
    anchor: {
      harnessKey: 'opencode',
      machineId: 'machine-a',
      projection,
      sourceAuthority: 'local-observed',
      sourceSessionId: 'session-1',
      vcs,
    },
    requestFingerprint: sessionDetailRequestFingerprint(request),
    revision: request.revision,
  };
  return [
    ['the anchor', result],
    ['a null anchor', { ...result, anchor: null }],
    ['a portable anchor', at(at(result, ['anchor', 'sourceAuthority'], 'portable-opaque'), ['anchor', 'vcs'], null)],
    ['a plain projection', at(result, ['anchor', 'projection'], plainProjection)],
    ['a projection without tokens', at(result, ['anchor', 'projection', 'tokens'], null)],
    ['a projection without segments', at(result, ['anchor', 'projection', 'modelSegments'], null)],
    [
      'segments out of order',
      at(result, ['anchor', 'projection', 'modelSegments'], [...(projection.modelSegments ?? [])].reverse()),
    ],
    [
      '257 segments',
      at(
        result,
        ['anchor', 'projection', 'modelSegments'],
        Array.from({ length: 257 }, (_, i) => ({ model: `m${String(i).padStart(3, '0')}`, tokens })),
      ),
    ],
    ['a mismatched fingerprint', { ...result, requestFingerprint: 'session-detail-v2:0000000000000000' }],
    ['a mismatched revision', { ...result, revision: 'revision-b' }],
    ['an invalid vcs', at(result, ['anchor', 'vcs', 'partial'], 'no')],
    ['a vcs with a mismatched branch URL', at(result, ['anchor', 'vcs', 'branches', 0, 'webUrl'], null)],
    ['a harnessKey of 257', at(result, ['anchor', 'harnessKey'], 'h'.repeat(257))],
    ['a machineId of 512', at(result, ['anchor', 'machineId'], 'm'.repeat(512))],
    ['a machineId of 513', at(result, ['anchor', 'machineId'], 'm'.repeat(513))],
    ...singleFaults('anchor', result, { maxDepth: 4, skip: (path) => path[1] === 'vcs' && path.length > 2 }),
    ...pairedFaults('anchor', result, { limit: 150, maxDepth: 3 }),
  ];
};

export const sessionDetailCharacterizationCases = (): CharacterizationCase[] => [
  ...casesFor('parseSessionDetail', parseSessionDetail, detailInputs()),
  ...casesFor('parseSessionDetailResponse', parseSessionDetailResponse, responseInputs()),
  ...casesFor(
    'parseSessionDetailAnchorResult',
    (input) => parseSessionDetailAnchorResult(input, request),
    anchorInputs(),
  ),
];

const outcomeWithReason = (reason: string): string =>
  outcomeOf(() => parseSessionDetail(at(detail, ['coverage', 'grouping', 'reasons'], [reason])));

/** The outcome of a detail naming each listed coverage reason, read from the module's own list. */
export const listedCoverageReasonOutcomes = (): readonly (readonly [string, string])[] =>
  sessionDetailCoverageReasons.map((reason) => [reason, outcomeWithReason(reason)] as const);

/** The outcome of a detail naming a reason that is not listed. */
export const unlistedCoverageReasonOutcome = (): string => outcomeWithReason('not-a-reason');

/** The response inputs, for the contract parity test (plan 148, packet C2 step 4). */
export const sessionDetailResponseContractInputs = responseInputs;
