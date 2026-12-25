import {
  completeCoverage,
  type SessionDetailChildEvidence,
  type SessionDetailChildLink,
  type SessionDetailCoverageFact,
  type SessionDetailCoverageReason,
  type SessionDetailInteraction,
  type SessionDetailInteractionKind,
} from '@ai-usage/report-core/session-detail';

/** The bounds of the detail contract: a longer list fails its parse, so the rest is counted instead. */
export const MAX_NATIVE_LAUNCH_CHILDREN = 512;
const MAX_NATIVE_LAUNCH_INTERACTIONS = 2048;

/** One launch of, or message to, a child session, as the harness dated it in the parent's own history. */
export interface NativeLaunch {
  readonly agentType: string | null;
  readonly at: string;
  readonly callId: string;
  /** Null when the call was recorded but nothing identifies the session it started or reached. */
  readonly childSourceSessionId: string | null;
  readonly kind: SessionDetailInteractionKind;
  readonly label: string | null;
}

export interface NativeLaunchLinks {
  readonly childDiscovery: SessionDetailCoverageFact;
  readonly children: SessionDetailChildLink[];
  readonly interactionAttribution: SessionDetailCoverageFact;
  readonly interactions: SessionDetailInteraction[];
}

/** The coverage of one fact from the losses counted against it; a null total stands for an unknown count. */
const coverageOf = (
  losses: readonly (readonly [SessionDetailCoverageReason, number])[],
  countKnown = true,
): SessionDetailCoverageFact => {
  const present = losses.filter(([, count]) => count > 0);
  if (present.length === 0) {
    return completeCoverage();
  }
  return {
    omittedCount: countKnown ? present.reduce((sum, [, count]) => sum + count, 0) : null,
    reasons: present.map(([reason]) => reason),
    status: 'partial',
  };
};

/** The children the harness lists, joined by the ones its launches name, within the contract's bound. */
const createChildLinks = (listed: readonly SessionDetailChildLink[], evidence: SessionDetailChildEvidence) => {
  const links = new Map(listed.map((child) => [child.sourceSessionId, { ...child }]));
  const launched = new Set<string>();
  const linkFor = (sourceSessionId: string): SessionDetailChildLink | null => {
    const known = links.get(sourceSessionId);
    if (known !== undefined || links.size >= MAX_NATIVE_LAUNCH_CHILDREN) {
      return known ?? null;
    }
    const link = { agentType: null, evidence, label: null, sourceSessionId, spawnTurnIndex: null };
    links.set(sourceSessionId, link);
    return link;
  };
  return {
    links,
    /** Records the launch on its child; false when the bound leaves no room for that child. */
    record: (sourceSessionId: string, launch: NativeLaunch, turnIndex: number | null): boolean => {
      const link = linkFor(sourceSessionId);
      if (link === null) {
        return false;
      }
      link.agentType ??= launch.agentType;
      link.label ??= launch.label;
      if (launch.kind === 'spawn' && !launched.has(sourceSessionId)) {
        launched.add(sourceSessionId);
        link.evidence = evidence;
        link.spawnTurnIndex = turnIndex;
      }
      return true;
    },
    withoutLaunch: () => links.size - launched.size,
  };
};

/**
 * Join the launches a parent session declares to the children its harness lists for it. A child named by a launch
 * carries the launch's evidence and its round; a child only listed keeps the parent-link evidence and an unknown
 * round, and the coverage counts it. Nothing is matched by time.
 */
export const linkNativeLaunches = (input: {
  /** The children the harness lists, already bounded, each with its parent-link evidence. */
  readonly children: readonly SessionDetailChildLink[];
  /** The harness listed more children than the bound. */
  readonly childrenOmitted: boolean;
  readonly evidence: SessionDetailChildEvidence;
  readonly launches: readonly (NativeLaunch & { readonly turnIndex: number | null })[];
  /** Launch calls the reader could not identify or date. */
  readonly rejectedLaunches: number;
}): NativeLaunchLinks => {
  const children = createChildLinks(input.children, input.evidence);
  let { childrenOmitted } = input;
  // A child takes its round only from an interaction the detail keeps, so it never points at one that was cut.
  const interactions = input.launches
    .slice(0, MAX_NATIVE_LAUNCH_INTERACTIONS)
    .map(({ turnIndex, ...launch }): SessionDetailInteraction => {
      const childId = launch.childSourceSessionId;
      const linked = childId !== null && children.record(childId, launch, turnIndex);
      childrenOmitted ||= childId !== null && !linked;
      return {
        at: launch.at,
        childSourceSessionId: linked ? childId : null,
        kind: launch.kind,
        label: launch.label,
        toolUseId: launch.callId,
        turnIndex,
      };
    });
  const unnamed = input.launches.filter((launch) => launch.childSourceSessionId === null);
  const unanswered = unnamed.filter((launch) => launch.kind === 'spawn').length;
  return {
    childDiscovery: coverageOf(
      [
        ['child-result-missing', unanswered],
        ['record-malformed', input.rejectedLaunches],
        ['child-budget', childrenOmitted ? 1 : 0],
      ],
      !childrenOmitted,
    ),
    children: [...children.links.values()],
    interactionAttribution: coverageOf([
      ['launch-not-recorded', children.withoutLaunch()],
      ['unattributed-activity', input.launches.filter((launch) => launch.turnIndex === null).length],
      ['interaction-budget', input.launches.length - interactions.length],
      ['interaction-target-unknown', unnamed.length - unanswered],
    ]),
    interactions,
  };
};
