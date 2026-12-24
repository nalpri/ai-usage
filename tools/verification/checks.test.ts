import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { type Check, judgeChallenge, judgeChallenges, passed, refusalOf, runCheck } from './checks';
import { VerificationRefusal } from './refusal';
import { hostToolEnvironment, requireCommand } from './run-command';

const expected = { code: 'inventory.missing-operation', identity: 'web.rpc/quota.history' };

const context = {
  identity: {} as never,
  pin: {} as never,
  repository: '/nowhere',
  temporaryDirectory: '/nowhere',
  tree: () => Promise.reject(new Error('unused')),
  webTree: () => Promise.reject(new Error('unused')),
};

const checkRunning = (run: Check['run']): Check => ({ id: 'T.check', kind: 'requirement', run });

describe('a challenge', () => {
  test('passes only on the expected rejection', () => {
    expect(judgeChallenge(expected, [expected])).toMatchObject({ reason: 'challenge.detected', verdict: 'pass' });
  });

  test('fails when nothing is detected', () => {
    expect(judgeChallenge(expected, [])).toMatchObject({ reason: 'challenge.not-detected', verdict: 'fail' });
  });

  test.each([
    ['another code', [{ code: 'inventory.changed-operation', identity: expected.identity }]],
    ['another identity', [{ code: expected.code, identity: 'web.rpc/work.attention' }]],
    ['the same rejection twice', [expected, expected]],
    ['an extra rejection', [expected, { code: 'inventory.missing-surface', identity: 'web.rpc' }]],
  ])('fails on %s', (_label, observed) => {
    expect(judgeChallenge(expected, observed)).toMatchObject({ reason: 'challenge.wrong-reason', verdict: 'fail' });
  });

  test('names the first fault that went undetected, and needs at least one fault', () => {
    expect(
      judgeChallenges([
        { expected, fault: 'seen', observed: [expected] },
        { expected, fault: 'missed', observed: [], places: { somewhere: '/a' } },
      ]),
    ).toMatchObject({
      evidence: { fault: 'missed', places: { somewhere: '/a' } },
      reason: 'challenge.not-detected',
      verdict: 'fail',
    });
    expect(judgeChallenges([])).toMatchObject({ reason: 'challenge.no-fault-injected', verdict: 'fail' });
  });

  test('takes a refusal as a rejection and lets a crash through', async () => {
    const refusal = () => Promise.reject(new VerificationRefusal('reference.unpinned', 'no'));
    expect(await refusalOf(refusal)).toEqual([{ code: 'reference.unpinned' }]);
    expect(refusalOf(() => Promise.reject(new TypeError('boom')))).rejects.toThrow('boom');
  });
});

describe('a check that reaches no verdict', () => {
  test.each([
    ['an unexpected error', () => readFile('/nowhere/private-name')],
    [
      'a failed command',
      () =>
        requireCommand(
          ['git', '-C', '/nowhere/private-name', 'status'],
          { cwd: '/', env: hostToolEnvironment() },
          'test.failed',
        ),
    ],
  ])('sends a path met by %s to the terminal and keeps it out of the report', async (_label, run) => {
    const details: string[] = [];
    const failing = checkRunning(async () => passed(String(await run())));
    const report = await runCheck(failing, context, (detail) => details.push(detail));
    expect(report.verdict).toBe('invalid');
    expect(JSON.stringify(report)).not.toContain('private-name');
    expect(details.join('\n')).toContain('private-name');
  });

  test('withholds a refusal message that may not be published, and shows it on a terminal alone', async () => {
    const details: { readonly detail: string; readonly isPrivate: boolean }[] = [];
    const message = '"/home/someone/x" leaves the fixture root.';
    const refused = checkRunning(() => Promise.reject(new VerificationRefusal('fixture.path-escape', message)));
    const report = await runCheck(refused, context, (detail, isPrivate = false) => details.push({ detail, isPrivate }));
    expect(report).toMatchObject({ reason: 'fixture.path-escape', verdict: 'invalid' });
    expect(JSON.stringify(report)).not.toContain('someone');
    expect(details).toEqual([{ detail: expect.stringContaining('someone'), isPrivate: true }]);
  });

  test('is given up, without a verdict, once its time is over', async () => {
    const hung = { ...checkRunning(() => Promise.withResolvers<never>().promise), timeoutMs: 5 };
    expect(await runCheck(hung, context)).toEqual({ reason: 'harness.check-timeout', verdict: 'invalid' });
  });

  test('is invalid, under the refusal code or as an unexpected error, and never a failure', async () => {
    const refused = checkRunning(() => Promise.reject(new VerificationRefusal('reference.absent', 'absent')));
    const crashed = checkRunning(() => Promise.reject(new Error('boom')));
    expect(await runCheck(refused, context)).toMatchObject({ reason: 'reference.absent', verdict: 'invalid' });
    expect(await runCheck(crashed, context)).toMatchObject({ reason: 'harness.unexpected-error', verdict: 'invalid' });
    expect(
      await runCheck(
        checkRunning(() => Promise.resolve(passed('ok'))),
        context,
      ),
    ).toEqual({
      reason: 'ok',
      verdict: 'pass',
    });
  });
});
