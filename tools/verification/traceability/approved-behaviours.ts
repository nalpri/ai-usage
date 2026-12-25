import { type Alteration, withAlteration } from '../replay/alterations';
import type { Scenario } from '../replay/replay';
import type { ProductTree } from '../sandbox/namespace';

/**
 * A decision that shows at more places than `approved-changes.json` could list: a report that is not published moves
 * every later revision of a scenario. It is written as the least change of the reference that makes it. A port is then
 * compared with the reference so changed, everywhere and exactly, and nothing is set aside for the decision.
 */
export interface ApprovedBehaviour {
  readonly alteration: Alteration;
  /** The port-only cases that state it. The reference misses each one, and so does a port that ignores the decision. */
  readonly cases: readonly string[];
  /** Where it was decided. */
  readonly decision: string;
  readonly id: string;
  readonly rationale: string;
}

export const APPROVED_BEHAVIOURS: readonly ApprovedBehaviour[] = [
  {
    alteration: {
      file: 'packages/usage-engine-runtime/src/source-control-state.ts',
      from: 'const servedProjectionChanged = (changed || result?.servedProjectionChanged === true) && !unavailable;',
      to: `const servedProjectionChanged =
    (changed || result?.servedProjectionChanged === true) && !unavailable && !job.sourceId.endsWith('.usage-limits');`,
    },
    cases: [
      'quota.provider-poll/reading-publishes-no-report',
      'collection.codex-quotas/reading-of-a-rollout-publishes-no-report',
    ],
    decision: 'plans/163-rust-backend-and-static-web.md, packet Q',
    id: 'a-quota-reading-publishes-no-report',
    rationale:
      'A reading stores a few rows. Publishing every Session again for it costs memory and disk, and the next report carries it anyhow.',
  },
];

/** Decisions that a port must follow and that no scenario holds it to yet. Whoever judges a port is told so. */
export const UNHELD_DECISIONS: readonly Pick<ApprovedBehaviour, 'decision' | 'id'>[] = [
  {
    decision: 'docs/verification-handoff.md, Decisions before the port, 2',
    id: 'a-publication-above-50000-sessions-fails-once',
  },
];

/** The scenario with the facts that only a port is held to among its own. */
export const heldToByPort = (scenario: Scenario): Scenario => ({
  ...scenario,
  cases: [...scenario.cases, ...(scenario.portCases ?? [])],
});

/** What a port is held to: the reference with every decision made in it. */
export const withApprovedBehaviours = async (reference: ProductTree): Promise<ProductTree> => {
  let tree = reference;
  for (const { alteration } of APPROVED_BEHAVIOURS) {
    tree = await withAlteration(tree, alteration);
  }
  return tree;
};
