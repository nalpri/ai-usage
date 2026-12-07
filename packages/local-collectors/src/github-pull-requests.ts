import {
  type BoundedProcessError,
  type BoundedProcessOptions,
  type BoundedProcessRunner,
  runBoundedProcess,
} from '@ai-usage/local-machine/bounded-process';
import { type CanonicalInstant, canonicalInstantFromDate } from '@ai-usage/report-core/canonical-instant';
import { isRecord } from '@ai-usage/report-core/datasets';
import { normalizeIsoTimestamp } from '@ai-usage/report-core/provider-status';
import { decodeForeign } from '@ai-usage/report-core/schema-boundary';
import {
  PULL_REQUEST_HISTORY_BOUNDS,
  PULL_REQUEST_STATES,
  type PullRequestCheckRollup,
  type PullRequestHistory,
  type PullRequestMilestone,
  type PullRequestObservation,
  type PullRequestObservationOutcome,
  type PullRequestState,
  WORK_ATTENTION_BOUNDS,
} from '@ai-usage/report-core/work-attention';
import { Effect } from 'effect';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';

/**
 * External fact: what GitHub shows for one explicitly linked pull request at one instant, read
 * through the operator's own `gh` CLI and credentials. The engine never holds a token of its own:
 * one `gh auth token` read selects the active account, or `--user` selects the locally configured
 * account for an owner. Its token is handed to every read through `GH_TOKEN` for this batch only,
 * never stored, logged or echoed into an observation.
 *
 * `gh` writes its diagnostics to stderr, which the bounded runner discards. Failures are
 * therefore classified from exit codes and from stdout alone:
 *
 * - exit 4 is `gh`'s documented "authentication required" (no credentials at all);
 * - any other non-zero exit with no stdout is followed by one bounded REST read
 *   (`gh api repos/{owner}/{name}/pulls/{number}`), whose error body `gh` prints on stdout:
 *   HTTP 404 is `not-found`, HTTP 401 is `unauthenticated`, anything else or no body is
 *   `network` with the status in the message.
 *
 * A failed observation keeps its outcome and leaves every GitHub-reported field null, so the last
 * successful observation remains the latest fact and the failure stays visible beside it.
 */

export interface PullRequestLink {
  readonly discoveryRole?: 'author' | 'review-requested' | 'team-review-requested' | null;
  readonly host: string;
  readonly number: number;
  /** `owner/name`. */
  readonly repository: string;
}

export const GITHUB_PULL_REQUEST_DEFAULTS = {
  maxLinks: 40,
  maxOutputBytes: 1024 * 1024,
  timeoutMs: 10_000,
} as const;

export const SUPPORTED_GITHUB_HOST = 'github.com';

