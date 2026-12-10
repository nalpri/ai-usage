import { describe, expect, test } from 'bun:test';
import type { ReviewCandidate, ReviewRecommendation } from '@ai-usage/report-core/work-routing';
import type {
  WorkAttemptsListOutput,
  WorkAttemptsReleaseOutput,
  WorkAttemptWire,
} from '@ai-usage/web-contract/work-attempts';
import { ORPCError } from '@orpc/client';
import { WorkRequestError } from '../../../rpc/work-attempts-client';
import {
  attemptProgressLabel,
  canRequestStop,
  checkoutOriginLabel,
  commandOutcome,
  formatDurationSeconds,
  guaranteeSummary,
  launchGate,
  liveAttemptOf,
  releaseOutcomeText,
  reservationNotice,
  reviewAttemptStateLabel,
  scopeSummary,
  shortAttemptId,
  startReviewLabel,
  stopOutcomeText,
  workRequestFailure,
} from './work-attempts-model';

const chosen = { harness: 'claude-code', id: 'declared:["m","claude-code","a"]' } as ReviewCandidate;
const real: ReviewRecommendation = { candidateId: chosen.id, kind: 'real', missing: null };
const attempt = (state: WorkAttemptWire['state']): WorkAttemptWire =>
  ({ attemptId: `attempt-${state}`, state }) as WorkAttemptWire;
const list = (attempts: WorkAttemptWire[], target: WorkAttemptsListOutput['target']): WorkAttemptsListOutput => ({
  attempts,
  generatedAt: '2026-10-22T10:05:00.000Z',
  skipped: 0,
  target,
  truncated: false,
  unreadable: [],
});
const admitted = {
  admitted: true,
  checkoutOrigin: 'desktop-cwd' as const,
  checkoutPath: '/home/operator/src/ai-usage',
  harness: 'claude',
  sourceSessionId: 's',
};

