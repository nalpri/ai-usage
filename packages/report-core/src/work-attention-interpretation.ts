import type { CanonicalInstant } from './canonical-instant';
import { normalizeIsoTimestamp } from './provider-status';
import {
  type ClaudeDesktopTurnStatus,
  WORK_ATTENTION_BOUNDS,
  WORK_REQUEST_DORMANT_AFTER_MS,
  type WorkAttentionKind,
  type WorkFact,
  type WorkInterpretation,
  type WorkRootDeclaration,
} from './work-attention';

/**
 * The confrontation of one root's declaration with the facts gathered around it (CONTEXT.md:
 * Interpretation). Pure and synchronous: the read model assembles declaration, facts and
 * coverage, this function names what they add up to and how sure it is. Nothing here is
 * persisted; a changed rule re-reads the same facts differently on the next request.
 *
 * The external and local fact family (`pull-request`, `checkout-status`) is interpreted by
 * `work-attention-facts.ts`; the read model merges both results. The one rule here that reads an
 * observed pull request is the reconsideration of a request, because that confrontation needs the
 * declaration. A `pull-request` fact reaches this function only when the read model attached it
 * to the root, which it does for the pull requests the session family declared and for nothing
 * else (never by branch or by proximity).
 *
 * What may change a request (ADR 0056), from the strongest to the weakest:
 *
 * - **Archiving removes it from current attention, without proving an answer.** A native
 *   replacement declaration similarly supersedes a request without establishing its outcome.
 *   A dated message or a completed child does not identify which request it answered.
 * - **An unproven link makes it an older declaration to reconsider.** A later pull request (the
 *   narrow rule below), work continued in a session started from this one, or a report a session
 *   sent to it after the question, or a later user message: attention stays `human-request`, the root is marked
 *   `reconsidered`, and the question stays the person's.
 * - **So does a week of silence** (`request-dormant`): no later turn, no message from the person
 *   and no activity in the session family for more than `WORK_REQUEST_DORMANT_AFTER_MS`. It ranks
 *   the request after the current blocks and closes nothing; an unknown activity never ages one.
 * - **Everything else leaves it a current confirmed block**, however much else happened in the
 *   family: an unrelated pull request, a child that finished work it was given before the question.
 *
 * The Desktop registry records message dates, not question-response identities. Those dates
 * cannot establish an answer, authorization, or the supersession of an open proposal. An exact
 * native response link must be qualified at the source before a reader can recognize it here.
 */

export const WORK_ATTENTION_STALE_AFTER_MS = 7 * 86_400_000;

export { WORK_REQUEST_DORMANT_AFTER_MS } from './work-attention';

export interface WorkRootCoverageInput {
  /** `spawnedFrom` named a session the registry does not contain; this root may be someone's child. */
  readonly parentMissing: boolean;
  /**
   * Whether the collected Session row for this root's transcript was found. `null` means the
   * join could not be consulted (no served revision), which is a dataset-level gap, not this root's.
   */
  readonly sessionJoined: boolean | null;
  /** Non-null when the Desktop file had a shape this reader does not support. */
  readonly unsupportedReason: string | null;
}

/** A declaration of the root that a later turn replaced, with the fact that carries it. */
export interface WorkEarlierDeclaration {
  readonly declaredAt: CanonicalInstant;
  readonly factId: string;
  readonly needsAction: string | null;
  /** A message observed after it and no later than its replacement; not an attributed answer. */
  readonly repliedAt: CanonicalInstant | null;
  readonly status: ClaudeDesktopTurnStatus;
  /** The replacing declaration's date. */
  readonly supersededAt: CanonicalInstant;
}

/**
 * A session the harness links to the root: started from it (`spawnedFrom`, dated by its own
 * creation) or reporting to it (a side-session note in the root's file, dated by the note).
 */
export interface WorkLinkedSession {
  /** Its current declaration and the fact that carries it, when the read has one. */
  readonly declaration: {
    readonly at: CanonicalInstant;
    readonly factId: string;
    readonly status: ClaudeDesktopTurnStatus;
  } | null;
  readonly desktopSessionId: string;
  readonly link: 'spawned-from' | 'side-session-note';
  readonly linkedAt: CanonicalInstant;
  /** The fact that attests the link, when one carries it (the side-session note). */
  readonly linkFactId: string | null;
  readonly title: string;
}