export interface ObservePullRequestsOptions {
  /** A `gh`-known login whose stored token answers this batch; absent means the CLI's active account. */
  readonly account?: { readonly ghUser: string };
  /** Variables handed to `gh` by name on top of the runner allow-list (keyring access on Linux). */
  readonly environment?: Readonly<Record<string, string>>;
  readonly links: readonly PullRequestLink[];
  readonly machineId: string;
  readonly maxLinks?: number;
  readonly maxOutputBytes?: number;
  readonly now: () => Date;
  readonly run?: BoundedProcessRunner;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface PullRequestObservationBatch {
  /** The `gh` login used, or null for the CLI's active account (not resolved here). */
  readonly accountLabel: string | null;
  readonly observations: readonly PullRequestObservation[];
  /** Links that were malformed (empty host, repository not `owner/name`, number not positive). */
  readonly rejected: number;
  readonly truncated: boolean;
}

const REPOSITORY_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/;
const PULL_REQUEST_FIELDS = [
  'state',
  'isDraft',
  'reviewDecision',
  'createdAt',
  'closedAt',
  'mergedAt',
  'mergeable',
  'mergeStateStatus',
  'updatedAt',
  'title',
  'url',
  'headRefName',
  'baseRefName',
  'isCrossRepository',
  'statusCheckRollup',
] as const;
const GH_AUTHENTICATION_REQUIRED_EXIT_CODE = 4;
const CHECK_SUCCESS = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
const CHECK_FAILURE = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT']);
const CHECK_PENDING = new Set(['PENDING', 'IN_PROGRESS', 'QUEUED', 'EXPECTED', 'WAITING']);

/** Forced for every `gh` call: no prompts, no pager, no colour, no update check. */
const GH_ENVIRONMENT: Readonly<Record<string, string>> = {
  CLICOLOR: '0',
  GH_NO_UPDATE_NOTIFIER: '1',
  GH_PAGER: 'cat',
  GH_PROMPT_DISABLED: '1',
  NO_COLOR: '1',
};

const { maxDetailText, maxPath, maxShortText } = WORK_ATTENTION_BOUNDS;

const linkKey = (link: PullRequestLink): string =>
  JSON.stringify([link.host, link.repository.toLowerCase(), link.number]);

const normalizeLink = (link: PullRequestLink): PullRequestLink | null => {
  const host = typeof link.host === 'string' ? link.host.trim().toLowerCase() : '';
  const repository = typeof link.repository === 'string' ? link.repository.trim() : '';
  if (
    host.length === 0 ||
    host.length > maxShortText ||
    !REPOSITORY_PATTERN.test(repository) ||
    repository.length > maxShortText ||
    !Number.isSafeInteger(link.number) ||
    link.number <= 0
  ) {
    return null;
  }
  return { discoveryRole: link.discoveryRole ?? null, host, number: link.number, repository };
};

const failedObservation = (
  context: { readonly accountLabel: string | null; readonly machineId: string; readonly observedAt: CanonicalInstant },
  link: PullRequestLink,
  outcome: Exclude<PullRequestObservationOutcome, 'observed'>,
  outcomeMessage: string,
): PullRequestObservation => ({
  accountLabel: context.accountLabel,
  baseRef: null,
  checksRollup: null,
  closedAt: null,
  createdAt: null,
  discoveryRole: link.discoveryRole ?? null,
  draft: null,
  headRef: null,
  host: link.host,
  machineId: context.machineId,
  mergeable: null,
  mergedAt: null,
  mergeStateStatus: null,
  number: link.number,
  observedAt: context.observedAt,
  outcome,
  outcomeMessage: outcomeMessage.slice(0, maxDetailText),
  repository: link.repository,
  reviewDecision: null,
  state: null,
  title: null,
  unresolvedReviewThreads: null,
  updatedAt: null,
  url: null,
});

/** One check item's effective status: a status context's `state`, or a check run's conclusion once completed. */
const checkItemStatus = (item: unknown): string | null => {
  if (!isRecord(item)) {
    return null;
  }
  if (typeof item.state === 'string') {
    return item.state;
  }
  if (item.status === 'COMPLETED' && typeof item.conclusion === 'string') {
    return item.conclusion;
  }
  return typeof item.status === 'string' ? item.status : null;
};

export const rollupChecks = (items: unknown): PullRequestCheckRollup => {
  if (!Array.isArray(items) || items.length === 0) {
    return 'unknown';
  }
  let pending = false;
  let unknown = false;
  for (const item of items) {
    const status = checkItemStatus(item);
    if (status === null) {
      unknown = true;
    } else if (CHECK_FAILURE.has(status)) {
      return 'failure';
    } else if (CHECK_PENDING.has(status)) {
      pending = true;
    } else if (!CHECK_SUCCESS.has(status)) {
      unknown = true;
    }
  }
  if (pending) {
    return 'pending';
  }
  return unknown ? 'unknown' : 'success';
};

interface ParsedPullRequest {
  readonly baseRef: string;
  readonly checksRollup: PullRequestCheckRollup;
  readonly closedAt: CanonicalInstant | null;
  readonly createdAt: CanonicalInstant | null;
  /** True when the head branch lives in another repository (a fork); absent when not reported. */
  readonly crossRepository: boolean | null;
  readonly draft: boolean;
  readonly headRef: string;
  readonly lifecycleDateMessage: string | null;
  readonly mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null;
  readonly mergedAt: CanonicalInstant | null;
  readonly mergeStateStatus: string | null;
  readonly reviewDecision: string | null;
  readonly state: PullRequestState;
  readonly title: string;
  readonly updatedAt: CanonicalInstant;
  readonly url: string;
}

/**
 * The text `String(list)` gives for a JSON list of timestamp text, read without recursion so that no
 * nesting depth overflows the stack: elements joined by commas, nested lists joined in place, `null`
 * as empty text. `undefined` when the value is not a list or holds an object. An object is not a
 * timestamp: its text is `[object Object]`, or its conversion throws when its `toString` is not
 * callable. A date parser may skip that text (before the date, or inside a parenthesized comment),
 * so the hand parser's `String` coercion accepted such lists by accident; they are refused.
 */
const timestampListText = (value: unknown): string | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  let text = '';
  const stack: { readonly items: readonly unknown[]; index: number }[] = [{ index: 0, items: value }];
  for (let frame = stack.at(-1); frame !== undefined; frame = stack.at(-1)) {
    if (frame.index >= frame.items.length) {
      stack.pop();
      continue;
    }
    const item: unknown = frame.items[frame.index];
    text += frame.index > 0 ? ',' : '';
    frame.index += 1;
    if (Array.isArray(item)) {
      stack.push({ index: 0, items: item });
    } else if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      text += String(item);
    } else if (item !== null) {
      return undefined;
    }
  }
  return text;
};

