import { describe, expect, test } from 'bun:test';
import * as Result from 'effect/Result';
import { decodeOwned } from './schema-boundary';
import {
  CollectionSourceIdSchema,
  chooseNewestSourceControlSnapshot,
  collectionSourceDefinitions,
  collectionSourceIds,
  enabledSessionHarnessKeys,
  getCollectionSourceDefinition,
  isCollectionSourceId,
  isSourcePolicyOverrides,
  parseReportPublishedEvent,
  parseSourceControlCommand,
  parseSourceControlCommandResponse,
  parseSourceControlSnapshot,
  providerUsageSourceIds,
  resolveSourceEnabled,
  SourceControlCommandResponseSchema,
  SourceControlCommandSchema,
  sanitizeSourceWarningCode,
  sanitizeSourceWarningCodes,
  sourceControlBounds,
  updateSourcePolicyOverrides,
} from './source-control';

const warningCodePattern = /^[a-zA-Z0-9._-]+$/;

const snapshot = (generation = 1) => ({
  generatedAt: '2026-07-16T10:00:00.000Z',
  generation,
  instanceId: 'instance-a',
  publication: {
    acknowledgedRequestGeneration: 1,
    dirty: false,
    dirtyGeneration: 1,
    lastOutcome: 'success',
    lastPublishedAt: '2026-07-16T10:00:00.000Z',
    pendingDemand: false,
    publishedGeneration: 1,
    queued: false,
    requestedGeneration: 1,
    revision: 'revision-1',
    rtkCompletedGeneration: 1,
    rtkRequiredGeneration: 1,
    running: false,
  },
  queueDepth: 0,
  runningCount: 0,
  sources: collectionSourceDefinitions.map((definition) => ({
    availability: 'detected',
    cadenceMs: definition.cadenceMs,
    id: definition.id,
    label: definition.label,
    lastOutcome: 'success',
    lifecycle: 'scheduled',
    policy: 'enabled',
    reason: { code: 'none' },
    warnings: [],
  })),
});