/** An open proposal with the dates Claude Desktop recorded for it. */
export interface WorkOpenProposal {
  readonly createdAt: CanonicalInstant | null;
  readonly expiresAt: CanonicalInstant | null;
  readonly factId: string;
  readonly title: string;
}

/** What the harness recorded around the root's declaration, beyond the declaration itself. */
export interface WorkRootHarnessInput {
  /** `isArchived`: the person archived the session in Claude Desktop. */
  readonly archived: boolean;
  /** Oldest first. */
  readonly earlierDeclarations: readonly WorkEarlierDeclaration[];
  /**
   * The latest activity of the root session and of every session folded under it (its children),
   * whenever they were started; `null` when the read does not know it, and then no request is
   * ever read as dormant.
   */
  readonly familyLastActivityAt: CanonicalInstant | null;
  /** `latestUserFrameAt` of the root. */
  readonly latestUserFrameAt: CanonicalInstant | null;
  readonly linkedSessions: readonly WorkLinkedSession[];
  readonly openProposals: readonly WorkOpenProposal[];
}

export const NO_HARNESS_CONTEXT: WorkRootHarnessInput = {
  archived: false,
  earlierDeclarations: [],
  familyLastActivityAt: null,
  latestUserFrameAt: null,
  linkedSessions: [],
  openProposals: [],
};

export interface InterpretWorkRootInput {
  readonly coverage: WorkRootCoverageInput;
  readonly declaration: WorkRootDeclaration | null;
  readonly facts: readonly WorkFact[];
  /** Defaults to `NO_HARNESS_CONTEXT`: nothing recorded beyond the declaration and the facts. */
  readonly harness?: WorkRootHarnessInput;
  readonly now: CanonicalInstant | Date | string;
  /** Age past which a declaration is reported as stale; defaults to seven days. */
  readonly staleAfterMs?: number;
}

export interface WorkRootInterpretationResult {
  readonly attention: WorkAttentionKind;
  readonly interpretations: readonly WorkInterpretation[];
  /** An older declaration to reconsider: something later may have answered it; `attention` is unchanged by it. */
  readonly reconsidered: boolean;
}

/**
 * The explicit vocabulary that lets a later pull request be read as a possible answer to a
 * request. Deliberately narrow: a `needs_action` that says "yes?" or "which option?" never
 * matches, so a later pull request cannot be attached to a question it did not answer.
 */
const PULL_REQUEST_VOCABULARY =
  /\b(?:prs?|pull[ -]requests?|push(?:ed|es|ing)?|commit(?:s|ted|ting)?|merg(?:e|ed|es|ing))\b/iu;

const ANSWERING_DECLARED_STATES = new Set(['OPEN', 'MERGED']);

const { maxInterpretations } = WORK_ATTENTION_BOUNDS;
const MAX_LISTED_PULL_REQUESTS = 3;
/** Earlier declarations read per root; older ones stay in the store but are not restated. */
const MAX_EARLIER_REQUESTS = 3;
const WHITESPACE = /\s+/gu;

const instantOf = (value: CanonicalInstant | Date | string): CanonicalInstant | null =>
  value instanceof Date ? normalizeIsoTimestamp(value.getTime()) : normalizeIsoTimestamp(value);

const isQuestion = (status: ClaudeDesktopTurnStatus, needsAction: string | null): needsAction is string =>
  status === 'blocked' && needsAction !== null && needsAction.trim().length > 0;

/** The question a blocked declaration asks, or `null` when it asks nothing the product can relay. */
const requestedAction = (declaration: WorkRootDeclaration | null): string | null =>
  declaration !== null && isQuestion(declaration.status, declaration.needsAction) ? declaration.needsAction : null;

/**
 * Whether a Claude Desktop declaration asks something of the person (ADR 0082, which amends ADR
 * 0056): only when it names an action, whether its status is `blocked` (a question) or
 * `review_ready` (a review request). "Review ready" without an action is a report ("CI running,
 * auto-fix on"): it stays on its session and never ranks as the person's move. The one rule of the
 * Session intake board, `work.context` and Work threads.
 */
