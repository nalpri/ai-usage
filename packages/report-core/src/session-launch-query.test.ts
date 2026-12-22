import { describe, expect, test } from 'bun:test';
import {
  MAX_SESSION_LAUNCH_QUERY_PARENTS,
  parseSessionLaunchesRequest,
  parseSessionLaunchesResult,
  SessionLaunchQueryValidationError,
} from './session-launch-query';

const request = { harnessKey: 'codex', machineId: 'machine-a', parentSourceSessionIds: ['parent-1'] };
const launch = {
  childSourceSessionId: null,
  evidence: 'codex-spawn-output',
  kind: 'spawn',
  occurredAt: '2026-06-11T08:05:00.000Z',
  parentSourceSessionId: 'parent-1',
};
const result = { incomplete: false, launches: [launch], parents: [{ complete: true, sourceSessionId: 'parent-1' }] };

describe('session launches query', () => {
  test('accepts a bounded request and an answer whose launch names no session', () => {
    expect(parseSessionLaunchesRequest(request)).toEqual({ ...request, harnessKey: 'codex' });
    expect(parseSessionLaunchesResult(result)).toMatchObject(result);
  });

  test('refuses an unknown harness, an empty or over-bound parent list and unknown fields', () => {
    for (const value of [
      { ...request, harnessKey: 'other' },
      { ...request, parentSourceSessionIds: [] },
      {
        ...request,
        parentSourceSessionIds: Array.from({ length: MAX_SESSION_LAUNCH_QUERY_PARENTS + 1 }, (_, index) => `p${index}`),
      },
      { ...request, path: '/somewhere' },
    ]) {
      expect(() => parseSessionLaunchesRequest(value)).toThrow(SessionLaunchQueryValidationError);
    }
  });

  test('refuses a launch dated by anything but a canonical instant', () => {
    expect(() =>
      parseSessionLaunchesResult({ ...result, launches: [{ ...launch, occurredAt: '2026-06-11 08:05' }] }),
    ).toThrow(SessionLaunchQueryValidationError);
  });
});
