/**
 * The public answers of the contract schemas that wrapped web-contract's own hand parsers (plan 148,
 * decision 9): recorded on the bridges first, then held unchanged by the schemas that replace them.
 * Every case goes through the Standard Schema seam oRPC calls. An accepted value is compared whole
 * (key order aside); a refusal is compared as its whole issue list, path and message, because oRPC
 * answers a refused input with exactly that list.
 */
import { describe, expect, test } from 'bun:test';
import {
  type FocusedOverviewRequest,
  type FocusedReportSupport,
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  focusedRevisionFingerprint,
  projectFocusedSupport,
} from '@ai-usage/report-core/focused-report-query';
import { buildReportActivityRange } from '@ai-usage/report-core/report-activity-range';
import {
  MAX_BREAKDOWN_REFRESH_BYTES,
  MAX_OVERVIEW_REFRESH_BYTES,
  MAX_SERVED_BOOTSTRAP_BYTES,
} from '@ai-usage/report-core/report-budgets';
import { isServedRevision } from '@ai-usage/report-core/served-revision';
import {
  parseFocusedBreakdownServerResult,
  parseFocusedOverviewServerResult,
  parseFocusedSupportServerResult,
  reportContract,
  reportUnavailableReasons,
} from './report';
import { skillManagementConfigSchema, skillManagementSnapshotSchema, skillsContract } from './skills';
import { type StandardSchemaLike, standardOutcome } from './test-fixtures/standard-schema';

const textEncoder = new TextEncoder();
const byteLength = (value: unknown): number => textEncoder.encode(JSON.stringify(value)).byteLength;

const JSON_WIRE_MESSAGE =
  'Expected a finite, acyclic JSON value without files, streams, dates, class instances, or accessors.';

const refusedWith = (message: string, path = '') => ({ issues: [{ message, path }], ok: false });

const accessorRecord = (key: string, value: unknown): Record<string, unknown> =>
  Object.defineProperty({}, key, { enumerable: true, get: () => value });

/**
 * Pads the string at `record[key]` so that `whole` serializes to exactly `bytes` UTF-8 bytes (ASCII
 * padding: one byte per character).
 */
const padToBytes = <T>(build: (padding: string) => T, bytes: number): T => {
  const base = byteLength(build(''));
  if (base > bytes) {
    throw new Error(`The unpadded value already takes ${base} bytes.`);
  }
  const value = build('p'.repeat(bytes - base));
  if (byteLength(value) !== bytes) {
    throw new Error('Padding did not reach the exact byte count.');
  }
  return value;
};

interface Case {
  readonly expected: unknown;
  readonly name: string;
  readonly value: unknown;
}

const accepted = (name: string, value: unknown, expected: unknown = value): Case => ({
  expected: { ok: true, value: expected },
  name,
  value,
});

const runCases = (schema: StandardSchemaLike, cases: readonly Case[]) => {
  for (const { expected, name, value } of cases) {
    test(name, () => {
      expect<unknown>(standardOutcome(schema, value)).toStrictEqual(expected);
    });
  }
};

const REVISION = 'revision-a';
const LONGEST_REVISION = `r${'a'.repeat(159)}`;

describe('focused report outputs', () => {
  const success = { data: {}, ok: true, requestFingerprint: 'fingerprint-a', revision: REVISION };
  const failure = {
    error: { message: 'Query failed.', revision: REVISION, tag: 'QueryFailed' },
    ok: false,
    requestFingerprint: 'fingerprint-a',
    revision: REVISION,
  };
  const envelopeCases = (label: string, maximumBytes: number): Case[] => {
    const refused = (name: string, value: unknown): Case => ({
      expected: refusedWith(`Invalid ${label}.`),
      name,
      value,
    });
    const atBound = padToBytes((padding) => ({ ...success, data: { padding } }), maximumBytes);
    const overBound = padToBytes((padding) => ({ ...success, data: { padding } }), maximumBytes + 1);
    return [
      accepted('an empty success', success),
      accepted('a success whose data is any JSON record', {
        ...success,
        data: { list: [1, 'two', null, { nested: true }], number: -0.5 },
      }),
      accepted('a success with the longest revision and fingerprint', {
        ...success,
        requestFingerprint: 'f'.repeat(512),
        revision: LONGEST_REVISION,
      }),
      accepted('a query failure', failure),
      accepted('an expired revision with a message of any length', {
        ...failure,
        error: { message: 'm'.repeat(10_000), revision: REVISION, tag: 'RevisionExpired' },
      }),
      accepted('a success exactly at the byte bound', atBound),
      refused('a success one byte over the byte bound', overBound),
      refused('null', null),
      refused('a list', []),
      refused('a string', 'success'),
      {
        expected: refusedWith(`Invalid ${label}.`),
        name: 'a non-finite number',
        value: { ...success, data: { n: Number.POSITIVE_INFINITY } },
      },
      refused('an accessor', { ...success, data: accessorRecord('secret', 'value') }),
      refused('a revision that is not a served revision', { ...success, revision: '../private' }),
      refused('a revision longer than 160 characters', { ...success, revision: `${LONGEST_REVISION}a` }),
      refused('a missing revision', { data: {}, ok: true, requestFingerprint: 'fingerprint-a' }),
      refused('a numeric revision', { ...success, revision: 1 }),
      refused('an empty request fingerprint', { ...success, requestFingerprint: '' }),
      refused('a request fingerprint longer than 512 characters', { ...success, requestFingerprint: 'f'.repeat(513) }),
      refused('a numeric request fingerprint', { ...success, requestFingerprint: 1 }),
      refused('a missing status', { data: {}, requestFingerprint: 'fingerprint-a', revision: REVISION }),
      refused('a status that is not a boolean', { ...success, ok: 'true' }),
      refused('a success with an extra key', { ...success, extra: true }),
      refused('a success with an error instead of data', {
        error: failure.error,
        ok: true,
        requestFingerprint: 'f',
        revision: REVISION,
      }),
      refused('a success without data', { ok: true, requestFingerprint: 'fingerprint-a', revision: REVISION }),
      refused('a success whose data is null', { ...success, data: null }),
      refused('a success whose data is a list', { ...success, data: [] }),
      refused('a success whose data is a string', { ...success, data: 'data' }),
      refused('a failure with an extra key', { ...failure, extra: true }),
      refused('a failure with data', { ...failure, data: {} }),
      refused('a failure whose error is null', { ...failure, error: null }),
      refused('a failure whose error is a string', { ...failure, error: 'failed' }),
      refused('a failure whose error has an extra key', { ...failure, error: { ...failure.error, extra: true } }),
      refused('a failure whose error has no message', {
        ...failure,
        error: { revision: REVISION, tag: 'QueryFailed' },
      }),
      refused('a failure with an unknown tag', { ...failure, error: { ...failure.error, tag: 'Unavailable' } }),
      refused('a failure naming another revision', {
        ...failure,
        error: { ...failure.error, revision: 'revision-b' },
      }),
      refused('a failure with an empty message', { ...failure, error: { ...failure.error, message: '' } }),
      refused('a failure with a numeric message', { ...failure, error: { ...failure.error, message: 1 } }),
    ];
  };

  describe('support', () => {
    runCases(
      reportContract.report.focusedSupport['~orpc'].outputSchema as StandardSchemaLike,
      envelopeCases('focused support result', MAX_SERVED_BOOTSTRAP_BYTES),
    );
  });
  describe('overview', () => {
    runCases(
      reportContract.report.focusedOverview['~orpc'].outputSchema as StandardSchemaLike,
      envelopeCases('focused overview result', MAX_OVERVIEW_REFRESH_BYTES),
    );
  });
  describe('breakdown', () => {
    runCases(
      reportContract.report.focusedBreakdown['~orpc'].outputSchema as StandardSchemaLike,
      envelopeCases('focused breakdown result', MAX_BREAKDOWN_REFRESH_BYTES),
    );
  });
});

