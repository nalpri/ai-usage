import { describe, expect, test } from 'bun:test';
import type { DelegationCancelOutput, DelegationJobsOutput } from '@ai-usage/web-contract/delegation';
import { ORPCError } from '@orpc/client';
import { SYNTHETIC_DELEGATION_SETTINGS } from '../features/delegation/delegation-synthetic';
import { isExpectedPrefetchFailure } from '../features/shell/prefetch-errors';
import {
  createDelegationClient,
  type DelegationErrorTag,
  DelegationReadError,
  type DelegationRpcTransport,
} from './delegation-client';

const JOB_ID = '0f2c2b0e-6b1a-4c3e-9f1d-2a7b8c9d0e1f';
const jobsOutput: DelegationJobsOutput = { jobs: [], omitted: 0, skipped: 0 };
const cancelOutput: DelegationCancelOutput = { jobId: JOB_ID, result: 'cancelling', state: 'running' };

const rejecting = (error: unknown): DelegationRpcTransport => ({
  cancel: () => Promise.reject(error),
  job: () => Promise.reject(error),
  jobs: () => Promise.reject(error),
  recordAcceptance: () => Promise.reject(error),
  saveSettings: () => Promise.reject(error),
  settings: () => Promise.reject(error),
  simulate: () => Promise.reject(error),
});

