import { Schema } from 'effect';

const PACKET_ID = /^H(?:\d|[1-9]\d)$/;
const SHA256 = /^[0-9a-f]{64}$/;

const PacketId = Schema.String.check(Schema.isPattern(PACKET_ID));
const Sha256 = Schema.String.check(Schema.isPattern(SHA256));
const Verdict = Schema.Literals(['blocked', 'fail', 'invalid', 'pass']);

/** What a packet promises. It never says whether the promise is kept: receipts do. */
export const PacketRecord = Schema.Struct({
  allowedPaths: Schema.Array(Schema.String),
  attemptBudget: Schema.Int,
  behaviours: Schema.Array(Schema.String),
  /** Exactly the checks the packet runs. A receipt covering fewer or others is refused. */
  checks: Schema.Array(Schema.String),
  /** Files the packet's checks read without importing them, relative to `tools/verification`. */
  data: Schema.Array(Schema.String),
  forbiddenEffects: Schema.Array(Schema.String),
  id: PacketId,
  owner: Schema.String,
  prerequisites: Schema.Array(PacketId),
  stopCondition: Schema.String,
  title: Schema.String,
  version: Schema.Literal(1),
});

export type PacketRecord = typeof PacketRecord.Type;

export const CheckResult = Schema.Struct({
  durationMs: Schema.Int,
  evidence: Schema.optionalKey(Schema.Unknown),
  id: Schema.String,
  kind: Schema.Literals(['challenge', 'requirement']),
  reason: Schema.String,
  verdict: Schema.Literals(['fail', 'invalid', 'pass']),
});

export type CheckResult = typeof CheckResult.Type;

const Identity = Schema.Struct({
  /** `null` while no candidate exists: every run is reference against reference. */
  candidateCommit: Schema.NullOr(Schema.String),
  clock: Schema.String,
  locks: Schema.Record(Schema.String, Sha256),
  packetSha256: Sha256,
  platform: Schema.String,
  referenceCommit: Schema.String,
  referenceSourceSha256: Sha256,
  seed: Schema.Int,
  toolchain: Schema.Record(Schema.String, Schema.String),
  /** Content of every verifier module and data file the packet depends on. */
  verifierSha256: Sha256,
});

export type ReceiptIdentity = typeof Identity.Type;

/** One attempt, written once. A later attempt adds a receipt and never edits this one. */
export const ReceiptRecord = Schema.Struct({
  attempt: Schema.Int,
  decision: Schema.Struct({
    approvedDifferences: Schema.Array(Schema.String),
    nextAction: Schema.String,
    reason: Schema.String,
    verdict: Verdict,
  }),
  execution: Schema.Struct({
    checks: Schema.Array(CheckResult),
    command: Schema.String,
    endedAt: Schema.String,
    /** Checks kept from an interrupted run of the same identity. */
    resumedChecks: Schema.Array(Schema.String),
    startedAt: Schema.String,
  }),
  identity: Identity,
  packet: PacketId,
  /** The prerequisite receipts this attempt relied on, by packet, as content digests. */
  prerequisites: Schema.Record(Schema.String, Sha256),
  version: Schema.Literal(1),
});

export type ReceiptRecord = typeof ReceiptRecord.Type;
