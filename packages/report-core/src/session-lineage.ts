import { isCanonicalInstant } from './canonical-instant';
import { isRecord } from './datasets';
import type { SessionDetail } from './session-detail';
import type { UsageRowWithOptionalSource } from './types';

const lineageGroupKey = (row: UsageRowWithOptionalSource) =>
  `${row.source?.machineId ?? ''}\0${row.source?.harnessKey ?? ''}`;

const resolveRootSourceSessionId = (
  row: UsageRowWithOptionalSource,
  rowsBySourceId: Map<string, UsageRowWithOptionalSource>,
) => {
  const sourceSessionId = row.source?.sourceSessionId ?? null;
  if (!sourceSessionId) {
    return null;
  }

  let current = row;
  const seen = new Set<string>();

  while (true) {
    const currentSourceId = current.source?.sourceSessionId ?? null;
    if (!currentSourceId) {
      return sourceSessionId;
    }
    if (seen.has(currentSourceId)) {
      return sourceSessionId;
    }
    seen.add(currentSourceId);

    const declaredRootSourceId = current.source?.rootSourceSessionId ?? null;
    // Classifiers declare their campaign through rootSourceSessionId because they
    // are not execution children. Resolve that declaration through any observed
    // parent chain instead of replacing it with the classifier's own identity.
    const parentSourceId =
      current.source?.parentSourceSessionId ?? (declaredRootSourceId === currentSourceId ? null : declaredRootSourceId);
    if (!parentSourceId || parentSourceId === currentSourceId) {
      return currentSourceId;
    }

    const parent = rowsBySourceId.get(parentSourceId);
    if (!parent) {
      return sourceSessionId;
    }
    current = parent;
  }
};

export const normalizeSessionLineage = <T extends UsageRowWithOptionalSource>(rows: readonly T[]): T[] => {
  const groupedRows = new Map<string, Map<string, UsageRowWithOptionalSource>>();

  for (const row of rows) {
    const sourceSessionId = row.source?.sourceSessionId ?? null;
    if (!sourceSessionId) {
      continue;
    }

    const groupKey = lineageGroupKey(row);
    const group = groupedRows.getOrInsertComputed(groupKey, () => new Map<string, UsageRowWithOptionalSource>());
    group.set(sourceSessionId, row);
  }

  return rows.map((row) => {
    if (!row.source) {
      return { ...row };
    }

    const rowsBySourceId = groupedRows.get(lineageGroupKey(row)) ?? new Map<string, UsageRowWithOptionalSource>();
    const rootSourceSessionId = resolveRootSourceSessionId(row, rowsBySourceId);

    return {
      ...row,
      source: {
        ...row.source,
        rootSourceSessionId,
      },
    };
  });
};

// ---------------------------------------------------------------------------------------------------------
// Launch evidence (ADR 0111): the dated launches and messages a parent session declared, kept beside the
// usage rows so they outlive the harness transcript. Text-free: identities, kind, instant and the native call
// id only, never a label, an agent type or a prompt. Not report data.

export const sessionLaunchEdgeKinds = ['message', 'spawn'] as const;
export type SessionLaunchEdgeKind = (typeof sessionLaunchEdgeKinds)[number];

/** One value per producer; a new producer widens this list (reads only widen, ADR 0075). */
export const sessionLaunchEdgeEvidences = ['claude-tool-call'] as const;
export type SessionLaunchEdgeEvidence = (typeof sessionLaunchEdgeEvidences)[number];

/** The detail contract's own interaction budget: a parent session never declares more edges. */
export const MAX_SESSION_LAUNCH_EDGES = 2048;
const MAX_LAUNCH_IDENTIFIER_LENGTH = 512;
const CONTROL_CHARACTERS = /\p{Cc}/u;

export interface SessionLaunchEdge {
  /** Null when the launch is known but the harness never named the child it started. */
  readonly childSourceSessionId: string | null;
  readonly evidence: SessionLaunchEdgeEvidence;
  readonly kind: SessionLaunchEdgeKind;
  /** The native call id (a Claude `toolUseId`), unique within its parent session. */
  readonly launchKey: string;
  readonly occurredAt: string;
  readonly parentSourceSessionId: string;
}

export interface SessionLaunchEvidence {
  /**
   * False when the capture may have missed a launch: a dropped or oversized line, an unresolved launch
   * result, the interaction budget. Never read a partial capture as "launched nothing else".
   */
  readonly complete: boolean;
  readonly edges: readonly SessionLaunchEdge[];
  readonly parentSourceSessionId: string;
}

const EDGE_KEYS = new Set([
  'childSourceSessionId',
  'evidence',
  'kind',
  'launchKey',
  'occurredAt',
  'parentSourceSessionId',
]);
const EVIDENCE_KEYS = new Set(['complete', 'edges', 'parentSourceSessionId']);

const hasExactKeys = (value: Record<string, unknown>, keys: ReadonlySet<string>): boolean => {
  const own = Object.keys(value);
  return own.length === keys.size && own.every((key) => keys.has(key));
};

// Well-formed UTF-16 only: the SQLite binding stores a lone surrogate as U+FFFD, so two distinct ids
// would collide on one stored key.
const isLaunchIdentifier = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.isWellFormed() &&
  value.trim().length > 0 &&
  value.length <= MAX_LAUNCH_IDENTIFIER_LENGTH &&
  !CONTROL_CHARACTERS.test(value);