export const isWorkRequestDeclaration = (
  status: ClaudeDesktopTurnStatus,
  needsAction: string | null | undefined,
): boolean => (status === 'blocked' || status === 'review_ready') && (needsAction?.trim().length ?? 0) > 0;

const sameQuestion = (left: string | null, right: string | null): boolean =>
  left !== null &&
  right !== null &&
  left.trim().replace(WHITESPACE, ' ').toLowerCase() === right.trim().replace(WHITESPACE, ' ').toLowerCase();

const asksForPullRequest = (needsAction: string): boolean => PULL_REQUEST_VOCABULARY.test(needsAction);

type DeclaredPullRequestFact = Extract<WorkFact, { kind: 'declared-pull-request' }>;
type ObservedPullRequestFact = Extract<WorkFact, { kind: 'pull-request' }>;
type PullRequestLinkFact = DeclaredPullRequestFact | ObservedPullRequestFact;

const sameLink = (left: PullRequestLinkFact, right: PullRequestLinkFact): boolean =>
  left.host.trim().toLowerCase() === right.host.trim().toLowerCase() &&
  left.repository.trim() === right.repository.trim() &&
  left.number === right.number;

/**
 * Pull requests a child session declared open or merged, listed at or after the request. "After"
 * reads the child's own last activity, never the registry file's modification time: the desktop
 * app rewrites a session file without any activity in it. The root's own `prs[]` never counts:
 * the desktop app fills it from the checkout branch, so it mirrors where the session sits, not
 * what answered its question; the read model also leaves out a child's listing that mirrors the
 * root's checkout.
 */
const childDeclaredPullRequests = (
  facts: readonly WorkFact[],
  declaredAt: CanonicalInstant,
): DeclaredPullRequestFact[] =>
  facts.filter(
    (fact): fact is DeclaredPullRequestFact =>
      fact.kind === 'declared-pull-request' &&
      fact.declaredBy === 'child' &&
      ANSWERING_DECLARED_STATES.has(fact.state.toUpperCase()) &&
      fact.lastActivityAt >= declaredAt,
  );

/**
 * GitHub observations that may be the answer: a pull request merged at or after the request, or
 * one open (not a draft) and changed at or after it when a child session also declared it after
 * the request. An open pull request merely updated after the question is a hint, not an answer,
 * and yields nothing here.
 */
const answeringObservedPullRequests = (
  facts: readonly WorkFact[],
  declaredAt: CanonicalInstant,
  childDeclared: readonly DeclaredPullRequestFact[],
): ObservedPullRequestFact[] =>
  facts.filter(
    (fact): fact is ObservedPullRequestFact =>
      fact.kind === 'pull-request' &&
      fact.outcome === 'observed' &&
      fact.provenance.observedAt >= declaredAt &&
      ((fact.state === 'MERGED' && fact.mergedAt !== null && fact.mergedAt >= declaredAt) ||
        (fact.state === 'OPEN' &&
          fact.draft !== true &&
          fact.updatedAt !== null &&
          fact.updatedAt >= declaredAt &&
          childDeclared.some((declared) => sameLink(declared, fact)))),
  );

const pullRequestEvidence = (fact: PullRequestLinkFact): string =>
  fact.kind === 'declared-pull-request'
    ? `${fact.repository}#${fact.number} (${fact.state.toUpperCase()}) listed by a child session (last active at ${fact.lastActivityAt})`
    : `${fact.repository}#${fact.number} (${fact.state ?? 'unknown'}${
        fact.state === 'MERGED' && fact.mergedAt !== null ? `, merged at ${fact.mergedAt}` : ''
      }) observed on GitHub at ${fact.provenance.observedAt}`;

/** The text names a few pull requests; the evidence carries them all. */
const listEvidence = (facts: readonly PullRequestLinkFact[]): string => {
  const parts = facts.slice(0, MAX_LISTED_PULL_REQUESTS).map(pullRequestEvidence);
  const more = facts.length - parts.length;
  return `${parts.join('; ')}${more > 0 ? ` and ${more} more` : ''}`;
};