const PROJECT_SOURCE = `project-source:${'a'.repeat(64)}`;
const OTHER_PROJECT_SOURCE = `project-source:${'b'.repeat(64)}`;

describe('project group command', () => {
  const schema = reportContract.projectGroup.save['~orpc'].inputSchema as StandardSchemaLike;
  const command = {
    command: 'replace-project-groups-by-reference',
    projectGroups: [{ id: 'group-a', name: 'Group A', sources: [PROJECT_SOURCE] }],
    revision: REVISION,
  };
  const group = command.projectGroups[0] as { id: string; name: string; sources: string[] };
  const withGroups = (projectGroups: unknown) => ({ ...command, projectGroups });
  const refused = (name: string, value: unknown): Case => ({
    expected: refusedWith('Invalid project group command.'),
    name,
    value,
  });
  const MAX_COMMAND_BYTES = 68 * 1024;
  const manySources = (count: number) =>
    Array.from({ length: count }, (_, index) => `project-source:${index.toString(16).padStart(64, '0')}`);
  const groupsOfBytes = (bytes: number) => {
    // 240-character names and ids keep the per-text bound; the source count carries the rest.
    const base = withGroups([{ id: 'group-a', name: 'Group A', sources: [] as string[] }]);
    const sourceBytes = byteLength(PROJECT_SOURCE) + 1;
    const count = Math.floor((bytes - byteLength(base)) / sourceBytes);
    const sources = manySources(count);
    const remainder = bytes - byteLength(withGroups([{ id: 'group-a', name: 'Group A', sources }]));
    const name = `Group A${'n'.repeat(remainder)}`;
    const value = withGroups([{ id: 'group-a', name, sources }]);
    if (byteLength(value) !== bytes || name.length > 240) {
      throw new Error('The command could not be sized exactly.');
    }
    return value;
  };
  const longest = 'x'.repeat(240);

  runCases(schema, [
    accepted('one group', command),
    accepted('no group at all', withGroups([])),
    accepted('two groups with several sources each', {
      ...command,
      projectGroups: [
        { id: 'group-a', name: 'Group A', sources: [PROJECT_SOURCE, OTHER_PROJECT_SOURCE] },
        { id: 'group-b', name: 'Group B', sources: [PROJECT_SOURCE] },
      ],
    }),
    accepted('the longest id and name', withGroups([{ ...group, id: longest, name: longest }])),
    accepted('the longest revision', { ...command, revision: LONGEST_REVISION }),
    accepted(
      'the most groups',
      withGroups(Array.from({ length: 256 }, (_, index) => ({ ...group, id: `group-${index}` }))),
    ),
    accepted('a command exactly at the byte bound', groupsOfBytes(MAX_COMMAND_BYTES)),
    refused('a command one byte over the byte bound', groupsOfBytes(MAX_COMMAND_BYTES + 1)),
    refused('null', null),
    refused('a list', []),
    refused('a string', 'command'),
    refused('a non-finite number', { ...command, revision: Number.POSITIVE_INFINITY }),
    refused('an accessor', { ...command, projectGroups: [accessorRecord('id', 'group-a')] }),
    refused('an extra key', { ...command, extra: true }),
    refused('no command name', { projectGroups: command.projectGroups, revision: REVISION }),
    refused('no groups', { command: command.command, revision: REVISION }),
    refused('no revision', { command: command.command, projectGroups: command.projectGroups }),
    refused('another command name', { ...command, command: 'replace-project-groups' }),
    refused('groups that are not a list', withGroups({ 0: group })),
    refused(
      'one group over the most groups',
      withGroups(Array.from({ length: 257 }, (_, index) => ({ ...group, id: `group-${index}` }))),
    ),
    refused('a group that is null', withGroups([null])),
    refused('a group with an extra key', withGroups([{ ...group, extra: true }])),
    refused('a group without a name', withGroups([{ id: 'group-a', sources: [PROJECT_SOURCE] }])),
    refused('an empty id', withGroups([{ ...group, id: '' }])),
    refused('an id over 240 characters', withGroups([{ ...group, id: `${longest}x` }])),
    refused('a numeric id', withGroups([{ ...group, id: 1 }])),
    refused('two groups with one id', withGroups([group, { ...group, name: 'Group B' }])),
    refused('a group without sources', withGroups([{ ...group, sources: [] }])),
    refused('sources that are not a list', withGroups([{ ...group, sources: PROJECT_SOURCE }])),
    refused('a source that is a file path', withGroups([{ ...group, sources: ['/private/history.jsonl'] }])),
    refused('a source with upper-case digits', withGroups([{ ...group, sources: [PROJECT_SOURCE.toUpperCase()] }])),
    refused('a source with a short digest', withGroups([{ ...group, sources: ['project-source:abc'] }])),
    refused('a numeric source', withGroups([{ ...group, sources: [1] }])),
    refused('one source twice', withGroups([{ ...group, sources: [PROJECT_SOURCE, PROJECT_SOURCE] }])),
    refused('an empty name', withGroups([{ ...group, name: '' }])),
    refused('a name over 240 characters', withGroups([{ ...group, name: `${longest}x` }])),
    refused('a numeric name', withGroups([{ ...group, name: 1 }])),
    refused('a revision that is not a served revision', { ...command, revision: '../private' }),
    refused('an empty revision', { ...command, revision: '' }),
  ]);
});

