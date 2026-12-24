import { digestJson, type JsonValue } from '../digest';
import { type SnapshotMachine, type SnapshotSession, snapshotRow } from './histories';
import { pick, type Row } from './projections';
import { PRICED_MODEL } from './synthetic';

interface Writing {
  /** What the Session says otherwise than one that `snapshotRow` makes. */
  readonly change?: Row;
  readonly status?: 'active' | 'deleted' | 'superseded';
  /** The second version of the file knows nothing of branches. */
  readonly version?: 2 | 3;
  /** What is wrong about it, in a Session whose digest is right all the same. */
  readonly wrong?: Row;
}

const NAMED_BY = ['activeDate', 'harness', 'model', 'name', 'project', 'provider'];

/**
 * A Session as a machine writes it into its file: with its key, and with digests of what it is and of all it says. One
 * that has no identifier is known by what it is about.
 */
export const transferredRow = (session: SnapshotSession, machine: SnapshotMachine, writing: Writing = {}): Row => {
  const { change = {}, status = 'active', version = 3, wrong = {} } = writing;
  const row = { ...snapshotRow(session, machine), ...change };
  const source = row.source as Row;
  const about = { ...pick(row, NAMED_BY), models: row.models ?? [], sourcePath: source.sourcePath ?? null };
  const content = {
    ...row,
    rowKey: `v1:${String(source.machineId)}:claude:${String(source.sourceSessionId ?? digestJson(about))}`,
    sourceFingerprint: digestJson({
      ...about,
      ...pick(row, ['date', 'endDate', 'tokenTotal']),
      ...(version === 3 ? { vcs: source.vcs ?? null } : {}),
    }),
    status,
    ...wrong,
  };
  return { ...content, contentHash: digestJson(content) };
};

/** The file of a machine, as the application writes it. */
export const transferFile = (
  machine: SnapshotMachine,
  generatedAt: string,
  rows: readonly Row[],
  change: Row = {},
): string => {
  const file = { version: 3, machine: { ...machine }, generatedAt, rows, warnings: [], ...change };
  return `${JSON.stringify(file, null, 2)}\n`;
};

const NAME = 'Übersicht — 概要';
/** Two costs that languages print in different ways: the first one without an exponent, the second one with it. */
const SEGMENTS = [
  { costApprox: 0.000_003, costKnown: true, model: PRICED_MODEL, tokCr: 0, tokCw: 0, tokIn: 1, tokOut: 0 },
  {
    costApprox: 0.000_000_1,
    costKnown: true,
    model: 'claude-haiku-4-5-20251001',
    tokCr: 1,
    tokCw: 0,
    tokIn: 0,
    tokOut: 0,
  },
];

/** One that used a token of each of two models, on a branch, and what RTK saved it. */
export const richRow = (session: Pick<SnapshotSession, 'at' | 'id'>, machine: SnapshotMachine): Row => {
  const plain = { ...session, inputTokens: 1, outputTokens: 0 };
  const branch = {
    firstObservedAt: session.at,
    lastObservedAt: session.at,
    name: 'feature/größe',
    provenance: 'harness-recorded',
    webUrl: null,
  };
  const vcs: JsonValue = { branches: [branch], headCommit: null, partial: false, pullRequests: [], repository: null };
  const change = {
    costApprox: 0.000_003 + 0.000_000_1,
    costQuota: null,
    modelSegments: SEGMENTS,
    models: SEGMENTS.map(({ model }) => model),
    name: NAME,
    origin: 'human',
    project: 'Straße',
    rtkCommandCount: 2,
    rtkInputTokens: 100,
    rtkOutputTokens: 40,
    rtkSavedTokens: 60,
    sessionLabel: NAME,
    source: {
      ...(snapshotRow(plain, machine).source as Row),
      artifactPath: null,
      parentSourceSessionId: null,
      sourcePath: '/work/Straße',
      vcs,
    },
    tokCr: 1,
    tokenTotal: 2,
  };
  return transferredRow(plain, machine, { change });
};

/** One that a program started and that gave work to another Session, with its pull request. What it used is not known. */
export const delegatingRow = (session: Pick<SnapshotSession, 'at' | 'id'>, machine: SnapshotMachine): Row => {
  const plain = { ...session, inputTokens: 0, outputTokens: 0 };
  // No address of a page is known for a host like this one, but for that of the pull request.
  const [host, ownerPath] = ['git.example.com', 'synthetic/project'];
  const recorded = { provenance: 'harness-recorded', webUrl: null };
  const vcs: JsonValue = {
    branches: [],
    headCommit: { ...recorded, hash: 'a'.repeat(40), observedAt: session.at },
    partial: true,
    pullRequests: [
      {
        number: 7,
        observedAt: session.at,
        provenance: 'session-pr-link',
        repository: ownerPath,
        url: `https://${host}/${ownerPath}/pull/7`,
      },
    ],
    repository: { ...recorded, host, ownerPath },
  };
  const source: Row = {
    ...(snapshotRow(plain, machine).source as Row),
    delegatedSessions: [{ harness: 'codex', sourceSessionId: 'synthetic-delegated' }],
    launchMode: 'exec',
    vcs,
  };
  return transferredRow(plain, machine, { change: { partial: true, source, usageUnavailable: true } });
};

/** One that the source of its machine gave no identifier. */
export const unnamedRow = (session: SnapshotSession, machine: SnapshotMachine): Row => {
  const { rootSourceSessionId: _, ...source } = snapshotRow(session, machine).source as Row;
  return transferredRow(session, machine, { change: { source: { ...source, sourceSessionId: null } } });
};