/**
 * A timestamp as `gh` prints it, typed before `normalizeIsoTimestamp` converts it: ISO text, epoch
 * milliseconds, or a list, at any depth, of text, numbers, booleans and nulls read as its joined
 * text, as the hand parser read it through `String`. No other JSON value is a timestamp, so none
 * reaches the conversion: an object whose `toString` is not callable can no longer make it throw.
 */
export const GhTimestamp = Schema.Union([
  Schema.String,
  Schema.Number,
  Schema.declare((value: unknown): value is readonly unknown[] => timestampListText(value) !== undefined, {
    expected: 'a list of timestamp text',
  }),
]);
const decodeTimestamp = decodeForeign(GhTimestamp);

/** The instant a decoded `gh` timestamp names, or `null` when it names none. */
export const ghTimestampInstant = (value: typeof GhTimestamp.Type): CanonicalInstant | null =>
  normalizeIsoTimestamp(typeof value === 'object' ? timestampListText(value) : value);

/**
 * An optional instant: absent, null or empty is `null`; a value of another type, or one that names
 * no date, is `undefined`. Malformed lifecycle dates degrade to a message instead of refusing the read.
 */
const optionalInstant = (value: unknown): CanonicalInstant | null | undefined => {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const decoded = decodeTimestamp(value);
  return Result.isSuccess(decoded) ? (ghTimestampInstant(decoded.success) ?? undefined) : undefined;
};

/** The JSON document `gh` printed, or `undefined` when stdout is not JSON (refused like any other bad shape). */
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * `gh pr view --json` with the fields this collector requests. `gh` owns the format, so unknown keys
 * are ignored. `mergedAt` and `updatedAt` are typed here; the lifecycle dates stay `Unknown` and
 * are typed one by one, so a malformed one degrades to a message instead of refusing the read.
 */
const PullRequestViewSchema = Schema.Struct({
  baseRefName: Schema.String,
  closedAt: Schema.optional(Schema.Unknown),
  createdAt: Schema.optional(Schema.Unknown),
  headRefName: Schema.String,
  isCrossRepository: Schema.optional(Schema.Unknown),
  isDraft: Schema.Boolean,
  mergeable: Schema.optional(Schema.NullOr(Schema.Literals(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']))),
  mergedAt: Schema.optional(Schema.NullOr(GhTimestamp)),
  mergeStateStatus: Schema.optional(Schema.NullOr(Schema.String)),
  reviewDecision: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.Literals(PULL_REQUEST_STATES),
  statusCheckRollup: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
  title: Schema.String,
  updatedAt: GhTimestamp,
  url: Schema.String.check(Schema.isMaxLength(maxPath)),
});
const decodePullRequestView = decodeForeign(PullRequestViewSchema);

/** The web URL must name exactly the linked pull request: `https://<host>/<owner>/<name>/pull/<number>`. */
const urlMatchesLink = (url: string, link: PullRequestLink): boolean => {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/');
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === link.host &&
      segments.length === 5 &&
      `${segments[1]}/${segments[2]}`.toLowerCase() === link.repository.toLowerCase() &&
      segments[3] === 'pull' &&
      segments[4] === String(link.number)
    );
  } catch {
    return false;
  }
};

/** Strict read of `gh pr view --json`: expected keys with expected types, unknown keys ignored. */
export const parsePullRequestView = (stdout: string, link: PullRequestLink): ParsedPullRequest | null => {
  const decoded = decodePullRequestView(parseJson(stdout));
  if (Result.isFailure(decoded)) {
    return null;
  }
  const view = decoded.success;
  const mergedAt = optionalInstant(view.mergedAt);
  const updatedAt = ghTimestampInstant(view.updatedAt);
  if (mergedAt === undefined || updatedAt === null || !urlMatchesLink(view.url, link)) {
    return null;
  }
  const createdAt = optionalInstant(view.createdAt);
  const closedAt = optionalInstant(view.closedAt);
  const invalidDates = [
    createdAt === undefined ? 'createdAt' : null,
    closedAt === undefined ? 'closedAt' : null,
  ].filter((field) => field !== null);
  return {
    baseRef: view.baseRefName.slice(0, maxShortText),
    checksRollup: rollupChecks(view.statusCheckRollup),
    closedAt: closedAt ?? null,
    createdAt: createdAt ?? null,
    crossRepository: typeof view.isCrossRepository === 'boolean' ? view.isCrossRepository : null,
    draft: view.isDraft,
    headRef: view.headRefName.slice(0, maxShortText),
    lifecycleDateMessage: invalidDates.length > 0 ? `Invalid lifecycle dates: ${invalidDates.join(', ')}` : null,
    mergeable: view.mergeable ?? null,
    mergedAt,
    mergeStateStatus: view.mergeStateStatus?.slice(0, maxShortText) ?? null,
    reviewDecision: view.reviewDecision ? view.reviewDecision.slice(0, maxShortText) : null,
    state: view.state,
    title: view.title.slice(0, maxShortText),
    updatedAt,
    url: view.url,
  };
};

type GhRead =
  | { readonly kind: 'completed'; readonly exitCode: number; readonly stdout: string }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'output-limit' }
  | { readonly kind: 'failed' };

