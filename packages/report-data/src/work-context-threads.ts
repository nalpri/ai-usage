import type { CanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import type { WorkThread, WorkThreadLink } from '@ai-usage/report-core/work-thread';
import type { WorkThreadCheckoutCandidates } from '@ai-usage/usage-store/reader';

/**
 * Candidate Work threads of a checkout scope (plan 151), as the Work context carries them: a lookup
 * through recorded branch evidence (ADR 0081), never a link and never a choice among several. Paths
 * and supplied branches are not repeated: resolutions and evidence name a scope path by its index in
 * the applied scope, so the uncuttable part of the answer stays small whatever the paths' length. Internal to the package.
 */

type StoreResolution = WorkThreadCheckoutCandidates['resolutions'][number];

/** What the context lets cross from a Work thread: the operator's own continuation fields and links. */
export interface WorkContextThread {
  readonly doneAt: CanonicalInstant | null;
  readonly evidence: readonly {
    readonly branchKey: string;
    readonly latestSessionStartedAt: CanonicalInstant | null;
    readonly scopeIndex: number;
    readonly sessionCount: number;
  }[];
  readonly evidenceOmitted: number;
  readonly followState: WorkThread['followState'];
  readonly intent: WorkThread['intent'];
  readonly links: readonly {
    readonly key: string;
    readonly kind: WorkThreadLink['kind'];
    readonly provenance: WorkThreadLink['provenance'];
  }[];
  readonly linksOmitted: number;
  readonly note: string | null;
  readonly objective: string | null;
  readonly projectLabel: string | null;
  readonly threadId: string;
  readonly title: string;
  readonly updatedAt: CanonicalInstant;
  readonly waitingFor: string | null;
  readonly waitingOn: WorkThread['waitingOn'];
}

export interface WorkContextThreadResolution extends Omit<StoreResolution, 'checkoutPath' | 'suppliedBranch'> {
  /** The caller supplied this path's branch; the branch itself is carried once, in the applied scope. */
  readonly branchSupplied: boolean;
  /** The index of the resolved path in the applied scope (0 for a `checkout` scope). */
  readonly scopeIndex: number;
}

export interface WorkContextThreads {
  /**
   * `checkout-scope`: candidates were read for every scope path, so an empty list is an assertion.
   * `not-applicable-for-project-label`: a directory name is never association evidence (ADR 0078).
   * `not-read`: a projection of a supplied dataset that did not read the Work threads.
   */
  readonly applicability: 'checkout-scope' | 'not-applicable-for-project-label' | 'not-read';
  /** The branch index the read used; `null` when no thread was read. */
  readonly index: WorkThreadCheckoutCandidates['index'] | null;
  readonly items: readonly WorkContextThread[];
  readonly resolutions: readonly WorkContextThreadResolution[];
}

export const workContextThreadsNotRead = (
  applicability: 'not-applicable-for-project-label' | 'not-read',
): WorkContextThreads => ({ applicability, index: null, items: [], resolutions: [] });

const scopeIndexOf = (paths: readonly string[], checkoutPath: string): number => {
  const index = paths.indexOf(checkoutPath);
  if (index < 0) {
    throw new RangeError('workContextThreadsOf: a resolved path is not in the applied scope');
  }
  return index;
};

/** Maps the store's candidates onto the applied scope's paths; the store was asked for exactly these. */
export const workContextThreadsOf = (
  candidates: WorkThreadCheckoutCandidates,
  scopePaths: readonly string[],
): { readonly omitted: number; readonly threads: WorkContextThreads } => ({
  omitted: candidates.threadsOmitted,
  threads: {
    applicability: 'checkout-scope',
    index: candidates.index,
    items: candidates.threads.map(
      ({ evidence, evidenceOmitted, links, linksOmitted, thread }): WorkContextThread => ({
        doneAt: thread.doneAt,
        evidence: evidence.map(({ branchKey, checkoutPath, latestSessionStartedAt, sessionCount }) => ({
          branchKey,
          latestSessionStartedAt,
          scopeIndex: scopeIndexOf(scopePaths, checkoutPath),
          sessionCount,
        })),
        evidenceOmitted,
        followState: thread.followState,
        intent: thread.intent,
        links: links.map(({ key, kind, provenance }) => ({ key, kind, provenance })),
        linksOmitted,
        note: thread.note,
        objective: thread.objective,
        projectLabel: thread.projectLabel,
        threadId: thread.threadId,
        title: thread.title,
        updatedAt: thread.updatedAt,
        waitingFor: thread.waitingFor,
        waitingOn: thread.waitingOn,
      }),
    ),
    resolutions: candidates.resolutions.map(({ checkoutPath, suppliedBranch, ...resolution }) => ({
      ...resolution,
      branchSupplied: suppliedBranch !== null,
      scopeIndex: scopeIndexOf(scopePaths, checkoutPath),
    })),
  },
});