const MANIFEST_FINGERPRINT = 'report-manifest:v1:{}';
const manifest = {
  captureFingerprint: 'capture-a',
  expiresAt: 2,
  generatedAt: '2026-08-01T00:00:00.000Z',
  publishedAt: 1,
  revision: REVISION,
  rowsBytes: 10,
  supportBytes: 20,
};
const unavailableError = (reason: string) => ({
  message: 'Report data is unavailable.',
  reason,
  tag: 'RevisionUnavailable',
});

/** The refusals of the shared manifest and unavailable-error parts, under `wrap`. */
const manifestAndErrorRefusals = (
  refused: (name: string, value: unknown) => Case,
  available: (manifestValue: unknown) => unknown,
  unavailable: (error: unknown) => unknown,
): Case[] => {
  const { captureFingerprint: _capture, ...withoutCapture } = manifest;
  return [
    refused('a manifest that is null', available(null)),
    refused('a manifest that is a list', available([])),
    refused('a manifest with an extra key', available({ ...manifest, extra: true })),
    ...(
      [
        'captureFingerprint',
        'expiresAt',
        'generatedAt',
        'publishedAt',
        'revision',
        'rowsBytes',
        'supportBytes',
      ] as const
    ).map((key) => {
      const { [key]: _removed, ...rest } = manifest;
      return refused(`a manifest without ${key}`, available(rest));
    }),
    refused('a manifest whose capture fingerprint is empty', available({ ...manifest, captureFingerprint: '' })),
    refused(
      'a manifest whose capture fingerprint is over 512 characters',
      available({ ...manifest, captureFingerprint: 'c'.repeat(513) }),
    ),
    refused(
      'a manifest whose capture fingerprint is a number',
      available({ ...withoutCapture, captureFingerprint: 1 }),
    ),
    refused(
      'a manifest whose generated time is not canonical',
      available({ ...manifest, generatedAt: '2026-08-01T00:00:00Z' }),
    ),
    refused('a manifest whose generated time is a number', available({ ...manifest, generatedAt: 1 })),
    refused('a manifest whose revision is not a served revision', available({ ...manifest, revision: '../private' })),
    refused('a manifest whose expiry is negative', available({ ...manifest, expiresAt: -1 })),
    refused('a manifest whose expiry is fractional', available({ ...manifest, expiresAt: 1.5 })),
    refused('a manifest whose expiry is past the safe integers', available({ ...manifest, expiresAt: 2 ** 53 })),
    refused('a manifest whose publication time is a string', available({ ...manifest, publishedAt: '1' })),
    refused('a manifest whose rows bytes are negative', available({ ...manifest, rowsBytes: -1 })),
    refused('a manifest whose support bytes are fractional', available({ ...manifest, supportBytes: 0.5 })),
    refused('a manifest whose Session bytes are null', available({ ...manifest, sessionQueryBytes: null })),
    refused('a manifest whose Session bytes are negative', available({ ...manifest, sessionQueryBytes: -1 })),
    refused('an error that is null', unavailable(null)),
    refused('an error with an extra key', unavailable({ ...unavailableError('no-store'), extra: true })),
    refused(
      'an error without a reason',
      unavailable({ message: 'Report data is unavailable.', tag: 'RevisionUnavailable' }),
    ),
    refused('an error with an unknown reason', unavailable(unavailableError('store-missing'))),
    refused('an error with another tag', unavailable({ ...unavailableError('no-store'), tag: 'QueryFailed' })),
    refused('an error with an empty message', unavailable({ ...unavailableError('no-store'), message: '' })),
    refused(
      'an error whose message is over 512 characters',
      unavailable({ ...unavailableError('no-store'), message: 'm'.repeat(513) }),
    ),
    refused('an error whose message is a number', unavailable({ ...unavailableError('no-store'), message: 1 })),
  ];
};