const isKnown = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value);

/** Exact keys, bounded identifiers, a canonical instant, a known kind and evidence; anything else is null. */
export const parseSessionLaunchEdge = (value: unknown): SessionLaunchEdge | null => {
  if (!(isRecord(value) && hasExactKeys(value, EDGE_KEYS))) {
    return null;
  }
  const { childSourceSessionId, evidence, kind, launchKey, occurredAt, parentSourceSessionId } = value;
  if (
    !(
      isLaunchIdentifier(parentSourceSessionId) &&
      isLaunchIdentifier(launchKey) &&
      (childSourceSessionId === null || isLaunchIdentifier(childSourceSessionId)) &&
      isCanonicalInstant(occurredAt) &&
      isKnown(sessionLaunchEdgeKinds, kind) &&
      isKnown(sessionLaunchEdgeEvidences, evidence)
    )
  ) {
    return null;
  }
  return { childSourceSessionId, evidence, kind, launchKey, occurredAt, parentSourceSessionId };
};

/** One parent's evidence: every edge valid, its own, and named by a distinct launch key. */
export const parseSessionLaunchEvidence = (value: unknown): SessionLaunchEvidence | null => {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, EVIDENCE_KEYS) &&
      typeof value.complete === 'boolean' &&
      isLaunchIdentifier(value.parentSourceSessionId) &&
      Array.isArray(value.edges) &&
      value.edges.length <= MAX_SESSION_LAUNCH_EDGES
    )
  ) {
    return null;
  }
  const edges: SessionLaunchEdge[] = [];
  const launchKeys = new Set<string>();
  for (const candidate of value.edges) {
    const edge = parseSessionLaunchEdge(candidate);
    if (edge === null || edge.parentSourceSessionId !== value.parentSourceSessionId || launchKeys.has(edge.launchKey)) {
      return null;
    }
    launchKeys.add(edge.launchKey);
    edges.push(edge);
  }
  return { complete: value.complete, edges, parentSourceSessionId: value.parentSourceSessionId };
};

/**
 * The launch evidence of a parsed Claude transcript: one edge per launch or message tool call, keyed by its
 * `toolUseId` and dated by its record. The label and the round link are left out (the round is reader-derived
 * and changes with reader versions). `unreadRecords` counts what may have been a launch the interactions miss:
 * lines the read could not hand to the parser (malformed or oversized), records past the parser's record
 * budget, records it could not place (undated) and launch calls without a call id. Any of them makes the
 * capture partial.
 */
export const claudeLaunchEvidenceFromDetail = (
  sourceSessionId: string,
  detail: Pick<SessionDetail, 'coverage' | 'interactions'>,
  unreadRecords: number,
): SessionLaunchEvidence => {
  const edges: SessionLaunchEdge[] = [];
  const launchKeys = new Set<string>();
  let invalid = false;
  for (const interaction of detail.interactions) {
    const edge = parseSessionLaunchEdge({
      childSourceSessionId: interaction.childSourceSessionId,
      evidence: 'claude-tool-call',
      kind: interaction.kind,
      launchKey: interaction.toolUseId,
      occurredAt: interaction.at,
      parentSourceSessionId: sourceSessionId,
    });
    if (edge === null) {
      invalid = true;
    } else if (!launchKeys.has(edge.launchKey)) {
      launchKeys.add(edge.launchKey);
      edges.push(edge);
    }
  }
  const { childDiscovery, interactionAttribution } = detail.coverage;
  return {
    complete:
      !invalid &&
      edges.length <= MAX_SESSION_LAUNCH_EDGES &&
      unreadRecords === 0 &&
      childDiscovery.status === 'complete' &&
      !interactionAttribution.reasons.includes('interaction-budget'),
    edges: edges.slice(0, MAX_SESSION_LAUNCH_EDGES),
    parentSourceSessionId: sourceSessionId,
  };
};

/**
 * One parent's evidence from several captures of the same session (for example two copies of one
 * transcript): the union of their edges, each launch key once, the first capture's edge first and a
 * null child filled from a later capture. A null capture stands for a copy whose launches are unknown.
 * Complete only when every capture is complete, so a complete result never holds fewer edges than any
 * capture.
 */
export const mergeSessionLaunchEvidence = (
  first: SessionLaunchEvidence,
  others: readonly (SessionLaunchEvidence | null)[],
): SessionLaunchEvidence => {
  const edges = new Map(first.edges.map((edge) => [edge.launchKey, edge]));
  let complete = first.complete;
  for (const capture of others) {
    complete &&= capture?.complete === true;
    for (const edge of capture?.edges ?? []) {
      const known = edges.get(edge.launchKey);
      if (known === undefined || known.childSourceSessionId === null) {
        edges.set(
          edge.launchKey,
          known === undefined ? edge : { ...known, childSourceSessionId: edge.childSourceSessionId },
        );
      }
    }
  }
  return {
    complete: complete && edges.size <= MAX_SESSION_LAUNCH_EDGES,
    edges: [...edges.values()].slice(0, MAX_SESSION_LAUNCH_EDGES),
    parentSourceSessionId: first.parentSourceSessionId,
  };
};