interface RunContext {
  readonly accountLabel: string | null;
  readonly base: Pick<BoundedProcessOptions, 'maximumOutputBytes' | 'signal' | 'timeoutMs'>;
  readonly environment: Readonly<Record<string, string>>;
  readonly machineId: string;
  readonly now: () => Date;
  readonly run: BoundedProcessRunner;
}

const ghReadFailure = (kind: BoundedProcessError['kind']): GhRead => {
  switch (kind) {
    case 'timed-out':
      return { kind: 'timeout' };
    case 'unavailable':
      return { kind: 'unavailable' };
    case 'output-limit':
      return { kind: 'output-limit' };
    default:
      return { kind: 'failed' };
  }
};

const gh = (context: RunContext, args: readonly string[]): Effect.Effect<GhRead> =>
  context.run({ ...context.base, args, command: 'gh', env: context.environment }).pipe(
    Effect.map((result): GhRead => ({ exitCode: result.exitCode, kind: 'completed', stdout: result.stdout })),
    Effect.catch((error) => Effect.succeed<GhRead>(ghReadFailure(error.kind))),
  );

interface Classification {
  /** Whether later links in this run should be skipped with the same outcome. */
  readonly haltsRun: boolean;
  readonly message: string;
  readonly outcome: Exclude<PullRequestObservationOutcome, 'observed'>;
}

/** A REST error body as `gh api` prints it: the HTTP status as text (`"404"`); a number is no status. */
const decodeRestErrorBody = decodeForeign(Schema.Struct({ status: Schema.String }));