describe('report manifest result', () => {
  const schema = reportContract.report.revisionManifest['~orpc'].outputSchema as StandardSchemaLike;
  const available = (manifestValue: unknown) => ({
    manifest: manifestValue,
    ok: true,
    requestFingerprint: MANIFEST_FINGERPRINT,
  });
  const unavailable = (error: unknown) => ({ error, ok: false, requestFingerprint: MANIFEST_FINGERPRINT });
  const refused = (name: string, value: unknown): Case => ({
    expected: refusedWith('Invalid report manifest result.'),
    name,
    value,
  });

  runCases(schema, [
    accepted('a manifest', available(manifest)),
    accepted('a manifest with Session bytes', available({ ...manifest, sessionQueryBytes: 0 })),
    accepted(
      'a manifest at the largest values',
      available({
        ...manifest,
        captureFingerprint: 'c'.repeat(512),
        expiresAt: Number.MAX_SAFE_INTEGER,
        publishedAt: Number.MAX_SAFE_INTEGER,
        revision: LONGEST_REVISION,
        rowsBytes: Number.MAX_SAFE_INTEGER,
        sessionQueryBytes: Number.MAX_SAFE_INTEGER,
        supportBytes: Number.MAX_SAFE_INTEGER,
      }),
    ),
    accepted('a manifest with negative zero bytes', available({ ...manifest, rowsBytes: -0 })),
    ...reportUnavailableReasons.map((reason) =>
      accepted(`unavailable: ${reason}`, unavailable(unavailableError(reason))),
    ),
    accepted(
      'an unavailable answer with the longest message',
      unavailable({ ...unavailableError('no-store'), message: 'm'.repeat(512) }),
    ),
    refused('null', null),
    refused('a list', []),
    refused('a non-finite number', available({ ...manifest, expiresAt: Number.POSITIVE_INFINITY })),
    refused('an accessor', available(accessorRecord('captureFingerprint', 'capture-a'))),
    refused('another request fingerprint', { ...available(manifest), requestFingerprint: 'report-manifest:v2:{}' }),
    refused('no request fingerprint', { manifest, ok: true }),
    refused('no status', { manifest, requestFingerprint: MANIFEST_FINGERPRINT }),
    refused('a status that is not a boolean', { ...available(manifest), ok: 'yes' }),
    refused('an available answer with an extra key', { ...available(manifest), extra: true }),
    refused('an available answer without a manifest', { ok: true, requestFingerprint: MANIFEST_FINGERPRINT }),
    refused('an available answer with an error', { ...available(manifest), error: unavailableError('no-store') }),
    refused('an unavailable answer with an extra key', { ...unavailable(unavailableError('no-store')), extra: true }),
    refused('an unavailable answer without an error', { ok: false, requestFingerprint: MANIFEST_FINGERPRINT }),
    refused('an unavailable answer with a manifest', { ...unavailable(unavailableError('no-store')), manifest }),
    ...manifestAndErrorRefusals(refused, available, unavailable),
  ]);
});

const supportFixture: FocusedReportSupport = {
  analytics: {
    averageDurationMs: null,
    byHarness: [],
    byModel: [],
    byProvider: [],
    costPer100Lines: null,
    durationMs: 0,
    durationRows: 0,
    lineCount: 0,
    linesA: 0,
    linesD: 0,
    meanCost: 0,
    medianCost: 0,
    pricedCount: 0,
    recentSessions: 0,
    sessionCount: 0,
    tools: 0,
    totalCost: 0,
    turns: 0,
    unpricedCount: 0,
  },
  filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt: '2026-08-01T00:00:00.000Z',
  omittedRows: 0,
  projectGroupConfigs: [],
  projectGroups: [],
  timeZone: 'UTC',
  warnings: [],
};
const supportFor = (revision: string) =>
  JSON.parse(
    JSON.stringify(
      projectFocusedSupport(supportFixture, { harness: ['codex'], machine: [], truncated: false }, { revision }),
    ),
  ) as Record<string, unknown>;

describe('report bootstrap result', () => {
  const schema = reportContract.report.revisionBootstrap['~orpc'].outputSchema as StandardSchemaLike;
  const bootstrap = supportFor(REVISION);
  const available = (manifestValue: unknown, bootstrapValue: unknown = bootstrap) => ({
    bootstrap: bootstrapValue,
    manifest: manifestValue,
    ok: true,
    requestFingerprint: MANIFEST_FINGERPRINT,
  });
  const unavailable = (error: unknown) => ({ error, ok: false, requestFingerprint: MANIFEST_FINGERPRINT });
  const refused = (name: string, value: unknown): Case => ({
    expected: refusedWith('Invalid report bootstrap result.'),
    name,
    value,
  });

  test('the support fixture answers its own revision', () => {
    expect(bootstrap.revision).toBe(REVISION);
    expect(bootstrap.requestFingerprint).toBe(focusedRevisionFingerprint('support', { revision: REVISION }));
  });

  runCases(schema, [
    accepted('a bootstrap with its manifest', available(manifest)),
    accepted('a bootstrap with Session bytes in its manifest', available({ ...manifest, sessionQueryBytes: 7 })),
    ...reportUnavailableReasons.map((reason) =>
      accepted(`unavailable: ${reason}`, unavailable(unavailableError(reason))),
    ),
    refused('null', null),
    refused('a list', []),
    refused('a non-finite number', available({ ...manifest, rowsBytes: Number.POSITIVE_INFINITY })),
    refused('an accessor', available(manifest, accessorRecord('revision', REVISION))),
    refused('another request fingerprint', { ...available(manifest), requestFingerprint: 'report-manifest:v2:{}' }),
    refused('no request fingerprint', { bootstrap, manifest, ok: true }),
    refused('no status', { bootstrap, manifest, requestFingerprint: MANIFEST_FINGERPRINT }),
    refused('a status that is not a boolean', { ...available(manifest), ok: 1 }),
    refused('an available answer with an extra key', { ...available(manifest), extra: true }),
    refused('an available answer without a bootstrap', {
      manifest,
      ok: true,
      requestFingerprint: MANIFEST_FINGERPRINT,
    }),
    refused('an available answer without a manifest', {
      bootstrap,
      ok: true,
      requestFingerprint: MANIFEST_FINGERPRINT,
    }),
    refused('a bootstrap for another revision than its manifest', available(manifest, supportFor('revision-b'))),
    refused('a bootstrap whose manifest names another revision', available({ ...manifest, revision: 'revision-b' })),
    refused('a bootstrap that is null', available(manifest, null)),
    refused('a bootstrap that is empty', available(manifest, {})),
    refused('a bootstrap with an extra key', available(manifest, { ...bootstrap, extra: true })),
    refused(
      'a bootstrap over the byte bound',
      available(manifest, { ...bootstrap, padding: 'p'.repeat(MAX_SERVED_BOOTSTRAP_BYTES) }),
    ),
    refused('an unavailable answer with an extra key', { ...unavailable(unavailableError('no-store')), extra: true }),
    refused('an unavailable answer without an error', { ok: false, requestFingerprint: MANIFEST_FINGERPRINT }),
    refused('an unavailable answer with a bootstrap', { ...unavailable(unavailableError('no-store')), bootstrap }),
    ...manifestAndErrorRefusals(refused, (value) => available(value), unavailable),
  ]);
});