const possiblyAnsweredElsewhere = (
  declared: readonly DeclaredPullRequestFact[],
  observed: readonly ObservedPullRequestFact[],
): WorkInterpretation => ({
  evidence: [...declared, ...observed].map((fact) => fact.id),
  kind: 'request-satisfied-elsewhere',
  text: `Possibly answered elsewhere: ${listEvidence([...declared, ...observed])}, after the question.`,
  uncertainty: 'This does not prove it is the same work; the question stays yours until you confirm.',
});

/** What the person's request is called in a sentence. */
const requestLabel = (status: ClaudeDesktopTurnStatus, needsAction: string | null): string =>
  isQuestion(status, needsAction) ? `the question “${needsAction}”` : 'the review request';

const linkPhrase = (session: WorkLinkedSession): string =>
  session.link === 'spawned-from'
    ? `started from this session at ${session.linkedAt}`
    : `reported to this session at ${session.linkedAt}`;

/** Later linked activity, including completion: lineage does not identify the request handled. */
const continuedIn = (sessions: readonly WorkLinkedSession[], askedAt: CanonicalInstant): WorkLinkedSession[] =>
  sessions.filter((session) => session.linkedAt > askedAt);

/** The facts a linked session contributes: what attests the link, then its declaration. */
const linkEvidence = (session: WorkLinkedSession): string[] => [
  ...(session.linkFactId === null ? [] : [session.linkFactId]),
  ...(session.declaration === null ? [] : [session.declaration.factId]),
];

const continuedElsewhere = (sessions: readonly WorkLinkedSession[]): WorkInterpretation => {
  const parts = sessions.slice(0, MAX_LISTED_PULL_REQUESTS).map((session) => {
    const state =
      session.declaration === null
        ? 'no declaration read'
        : `declared ${session.declaration.status.replace('_', ' ')} at ${session.declaration.at}`;
    return `“${session.title}” (${linkPhrase(session)}; ${state})`;
  });
  const more = sessions.length - parts.length;
  return {
    evidence: sessions.flatMap(linkEvidence),
    kind: 'request-continued-elsewhere',
    text: `Older declaration to reconsider: work continued after the question in ${parts.join('; ')}${more > 0 ? ` and ${more} more` : ''}.`,
    uncertainty:
      'The link to that session is attested, but nothing says it settles this request; the question stays yours.',
  };
};

interface ProposalStanding {
  readonly expired: WorkOpenProposal[];
  /** Proposal fact ids still offered. */
  readonly pending: string[];
}

/**
 * An open proposal stops being offered when Claude Desktop's own expiry passed. Later messages
 * do not establish a decision about the proposal; native started/dismissed states are facts.
 */
const proposalStanding = (
  facts: readonly WorkFact[],
  proposals: readonly WorkOpenProposal[],
  now: CanonicalInstant,
): ProposalStanding => {
  const byFact = new Map(proposals.map((proposal) => [proposal.factId, proposal]));
  const standing: ProposalStanding = { expired: [], pending: [] };
  for (const fact of facts) {
    if (fact.kind !== 'proposal' || fact.resolution !== 'open') {
      continue;
    }
    const proposal = byFact.get(fact.id);
    if (proposal?.expiresAt !== null && proposal?.expiresAt !== undefined && proposal.expiresAt <= now) {
      standing.expired.push(proposal);
    } else {
      standing.pending.push(fact.id);
    }
  }
  return standing;
};

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : `${count} ${many}`);

const proposalInterpretations = (standing: ProposalStanding): WorkInterpretation[] => {
  const interpretations: WorkInterpretation[] = [];
  if (standing.pending.length > 0) {
    interpretations.push({
      evidence: standing.pending,
      kind: 'proposal-open',
      text: `${standing.pending.length === 1 ? 'One proposal is' : `${standing.pending.length} proposals are`} open and unanswered.`,
      uncertainty: 'Proposals are the session’s suggestions, not tasks; nothing says they are still wanted.',
    });
  }
  if (standing.expired.length > 0) {
    const latest = standing.expired
      .map((proposal) => proposal.expiresAt ?? '')
      .reduce((left, right) => (right > left ? right : left), '');
    interpretations.push({
      evidence: standing.expired.map((proposal) => proposal.factId),
      kind: 'proposal-expired',
      text: `${plural(standing.expired.length, 'One proposal', 'proposals')} expired in Claude Desktop (latest at ${latest}): ${standing.expired.map((proposal) => `“${proposal.title}”`).join(', ')}.`,
      uncertainty: 'The expiry is Claude Desktop’s own; an expired offer can no longer be started from it.',
    });
  }
  return interpretations;
};