const classifyRestError = (read: GhRead): Classification => {
  if (read.kind === 'timeout') {
    return { haltsRun: true, message: 'gh timed out during the follow-up REST read', outcome: 'timeout' };
  }
  if (read.kind !== 'completed') {
    return { haltsRun: false, message: `gh follow-up REST read ${read.kind}`, outcome: 'invalid' };
  }
  const body = read.stdout.trim();
  if (body.length === 0) {
    return {
      haltsRun: true,
      message: 'gh exited 1 without output (network failure or not found)',
      outcome: 'network',
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { haltsRun: false, message: 'gh follow-up REST read returned an unreadable body', outcome: 'invalid' };
  }
  if (read.exitCode === 0) {
    return {
      haltsRun: false,
      message: 'gh pr view failed although the REST read of the same pull request succeeded',
      outcome: 'invalid',
    };
  }
  const errorBody = decodeRestErrorBody(value);
  const status = Result.isSuccess(errorBody) ? errorBody.success.status : null;
  if (status === '404') {
    return {
      haltsRun: false,
      message: 'GitHub returned HTTP 404 (not found or not visible to this account)',
      outcome: 'not-found',
    };
  }
  if (status === '401') {
    return { haltsRun: true, message: 'GitHub rejected the credentials (HTTP 401)', outcome: 'unauthenticated' };
  }
  if (status === '403') {
    return { haltsRun: false, message: 'GitHub returned HTTP 403 (forbidden or rate limited)', outcome: 'network' };
  }
  return {
    haltsRun: false,
    message: status === null ? 'GitHub returned an error without an HTTP status' : `GitHub returned HTTP ${status}`,
    outcome: 'network',
  };
};

/**
 * One GraphQL read per pull request: unresolved review threads (counted on an open pull request
 * only) and the status history. Reviews are filtered to approvals and change requests server-side,
 * timeline items to draft, ready, close and reopen events, so comment traffic never fills the
 * bounds; `last` keeps the newest when a connection holds more.
 */
const PULL_REQUEST_DETAIL_QUERY = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100) { totalCount nodes { isResolved } } reviews(last: ${String(PULL_REQUEST_HISTORY_BOUNDS.maxReviews)}, states: [APPROVED, CHANGES_REQUESTED]) { totalCount nodes { state submittedAt author { login } } } timelineItems(last: ${String(PULL_REQUEST_HISTORY_BOUNDS.maxTimelineEvents)}, itemTypes: [READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, CLOSED_EVENT, REOPENED_EVENT]) { totalCount nodes { __typename ... on ReadyForReviewEvent { createdAt actor { login } } ... on ConvertToDraftEvent { createdAt actor { login } } ... on ClosedEvent { createdAt actor { login } } ... on ReopenedEvent { createdAt actor { login } } } } } } }`;
interface ReviewThreadRead {
  readonly count: number | null;
  readonly message: string | null;
}
const unknownReviewThreads = (reason: string): ReviewThreadRead => ({
  count: null,
  message: `Review threads unavailable: ${reason}`,
});

interface HistoryRead {
  readonly history: PullRequestHistory | null;
  readonly message: string | null;
}
const unknownHistory = (reason: string): HistoryRead => ({
  history: null,
  message: `Status history unavailable: ${reason}`,
});

/** Only a complete connection establishes a count; partial GraphQL data never establishes zero. */
const parseReviewThreads = (connection: unknown): ReviewThreadRead => {
  const decoded = decodeReviewThreadConnection(connection);
  if (Result.isFailure(decoded)) {
    return unknownReviewThreads('invalid review thread connection');
  }
  const { nodes, totalCount } = decoded.success;
  if (totalCount > 100) {
    return unknownReviewThreads('more than 100 threads; count is incomplete');
  }
  if (!Array.isArray(nodes) || nodes.length !== totalCount) {
    return unknownReviewThreads('incomplete review thread connection');
  }
  const threads = decodeReviewThreadNodes(nodes);
  if (Result.isFailure(threads)) {
    return unknownReviewThreads('invalid review thread node');
  }
  return { count: threads.success.filter((thread) => !thread.isResolved).length, message: null };
};

const REVIEW_MILESTONES = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes-requested' } as const;
const TIMELINE_MILESTONES = {
  ReadyForReviewEvent: 'ready-for-review',
  ConvertToDraftEvent: 'converted-to-draft',
  ClosedEvent: 'closed',
  ReopenedEvent: 'reopened',
} as const;

/** A non-negative safe integer, as GraphQL reports `totalCount`. */
const Count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const decodeReviewThreadConnection = decodeForeign(
  Schema.Struct({ nodes: Schema.optional(Schema.Unknown), totalCount: Count }),
);
const decodeReviewThreadNodes = decodeForeign(Schema.Array(Schema.Struct({ isResolved: Schema.Boolean })));

/** A deleted account is reported as a null author; that leaves the milestone without an actor. */
const Actor = Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.String.check(Schema.isMinLength(1)) })));

/** A history connection: no more nodes than `totalCount`; fewer means GitHub held more than it returned. */
const atMostTotalCount = Schema.makeFilter(
  (connection: { readonly nodes: readonly unknown[]; readonly totalCount: number }) =>
    connection.nodes.length <= connection.totalCount || 'Expected at most totalCount nodes',
);
/** The connection is bounded by `totalCount` before any node is read, as the hand parser did. */
const decodeHistoryConnection = decodeForeign(
  Schema.Struct({ nodes: Schema.Array(Schema.Unknown), totalCount: Count }).check(atMostTotalCount),
);
const decodeReviewNodes = decodeForeign(
  Schema.Array(
    Schema.Struct({
      author: Actor,
      state: Schema.Literals(['APPROVED', 'CHANGES_REQUESTED']),
      submittedAt: Schema.optional(Schema.Unknown),
    }),
  ),
);
const decodeTimelineNodes = decodeForeign(
  Schema.Array(
    Schema.Struct({
      __typename: Schema.Literals(['ReadyForReviewEvent', 'ConvertToDraftEvent', 'ClosedEvent', 'ReopenedEvent']),
      actor: Actor,
      createdAt: Schema.optional(Schema.Unknown),
    }),
  ),
);

interface HistoryConnection {
  readonly complete: boolean;
  readonly items: readonly PullRequestMilestone[];
}

/** A milestone needs a readable instant; `null` when any node lacks one, like a malformed node. */
const milestonesOf = (
  nodes: readonly {
    readonly at: unknown;
    readonly actor: { readonly login: string } | null | undefined;
    readonly kind: PullRequestMilestone['kind'];
  }[],
): PullRequestMilestone[] | null => {
  const items: PullRequestMilestone[] = [];
  for (const node of nodes) {
    const at = optionalInstant(node.at);
    if (at === undefined || at === null) {
      return null;
    }
    items.push({ actor: node.actor ? node.actor.login.slice(0, maxShortText) : null, at, kind: node.kind });
  }
  return items;
};

/** `null` when the connection is malformed; `complete` is false when it held more than it returned. */
const reviewHistory = (value: unknown): HistoryConnection | null => {
  const connection = decodeHistoryConnection(value);
  if (Result.isFailure(connection)) {
    return null;
  }
  const nodes = decodeReviewNodes(connection.success.nodes);
  if (Result.isFailure(nodes)) {
    return null;
  }
  const items = milestonesOf(
    nodes.success.map((node) => ({ actor: node.author, at: node.submittedAt, kind: REVIEW_MILESTONES[node.state] })),
  );
  return items === null ? null : { complete: nodes.success.length === connection.success.totalCount, items };
};

const timelineHistory = (value: unknown): HistoryConnection | null => {
  const connection = decodeHistoryConnection(value);
  if (Result.isFailure(connection)) {
    return null;
  }
  const nodes = decodeTimelineNodes(connection.success.nodes);
  if (Result.isFailure(nodes)) {
    return null;
  }
  const items = milestonesOf(
    nodes.success.map((node) => ({
      actor: node.actor,
      at: node.createdAt,
      kind: TIMELINE_MILESTONES[node.__typename],
    })),
  );
  return items === null ? null : { complete: nodes.success.length === connection.success.totalCount, items };
};

const parseHistory = (pullRequest: PullRequestNode): HistoryRead => {
  const reviews = reviewHistory(pullRequest.reviews);
  const timeline = timelineHistory(pullRequest.timelineItems);
  if (reviews === null || timeline === null) {
    return unknownHistory(reviews === null ? 'invalid review connection' : 'invalid timeline connection');
  }
  const items = [...reviews.items, ...timeline.items].sort(
    (left, right) => left.at.localeCompare(right.at) || left.kind.localeCompare(right.kind),
  );
  return { history: { complete: reviews.complete && timeline.complete, items }, message: null };
};

interface DetailRead {
  readonly history: HistoryRead;
  readonly reviewThreads: ReviewThreadRead;
}
const unknownDetail = (reason: string): DetailRead => ({
  history: unknownHistory(reason),
  reviewThreads: unknownReviewThreads(reason),
});

/** A GraphQL response: an `errors` member, when present, must be an empty array. */
const decodeGraphQlEnvelope = decodeForeign(
  Schema.Struct({ errors: Schema.optional(Schema.Array(Schema.Unknown).check(Schema.isMaxLength(0))) }),
);
/** The pull request node; each connection is read on its own, so one malformed connection spoils only itself. */
const PullRequestNodeSchema = Schema.Struct({
  reviews: Schema.optional(Schema.Unknown),
  reviewThreads: Schema.optional(Schema.Unknown),
  timelineItems: Schema.optional(Schema.Unknown),
});
type PullRequestNode = typeof PullRequestNodeSchema.Type;
const decodePullRequestNode = decodeForeign(
  Schema.Struct({ data: Schema.Struct({ repository: Schema.Struct({ pullRequest: PullRequestNodeSchema }) }) }),
);

/** Errors anywhere in the response establish nothing: GraphQL may return partial data beside them. */
const parsePullRequestDetail = (stdout: string): DetailRead => {
  const body = parseJson(stdout);
  if (body === undefined) {
    return unknownDetail('invalid GraphQL response');
  }
  if (Result.isFailure(decodeGraphQlEnvelope(body))) {
    return unknownDetail('GraphQL response contains errors');
  }
  const node = decodePullRequestNode(body);
  if (Result.isFailure(node)) {
    return unknownDetail('invalid pull request node');
  }
  const pullRequest = node.success.data.repository.pullRequest;
  return { history: parseHistory(pullRequest), reviewThreads: parseReviewThreads(pullRequest.reviewThreads) };
};

const observeDetail = (context: RunContext, link: PullRequestLink): Effect.Effect<DetailRead> =>
  Effect.gen(function* () {
    const [owner, name] = link.repository.split('/');
    const response = yield* gh(context, [
      'api',
      'graphql',
      '-f',
      `query=${PULL_REQUEST_DETAIL_QUERY}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `name=${name}`,
      '-F',
      `number=${String(link.number)}`,
    ]);
    if (response.kind !== 'completed') {
      return unknownDetail(`gh ${response.kind}`);
    }
    if (response.exitCode !== 0) {
      return unknownDetail(`gh exited ${String(response.exitCode)}`);
    }
    return parsePullRequestDetail(response.stdout);
  }).pipe(Effect.catchDefect(() => Effect.succeed(unknownDetail('gh runner failed'))));