describe('report activity range result', () => {
  const schema = reportContract.report.activityRange['~orpc'].outputSchema as StandardSchemaLike;
  const range = JSON.parse(
    JSON.stringify(
      buildReportActivityRange({
        generatedAt: '2026-08-01T10:00:00.000Z',
        hours: [
          { day: '2026-07-03', hour: 9, latest: Date.parse('2026-07-03T09:10:00.000Z'), sessions: 1 },
          { day: '2026-07-31', hour: 22, latest: Date.parse('2026-07-31T22:40:00.000Z'), sessions: 4 },
        ],
        period: { from: '2026-07-02', to: null, today: '2026-08-01' },
        revision: REVISION,
      }),
    ),
  ) as {
    cells: [number, number, number][];
    from: string;
    generatedAt: string;
    latest: { day: number; hour: number; minutesAgo: number };
    revision: string;
    to: string;
  };
  const available = (rangeValue: unknown) => ({ ok: true, range: rangeValue });
  const unavailable = (error: unknown) => ({ error, ok: false });
  const refused = (name: string, value: unknown): Case => ({
    expected: refusedWith('Invalid report activity range result.'),
    name,
    value,
  });
  const withCell = (index: number, cell: unknown) => ({
    ...range,
    cells: range.cells.map((entry, position) => (position === index ? cell : entry)),
  });

  runCases(schema, [
    accepted('a sparse range', available(range)),
    accepted('a range without sessions', available({ ...range, cells: [], latest: null })),
    accepted(
      'a range whose window ends after its generated time',
      available({ ...range, generatedAt: '2026-07-20T23:00:00.000Z' }),
    ),
    accepted(
      'a range of one day with local hour boundaries',
      available(
        buildReportActivityRange({
          generatedAt: range.generatedAt,
          hours: [{ day: range.from, hour: 9, latest: Date.parse('2026-07-02T09:10:00.000Z'), sessions: 1 }],
          period: { from: range.from, to: range.from, today: '2026-08-01' },
          revision: REVISION,
        }),
      ),
    ),
    refused(
      'one day without hour boundaries',
      available({ ...range, cells: [[0, 9, 1]], latest: null, to: range.from }),
    ),
    accepted('a range with large counts', available(withCell(0, [1, 9, Number.MAX_SAFE_INTEGER]))),
    ...reportUnavailableReasons.map((reason) =>
      accepted(`unavailable: ${reason}`, unavailable(unavailableError(reason))),
    ),
    refused('null', null),
    refused('a list', []),
    refused('a non-finite number', available(withCell(0, [1, 9, Number.POSITIVE_INFINITY]))),
    refused('an accessor', available(accessorRecord('from', range.from))),
    refused('no status', { range }),
    refused('a status that is not a boolean', { ok: 'maybe', range }),
    refused('an available answer with an extra key', { ...available(range), extra: true }),
    refused('an available answer without a range', { ok: true }),
    refused('an available answer with a request fingerprint', {
      ...available(range),
      requestFingerprint: MANIFEST_FINGERPRINT,
    }),
    refused('a range that is null', available(null)),
    refused('a range with an extra key', available({ ...range, extra: true })),
    refused(
      'a range without its revision',
      available({
        cells: range.cells,
        from: range.from,
        generatedAt: range.generatedAt,
        latest: range.latest,
        to: range.to,
      }),
    ),
    refused('a range without its latest session', available({ ...range, latest: undefined })),
    refused('a window that ends before it starts', available({ ...range, cells: [], latest: null, to: '2026-07-01' })),
    refused(
      'a window longer than the bound',
      available({ ...range, cells: [], from: '2021-07-28', latest: null, to: '2026-08-01' }),
    ),
    refused('a cell after the window', available(withCell(1, [31, 0, 4]))),
    refused('a cell whose hour is not an hour of the day', available(withCell(1, [29, 24, 4]))),
    refused('cells out of order', available({ ...range, cells: [range.cells[1], range.cells[0]] })),
    refused('an hour answered twice', available({ ...range, cells: [range.cells[0], range.cells[0]] })),
    refused('a cell with a fourth value', available(withCell(0, [1, 9, 1, 1]))),
    refused('a cell that is a record', available(withCell(0, { day: 1, hour: 9, sessions: 1 }))),
    refused('a cell that is null', available(withCell(0, null))),
    refused('a zero count', available(withCell(0, [1, 9, 0]))),
    refused('a negative count', available(withCell(0, [1, 9, -1]))),
    refused('a fractional count', available(withCell(0, [1, 9, 0.5]))),
    refused('a count past the safe integers', available(withCell(0, [1, 9, 2 ** 53]))),
    refused('more cells than the window has hours', available({ ...range, cells: range.cells, to: range.from })),
    refused('a latest session outside the window', available({ ...range, latest: { ...range.latest, day: 31 } })),
    refused('a latest session with an extra key', available({ ...range, latest: { ...range.latest, extra: 1 } })),
    refused(
      'a latest session with a negative age',
      available({ ...range, latest: { ...range.latest, minutesAgo: -1 } }),
    ),
    refused('a first day that is not a date', available({ ...range, from: 'yesterday' })),
    refused('a last day that is not a calendar day', available({ ...range, to: '2026-02-30' })),
    refused('a generated time that is not canonical', available({ ...range, generatedAt: '2026-08-01T10:00:00Z' })),
    refused('a revision that is not a served revision', available({ ...range, revision: '../private' })),
    refused('an unavailable answer with an extra key', { ...unavailable(unavailableError('no-store')), extra: true }),
    refused('an unavailable answer with a request fingerprint', {
      ...unavailable(unavailableError('no-store')),
      requestFingerprint: MANIFEST_FINGERPRINT,
    }),
    refused('an unavailable answer without an error', { ok: false }),
    refused('an error with an unknown reason', unavailable(unavailableError('store-missing'))),
    refused('an error with an extra key', unavailable({ ...unavailableError('no-store'), extra: true })),
    refused(
      'an error whose message is over 512 characters',
      unavailable({ ...unavailableError('no-store'), message: 'm'.repeat(513) }),
    ),
  ]);
});

