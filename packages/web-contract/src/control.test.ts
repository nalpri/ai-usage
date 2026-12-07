import { describe, expect, test } from 'bun:test';
import {
  collectionSourceDefinitions,
  parseSourceControlCommandResponse,
  SourceControlCommandResponseSchema,
  SourceControlCommandSchema,
  sourceControlBounds,
} from '@ai-usage/report-core/source-control';
import {
  controlContract,
  sourceControlCommandResponseSchema,
  sourceControlCommandSchema,
  sourceControlCommandTransport,
  sourceControlSseTransport,
} from './control';
import { standardValidate } from './test-fixtures/standard-schema';

const FORBIDDEN_RPC_VALUE_PATTERN = /event|stream|bytes|file/i;

describe('control transport contract', () => {
  test('keeps SSE and commands explicit with frozen trust, CSRF, body, and abort policies', () => {
    expect(sourceControlSseTransport).toEqual({
      abort: 'request-signal',
      body: 'none',
      csrf: 'not-required',
      id: 'source-control-sse',
      method: 'GET',
      path: '/api/source-control',
      queryOwnership: 'none',
      response: 'bounded-sse-events',
      trustedLocal: 'required',
    });
    expect(sourceControlCommandTransport).toEqual({
      abort: 'request-signal',
      body: 'json-4kib',
      csrf: 'required',
      id: 'source-control-command',
      method: 'POST',
      path: '/api/source-control/command',
      queryOwnership: 'none',
      response: 'bounded-json',
      trustedLocal: 'required',
    });
    expect(controlContract).toEqual({});
  });

  test('uses the authoritative closed command and response parsers', () => {
    expect(standardValidate(sourceControlCommandSchema, { command: 'run-all' }).ok).toBe(true);
    expect(standardValidate(sourceControlCommandSchema, { command: 'run-all', token: 'private' }).ok).toBe(false);
    expect(
      standardValidate(sourceControlCommandResponseSchema, {
        error: { message: 'Unavailable.', reason: 'engine-unavailable', tag: 'SourceControlCommandError' },
        ok: false,
      }).ok,
    ).toBe(true);
    expect(
      standardValidate(sourceControlCommandResponseSchema, {
        error: {
          message: 'Unavailable.',
          privatePath: '/private/rendezvous',
          reason: 'engine-unavailable',
          tag: 'SourceControlCommandError',
        },
        ok: false,
      }).ok,
    ).toBe(false);
  });

  test('validates the whole response, nested snapshot and size bounds included', () => {
    const snapshot = {
      generatedAt: '2026-07-16T10:00:00.000Z',
      generation: 1,
      instanceId: 'instance-a',
      publication: {
        acknowledgedRequestGeneration: 1,
        dirty: false,
        dirtyGeneration: 1,
        lastOutcome: 'success',
        pendingDemand: false,
        publishedGeneration: 1,
        queued: false,
        requestedGeneration: 1,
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
    };
    expect(standardValidate(sourceControlCommandResponseSchema, { accepted: 2, ok: true, snapshot }).ok).toBe(true);
    expect(standardValidate(sourceControlCommandResponseSchema, { accepted: true, ok: true }).ok).toBe(false);
    expect(
      standardValidate(sourceControlCommandResponseSchema, {
        accepted: true,
        ok: true,
        snapshot: { ...snapshot, sources: snapshot.sources.slice(1) },
      }),
    ).toStrictEqual({ ok: false, paths: ['snapshot.sources'] });
    // Valid in every field, yet each warning message serializes to six bytes per character: the
    // snapshot exceeds its serialized bound (the response stays within its own), which the response
    // schema enforces like the parser.
    const oversized = {
      ...snapshot,
      sources: snapshot.sources.map((source, sourceIndex) => ({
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
      standardValidate(sourceControlCommandResponseSchema, { accepted: true, ok: true, snapshot: oversized }).ok,
    ).toBe(false);
  });

  test('wraps copies, leaving the report-core schemas without a Standard Schema interface', () => {
    expect('~standard' in sourceControlCommandSchema).toBe(true);
    expect('~standard' in SourceControlCommandSchema).toBe(false);
    expect('~standard' in SourceControlCommandResponseSchema).toBe(false);
  });

  test('does not model streams or command bytes as RPC values', () => {
    expect(JSON.stringify(controlContract)).not.toMatch(FORBIDDEN_RPC_VALUE_PATTERN);
  });
});
