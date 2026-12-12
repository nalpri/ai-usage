import { describe, expect, test } from 'bun:test';
import { Redacted } from 'effect';
import {
  MAX_ANNOTATION_KEYS,
  MAX_ANNOTATION_LEVELS,
  MAX_COMPLETED_HOPS,
  MAX_SERIALIZED_EVENT_BYTES,
  MAX_STRING_BYTES,
  type WideEventSnapshot,
} from './model';
import { sanitizeWideEventResource, sanitizeWideEventSnapshot, serializeWideEventSnapshot } from './sanitize';

const baseEvent = (overrides: Partial<WideEventSnapshot> = {}): WideEventSnapshot => ({
  schemaVersion: 2,
  event: 'wide-event',
  eventId: 'event-1',
  boundary: 'test.boundary',
  startedAt: '2026-07-21T00:00:00.000Z',
  emittedAt: '2026-07-21T00:00:01.000Z',
  traceId: 'trace-1',
  spanId: 'span-1',
  outcome: 'success',
  durationMs: 12,
  error: null,
  resource: {
    instanceId: 'fixture-instance',
    runtimeMode: 'test',
    serviceName: 'ai-usage',
    serviceVersion: '0.1.0-test',
    surface: 'web',
  },
  annotations: {},
  services: [],
  ...overrides,
});

