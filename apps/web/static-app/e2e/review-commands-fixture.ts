import { normalizeCodexAppServerQuotaObservation } from '@ai-usage/report-core/provider-quota';
import type { UsageRowWithOptionalSource } from '@ai-usage/report-core/types';
import { importProviderQuotaBatch, requestReviewAttempt, transitionReviewAttempt } from '@ai-usage/usage-store/testing';
import { runPromise } from 'effect/Effect';
import { codexLimits, REVIEWER } from './machine';
import { LOCAL_MACHINE, staticSessions } from './report-fixture';

/** What an engine needs before it has Codex review a Session, and a review that no engine holds. */

const MINUTE_MS = 60 * 1000;
/** The account of the Codex client, by the name that an engine makes of its identifier and its address. */
const SIGNED_IN = '8aa9c092ca26a272';

/** The settings of a person who lets Codex review this checkout. */
export const settingsFor = (checkoutPath: string, label: string) => ({
  delegation: {
    routes: [{ accountScope: SIGNED_IN, context: 'professional', harness: 'codex', label: 'Codex at work' }],
  },
  routing: {
    executors: [
      {
        accountFingerprint: SIGNED_IN,
        accountScope: SIGNED_IN,
        authorization: 'allowed',
        capabilities: ['read-only-review'],
        declaredAt: '2026-07-01T08:00:00.000Z',
        effort: null,
        harness: 'codex',
        machineId: LOCAL_MACHINE.id,
        model: REVIEWER,
        quality: 'review-capable',
        subscription: 'verified',
        targets: [{ kind: 'any-local-session' }],
      },
    ],
    reviewTargets: [{ checkoutPath, label }],
  },
  // An engine that reads the allowance of Codex makes its report again, and a page then forgets what the engine told it
  // of a Session. Nothing else here gives a new report.
  sourcePolicies: { 'codex.usage-limits': { enabled: false } },
});

/** One Session of Codex, which worked in this checkout. */
export const sessionIn =
  (checkoutPath: string) =>
  (now: Date): readonly UsageRowWithOptionalSource[] =>
    staticSessions(now)
      .slice(0, 1)
      .map(({ source, ...session }) => {
        if (source === undefined) {
          throw new Error('The Session has no source.');
        }
        return { ...session, source: { ...source, sourcePath: checkoutPath } };
      });

/** Most of the week is left to Codex. With the settings above an engine does not read it by itself. */
export const storeAllowance = async (dbPath: string, now: Date): Promise<void> => {
  const observation = normalizeCodexAppServerQuotaObservation({
    accountScope: SIGNED_IN,
    machineId: LOCAL_MACHINE.id,
    machineLabel: LOCAL_MACHINE.label,
    observedAt: now,
    result: codexLimits(20),
  });
  if (observation === null) {
    throw new Error('Codex told nothing of its allowance.');
  }
  await runPromise(importProviderQuotaBatch({ checkpointUpdates: [], dbPath, items: [{ observation }] }));
};

/** A review by Codex of the Session of `sessionIn`. No engine started it, so none can look for what became of it. */
export const LOST = '60000000-0000-4000-8000-000000000001';
export const storeLostReview = async (dbPath: string, now: Date): Promise<void> => {
  const before = (minutes: number): string => new Date(now.getTime() - minutes * MINUTE_MS).toISOString();
  const asked = await runPromise(
    requestReviewAttempt({
      attempt: {
        attemptId: LOST,
        candidateId: 'codex',
        declaration: null,
        executorHarness: 'codex',
        idempotencyKey: LOST,
        launchSessionId: null,
        machineId: LOCAL_MACHINE.id,
        requestedAt: before(10),
        reservation: { baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), maxConcurrent: 1, poolId: 'codex' },
        state: 'requested',
        target: {
          checkoutOrigin: 'served-session',
          checkoutPath: '/fixture/atlas',
          desktopSessionId: null,
          harness: 'codex',
          projectLabel: 'atlas',
          sessionTitle: 'Rebuild the parser',
          sourceSessionId: 'parser',
        },
      },
      dbPath,
    }),
  );
  const lost = await runPromise(
    transitionReviewAttempt({
      at: before(8),
      attemptId: LOST,
      dbPath,
      patch: { endedAt: before(8), startedAt: before(9), state: 'lost' },
    }),
  );
  if (asked.kind !== 'inserted' || !lost.applied) {
    throw new Error(`The store took in no review: ${JSON.stringify(asked)}`);
  }
};