const observeLink = (
  context: RunContext,
  link: PullRequestLink,
): Effect.Effect<{ readonly observation: PullRequestObservation; readonly halt: Classification | null }> =>
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  Effect.gen(function* () {
    const observedAt = canonicalInstantFromDate(context.now());
    const failure = (classification: Classification) => ({
      halt: classification.haltsRun ? classification : null,
      observation: failedObservation(
        { accountLabel: context.accountLabel, machineId: context.machineId, observedAt },
        link,
        classification.outcome,
        classification.message,
      ),
    });
    const view = yield* gh(context, [
      'pr',
      'view',
      String(link.number),
      '--repo',
      link.repository,
      '--json',
      PULL_REQUEST_FIELDS.join(','),
    ]);
    if (view.kind === 'timeout') {
      return failure({ haltsRun: true, message: 'gh timed out', outcome: 'timeout' });
    }
    if (view.kind === 'unavailable') {
      return failure({ haltsRun: true, message: 'gh is not installed', outcome: 'disabled' });
    }
    if (view.kind === 'output-limit') {
      return failure({ haltsRun: false, message: 'gh output exceeded the size ceiling', outcome: 'invalid' });
    }
    if (view.kind === 'failed') {
      return failure({ haltsRun: false, message: 'gh output could not be read', outcome: 'invalid' });
    }
    if (view.exitCode === 0) {
      const parsed = parsePullRequestView(view.stdout, link);
      if (parsed === null) {
        return failure({
          haltsRun: false,
          message: 'gh returned an unexpected pull request shape',
          outcome: 'invalid',
        });
      }
      const detail = yield* observeDetail(context, link);
      // Unresolved threads only matter, and are only counted, while the pull request is open.
      const reviewThreads = parsed.state === 'OPEN' ? detail.reviewThreads : { count: null, message: null };
      return {
        halt: null,
        observation: {
          accountLabel: context.accountLabel,
          baseRef: parsed.baseRef,
          checksRollup: parsed.checksRollup,
          closedAt: parsed.closedAt,
          createdAt: parsed.createdAt,
          ...(parsed.crossRepository === null ? {} : { crossRepository: parsed.crossRepository }),
          discoveryRole: link.discoveryRole ?? null,
          draft: parsed.draft,
          headRef: parsed.headRef,
          ...(detail.history.history === null ? {} : { history: detail.history.history }),
          host: link.host,
          machineId: context.machineId,
          mergeable: parsed.mergeable,
          mergedAt: parsed.mergedAt,
          mergeStateStatus: parsed.mergeStateStatus,
          number: link.number,
          observedAt,
          outcome: 'observed',
          outcomeMessage:
            [reviewThreads.message, detail.history.message, parsed.lifecycleDateMessage]
              .filter((message) => message !== null)
              .join('; ') || null,
          repository: link.repository,
          reviewDecision: parsed.reviewDecision,
          state: parsed.state,
          title: parsed.title,
          unresolvedReviewThreads: reviewThreads.count,
          updatedAt: parsed.updatedAt,
          url: parsed.url,
        },
      };
    }
    if (view.exitCode === GH_AUTHENTICATION_REQUIRED_EXIT_CODE) {
      return failure({
        haltsRun: true,
        message: 'gh reported that authentication is required (exit 4)',
        outcome: 'unauthenticated',
      });
    }
    if (view.stdout.trim().length > 0) {
      return failure({
        haltsRun: false,
        message: `gh exited ${String(view.exitCode)} with unexpected output`,
        outcome: 'invalid',
      });
    }
    const rest = yield* gh(context, ['api', `repos/${link.repository}/pulls/${String(link.number)}`]);
    return failure(classifyRestError(rest));
  });