describe('Delegation browser client', () => {
  test('validates the answers and forwards inputs and the caller signal', async () => {
    const controller = new AbortController();
    const calls: unknown[] = [];
    const client = createDelegationClient({
      ...rejecting(new Error('not part of this test')),
      cancel: (input, options) => {
        calls.push(['cancel', input, options?.signal]);
        return Promise.resolve(cancelOutput);
      },
      jobs: (input, options) => {
        calls.push(['jobs', input, options?.signal]);
        return Promise.resolve(jobsOutput);
      },
      settings: (input, options) => {
        calls.push(['settings', input, options?.signal]);
        return Promise.resolve({} as never);
      },
    });
    expect(await client.jobs({ limit: 20 }, { signal: controller.signal })).toEqual(jobsOutput);
    expect(await client.cancel({ jobId: JOB_ID }, { signal: controller.signal })).toEqual({
      data: cancelOutput,
      ok: true,
    });
    // An answer the contract refuses is unavailable, never rendered.
    await expect(client.settings({ signal: controller.signal })).rejects.toMatchObject({
      message: 'Delegation settings are unavailable.',
      tag: 'Unavailable',
    });
    expect(calls).toEqual([
      ['jobs', { limit: 20 }, controller.signal],
      ['cancel', { jobId: JOB_ID }, controller.signal],
      ['settings', {}, controller.signal],
    ]);
  });

  test('keeps a defined error with its tag, revision, issues and reason', async () => {
    const conflict = createDelegationClient(
      rejecting(
        new ORPCError('Conflict', {
          data: { reason: 'revision-conflict', revision: 'c'.repeat(16) },
          defined: true,
          message: 'Changed on disk.',
          status: 409,
        }),
      ),
    );
    expect(await conflict.saveSettings({ delegation: {}, expectedRevision: 'a'.repeat(16) })).toEqual({
      error: { message: 'Changed on disk.', reason: 'revision-conflict', revision: 'c'.repeat(16), tag: 'Conflict' },
      ok: false,
    });
    const invalid = createDelegationClient(
      rejecting(
        new ORPCError('InvalidInput', {
          data: {
            issues: [{ path: 'delegation.rules[0].id', reason: 'must be a slug' }, { bogus: true }],
            reason: 'invalid-configuration',
          },
          defined: true,
          message: 'Refused.',
          status: 422,
        }),
      ),
    );
    expect(await invalid.saveSettings({ delegation: {}, expectedRevision: 'a'.repeat(16) })).toEqual({
      error: {
        issues: [{ path: 'delegation.rules[0].id', reason: 'must be a slug' }],
        message: 'Refused.',
        reason: 'invalid-configuration',
        tag: 'InvalidInput',
      },
      ok: false,
    });
    const missing = createDelegationClient(
      rejecting(
        new ORPCError('Unavailable', {
          data: { reason: 'job-not-found' },
          defined: true,
          message: 'No delegation job has this id.',
          status: 503,
        }),
      ),
    );
    expect(await missing.job({ jobId: JOB_ID })).toEqual({
      error: { message: 'No delegation job has this id.', reason: 'job-not-found', tag: 'Unavailable' },
      ok: false,
    });
    const demo = createDelegationClient(
      rejecting(new ORPCError('ForbiddenDemo', { defined: true, message: 'Demo mode.', status: 403 })),
    );
    expect(await demo.job({ jobId: JOB_ID })).toEqual({
      error: { message: 'Demo mode.', tag: 'ForbiddenDemo' },
      ok: false,
    });
  });

  test('maps anything else to Unavailable with fixed text and never leaks a server detail', async () => {
    const privatePath = '/private/store.sqlite';
    const client = createDelegationClient(rejecting(new Error(`engine at ${privatePath}`)));
    const outcomes = await Promise.all([
      client.job({ jobId: JOB_ID }),
      client.saveSettings({ delegation: {}, expectedRevision: 'a'.repeat(16) }),
      client.simulate({ checkoutPath: '/x', scope: { commit: 'HEAD', kind: 'commit' }, taskCategory: 'tests' }),
      client.cancel({ jobId: JOB_ID }),
      client.recordAcceptance({ jobId: JOB_ID, verdict: 'accepted' }),
    ]);
    for (const outcome of outcomes) {
      expect(outcome).toMatchObject({ error: { tag: 'Unavailable' }, ok: false });
      expect(JSON.stringify(outcome)).not.toContain(privatePath);
    }
    // An undefined oRPC error (a 500 the server did not type) is not trusted either.
    const untyped = createDelegationClient(
      rejecting(new ORPCError('Conflict', { defined: false, message: `at ${privatePath}`, status: 500 })),
    );
    expect(await untyped.job({ jobId: JOB_ID })).toEqual({
      error: { message: 'The delegation job is unavailable.', tag: 'Unavailable' },
      ok: false,
    });
  });

  test('re-throws cancellation instead of reporting it as unavailable', async () => {
    const controller = new AbortController();
    controller.abort();
    const client = createDelegationClient({
      ...rejecting(new Error('not part of this test')),
      jobs: () => Promise.resolve(jobsOutput),
    });
    await expect(client.jobs({}, { signal: controller.signal })).rejects.toThrow();
    await expect(client.cancel({ jobId: JOB_ID }, { signal: controller.signal })).rejects.toThrow();
  });

  describe('settings read', () => {
    const settingsAnswer = (value: unknown): DelegationRpcTransport => ({
      ...rejecting(new Error('not part of this test')),
      settings: () => Promise.resolve(value as never),
    });
    const settingsFailure = async (error: unknown): Promise<DelegationReadError> => {
      const rejection = await createDelegationClient(rejecting(error))
        .settings()
        .then(
          () => null,
          (cause: unknown) => cause,
        );
      if (!(rejection instanceof DelegationReadError)) {
        throw new Error(`expected a settings read error, got ${String(rejection)}`);
      }
      return rejection;
    };

    test('answers the view itself', async () => {
      expect(await createDelegationClient(settingsAnswer(SYNTHETIC_DELEGATION_SETTINGS)).settings()).toEqual(
        SYNTHETIC_DELEGATION_SETTINGS,
      );
    });

    test('rejects a defined error with its tag, the server message and its reason', async () => {
      const cases: readonly [DelegationErrorTag, number, string, string][] = [
        ['Unavailable', 500, 'Delegation settings could not be read safely.', 'delegation-settings-unavailable'],
        ['IncompatibleStore', 409, 'The local store is older than this build.', 'incompatible-store'],
        ['ForbiddenDemo', 403, 'Demo mode.', 'demo-read-only'],
      ];
      for (const [tag, status, message, reason] of cases) {
        const failure = await settingsFailure(new ORPCError(tag, { data: { reason }, defined: true, message, status }));
        expect({ message: failure.message, reason: failure.reason, tag: failure.tag }).toEqual({
          message,
          reason,
          tag,
        });
        // Query and the shell judge it as the oRPC failure it stands for: an expected availability failure.
        expect(isExpectedPrefetchFailure(failure)).toBe(true);
      }
    });

    test("rejects anything else with today's fallback text, never a server detail", async () => {
      const privatePath = '/private/store.sqlite';
      const failures = [
        await settingsFailure(
          new ORPCError('Unavailable', { defined: false, message: `at ${privatePath}`, status: 500 }),
        ),
        await settingsFailure(new TypeError('Failed to fetch')),
        await createDelegationClient(settingsAnswer({ revision: privatePath }))
          .settings()
          .then(
            () => null,
            (cause: unknown) => cause,
          ),
      ];
      for (const failure of failures) {
        expect(failure).toBeInstanceOf(DelegationReadError);
        expect(failure).toMatchObject({ message: 'Delegation settings are unavailable.', tag: 'Unavailable' });
        expect((failure as DelegationReadError).reason).toBeUndefined();
        expect((failure as Error).message).not.toContain(privatePath);
      }
    });

    test('keeps a defect observable behind the fallback text, and a transport failure expected', async () => {
      const refusedAnswer = await createDelegationClient(settingsAnswer({ garbage: true }))
        .settings()
        .then(
          () => null,
          (cause: unknown) => cause,
        );
      const defects = [
        refusedAnswer,
        await settingsFailure(new ORPCError('INTERNAL_SERVER_ERROR', { defined: false, status: 500 })),
        await settingsFailure(new ORPCError('BAD_REQUEST', { defined: false, status: 400 })),
        await settingsFailure(new RangeError('bug')),
      ];
      for (const defect of defects) {
        expect(defect).toBeInstanceOf(DelegationReadError);
        expect(defect).toMatchObject({ message: 'Delegation settings are unavailable.', tag: 'Unavailable' });
        // The shell reports it (a failed Retry, a failed navigation prefetch) instead of hiding it.
        expect(isExpectedPrefetchFailure(defect)).toBe(false);
      }
      const transportFailures = [
        await settingsFailure(new TypeError('Failed to fetch')),
        await settingsFailure(new ORPCError('SERVICE_UNAVAILABLE', { defined: false, status: 503 })),
      ];
      for (const failure of transportFailures) {
        expect(failure).toMatchObject({ message: 'Delegation settings are unavailable.', tag: 'Unavailable' });
        expect(isExpectedPrefetchFailure(failure)).toBe(true);
      }
    });

    test('re-throws an abort instead of reporting it as unavailable', async () => {
      const controller = new AbortController();
      controller.abort();
      const settled = await createDelegationClient(settingsAnswer(SYNTHETIC_DELEGATION_SETTINGS))
        .settings({ signal: controller.signal })
        .then(
          () => null,
          (cause: unknown) => cause,
        );
      expect(settled).not.toBeInstanceOf(DelegationReadError);
      expect((settled as Error).name).toBe('AbortError');
      // An abort the transport raises (the signal was not the caller's) is still an abort.
      const transportAbort = await createDelegationClient(
        rejecting(new DOMException('The operation was aborted.', 'AbortError')),
      )
        .settings()
        .then(
          () => null,
          (cause: unknown) => cause,
        );
      expect(transportAbort).not.toBeInstanceOf(DelegationReadError);
      expect((transportAbort as Error).name).toBe('AbortError');
    });
  });

  describe('jobs read', () => {
    const JOBS_FALLBACK = 'Delegation jobs are unavailable.';
    const settledJobs = (transport: DelegationRpcTransport, options?: { signal: AbortSignal }): Promise<unknown> =>
      createDelegationClient(transport)
        .jobs({ limit: 20 }, options)
        .then(
          () => null,
          (cause: unknown) => cause,
        );
    const jobsAnswer = (value: unknown): DelegationRpcTransport => ({
      ...rejecting(new Error('not part of this test')),
      jobs: () => Promise.resolve(value as never),
    });
    const jobsFailure = async (error: unknown): Promise<DelegationReadError> => {
      const rejection = await settledJobs(rejecting(error));
      if (!(rejection instanceof DelegationReadError)) {
        throw new Error(`expected a delegation read error, got ${String(rejection)}`);
      }
      return rejection;
    };

    test('answers the output itself', async () => {
      expect(await createDelegationClient(jobsAnswer(jobsOutput)).jobs({ limit: 20 })).toEqual(jobsOutput);
    });

    test('rejects a defined error with its tag, the server message and its reason', async () => {
      // The three codes the contract declares for the jobs read, plus one the client accepts from any read.
      const cases: readonly [DelegationErrorTag, number, string, string][] = [
        ['Unavailable', 503, 'Delegation jobs could not be read safely.', 'delegation-jobs-unavailable'],
        ['IncompatibleStore', 409, 'The local store is older than this build.', 'incompatible-store'],
        ['ForbiddenDemo', 403, 'Demo mode.', 'demo-read-only'],
        ['EngineUnavailable', 503, 'The usage engine is not running.', 'engine-unavailable'],
      ];
      for (const [tag, status, message, reason] of cases) {
        const failure = await jobsFailure(new ORPCError(tag, { data: { reason }, defined: true, message, status }));
        expect({ message: failure.message, reason: failure.reason, tag: failure.tag }).toEqual({
          message,
          reason,
          tag,
        });
        expect(isExpectedPrefetchFailure(failure)).toBe(true);
      }
    });

    test("rejects anything else with today's fallback text, judged as the settings fallback is", async () => {
      const privatePath = '/private/store.sqlite';
      const causes: readonly [string, unknown, boolean][] = [
        // Undefined oRPC errors: an untyped 500 whose code the classifier lists, an internal error, a bad request.
        [
          'an undefined Unavailable',
          new ORPCError('Unavailable', { defined: false, message: `at ${privatePath}`, status: 500 }),
          true,
        ],
        ['an undefined internal error', new ORPCError('INTERNAL_SERVER_ERROR', { defined: false, status: 500 }), false],
        ['an undefined bad request', new ORPCError('BAD_REQUEST', { defined: false, status: 400 }), false],
        // Transport failures stay expected.
        ['a network failure', new TypeError('Failed to fetch'), true],
        ['a gateway status', new ORPCError('SERVICE_UNAVAILABLE', { defined: false, status: 503 }), true],
        // A client bug stays a reported defect behind the fixed text.
        ['a client bug', new RangeError(`bug at ${privatePath}`), false],
      ];
      for (const [name, cause, expected] of causes) {
        const failure = await jobsFailure(cause);
        expect({ name, message: failure.message, reason: failure.reason, tag: failure.tag }).toEqual({
          name,
          message: JOBS_FALLBACK,
          reason: undefined,
          tag: 'Unavailable',
        });
        expect(failure.message).not.toContain(privatePath);
        const settingsJudgement = await createDelegationClient(rejecting(cause))
          .settings()
          .then(
            () => null,
            (rejection: unknown) => isExpectedPrefetchFailure(rejection),
          );
        expect({ name, expected: isExpectedPrefetchFailure(failure) }).toEqual({ name, expected });
        expect({ name, sameAsSettings: isExpectedPrefetchFailure(failure) === settingsJudgement }).toEqual({
          name,
          sameAsSettings: true,
        });
      }
      // An answer the contract refuses is a defect too, never rendered.
      const refused = await settledJobs(jobsAnswer({ revision: privatePath }));
      expect(refused).toBeInstanceOf(DelegationReadError);
      expect(refused).toMatchObject({ message: JOBS_FALLBACK, tag: 'Unavailable' });
      expect(isExpectedPrefetchFailure(refused)).toBe(false);
    });

    test('re-throws an abort as itself', async () => {
      const controller = new AbortController();
      controller.abort();
      const callerAbort = await settledJobs(jobsAnswer(jobsOutput), { signal: controller.signal });
      expect(callerAbort).not.toBeInstanceOf(DelegationReadError);
      expect((callerAbort as Error).name).toBe('AbortError');
      const transportAbort = await settledJobs(rejecting(new DOMException('The operation was aborted.', 'AbortError')));
      expect(transportAbort).not.toBeInstanceOf(DelegationReadError);
      expect((transportAbort as Error).name).toBe('AbortError');
    });
  });
});