describe('launch gate', () => {
  test('offers the chosen qualified Codex model and keeps stop acknowledgement distinct from confirmation', () => {
    const codex = {
      ...chosen,
      harness: 'codex',
      model: 'gpt-5.3-codex',
      identity: { state: 'confirmed' },
    } as ReviewCandidate;
    expect(
      launchGate({
        attempts: list([], admitted),
        attemptsPending: false,
        chosen: codex,
        recommendation: real,
        reviewTargetsDeclared: 1,
      }).kind,
    ).toBe('open');
    expect(startReviewLabel('codex')).toBe('Start read-only review (Codex)');
    const running = {
      ...attempt('running'),
      executorHarness: 'codex',
      stopRequestedAt: null,
      stopConfirmedAt: null,
    } as WorkAttemptWire;
    expect(canRequestStop(running)).toBe(true);
    const requested = { ...running, stopRequestedAt: '2026-10-22T10:04:00.000Z' };
    expect(canRequestStop(requested)).toBe(false);
    expect(attemptProgressLabel(requested)).toContain('awaiting native confirmation');
    expect(attemptProgressLabel({ ...requested, state: 'lost' })).toContain('contact lost');
    expect(
      attemptProgressLabel({ ...requested, state: 'finished', stopConfirmedAt: '2026-10-22T10:05:00.000Z' }),
    ).toContain('native turn confirmed');
    expect(canRequestStop({ ...running, state: 'lost' })).toBe(false);
    expect(canRequestStop({ ...running, executorHarness: 'claude-code' })).toBe(false);
    expect(stopOutcomeText({ attemptId: 'a', result: 'requested' })).toContain('waiting for native confirmation');
    expect(stopOutcomeText({ attemptId: 'a', result: 'not-owned' })).toContain('no external session');
    // A command the engine could not run is said with the failure's own message.
    expect(
      stopOutcomeText(
        new ORPCError('EngineUnavailable', {
          data: {},
          defined: true,
          message: 'The engine did not complete the stop request.',
        }),
      ),
    ).toBe('Stop unconfirmed: The engine did not complete the stop request.');
    expect(stopOutcomeText(new WorkRequestError('The stop request did not complete.'))).toBe(
      'Stop unconfirmed: The stop request did not complete.',
    );
  });
  test('opens for a real recommendation on an admitted checkout with no live attempt', () => {
    expect(
      launchGate({
        attempts: list([attempt('finished')], admitted),
        attemptsPending: false,
        chosen,
        recommendation: real,
        reviewTargetsDeclared: 1,
      }),
    ).toEqual({ checkoutPath: '/home/operator/src/ai-usage', kind: 'open' });
  });

  test('closes with the engine refusal wording, in the engine order', () => {
    const base = {
      attempts: list([], admitted),
      attemptsPending: false,
      chosen,
      recommendation: real,
      reviewTargetsDeclared: 1,
    };
    expect(
      launchGate({ ...base, recommendation: { ...real, kind: 'conditional', missing: 'quota observation' } }).kind,
    ).toBe('closed');
    expect(launchGate({ ...base, recommendation: null })).toMatchObject({
      reason: expect.stringContaining('real recommendation'),
    });
    expect(
      launchGate({
        ...base,
        chosen: { ...chosen, harness: 'codex' } as ReviewCandidate,
        recommendation: { ...real, candidateId: chosen.id },
      }),
    ).toMatchObject({
      reason: expect.stringContaining('confirmed account fingerprint'),
    });
    expect(launchGate({ ...base, attempts: list([attempt('running')], admitted) })).toMatchObject({
      reason: 'a review is already running (attempt attempt-running); wait for it to end.',
    });
    expect(launchGate({ ...base, attempts: null, attemptsPending: true })).toMatchObject({
      reason: expect.stringContaining('still being read'),
    });
    // A failed read stays closed and names its declared code, even while a Retry asks it again.
    for (const attemptsPending of [false, true]) {
      expect(
        launchGate({ ...base, attempts: null, attemptsFailure: { tag: 'IncompatibleStore' }, attemptsPending }),
      ).toEqual({ kind: 'closed', reason: 'review attempts are unavailable (IncompatibleStore).' });
    }
    // A failed refresh closes the gate too: the attempts kept on screen are not facts the page could confirm.
    for (const attempts of [list([], admitted), list([attempt('running')], admitted)]) {
      expect(launchGate({ ...base, attempts, attemptsFailure: { tag: 'Unavailable' } })).toEqual({
        kind: 'closed',
        reason: 'review attempts are unavailable (Unavailable).',
      });
    }
    expect(
      launchGate({
        ...base,
        attempts: list([], { ...admitted, admitted: false, checkoutOrigin: null, checkoutPath: null }),
      }),
    ).toMatchObject({
      reason: expect.stringContaining('names no checkout'),
    });
    expect(launchGate({ ...base, attempts: list([], null) })).toMatchObject({
      reason: expect.stringContaining('names no checkout'),
    });
    expect(launchGate({ ...base, reviewTargetsDeclared: 0 })).toMatchObject({
      reason:
        'no checkout is declared for execution; add routing.reviewTargets for /home/operator/src/ai-usage to the home config.',
    });
    expect(launchGate({ ...base, attempts: list([], { ...admitted, admitted: false }) })).toEqual({
      kind: 'closed',
      reason: 'add routing.reviewTargets for /home/operator/src/ai-usage.',
    });
  });

  test('a failed routing context read closes the gate even with a context kept on screen', () => {
    // The candidate and the declared targets were built from the context kept through the failed read.
    const kept = {
      attempts: list([], admitted),
      attemptsPending: false,
      chosen,
      recommendation: real,
      reviewTargetsDeclared: 1,
    };
    for (const tag of ['Unavailable', 'IncompatibleStore']) {
      expect(launchGate({ ...kept, contextFailure: { tag } })).toEqual({
        kind: 'closed',
        reason: `routing context is unavailable (${tag}).`,
      });
    }
    // Both reads failed: the context reason is shown, since the candidate and the declared targets come from it.
    expect(
      launchGate({ ...kept, attemptsFailure: { tag: 'IncompatibleStore' }, contextFailure: { tag: 'Unavailable' } }),
    ).toEqual({ kind: 'closed', reason: 'routing context is unavailable (Unavailable).' });
    expect(launchGate({ ...kept, contextFailure: null })).toEqual({
      checkoutPath: '/home/operator/src/ai-usage',
      kind: 'open',
    });
  });

  test('labels states, origins, ids and durations', () => {
    expect(reviewAttemptStateLabel('lost')).toBe('contact lost; verify in the harness');
    expect(reviewAttemptStateLabel('running')).toBe('running');
    expect(checkoutOriginLabel('served-session')).toBe('served session path');
    expect(shortAttemptId('0f2c2b0e-6b1a-4c3e-9f1d-2a7b8c9d0e1f')).toBe('0f2c2b0e');
    expect(formatDurationSeconds(12_345)).toBe('12.3 s');
    expect(formatDurationSeconds(null)).toBeNull();
    expect(liveAttemptOf(list([attempt('finished'), attempt('starting')], null))?.attemptId).toBe('attempt-starting');
    expect(liveAttemptOf(null)).toBeNull();
  });
});

