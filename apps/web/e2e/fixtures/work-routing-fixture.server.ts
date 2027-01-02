import { buildRoutingQualification, qualifyReviewRouting } from '@ai-usage/report-core/work-routing';
import {
  parseWorkRoutingContext,
  parseWorkRoutingQualifyOutput,
  type WorkRoutingContext,
  type WorkRoutingQualifyInput,
  type WorkRoutingQualifyOutput,
} from '@ai-usage/web-contract/work-routing';

const MACHINE_ID = 'fixture-machine';

/** One declared Claude route, and one look at its client, which is signed in. */
export const e2eWorkRoutingContext = (): WorkRoutingContext =>
  parseWorkRoutingContext({
    configPath: '/fixture/.config/ai-usage/config.json',
    declarationErrors: [],
    declarations: [
      {
        accountScope: 'fixture-subscription',
        authorization: 'allowed',
        capabilities: ['read-only-review'],
        declaredAt: '2026-06-10T08:00:00.000Z',
        effort: null,
        harness: 'claude-code',
        machineId: MACHINE_ID,
        model: null,
        quality: 'review-capable',
        subscription: 'verified',
        targets: [{ kind: 'any-local-session' }],
      },
    ],
    executorObservations: [
      {
        authEvidence: 'claude auth status exit 0 loggedIn=true',
        authMethod: 'claude.ai',
        authState: 'logged-in',
        binaryPath: '/fixture/bin/claude',
        harness: 'claude-code',
        machineId: MACHINE_ID,
        observedAt: '2026-06-11T09:00:00.000Z',
        outcome: 'observed',
        version: '2.1.303 (Claude Code)',
      },
    ],
    generatedAt: '2026-06-11T09:05:00.000Z',
    machineId: MACHINE_ID,
    observationRead: { skipped: 0, truncated: false },
    reviewTargetErrors: [],
    reviewTargets: [],
  });

/**
 * The decision that an engine would make on that context. Without any quota it never is a recommendation, and its
 * executor outcome, `not-run`, says that no engine made it.
 */
export const e2eWorkRoutingQualification = ({ target }: WorkRoutingQualifyInput): WorkRoutingQualifyOutput => {
  const { declarations, executorObservations } = e2eWorkRoutingContext();
  const decided = qualifyReviewRouting({
    declarations,
    executorObservations,
    now: new Date().toISOString(),
    providers: [],
    target: {
      harness: target.harness,
      kind: 'session',
      machineId: MACHINE_ID,
      sourceSessionId: target.sourceSessionId,
    },
  });
  return parseWorkRoutingQualifyOutput(
    buildRoutingQualification({ ...decided, executors: { outcome: 'not-run', refreshed: false } }),
  );
};