describe('collection source contracts', () => {
  test('defines every stable source exactly once with the agreed defaults', () => {
    expect(collectionSourceDefinitions.map(({ id }) => id)).toEqual([...collectionSourceIds]);
    expect(new Set(collectionSourceIds).size).toBe(collectionSourceIds.length);
    // The Desktop registry feeds the fact producers' inputs, so it precedes them: startup runs are
    // serialized in catalogue order and the producers' first run must already see its rows.
    const position = (id: (typeof collectionSourceIds)[number]) => collectionSourceIds.indexOf(id);
    for (const fed of ['executors.capabilities', 'checkouts.status', 'github.pull-requests', 'jira.issues'] as const) {
      expect(position('claude.desktop-sessions')).toBeLessThan(position(fed));
    }
    // Provider quota is polled against a remote allowance, so it runs on a slower cadence than the
    // local-file sources; everything else reads the filesystem every minute.
    expect(
      collectionSourceDefinitions
        .filter(({ group }) => group === 'provider-usage')
        .every(({ cadenceMs }) => cadenceMs === 300_000),
    ).toBe(true);
    // Executor capabilities spawn harness CLIs for metadata, so they poll every fifteen minutes; the
    // fact producers spawn one process per checkout or pull request, so they poll more slowly still.
    expect(collectionSourceDefinitions.find(({ id }) => id === 'checkouts.status')?.cadenceMs).toBe(300_000);
    expect(collectionSourceDefinitions.find(({ id }) => id === 'github.pull-requests')?.cadenceMs).toBe(600_000);
    expect(collectionSourceDefinitions.find(({ id }) => id === 'jira.issues')?.cadenceMs).toBe(120_000);
    expect(
      collectionSourceDefinitions
        .filter(
          ({ group, id }) =>
            group !== 'provider-usage' &&
            id !== 'executors.capabilities' &&
            id !== 'checkouts.status' &&
            id !== 'github.pull-requests' &&
            id !== 'jira.issues',
        )
        .every(({ cadenceMs }) => cadenceMs === 60_000),
    ).toBe(true);
    expect(getCollectionSourceDefinition('executors.capabilities').cadenceMs).toBe(900_000);
  });

  test('enables every source by default', () => {
    expect(collectionSourceDefinitions.every(({ defaultEnabled }) => defaultEnabled)).toBe(true);
  });

  test('derives the enabled session harness roster from catalogue policy', () => {
    expect(enabledSessionHarnessKeys()).toEqual(['claude', 'codex', 'opencode', 'cursor']);
    expect(
      enabledSessionHarnessKeys({
        'codex.sessions': { enabled: false },
        'opencode.sessions': { enabled: false },
        // Non-session policy never changes the harness roster.
        'rtk.savings': { enabled: false },
      }),
    ).toEqual(['claude', 'cursor']);
  });

  test('derives the provider-usage group rather than naming one source', () => {
    // A quota refresh means "refresh the providers". Hardcoding a single id is what made the second
    // provider invisible to the CLI and to the on-demand refresh.
    expect(providerUsageSourceIds).toEqual(['codex.usage-limits', 'claude.usage-limits', 'opencode.usage-limits']);
  });

  test('validates stable ids and strict sparse overrides', () => {
    expect(isCollectionSourceId('cursor.sessions')).toBe(true);
    expect(isCollectionSourceId('cursor.sqlite')).toBe(false);
    expect(
      isSourcePolicyOverrides({
        'codex.sessions': { enabled: false },
        'cursor.sessions': { enabled: true },
      }),
    ).toBe(true);
    expect(isSourcePolicyOverrides({ 'unknown.sessions': { enabled: false } })).toBe(false);
    expect(isSourcePolicyOverrides({ 'codex.sessions': { enabled: 'false' } })).toBe(false);
    expect(isSourcePolicyOverrides({ 'codex.sessions': { enabled: false, cadence: 1 } })).toBe(false);
  });

  test('normalizes, deduplicates, sorts, and bounds source warning codes', () => {
    const oversizedCode = `provider/${'x'.repeat(sourceControlBounds.maxWarningCodeLength * 2)}`;
    const warnings = [
      { code: 'z-warning' },
      { code: oversizedCode },
      { code: 'z-warning' },
      { code: '' },
      ...Array.from({ length: sourceControlBounds.maxWarningsPerSource }, (_, index) => ({
        code: `extra-${index}`,
      })),
    ];
    const sanitized = sanitizeSourceWarningCodes(warnings);

    expect(sanitizeSourceWarningCode('')).toBe('source-warning');
    expect(sanitized).toEqual(
      [
        ...new Set(
          warnings
            .slice(0, sourceControlBounds.maxWarningsPerSource)
            .map(({ code }) => sanitizeSourceWarningCode(code)),
        ),
      ].sort(),
    );
    expect(sanitized.length).toBeLessThanOrEqual(sourceControlBounds.maxWarningsPerSource);
    expect(
      sanitized.every(
        (code) => code.length <= sourceControlBounds.maxWarningCodeLength && warningCodePattern.test(code),
      ),
    ).toBe(true);
  });

  test('resolves defaults and removes redundant overrides', () => {
    expect(resolveSourceEnabled('codex.sessions')).toBe(true);
    const disabled = updateSourcePolicyOverrides(undefined, 'codex.sessions', false);
    expect(disabled).toEqual({ 'codex.sessions': { enabled: false } });
    expect(resolveSourceEnabled('codex.sessions', disabled)).toBe(false);
    expect(updateSourcePolicyOverrides(disabled, 'codex.sessions', true)).toBeUndefined();
    expect(updateSourcePolicyOverrides(disabled, 'codex.sessions', undefined)).toBeUndefined();
  });

  test('parses only strict commands with stable source ids', () => {
    expect(
      parseSourceControlCommand({
        command: 'set-enabled',
        enabled: false,
        sourceId: 'codex.sessions',
      }),
    ).toEqual({
      command: 'set-enabled',
      enabled: false,
      sourceId: 'codex.sessions',
    });
    expect(parseSourceControlCommand({ command: 'run-all' })).toEqual({
      command: 'run-all',
    });
    expect(() =>
      parseSourceControlCommand({
        command: 'run-now',
        sourceId: 'unknown.sessions',
      }),
    ).toThrow('known source ID');
    expect(() =>
      parseSourceControlCommand({
        command: 'detect-all',
        unexpected: true,
      }),
    ).toThrow('unknown fields');
  });

  test('strictly parses nested snapshots, command responses, publication events, and replacement', () => {
    const parsed = parseSourceControlSnapshot(snapshot());
    expect(parseSourceControlCommandResponse({ accepted: true, ok: true, snapshot: parsed }).ok).toBe(true);
    expect(
      parseReportPublishedEvent({
        instanceId: 'instance-a',
        publishedAt: '2026-07-16T10:00:00.000Z',
        revision: 'revision-1',
        sourceControlGeneration: 1,
      }).revision,
    ).toBe('revision-1');
    expect(chooseNewestSourceControlSnapshot(parsed, parseSourceControlSnapshot(snapshot(0))).generation).toBe(1);
  });

  test('rejects malformed nested and oversized source-control payloads', () => {
    expect(() =>
      parseSourceControlSnapshot({
        ...snapshot(),
        sources: [{ ...snapshot().sources[0], lifecycle: 'invented' }],
      }),
    ).toThrow('invalid');
    expect(() =>
      parseSourceControlSnapshot({
        ...snapshot(),
        sources: [{ ...snapshot().sources[0], warnings: [{ code: 'x', message: 'x'.repeat(70_000) }] }],
      }),
    ).toThrow('size limit');
    expect(() =>
      parseSourceControlCommandResponse({ accepted: true, ok: true, snapshot: { ...snapshot(), queueDepth: -1 } }),
    ).toThrow('invalid');
  });

  test('exports the schemas the contract and the control plane decode with, issues carrying paths', () => {
    const decodeSourceId = decodeOwned(CollectionSourceIdSchema);
    expect(collectionSourceIds.every((id) => Result.isSuccess(decodeSourceId(id)))).toBe(true);
    expect(Result.isFailure(decodeSourceId('cursor.commit-attribution'))).toBe(true);

    const decodeCommand = decodeOwned(SourceControlCommandSchema);
    expect(decodeCommand({ command: 'run-now', sourceId: 'rtk.savings' })).toStrictEqual(
      Result.succeed({ command: 'run-now', sourceId: 'rtk.savings' }),
    );
    expect(Result.isFailure(decodeCommand({ command: 'run-all', token: 'private' }))).toBe(true);

    const decodeResponse = decodeOwned(SourceControlCommandResponseSchema);
    expect(Result.isSuccess(decodeResponse({ accepted: 0, ok: true, snapshot: snapshot() }))).toBe(true);
    const incomplete = decodeResponse({ accepted: 0, ok: true, snapshot: { ...snapshot(), sources: [] } });
    expect(Result.isFailure(incomplete) && incomplete.failure.map(({ path }) => path)).toEqual(['snapshot.sources']);
    expect(
      Result.isSuccess(
        decodeResponse({
          error: { message: 'Unavailable.', reason: 'engine-unavailable', tag: 'SourceControlCommandError' },
          ok: false,
        }),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(
        decodeResponse({
          error: {
            message: 'Unavailable.',
            privatePath: '/private/rendezvous',
            reason: 'engine-unavailable',
            tag: 'SourceControlCommandError',
          },
          ok: false,
        }),
      ),
    ).toBe(true);
  });

  test('the response schema refuses a snapshot over its serialized bound, like the parser', () => {
    // Valid in every field, yet each warning message serializes to six bytes per character: the
    // snapshot exceeds its serialized bound while the response stays within its own.
    const complete = snapshot();
    const oversized = {
      ...complete,
      sources: complete.sources.map((source, sourceIndex) => ({
        ...source,
        warnings: Array.from({ length: sourceIndex < 4 ? 4 : 3 }, (_, index) => ({
          code: `w-${index}`,
          message: '\u0001'.repeat(240),
        })),
      })),
    };
    const oversizedBytes = new TextEncoder().encode(JSON.stringify(oversized)).byteLength;
    expect(oversizedBytes).toBeGreaterThan(sourceControlBounds.maxSnapshotBytes);
    expect(oversizedBytes).toBeLessThan(sourceControlBounds.maxSnapshotBytes + sourceControlBounds.maxEventBytes - 64);
    expect(() => parseSourceControlCommandResponse({ accepted: true, ok: true, snapshot: oversized })).toThrow(
      'Source control snapshot exceeds its size limit.',
    );
    expect(
      Result.isFailure(
        decodeOwned(SourceControlCommandResponseSchema)({ accepted: true, ok: true, snapshot: oversized }),
      ),
    ).toBe(true);
  });

  test('requires the exact canonical catalogue', () => {
    const complete = snapshot();
    expect(() => parseSourceControlSnapshot({ ...complete, sources: [] })).toThrow('invalid');
    expect(() => parseSourceControlSnapshot({ ...complete, sources: complete.sources.slice(1) })).toThrow('invalid');
    expect(() =>
      parseSourceControlSnapshot({ ...complete, sources: [...complete.sources.slice(0, -1), complete.sources[0]] }),
    ).toThrow('invalid');
    expect(() =>
      parseSourceControlSnapshot({
        ...complete,
        sources: complete.sources.map((source, index) =>
          index === 0 ? { ...source, id: 'unknown.sessions' } : source,
        ),
      }),
    ).toThrow('invalid');
  });

  test('rejects out-of-bound numbers, invalid generations, and inconsistent lifecycle counts', () => {
    const complete = snapshot();
    expect(() =>
      parseSourceControlSnapshot({
        ...complete,
        sources: complete.sources.map((source, index) =>
          index === 0 ? { ...source, inputCount: sourceControlBounds.maxCount + 1 } : source,
        ),
      }),
    ).toThrow('invalid');
    expect(() =>
      parseSourceControlSnapshot({ ...complete, queueDepth: sourceControlBounds.maxQueueDepth + 1 }),
    ).toThrow('invalid');
    expect(() =>
      parseSourceControlSnapshot({
        ...complete,
        publication: { ...complete.publication, rtkCompletedGeneration: 2 },
      }),
    ).toThrow('invalid');
    expect(() =>
      parseSourceControlSnapshot({
        ...complete,
        sources: complete.sources.map((source, index) => (index === 0 ? { ...source, lifecycle: 'running' } : source)),
      }),
    ).toThrow('invalid');
  });
});