describe('reservation, scope and guarantee texts', () => {
  const scope = {
    base: 'first-parent',
    baseSha: 'c'.repeat(40),
    fileCount: 4,
    files: [
      { additions: 3, coverage: 'complete', deletions: 1, path: 'a.ts', previousPath: null, status: 'modified' },
      { additions: 9, coverage: 'partial', deletions: 0, path: 'b.ts', previousPath: null, status: 'added' },
      { additions: 0, coverage: 'omitted', deletions: 2, path: 'c.ts', previousPath: null, status: 'deleted' },
    ],
    headSha: 'b'.repeat(40),
    includedBytes: 2048,
    includedLines: 60,
    kind: 'commit',
    parentCount: 2,
    patchBytes: 5120,
    patchLines: 140,
    patchSha256: 'd'.repeat(64),
    repositoryPrefix: '',
    subject: 'merge: side',
    truncated: true,
    workingTreeDirty: false,
  } satisfies NonNullable<WorkAttemptWire['scope']>;

  test('a lost attempt that still holds the target keeps the launch, and says what the engine will check', () => {
    const held = { reservation: { held: true, releaseEvidence: null, releasedAt: null }, state: 'lost' } as const;
    expect(reservationNotice(held)).toContain('still reserves this target');
    expect(reservationNotice(held)).toContain('never adopts or stops that process');
    expect(
      reservationNotice({
        reservation: { held: false, releaseEvidence: 'process-absent', releasedAt: '2026-10-22T10:05:00.000Z' },
        state: 'lost',
      }),
    ).toBe('Reservation released: no process on this machine carried its launch marker any more.');
    expect(reservationNotice({ ...held, state: 'finished' })).toBeNull();
    // Nothing can record a late outcome after a restart; the notice names the one release there is.
    expect(reservationNotice(held)).not.toContain('result is recorded');
    expect(reservationNotice(held)).toContain('“Declare the review ended”');
    expect(
      reservationNotice({
        reservation: {
          held: false,
          releaseEvidence: 'operator-declared-ended',
          releasedAt: '2026-10-22T10:05:00.000Z',
        },
        state: 'lost',
      }),
    ).toBe('Reservation released: you declared that its review no longer runs; nothing was stopped.');
    // The button stays: a click is the explicit request for the engine's process check.
    expect(
      launchGate({
        attempts: list([{ ...attempt('lost'), reservation: held.reservation }], admitted),
        attemptsPending: false,
        chosen,
        recommendation: real,
        reviewTargetsDeclared: 1,
      }).kind,
    ).toBe('open');
  });

  test('the release answer says what the engine did, and never that it stopped anything', () => {
    const data: Omit<WorkAttemptsReleaseOutput, 'result'> = {
      attemptId: 'a',
      evidence: null,
      pids: [],
      releasedAt: null,
    };
    expect(
      releaseOutcomeText({
        ...data,
        evidence: 'operator-declared-ended',
        releasedAt: '2026-10-22T10:05:00.000Z',
        result: 'released',
      }),
    ).toBe('Reservation released on your declaration; nothing was stopped. A review can start again.');
    expect(
      releaseOutcomeText({
        ...data,
        evidence: 'process-absent',
        releasedAt: '2026-10-22T10:05:00.000Z',
        result: 'released',
      }),
    ).toBe('Reservation released: no process carries its launch marker any more. A review can start again.');
    expect(releaseOutcomeText({ ...data, pids: [4242], result: 'process-found' })).toBe(
      'Not released: a process still carries its launch marker (pid 4242). End that review in the harness first; nothing was stopped.',
    );
    expect(releaseOutcomeText({ ...data, result: 'not-held' })).toBe(
      'Nothing to release: this attempt no longer reserves the target.',
    );
    expect(
      releaseOutcomeText(new ORPCError('EngineUnavailable', { data: {}, defined: true, message: 'engine down' })),
    ).toBe('Not released: engine down');
    expect(releaseOutcomeText(new WorkRequestError('The release could not be recorded.'))).toBe(
      'Not released: The release could not be recorded.',
    );
  });

  test('a page command answers what it got, so its pending state always ends', async () => {
    expect(await commandOutcome(() => Promise.resolve({ attemptId: 'a', result: 'requested' }))).toEqual({
      attemptId: 'a',
      result: 'requested',
    });
    const rejected = new ORPCError('EngineUnavailable', { data: {}, defined: true, message: 'No engine.' });
    expect(await commandOutcome(() => Promise.reject(rejected))).toBe(rejected);
    const odd = await commandOutcome(() => Promise.reject('not an error'));
    expect(odd).toBeInstanceOf(WorkRequestError);
    expect(odd instanceof Error && [odd.message, odd.cause]).toEqual(['The request did not complete.', 'not an error']);
  });

  test('a failed Work request is named by its declared code, its client tag, or Unavailable', () => {
    expect(
      workRequestFailure(
        new ORPCError('IncompatibleStore', { data: {}, defined: true, message: 'The usage store is not compatible.' }),
      ),
    ).toEqual({ message: 'The usage store is not compatible.', tag: 'IncompatibleStore' });
    expect(workRequestFailure(new WorkRequestError('Review attempts are unavailable.'))).toEqual({
      message: 'Review attempts are unavailable.',
      tag: 'Unavailable',
    });
    expect(workRequestFailure(new Error('Work attempts is unavailable during server rendering.'))).toEqual({
      message: 'Work attempts is unavailable during server rendering.',
      tag: 'Unavailable',
    });
  });

  test('the scope names one commit, its base, what was cut and the patch hash', () => {
    expect(scopeSummary(scope)).toBe(
      `Reviewed commit bbbbbbbbbbbb "merge: side" against its first parent cccccccccccc (a merge, first parent only), one revision only. Patch partial: 2 KB of 5 KB, 60 of 140 lines; 4 files (1 complete, 1 partial, 1 omitted, 1 not listed); sha256 dddddddddddd.`,
    );
    expect(
      scopeSummary({
        ...scope,
        base: 'empty-tree',
        files: scope.files.slice(0, 1),
        includedBytes: 900,
        includedLines: 1,
        parentCount: 0,
        patchBytes: 900,
        patchLines: 1,
        subject: null,
        truncated: false,
        fileCount: 1,
      }),
    ).toBe(
      'Reviewed commit bbbbbbbbbbbb against the empty tree (a root commit), one revision only. Patch complete: 900 B, 1 line; 1 file (1 complete); sha256 dddddddddddd.',
    );
  });

  test('the guarantee states the excluded sources, the managed policy and the limits of read-only', () => {
    const guarantee = {
      cliVersion: '2.1.306',
      effort: null,
      model: 'opus',
      managedSettings: 'absent',
      safeMode: true,
      settingSources: [],
      tools: ['Read', 'Grep', 'Glob'],
    } satisfies NonNullable<WorkAttemptWire['guarantee']>;
    const text = guaranteeSummary(guarantee);
    expect(text).toContain(
      'Ran under Claude Code 2.1.306: settings loaded none (user, project and local settings, and their hooks, were not loaded)',
    );
    expect(text).toContain('safe mode on; tools Read, Grep, Glob; model opus;');
    expect(guaranteeSummary({ ...guarantee, effort: 'high', model: null })).toContain(
      'model not passed (CLI default), effort high;',
    );
    expect(text).toContain('policy delivered by an organization is not observable here');
    expect(text).toContain('no OS sandbox is claimed');
    expect(guaranteeSummary({ ...guarantee, managedSettings: 'present' })).toContain(
      'cannot be excluded: its hooks, if any, still ran',
    );
  });
});