describe('report activity range selection', () => {
  const schema = reportContract.report.activityRange['~orpc'].inputSchema as StandardSchemaLike;
  const selection = { harness: [], machine: [], origin: [], range: '30d' };
  const refused = (name: string, value: unknown): Case => ({
    expected: { ok: false },
    name,
    value,
  });
  const outcome = (value: unknown) => {
    const result = standardOutcome(schema, value) as { ok: boolean; value?: unknown };
    return result.ok ? result : { ok: false };
  };

  for (const { expected, name, value } of [
    accepted('the default selection', selection),
    ...['today', '7d', '90d', 'all', 'custom', '2026-07-01..2026-07-15', '2026-07-01..', '..2026-07-15', '..'].map(
      (range) => accepted(`the period ${range}`, { ...selection, range }),
    ),
    accepted('every filter', {
      harness: ['Claude Code', 'Codex'],
      machine: ['machine-a'],
      origin: ['classifier', 'human', 'subagent'],
      range: '7d',
    }),
    refused('no selection', {}),
    refused('null', null),
    refused('a selection without its period', { harness: [], machine: [], origin: [] }),
    refused('a selection without a filter', { harness: [], machine: [], range: '30d' }),
    refused('an extra key', { ...selection, days: 90 }),
    refused('an unknown period', { ...selection, range: '14d' }),
    refused('a period that is a number', { ...selection, range: 30 }),
    refused('a day that is not a calendar day', { ...selection, range: '2026-02-30..' }),
    refused('an instant instead of a day', { ...selection, range: '2026-07-01T00:00:00.000Z..' }),
    refused('an unknown origin', { ...selection, origin: ['robot'] }),
    refused('more origins than exist', { ...selection, origin: ['human', 'human', 'human', 'human'] }),
    refused('a harness that is not text', { ...selection, harness: [1] }),
    refused('a filter that is not a list', { ...selection, machine: 'machine-a' }),
  ] satisfies Case[]) {
    test(name, () => {
      expect<unknown>(outcome(value)).toStrictEqual(expected);
    });
  }
});