/** Interpretations of the declarations a later turn replaced, most recent first. */
const earlierRequestInterpretations = (
  earlier: readonly WorkEarlierDeclaration[],
  current: WorkRootDeclaration | null,
  currentEvidence: readonly string[],
): WorkInterpretation[] =>
  earlier
    .filter((declaration) => isWorkRequestDeclaration(declaration.status, declaration.needsAction))
    .filter(
      (declaration) =>
        // A question asked again after the reply is the current one: it is restated there, not here.
        !(
          current !== null &&
          declaration.repliedAt !== null &&
          sameQuestion(declaration.needsAction, requestedAction(current))
        ),
    )
    .slice(-MAX_EARLIER_REQUESTS)
    .reverse()
    .map((declaration): WorkInterpretation => {
      const label = requestLabel(declaration.status, declaration.needsAction);
      return {
        evidence: [declaration.factId, ...currentEvidence],
        kind: 'earlier-request-superseded',
        text: `Declaration replaced: ${label} (asked ${declaration.declaredAt}) was replaced by the session’s declaration at ${declaration.supersededAt}.`,
        uncertainty:
          declaration.repliedAt === null
            ? 'No message from you was recorded in between. The session resumed; a replacement declaration does not establish an answer, decision or delivery.'
            : `A message from you was observed at ${declaration.repliedAt}. Its date does not identify an answer to this request; the replacement declaration does not establish a decision or delivery.`,
      };
    });

const DORMANT_DAYS = WORK_REQUEST_DORMANT_AFTER_MS / 86_400_000;

/**
 * The last sign of life after a request, when there has been none for more than
 * `WORK_REQUEST_DORMANT_AFTER_MS`: no later turn or activity in the session family, no message
 * from the person, no linked session started, reporting or declaring. `null` when something
 * happened within the week, or when the family's activity is unknown: an unknown is never silence.
 */
const dormantSince = (
  askedAt: CanonicalInstant,
  harness: WorkRootHarnessInput,
  now: CanonicalInstant,
): CanonicalInstant | null => {
  if (harness.familyLastActivityAt === null) {
    return null;
  }
  const signs = [
    askedAt,
    harness.familyLastActivityAt,
    harness.latestUserFrameAt,
    ...harness.linkedSessions.flatMap((session) => [session.linkedAt, session.declaration?.at ?? null]),
  ].filter((instant): instant is CanonicalInstant => instant !== null);
  const latest = signs.reduce((left, right) => (Date.parse(right) > Date.parse(left) ? right : left));
  return Date.parse(now) - Date.parse(latest) > WORK_REQUEST_DORMANT_AFTER_MS ? latest : null;
};

const dormantRequest = (
  label: string,
  askedAt: CanonicalInstant,
  since: CanonicalInstant,
  evidence: readonly string[],
): WorkInterpretation => ({
  evidence: [...evidence],
  kind: 'request-dormant',
  text:
    Date.parse(since) > Date.parse(askedAt)
      ? `Older declaration to reconsider: ${label} (asked ${askedAt}) has had no session activity since ${since}, more than ${DORMANT_DAYS} days ago: no later turn, no message from you, no linked session active.`
      : `Older declaration to reconsider: ${label} (asked ${askedAt}) has no session activity since: no later turn, no message from you, no linked session active, for more than ${DORMANT_DAYS} days.`,
  uncertainty: 'Nothing closed it either: it stays yours until you answer or archive the session in Claude Desktop.',
});

interface RequestResult {
  readonly attention: WorkAttentionKind;
  readonly interpretations: WorkInterpretation[];
  readonly reconsidered: boolean;
}