const resolveAccountToken = (
  context: Omit<RunContext, 'environment'>,
  ghUser: string | null,
  environment: Readonly<Record<string, string>>,
): Effect.Effect<{ readonly token: string } | { readonly failure: Classification }> =>
  Effect.gen(function* () {
    const read = yield* gh({ ...context, environment }, [
      'auth',
      'token',
      ...(ghUser === null ? [] : ['--user', ghUser]),
      '--hostname',
      SUPPORTED_GITHUB_HOST,
    ]);
    if (read.kind === 'timeout') {
      return {
        failure: { haltsRun: true, message: 'gh timed out while reading the account token', outcome: 'timeout' },
      };
    }
    if (read.kind === 'unavailable') {
      return { failure: { haltsRun: true, message: 'gh is not installed', outcome: 'disabled' } };
    }
    if (read.kind !== 'completed' || read.exitCode !== 0 || read.stdout.trim().length === 0) {
      return {
        failure: {
          haltsRun: true,
          message: `gh has no stored token for ${ghUser ?? 'the active account'} on ${SUPPORTED_GITHUB_HOST}`,
          outcome: 'unauthenticated',
        },
      };
    }
    return { token: read.stdout.trim() };
  });

/**
 * Observes each distinct link once, in order, up to `maxLinks`. Hosts other than github.com are
 * recorded as `disabled`. After a run-halting failure (timeout, missing `gh`, no credentials,
 * network silence) the remaining links are recorded with that outcome without another call, so
 * an offline machine costs at most three process spawns per cycle (token, view, REST). Each
 * successful OPEN view adds one bounded review-thread read; its failure never halts later links. Never fails.
 */