describe('Skills config', () => {
  const BOUNDED_MESSAGE = 'Expected an exact bounded Skills config.';
  const refused = (name: string, value: unknown): Case => ({ expected: refusedWith(BOUNDED_MESSAGE), name, value });
  const target = { enabled: true, kind: 'standard-interop', path: '/synthetic/target', scope: 'system' };
  const full = {
    connectors: { 'agents-project': { consumesTargets: ['codex', 'claude'], enabled: true } },
    ignoredTargetFindings: ['synthetic-finding'],
    projectPaths: ['/synthetic/project'],
    projectsRootPath: '/synthetic/projects',
    sourceRepoPath: '/synthetic/source',
    targets: { codex: target },
    tokenThresholds: {
      referenceFile: { high: 2, warn: 1 },
      skillMd: { high: 2, warn: 1 },
      totalSkill: { high: 2, warn: 1 },
    },
  };
  const longPath = `/${'a'.repeat(4095)}`;
  const bigPaths = (count: number, length: number) =>
    Array.from({ length: count }, (_, index) => `/${String(index).padStart(length - 1, 'p')}`);
  const configCases: Case[] = [
    accepted('an empty config', {}),
    accepted('a config with every section', full),
    accepted('a config with an unknown key, which is dropped', { ...full, futureSetting: { enabled: true } }, full),
    accepted(
      'a target with an unknown key, which is dropped',
      { targets: { codex: { ...target, extra: 'dropped' } } },
      { targets: { codex: target } },
    ),
    accepted(
      'a target written in another key order',
      { targets: { codex: { scope: 'system', path: '/synthetic/target', kind: 'standard-interop', enabled: true } } },
      { targets: { codex: target } },
    ),
    accepted('the longest paths', { projectPaths: [longPath], sourceRepoPath: longPath }),
    accepted('the most project paths', { projectPaths: bigPaths(4096, 8) }),
    accepted('the most ignored findings', { ignoredTargetFindings: Array.from({ length: 4096 }, () => 'f') }),
    refused('null', null),
    refused('a list', []),
    refused('a string', 'config'),
    {
      expected: refusedWith(JSON_WIRE_MESSAGE),
      name: 'a non-finite number',
      value: { nested: { value: Number.POSITIVE_INFINITY } },
    },
    {
      expected: refusedWith(JSON_WIRE_MESSAGE),
      name: 'an accessor',
      value: accessorRecord('sourceRepoPath', '/synthetic/source'),
    },
    { expected: refusedWith(JSON_WIRE_MESSAGE), name: 'a date', value: { nested: new Date(0) } },
    refused('a blank source path', { sourceRepoPath: '   ' }),
    refused('a numeric source path', { sourceRepoPath: 1 }),
    refused('a path one character over the bound', { sourceRepoPath: `${longPath}a` }),
    refused('a target path one character over the bound', { targets: { codex: { ...target, path: `${longPath}a` } } }),
    refused('one project path over the most', { projectPaths: bigPaths(4097, 8) }),
    refused('one ignored finding over the most', { ignoredTargetFindings: Array.from({ length: 4097 }, () => 'f') }),
    refused('a connector consuming one target over the most', {
      connectors: { valid: { consumesTargets: Array.from({ length: 4097 }, () => 'codex'), enabled: true } },
    }),
    refused('a config over its byte bound', { projectPaths: bigPaths(130, 4096) }),
    refused('a connector with an invalid id', {
      connectors: { 'Bad Connector': { consumesTargets: [], enabled: true } },
    }),
    refused('a connector consuming an invalid target', {
      connectors: { valid: { consumesTargets: ['bad/target'], enabled: true } },
    }),
    refused('a target with a blank path', { targets: { valid: { ...target, path: ' ' } } }),
    refused('a target with an unknown kind', { targets: { valid: { ...target, kind: 'other' } } }),
    refused('a target without its scope', { targets: { valid: { enabled: true, kind: 'native', path: '/p' } } }),
    refused('a threshold that is not positive', {
      tokenThresholds: { ...full.tokenThresholds, skillMd: { high: 0, warn: 1 } },
    }),
    refused('project paths that are not a list', { projectPaths: '/synthetic/project' }),
  ];

  test('the most targets fit, one more does not', () => {
    const targets = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`t${index}`, { ...target, path: '/p' }]));
    expect<unknown>(standardOutcome(skillManagementConfigSchema, { targets: targets(4096) })).toStrictEqual({
      ok: true,
      value: { targets: targets(4096) },
    });
    expect<unknown>(standardOutcome(skillManagementConfigSchema, { targets: targets(4097) })).toStrictEqual(
      refusedWith(BOUNDED_MESSAGE),
    );
  });

  describe('as the save input', () => {
    runCases(skillsContract.saveConfig['~orpc'].inputSchema as StandardSchemaLike, configCases);
  });

  describe('inside the Skills snapshot', () => {
    const snapshot = (config: unknown) => ({
      config,
      configured: true,
      diagnostics: [],
      nativeRuleFindings: [],
      projections: [],
      skills: [],
      sourceState: { skillEnabledByName: {}, version: 1 },
      summary: {
        activeSkillCount: 0,
        diagnosticCount: 0,
        healthyProjectionCount: 0,
        skillCount: 0,
        targetCount: 0,
        unhealthyProjectionCount: 0,
        unmanagedEntryCount: 0,
      },
      targets: [],
      unmanagedEntries: [],
    });
    runCases(skillManagementSnapshotSchema as StandardSchemaLike, [
      accepted('a snapshot with a full config', snapshot(full)),
      accepted(
        'a snapshot whose config has an unknown key, which is dropped',
        snapshot({ ...full, extra: 1 }),
        snapshot(full),
      ),
      {
        expected: refusedWith(BOUNDED_MESSAGE, 'config'),
        name: 'a snapshot whose config is refused',
        value: snapshot({ sourceRepoPath: ' ' }),
      },
      {
        expected: refusedWith(BOUNDED_MESSAGE, 'config'),
        name: 'a snapshot whose config is null',
        value: snapshot(null),
      },
      {
        expected: refusedWith(BOUNDED_MESSAGE, 'config'),
        name: 'a snapshot whose config is over its bounds',
        value: snapshot({ projectPaths: bigPaths(4097, 8) }),
      },
    ]);
  });
});

/**
 * The focused envelope is decided twice: by the contract's output schema on the server, and by the
 * browser's `parseFocused*ServerResult`, which keeps its own messages. This holds the two to the same
 * accept-or-refuse decision on the envelope. The browser parser goes on to check the answer's identity
 * against its request and, for a success, the data itself; the table gives every envelope that passes
 * its matching identity and real support data, and counts a refusal of the identity alone as an
 * envelope the browser accepted (a fingerprint the request cannot produce reaches that check only once
 * the envelope passed). Data any record would satisfy is left out: only the browser checks data.
 */
