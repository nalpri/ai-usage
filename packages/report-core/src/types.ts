import type { SessionVcsContext } from './session-vcs';

export interface Rates {
  cr: number;
  cw: number;
  in: number;
  out: number;
}

export type TitleSource = 'ai' | 'first-prompt' | 'agent-role' | 'id' | 'desktop';

export const originProvenanceKinds = ['origin-unsupported', 'origin-absent', 'origin-degraded'] as const;
export type OriginProvenanceKind = (typeof originProvenanceKinds)[number];

export const isOriginProvenanceKind = (value: unknown): value is OriginProvenanceKind =>
  originProvenanceKinds.some((kind) => kind === value);

export const sessionOrigins = ['human', 'subagent', 'classifier'] as const;
export type SessionOrigin = (typeof sessionOrigins)[number];

export const isSessionOrigin = (value: unknown): value is SessionOrigin =>
  sessionOrigins.some((origin) => origin === value);

export interface UsageRowSource {
  artifactPath?: string | null;
  delegatedSessions?: readonly { harness: 'codex'; sourceSessionId: string }[];
  harnessKey: string;
  /**
   * How the harness says the session was started: `exec` for a non-interactive run (`codex exec`,
   * `claude -p`), `interactive` for a terminal, editor or desktop session. Absent when the harness did
   * not say, or said something that cannot be mapped without guessing (ADR 0110).
   */
  launchMode?: 'exec' | 'interactive';
  machineId?: string;
  machineLabel?: string;
  parentSourceSessionId?: string | null;
  rootSourceSessionId?: string | null;
  sourcePath?: string | null;
  sourceSessionId: string | null;
  vcs?: SessionVcsContext;
}

/** Token and API-value attribution for one model within a usage row. */
export interface UsageModelSegment {
  /** Known API-value subtotal for this model; a lower bound when costKnown is false. */
  costApprox: number;
  /** True only when every token in this segment has known API pricing. */
  costKnown: boolean;
  model: string;
  tokCr: number;
  tokCw: number;
  tokIn: number;
  tokOut: number;
}

export interface UsageRow {
  ambiguous?: boolean;
  calls: number;
  costActual: number | null;
  /** Sum of segments with known API pricing; a lower bound when costKnown is false. */
  costApprox: number;
  /** True only when every token-bearing segment has known API pricing. */
  costKnown: boolean;
  costQuota?: number | null;
  date: Date | null;
  durationMs: number | null;
  endDate: Date | null;
  harness: string;
  linesAdded: number | null;
  linesDeleted: number | null;
  model: string;
  modelSegments?: UsageModelSegment[];
  models?: string[];
  name: string;
  origin?: SessionOrigin;
  originProvenance?: OriginProvenanceKind;
  partial?: boolean;
  project: string;
  provider: string;
  rtkCommandCount?: number;
  rtkInputTokens?: number;
  rtkOutputTokens?: number;
  rtkSavedTokens?: number;
  subagent?: boolean;
  titleSource?: TitleSource;
  tokCr: number;
  tokCw: number;
  tokIn: number;
  tokOut: number;
  tools: number;
  turns: number;
  usageUnavailable?: boolean;
}

export type Row = UsageRow;

export type UsageRowWithOptionalSource = UsageRow & {
  source?: UsageRowSource;
};

/** One native usage record a usage row aggregates, such as one line of a Cursor usage-events export (ADR 0100). */
export interface SourceTurn {
  readonly atMs: number;
  readonly costActual: number;
  readonly costQuota: number;
  /** 32 lowercase hex characters: the first 128 bits of the SHA-256 of the harness's native turn key. */
  readonly key: string;
  readonly model: string;
  readonly tokCr: number;
  readonly tokCw: number;
  readonly tokIn: number;
  readonly tokOut: number;
}

/** Every source turn one pass read, grouped by the emitted row that holds it (ADR 0100). */
export interface HeldSourceTurns<HolderRow> {
  /** Each turn read this pass appears in exactly one holder; a holder holds at least one turn. */
  readonly holders: readonly { readonly row: HolderRow; readonly turns: readonly SourceTurn[] }[];
  /** Version of the native turn key; a record of another version is treated as absent. */
  readonly keyVersion: number;
  /** How far before a session row's `date` its turns may lie (Cursor: the reconcile window). */
  readonly sessionLeadMs: number;
}

export type CollectedUsageRow = UsageRow & {
  source: UsageRowSource;
};

export type SourcedRow = CollectedUsageRow;