export const observePullRequests = (options: ObservePullRequestsOptions): Effect.Effect<PullRequestObservationBatch> =>
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  Effect.gen(function* () {
    const maxLinks = options.maxLinks ?? GITHUB_PULL_REQUEST_DEFAULTS.maxLinks;
    const unique = new Map<string, PullRequestLink>();
    let rejected = 0;
    for (const candidate of options.links) {
      const link = normalizeLink(candidate);
      if (link === null) {
        rejected += 1;
        continue;
      }
      const key = linkKey(link);
      const first = unique.get(key);
      const discoveryRole = link.discoveryRole ?? null;
      if (first === undefined) {
        unique.set(key, link);
      } else if (first.discoveryRole === null && discoveryRole !== null) {
        unique.set(key, { ...first, discoveryRole });
      }
    }
    const selected = [...unique.values()].slice(0, maxLinks);
    const truncated = unique.size > selected.length;
    const accountLabel = options.account?.ghUser ?? null;
    const baseContext: Omit<RunContext, 'environment'> = {
      accountLabel,
      base: {
        maximumOutputBytes: options.maxOutputBytes ?? GITHUB_PULL_REQUEST_DEFAULTS.maxOutputBytes,
        timeoutMs: options.timeoutMs ?? GITHUB_PULL_REQUEST_DEFAULTS.timeoutMs,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
      machineId: options.machineId,
      now: options.now,
      run: options.run ?? runBoundedProcess,
    };
    const baseEnvironment = { ...GH_ENVIRONMENT, ...options.environment };
    const observations: PullRequestObservation[] = [];
    const supported = selected.filter((link) => link.host === SUPPORTED_GITHUB_HOST);
    for (const link of selected) {
      if (link.host !== SUPPORTED_GITHUB_HOST) {
        observations.push(
          failedObservation(
            { accountLabel, machineId: options.machineId, observedAt: canonicalInstantFromDate(options.now()) },
            link,
            'disabled',
            'host not supported in this version',
          ),
        );
      }
    }
    if (supported.length === 0) {
      return { accountLabel, observations, rejected, truncated };
    }
    let halt: Classification | null = null;
    let environment: Readonly<Record<string, string>> = baseEnvironment;
    // Resolve even the active account explicitly: automatic credential lookup in `gh pr view`
    // can fail under the engine while the bounded `gh auth token` read succeeds.
    const resolved = yield* resolveAccountToken(baseContext, options.account?.ghUser ?? null, baseEnvironment);
    if ('failure' in resolved) {
      halt = resolved.failure;
    } else {
      // The token stays in this batch and reaches `gh` only through its environment.
      environment = { ...baseEnvironment, GH_TOKEN: resolved.token };
    }
    const context: RunContext = { ...baseContext, environment };
    for (const link of supported) {
      if (halt !== null) {
        observations.push(
          failedObservation(
            { accountLabel, machineId: options.machineId, observedAt: canonicalInstantFromDate(options.now()) },
            link,
            halt.outcome,
            `not attempted: ${halt.message}`,
          ),
        );
        continue;
      }
      const result = yield* observeLink(context, link);
      observations.push(result.observation);
      halt = result.halt;
    }
    return { accountLabel, observations, rejected, truncated };
  });