describe('focused envelope: the contract and the browser decide the same', () => {
  const IDENTITY_REFUSAL = 'Focused report result identity does not match its request.';
  const supportSchema = reportContract.report.focusedSupport['~orpc'].outputSchema as StandardSchemaLike;
  const fingerprintFor = (revision: string) => focusedRevisionFingerprint('support', { revision });
  const success = (revision = REVISION) => ({
    data: supportFor(revision),
    ok: true,
    requestFingerprint: fingerprintFor(revision),
    revision,
  });
  const failure = (
    message = 'Query failed.',
    tag: unknown = 'QueryFailed',
    requestFingerprint = fingerprintFor(REVISION),
  ) => ({
    error: { message, revision: REVISION, tag },
    ok: false,
    requestFingerprint,
    revision: REVISION,
  });
  /** A failure of exactly `bytes` UTF-8 bytes: its message padded with two-byte characters first. */
  const failureOfBytes = (bytes: number, requestFingerprint: string) => {
    const remaining = bytes - byteLength(failure('', 'QueryFailed', requestFingerprint));
    const message = `${'é'.repeat(Math.floor(remaining / 2))}${'p'.repeat(remaining % 2)}`;
    const value = failure(message, 'QueryFailed', requestFingerprint);
    if (byteLength(value) !== bytes) {
      throw new Error('Padding did not reach the exact byte count.');
    }
    return value;
  };
  const browserAccepts = (
    parse: (value: unknown, revision: string) => unknown,
    value: unknown,
    revision: string,
  ): boolean => {
    try {
      parse(value, revision);
      return true;
    } catch (error) {
      return error instanceof Error && error.message === IDENTITY_REFUSAL;
    }
  };
  const requestRevisionOf = (value: unknown): string => {
    if (typeof value === 'object' && value !== null && 'revision' in value && isServedRevision(value.revision)) {
      return value.revision;
    }
    return REVISION;
  };
  const astralFingerprint = '\u{1F600}'.repeat(256);

  const supportTable: readonly (readonly [string, unknown])[] = [
    ['a success', success()],
    ['a success with the longest revision', success(LONGEST_REVISION)],
    ['a success with a fingerprint of 512 characters', { ...success(), requestFingerprint: 'f'.repeat(512) }],
    ['a success with a fingerprint of 513 characters', { ...success(), requestFingerprint: 'f'.repeat(513) }],
    ['a fingerprint of 512 UTF-16 units in 256 characters', { ...success(), requestFingerprint: astralFingerprint }],
    [
      'a fingerprint of 513 UTF-16 units in 257 characters',
      { ...success(), requestFingerprint: `${astralFingerprint}f` },
    ],
    ['an empty fingerprint', { ...success(), requestFingerprint: '' }],
    ['a numeric fingerprint', { ...success(), requestFingerprint: 1 }],
    ['a fingerprint that is not the request', { ...success(), requestFingerprint: 'fingerprint-a' }],
    ['a revision that is not a served revision', { ...success(), revision: '../private' }],
    ['a revision longer than 160 characters', { ...success(), revision: `${LONGEST_REVISION}a` }],
    ['a numeric revision', { ...success(), revision: 1 }],
    ['a missing revision', { data: supportFor(REVISION), ok: true, requestFingerprint: fingerprintFor(REVISION) }],
    [
      'a missing status',
      { data: supportFor(REVISION), requestFingerprint: fingerprintFor(REVISION), revision: REVISION },
    ],
    ['a status that is not a boolean', { ...success(), ok: 'true' }],
    ['a success with an extra key', { ...success(), extra: true }],
    ['a success with an error instead of data', { ...failure(), ok: true }],
    ['a success without data', { ok: true, requestFingerprint: fingerprintFor(REVISION), revision: REVISION }],
    ['a success whose data is null', { ...success(), data: null }],
    ['a success whose data is a list', { ...success(), data: [] }],
    ['a success whose data is a string', { ...success(), data: 'data' }],
    ['a success with an accessor', { ...success(), data: accessorRecord('secret', 'value') }],
    ['a success with a non-finite number', { ...success(), extra: Number.POSITIVE_INFINITY }],
    ['null', null],
    ['a list', []],
    ['a string', 'success'],
    ['a query failure', failure()],
    ['an expired revision', failure('Revision expired.', 'RevisionExpired')],
    ['a failure with a message of 10,000 characters', failure('m'.repeat(10_000))],
    ['a failure with an empty message', failure('')],
    ['a failure with a whitespace-only message', failure(' ')],
    ['a failure with a numeric message', { ...failure(), error: { ...failure().error, message: 1 } }],
    ['a failure without a message', { ...failure(), error: { revision: REVISION, tag: 'QueryFailed' } }],
    ['a failure with an unknown tag', failure('Query failed.', 'Unavailable')],
    ['a failure naming another revision', { ...failure(), error: { ...failure().error, revision: 'revision-b' } }],
    ['a failure with an extra key', { ...failure(), extra: true }],
    ['a failure with data', { ...failure(), data: {} }],
    ['a failure whose error is null', { ...failure(), error: null }],
    ['a failure whose error is a string', { ...failure(), error: 'failed' }],
    ['a failure whose error has an extra key', { ...failure(), error: { ...failure().error, extra: true } }],
  ];

  for (const [name, value] of supportTable) {
    test(`support: ${name}`, () => {
      const revision = requestRevisionOf(value);
      expect(
        browserAccepts((served, at) => parseFocusedSupportServerResult(served, { revision: at }), value, revision),
      ).toBe(standardOutcome(supportSchema, value).ok);
    });
  }

  const overviewRequestAt = (revision: string): FocusedOverviewRequest => ({
    includeAdvanced: false,
    query: {
      filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
      range: { from: null, to: null },
      revision,
    },
    timeline: { dimension: 'provider', granularity: 'day' },
  });
  const kinds = [
    {
      bytes: MAX_SERVED_BOOTSTRAP_BYTES,
      fingerprint: fingerprintFor(REVISION),
      name: 'support',
      parse: (served: unknown, revision: string) => parseFocusedSupportServerResult(served, { revision }),
      schema: supportSchema,
    },
    {
      bytes: MAX_OVERVIEW_REFRESH_BYTES,
      fingerprint: focusedOverviewFingerprint(overviewRequestAt(REVISION)),
      name: 'overview',
      parse: (served: unknown, revision: string) =>
        parseFocusedOverviewServerResult(served, overviewRequestAt(revision)),
      schema: reportContract.report.focusedOverview['~orpc'].outputSchema as StandardSchemaLike,
    },
    {
      bytes: MAX_BREAKDOWN_REFRESH_BYTES,
      fingerprint: focusedBreakdownFingerprint({ query: overviewRequestAt(REVISION).query }),
      name: 'breakdown',
      parse: (served: unknown, revision: string) =>
        parseFocusedBreakdownServerResult(served, { query: overviewRequestAt(revision).query }),
      schema: reportContract.report.focusedBreakdown['~orpc'].outputSchema as StandardSchemaLike,
    },
  ] as const;
  for (const kind of kinds) {
    for (const [offset, expected] of [
      [0, true],
      [1, false],
    ] as const) {
      test(`${kind.name}: a failure ${offset === 0 ? 'exactly at' : 'one byte over'} its byte bound, in UTF-8 bytes`, () => {
        const value = failureOfBytes(kind.bytes + offset, kind.fingerprint);
        const contract = standardOutcome(kind.schema, value).ok;
        expect(contract).toBe(expected);
        expect(browserAccepts(kind.parse, value, REVISION)).toBe(contract);
      });
    }
  }
});
