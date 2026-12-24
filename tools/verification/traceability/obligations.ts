import path from 'node:path';
import { Schema } from 'effect';
import { readRecordFile } from '../decode';

export const OBLIGATIONS_PATH = path.join(import.meta.dir, 'obligations.json');

/** The packets of the port, in the plan's order. Each operation and each behaviour belongs to one of them. */
const PortPacket = Schema.Literals(['B1', 'B2', 'B3', 'B4', 'Q', 'P', 'C1', 'C2', 'C3', 'C4', 'C5', 'I', 'R', 'L']);

/** Case ids. None means that nothing holds an implementation to it yet, which is pending and counted as such. */
const Evidence = Schema.Array(Schema.String);

const OperationObligation = Schema.Struct({
  /** By aspect. Which aspects an operation has follows from its surface: see `aspectsOf`. */
  evidence: Schema.Record(Schema.String, Evidence),
  packet: PortPacket,
});

const BehaviourObligation = Schema.Struct({
  evidence: Evidence,
  packet: PortPacket,
  /** What keeps the harness from showing it yet, where that is more than nobody having come to it. */
  pendingBecause: Schema.optionalKey(Schema.String),
  /** The file of the reference that decides it. */
  source: Schema.String,
  statement: Schema.String,
});

const Count = Schema.Struct({ covered: Schema.Int, pending: Schema.Int });

/** What a port must be held to: every operation of the inventory, and what no single operation shows. */
export const Obligations = Schema.Struct({
  behaviours: Schema.Record(Schema.String, BehaviourObligation),
  /** Written down, so that a row cannot leave or turn pending without a line of the review saying so. */
  counts: Schema.Record(Schema.String, Count),
  referenceCommit: Schema.String,
  surfaces: Schema.Record(Schema.String, Schema.Record(Schema.String, OperationObligation)),
  version: Schema.Literal(1),
});

export type Obligations = typeof Obligations.Type;
export type Count = typeof Count.Type;

export const loadObligations = (filePath: string = OBLIGATIONS_PATH): Promise<Obligations> =>
  readRecordFile(Obligations, filePath, 'coverage.invalid-obligations', 'The register of obligations');

/** Whatever answers a person or a program: what it says, what it refuses, and what it changes besides. */
const ASKED = ['answer', 'effects', 'refusal'] as const;

const ASPECTS: Readonly<Record<string, readonly string[]>> = {
  'cli.command': ASKED,
  // The states a source can be in when it is read, and coming back from them without counting twice.
  'collection.source': ['absent', 'degraded', 'disabled', 'healthy', 'resumed'],
  'engine.command': ASKED,
  'engine.endpoint': ASKED,
  'engine.mode': ASKED,
  'mcp.tool': ASKED,
  'store.migration-marker': ['applied-once'],
  'store.object': ['definition'],
  'store.query': ['answer', 'refusal'],
  'store.version-gate': ['outcome'],
  'web.handler': ['behaviour'],
  'web.http': ASKED,
  'web.intercepted': ['behaviour'],
  'web.page': ['direct', 'navigation'],
  'web.path-reading': ['behaviour'],
  'web.redirect': ['behaviour'],
  'web.rpc': ASKED,
  'web.server-load': ['data', 'failure'],
  'web.shell': ['behaviour'],
  'web.universal-load': ['data', 'failure'],
  'web.unmatched': ['behaviour'],
};

/**
 * What must be shown of one operation. The rule is here and the evidence in the register, so an aspect cannot be
 * dropped in the place that lacks evidence for it. A surface without a rule has none that could be met.
 */
export const aspectsOf = (surface: string, id: string): readonly string[] | undefined =>
  surface === 'store.object' && id.startsWith('table ') ? ['definition', 'rows'] : ASPECTS[surface];