describe('wide-event sanitizer', () => {
  test('keeps engine distinct from web while rejecting unknown surfaces', () => {
    expect(sanitizeWideEventResource({ ...baseEvent().resource, surface: 'engine' }).surface).toBe('engine');
    expect(sanitizeWideEventResource({ ...baseEvent().resource, surface: 'unknown-surface' }).surface).toBe('web');
  });

  test('redacts sensitive keys and Redacted values', () => {
    const result = sanitizeWideEventSnapshot(
      baseEvent({
        annotations: {
          token: 'abc',
          password: 'pw',
          authorization: 'Bearer x',
          secret: 's',
          cookie: 'c',
          safe: 'ok',
          nested: { apiToken: 'hidden', count: 1 },
          redacted: Redacted.make('hidden') as unknown as string,
        },
      }),
    );
    expect(result.value.annotations.token).toBe('[REDACTED]');
    expect(result.value.annotations.password).toBe('[REDACTED]');
    expect(result.value.annotations.authorization).toBe('[REDACTED]');
    expect(result.value.annotations.secret).toBe('[REDACTED]');
    expect(result.value.annotations.cookie).toBe('[REDACTED]');
    expect(result.value.annotations.safe).toBe('ok');
    expect(result.value.annotations.nested).toEqual({
      apiToken: '[REDACTED]',
      count: 1,
    });
    expect(result.value.annotations.redacted).toBe('[REDACTED]');
  });

  test('scrubs credential-shaped annotation strings under any key and still bounds them', () => {
    const result = sanitizeWideEventSnapshot(
      baseEvent({
        annotations: {
          header: 'Bearer abc123',
          plain: 'GET /x?page=2',
          request: 'GET /x?token=abc',
          long: 'x'.repeat(MAX_STRING_BYTES + 100),
          nested: { url: 'https://example.test/cb?access_token=abc&next=1' },
        },
      }),
    );
    expect(result.value.annotations.request).toBe('GET /x?token=[REDACTED]');
    expect(result.value.annotations.header).toBe('Bearer [REDACTED]');
    expect(result.value.annotations.plain).toBe('GET /x?page=2');
    expect(result.value.annotations.nested).toEqual({ url: 'https://example.test/cb?access_token=[REDACTED]&next=1' });
    expect(String(result.value.annotations.long).length).toBe(MAX_STRING_BYTES);
    expect(result.truncated).toBe(true);
  });

  test('handles cycles and bigint without invoking accessors', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    let getterCalls = 0;
    const hostile = {};
    Object.defineProperty(hostile, 'boom', {
      enumerable: true,
      get() {
        getterCalls += 1;
        return 'must-not-be-read';
      },
    });

    const result = sanitizeWideEventSnapshot(
      baseEvent({
        annotations: {
          cyclic: cyclic as never,
          hostile: hostile as never,
          big: 10n as never,
        },
      }),
    );

    expect(result.truncated).toBe(true);
    expect(getterCalls).toBe(0);
    const cyclicValue = result.value.annotations.cyclic as Record<string, unknown>;
    expect(cyclicValue.self).toBe('[Circular]');
    expect(result.value.annotations.hostile).toEqual({ boom: '[Unreadable]' });
    expect(result.value.annotations.big).toBe('10');
  });

  test('keeps hostile annotation containers inside the object contract', () => {
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('unreadable annotations');
        },
      },
    );
    const result = sanitizeWideEventSnapshot(
      baseEvent({
        annotations: hostile as never,
        services: [
          {
            annotations: hostile as never,
            durationMs: 1,
            name: 'hostile-hop',
            outcome: 'success',
            spanId: 'span',
            traceId: 'trace',
          },
        ],
      }),
    );

    expect(result.truncated).toBe(true);
    expect(result.value.annotations).toEqual({ observabilityTruncated: true });
    expect(result.value.services[0]?.annotations).toEqual({});
  });

  test('truncates deep annotation trees', () => {
    let deep: Record<string, unknown> = { leaf: 'x' };
    for (const _level of Array.from({ length: MAX_ANNOTATION_LEVELS + 2 })) {
      deep = { child: deep };
    }
    const result = sanitizeWideEventSnapshot(baseEvent({ annotations: { deep: deep as never } }));
    expect(result.truncated).toBe(true);
    expect(JSON.stringify(result.value.annotations)).toContain('[Truncated]');
  });

  test('truncates too many hops and marks observabilityTruncated', () => {
    const services = Array.from({ length: MAX_COMPLETED_HOPS + 5 }, (_, index) => ({
      name: `hop-${index}`,
      traceId: 't',
      spanId: `s-${index}`,
      outcome: 'success' as const,
      durationMs: 1,
    }));
    const result = sanitizeWideEventSnapshot(baseEvent({ services }));
    expect(result.truncated).toBe(true);
    expect(result.value.services.length).toBeLessThanOrEqual(MAX_COMPLETED_HOPS);
    expect(result.value.annotations.observabilityTruncated).toBe(true);
  });

  test('keeps the truncation marker inside the annotation key budget', () => {
    const annotations = Object.fromEntries(
      Array.from({ length: MAX_ANNOTATION_KEYS + 1 }, (_, index) => [`key-${index}`, index]),
    );

    const result = sanitizeWideEventSnapshot(baseEvent({ annotations }));

    expect(result.truncated).toBe(true);
    expect(result.value.annotations.observabilityTruncated).toBe(true);
    expect(Object.keys(result.value.annotations)).toHaveLength(MAX_ANNOTATION_KEYS);
  });

  test('oversized events fall back to a minimal safe snapshot', () => {
    const huge = 'x'.repeat(8 * 1024);
    const result = sanitizeWideEventSnapshot(
      baseEvent({
        annotations: { payload: huge },
        services: Array.from({ length: 80 }, (_, index) => ({
          name: `hop-${index}`,
          traceId: 't',
          spanId: `s-${index}`,
          outcome: 'success' as const,
          durationMs: 1,
          annotations: { payload: huge },
        })),
      }),
    );
    expect(result.truncated).toBe(true);
    expect(result.value.annotations.observabilityTruncated).toBe(true);
    expect(serializeWideEventSnapshot(result.value).length).toBeLessThan(MAX_SERIALIZED_EVENT_BYTES);
    expect(result.value.eventId).toBe('event-1');
    expect(result.value.boundary).toBe('test.boundary');
  });

  test('public error messages are bounded', () => {
    const result = sanitizeWideEventSnapshot(
      baseEvent({
        outcome: 'failure',
        error: {
          tag: 'ProviderQuotaRefreshAborted',
          message: 'm'.repeat(4096),
        },
      }),
    );
    expect(result.value.error?.message?.length).toBeLessThanOrEqual(1024);
  });

  test('keeps a closed-vocabulary error operation and drops one shaped like a path or free text', () => {
    const operationOf = (operation: string) =>
      sanitizeWideEventSnapshot(baseEvent({ error: { code: 'ENOENT', operation, tag: 'LocalHistoryError' } })).value
        .error;

    expect(operationOf('readLines')).toEqual({ code: 'ENOENT', operation: 'readLines', tag: 'LocalHistoryError' });
    expect(operationOf('sqlite.all')).toMatchObject({ operation: 'sqlite.all' });
    expect(operationOf('publish-served-report')).toMatchObject({ operation: 'publish-served-report' });
    for (const rejected of ['/tmp/x', 'read lines', 'SELECT * FROM rows', "it's", '', `a${'b'.repeat(64)}`]) {
      const error = operationOf(rejected);
      expect(error).toEqual({ code: 'ENOENT', tag: 'LocalHistoryError' });
      expect(JSON.stringify(error)).not.toContain(rejected === '' ? '"operation"' : rejected);
    }
  });

  test('scrubs credential-shaped public messages and bounds hostile resources', () => {
    const result = sanitizeWideEventSnapshot(
      baseEvent({
        error: {
          message: 'Prefix Bearer private-token and Basic dXNlcjpwYXNz at https://fixture.invalid?api_key=private-key',
          tag: 'CliArgumentError',
        },
        resource: {
          instanceId: `instance-${'x'.repeat(8192)}`,
          runtimeMode: 'invalid' as never,
          serviceName: 'hostile' as never,
          serviceVersion: 'Bearer resource-secret',
          surface: 'invalid' as never,
        },
      }),
    );

    const serialized = serializeWideEventSnapshot(result.value);
    expect(serialized).not.toContain('private-token');
    expect(serialized).not.toContain('private-key');
    expect(serialized).not.toContain('resource-secret');
    expect(result.value.error?.message).toContain('Prefix Bearer [REDACTED]');
    expect(result.value.resource).toMatchObject({
      runtimeMode: 'unknown',
      serviceName: 'ai-usage',
      surface: 'web',
    });
    expect(result.value.resource.instanceId.length).toBeLessThanOrEqual(4096);
  });

  test('marks truncated hop identity strings at the root', () => {
    const result = sanitizeWideEventSnapshot(
      baseEvent({
        services: [
          {
            durationMs: 1,
            name: 'n'.repeat(8 * 1024),
            outcome: 'success',
            spanId: 's'.repeat(8 * 1024),
            traceId: 't'.repeat(8 * 1024),
          },
        ],
      }),
    );

    expect(result.truncated).toBe(true);
    expect(result.value.annotations.observabilityTruncated).toBe(true);
    expect(result.value.services[0]?.name.length).toBeLessThanOrEqual(4096);
    expect(result.value.services[0]?.spanId.length).toBeLessThanOrEqual(4096);
    expect(result.value.services[0]?.traceId.length).toBeLessThanOrEqual(4096);
  });

  test('bounds root identity strings even in the minimal fallback snapshot', () => {
    const oversizedIdentity = 'x'.repeat(MAX_SERIALIZED_EVENT_BYTES);
    const result = sanitizeWideEventSnapshot(
      baseEvent({
        boundary: oversizedIdentity,
        eventId: oversizedIdentity,
        spanId: oversizedIdentity,
        traceId: oversizedIdentity,
      }),
    );

    expect(result.truncated).toBe(true);
    expect(result.value.annotations.observabilityTruncated).toBe(true);
    expect(result.value.boundary.length).toBeLessThanOrEqual(4096);
    expect(result.value.eventId.length).toBeLessThanOrEqual(4096);
    expect(new TextEncoder().encode(serializeWideEventSnapshot(result.value)).byteLength).toBeLessThanOrEqual(
      MAX_SERIALIZED_EVENT_BYTES,
    );
  });
});