/** The root's current request against what followed it: archived, to reconsider, or open. */
const interpretCurrentRequest = (
  declaration: WorkRootDeclaration,
  facts: readonly WorkFact[],
  harness: WorkRootHarnessInput,
  evidence: readonly string[],
  now: CanonicalInstant,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): RequestResult => {
  const askedAt = declaration.at;
  const label = requestLabel(declaration.status, declaration.needsAction);
  const reply =
    harness.latestUserFrameAt !== null && harness.latestUserFrameAt > askedAt ? harness.latestUserFrameAt : null;
  if (harness.archived) {
    return {
      attention: 'none',
      interpretations: [
        {
          evidence: [...evidence],
          kind: 'request-archived',
          text: `Archived in Claude Desktop: the session was archived with ${label} (asked ${askedAt}) as its last declaration.`,
          uncertainty:
            'Archiving is your own action in the harness; this view no longer presents the request as waiting. It does not establish an answer, authorization or delivery.',
        },
      ],
      reconsidered: false,
    };
  }
  const needsAction = requestedAction(declaration);
  const asksPullRequest = needsAction !== null && asksForPullRequest(needsAction);
  const declared = asksPullRequest ? childDeclaredPullRequests(facts, askedAt) : [];
  const observed = asksPullRequest ? answeringObservedPullRequests(facts, askedAt, declared) : [];
  const continued = continuedIn(harness.linkedSessions, askedAt);
  const pullRequestLater = declared.length + observed.length > 0;
  // A week of silence sets a request apart only when no later link already does.
  const dormant = pullRequestLater || continued.length > 0 ? null : dormantSince(askedAt, harness, now);
  const reconsidered = reply !== null || pullRequestLater || continued.length > 0 || dormant !== null;
  let reconsideredBecause = `nothing happened in the session since, for more than ${DORMANT_DAYS} days, but nothing closed it either.`;
  if (pullRequestLater) {
    reconsideredBecause = 'a later pull request may be the answer, but nothing confirms it.';
  } else if (continued.length > 0) {
    reconsideredBecause = 'work continued in a linked session after it, but nothing confirms it settled the question.';
  } else if (reply !== null) {
    reconsideredBecause =
      'a later message was observed, but no native link identifies it as an answer to this request.';
  }
  let reviewUncertainty = 'Declared by the session; no review outcome has been observed.';
  if (dormant !== null) {
    reviewUncertainty =
      'Declared by the session; nothing happened in the session since, and no review outcome has been observed.';
  } else if (reconsidered) {
    reviewUncertainty = 'Declared by the session; something later may be the outcome, but nothing confirms it.';
  }
  const repeated = harness.earlierDeclarations.findLast(
    (earlier) => earlier.repliedAt !== null && sameQuestion(earlier.needsAction, needsAction),
  );
  const asked = repeated
    ? ` It was asked before (${repeated.declaredAt}), you wrote to the session at ${repeated.repliedAt}, and it asked again.`
    : '';
  const interpretations: WorkInterpretation[] = [
    needsAction === null
      ? {
          evidence: [...evidence],
          kind: 'review-ready',
          text: 'The session declared its change ready for a review.',
          uncertainty: reviewUncertainty,
        }
      : {
          evidence: [...evidence],
          kind: 'request-open',
          text: `The session stopped on a question: ${needsAction}`,
          uncertainty: reconsidered
            ? `This is the session’s own last declaration; ${reconsideredBecause}${asked}`
            : `This is the session’s own last declaration; nothing observed since says it was answered.${asked}`,
        },
  ];
  if (reply !== null) {
    interpretations.push({
      evidence: [...evidence],
      kind: 'request-message-observed',
      text: `Message observed in Claude Desktop at ${reply}, after ${label} (asked ${askedAt}); no later declaration has been read.`,
      uncertainty:
        'Only the message date is available. Whether it answers this question is unknown; it establishes no decision, authorization or delivery.',
    });
  }
  if (pullRequestLater) {
    interpretations.push(possiblyAnsweredElsewhere(declared, observed));
  }
  if (continued.length > 0) {
    interpretations.push(continuedElsewhere(continued));
  }
  if (dormant !== null) {
    interpretations.push(dormantRequest(label, askedAt, dormant, evidence));
  }
  return { attention: 'human-request', interpretations, reconsidered };
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
export const interpretWorkRoot = (input: InterpretWorkRootInput): WorkRootInterpretationResult => {
  const now = instantOf(input.now);
  if (now === null) {
    throw new RangeError('interpretWorkRoot requires a valid `now` instant');
  }
  const staleAfterMs = input.staleAfterMs ?? WORK_ATTENTION_STALE_AFTER_MS;
  if (!(Number.isSafeInteger(staleAfterMs) && staleAfterMs > 0)) {
    throw new RangeError('interpretWorkRoot requires a positive `staleAfterMs`');
  }
  const harness = input.harness ?? NO_HARNESS_CONTEXT;
  const interpretations: WorkInterpretation[] = [];
  let attention: WorkAttentionKind = 'none';
  let reconsidered = false;
  const { declaration } = input;
  const declaredTurnEvidence = input.facts
    .filter((fact) => fact.kind === 'declared-turn' && fact.declaredAt === declaration?.at)
    .map((fact) => fact.id);

  if (declaration !== null && isWorkRequestDeclaration(declaration.status, declaration.needsAction)) {
    const request = interpretCurrentRequest(declaration, input.facts, harness, declaredTurnEvidence, now);
    attention = request.attention;
    reconsidered = request.reconsidered;
    interpretations.push(...request.interpretations);
  }
  interpretations.push(
    ...earlierRequestInterpretations(harness.earlierDeclarations, declaration, declaredTurnEvidence),
  );

  const proposals = proposalStanding(input.facts, harness.openProposals, now);
  if (proposals.pending.length > 0 && attention === 'none') {
    attention = 'optional-lead';
  }
  interpretations.push(...proposalInterpretations(proposals));
  const resolvedProposals = input.facts.filter((fact) => fact.kind === 'proposal' && fact.resolution !== 'open');
  if (resolvedProposals.length > 0) {
    const dismissed = resolvedProposals.filter((fact) => fact.kind === 'proposal' && fact.resolution === 'dismissed');
    const started = resolvedProposals.length - dismissed.length;
    interpretations.push({
      evidence: resolvedProposals.map((fact) => fact.id),
      kind: 'proposal-resolved',
      text: [
        started > 0 ? `${started} proposal${started === 1 ? '' : 's'} started` : null,
        dismissed.length > 0 ? `${dismissed.length} proposal${dismissed.length === 1 ? '' : 's'} dismissed` : null,
      ]
        .filter((part) => part !== null)
        .join(', '),
      uncertainty:
        dismissed.length > 0
          ? '“dismissed” is an observed state; the reason is not recorded. “started” says a proposal was launched, not that it finished.'
          : '“started” says a proposal was launched, not that it finished.',
    });
  }

  if (declaration !== null && Date.parse(now) - Date.parse(declaration.at) > staleAfterMs) {
    interpretations.push({
      evidence: declaredTurnEvidence,
      kind: 'declared-status-stale',
      text: `The last declaration dates from ${declaration.at.slice(0, 10)}.`,
      uncertainty:
        'A declaration this old may no longer describe the session; it is kept because nothing newer replaced it.',
    });
  }

  if (input.coverage.unsupportedReason !== null) {
    interpretations.push({
      evidence: [],
      kind: 'coverage-gap',
      text: `The Desktop registry file has a shape this reader does not support: ${input.coverage.unsupportedReason}`,
      uncertainty: 'Only the session’s identity and dates are known; its declaration, if any, was not read.',
    });
  }
  if (input.coverage.sessionJoined === false) {
    interpretations.push({
      evidence: [],
      kind: 'coverage-gap',
      text: 'No collected Session matches this transcript id in the current report.',
      uncertainty:
        'The transcript may not have been collected yet, may have been purged, or may belong to another machine.',
    });
  }
  if (input.coverage.parentMissing) {
    interpretations.push({
      evidence: input.facts.filter((fact) => fact.kind === 'spawned-from').map((fact) => fact.id),
      kind: 'coverage-gap',
      text: 'Spawned from a session the registry does not contain; shown as a root for lack of its parent.',
      uncertainty: 'The parent may have been deleted or may live under another account; this root may be a child.',
    });
  }

  return { attention, interpretations: interpretations.slice(0, maxInterpretations), reconsidered };
};
