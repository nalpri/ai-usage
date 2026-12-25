/**
 * What the TypeScript store does with collections whose rows say which turns they hold, as those of the exports of Cursor,
 * for `../rows.rs` and `../rows_typescript.rs`. Each store has a few conversations and requests of one day, and each
 * collection sees some of them: an export comes later, a conversation is found, goes, or is measured without its export.
 *
 * - `bun passes.js golden` writes `../golden/passes.jsonl`.
 * - `bun passes.js compare <directory> <seed> <sequences>` is started by the comparison.
 *
 * It needs the dependencies of the application. Its data is synthetic, and it writes in no other place.
 */
import {
  answerTo,
  below,
  chance,
  compare,
  literal,
  load,
  MINUTE,
  nextOf,
  pick,
  rowsIn,
  runPromise,
  several,
  writeGolden,
} from './steps.js';

const { supersedeHeldSourceTurnRows } = await load('packages/usage-store/src/source-turn-records.ts');
const { supersedeReproducedLocalRows } = await load('packages/usage-store/src/row-supersession.ts');
const { cursorSourceTurn, dedupeCursorCsvTurns } = await load('packages/local-collectors/src/collectors/cursor-csv.ts');
const { reconcileCursorSessions } = await load('packages/local-collectors/src/collectors/cursor-reconcile.ts');
const { sessionToUsageRow } = await load('packages/local-collectors/src/collected-session.ts');

const DAY = Date.parse('2026-06-01T08:00:00.000Z');
const MACHINE = { id: 'machine-a', label: 'Desk' };
const LEAD = 3 * MINUTE;
const RULES = { clusterGapMs: 5 * MINUTE, maxSessionSpanMs: 60 * MINUTE, reconcileWindowMs: LEAD };

const conversationOf = (_none, index) => {
  const isMeasured = chance(0.7);
  const tokens = isMeasured ? { cr: 0, cw: 0, in: 1 + below(9), out: below(3) } : { cr: 0, cw: 0, in: 0, out: 0 };
  return {
    calls: isMeasured ? 1 : 0,
    cost: { _tag: 'ActualCost', amount: isMeasured ? 0 : null },
    costQuota: pick([undefined, 0.25]),
    date: chance(0.9) ? new Date(DAY + below(120) * MINUTE) : null,
    endDate: null,
    linesAdded: 1,
    linesDeleted: 0,
    model: 'gpt-5',
    name: `Conversation ${index}`,
    project: 'ai-usage',
    provider: 'Cursor sub',
    source: { harnessKey: 'cursor', sourceSessionId: `conversation-${index}` },
    tokens,
    tools: 0,
    turns: below(3),
    ...(isMeasured ? { partial: true } : { usageUnavailable: true }),
  };
};
const requestOf = () => {
  const [costActual, costQuota] = pick([
    [0, 0.1],
    [0, 0.2],
    [0.1, 0],
    [1 / 3, 0],
    [0, 0],
  ]);
  return {
    costActual,
    costApprox: 0.01,
    costKnown: chance(0.9),
    costQuota,
    date: new Date(DAY + below(130) * MINUTE + pick([0, 0, 1, 30_000])),
    model: pick(['gpt-5', 'gpt-5', 'composer-1']),
    tokens: { cr: pick([0, 7]), cw: pick([0, 3]), in: 1 + below(5), out: below(4) },
  };
};
/** The conversations and the exports of one store. An export has some of the lines of another one. */
const worldOf = () => {
  const requests = Array.from({ length: 6 + below(24) }, requestOf);
  const exportOf = (_none, index) => ({
    filePath: `/fixture/${index}.csv`,
    turns: requests.filter(() => chance(0.7)).map((turn) => ({ ...turn, artifactPath: `/fixture/${index}.csv` })),
  });
  return {
    conversations: Array.from({ length: 1 + below(5) }, conversationOf),
    exports: Array.from({ length: 3 }, exportOf),
  };
};

/** The rows of a collection that finds these conversations and exports, each with the requests that it holds. */
const collectionOf = (conversations, exports) => {
  const { heldTurns, sessions } = reconcileCursorSessions(conversations, dedupeCursorCsvTurns(exports), RULES);
  return sessions.map((session, index) => ({
    row: sessionToUsageRow(session),
    turns: (heldTurns[index] ?? []).map(cursorSourceTurn),
  }));
};
const isOfNobody = ({ row }) => row.source.sourceSessionId === null;

/** What the collector never says. */
const mistakenOf = (rows) => {
  const holder = rows.find(({ turns }) => turns.length > 0);
  if (holder === undefined) {
    return rows;
  }
  const other = { row: { ...holder.row, name: 'Another row' }, turns: holder.turns };
  return pick([
    [...rows, other],
    [...rows, holder],
  ]);
};
const passOf = (world, at) => {
  const conversations = world.conversations.filter(() => chance(0.8));
  const rows = collectionOf(
    conversations,
    world.exports.filter(() => chance(0.6)),
  );
  return {
    at,
    harnessKey: chance(0.02) ? '' : 'cursor',
    kind: 'pass',
    machine: MACHINE,
    rows: chance(0.03) ? mistakenOf(rows) : rows,
    rules: { keyVersion: chance(0.95) ? 1 : 2, leadMs: LEAD },
  };
};
/** The rows of nobody that a part of the exports gives, beside the one of all of them that has their time in its own. */
const pairsOf = (world, at) => {
  const now = collectionOf(world.conversations, world.exports).filter(isOfNobody);
  const earlier = collectionOf(
    world.conversations,
    several(2, () => pick(world.exports)),
  ).filter(isOfNobody);
  const holderOf = ({ row }) => now.find((other) => other.row.date <= row.date && row.endDate <= other.row.endDate);
  return {
    at,
    harnessKey: chance(0.03) ? '' : 'cursor',
    keyVersion: pick([null, 1, 1, 2]),
    kind: 'pairs',
    machine: MACHINE,
    rows: earlier.flatMap((made) => {
      const holder = chance(0.9) ? holderOf(made) : pick(now);
      return holder === undefined ? [] : [{ heldBy: holder.row, row: made.row }];
    }),
  };
};
/** What a version before the records left, or a record that says less. */
const forgetting = (dbPath) => {
  const row = pick([undefined, ...rowsIn(dbPath)]);
  const where = row === undefined ? '' : ` WHERE row_key = ${literal(row.row_key)}`;
  return {
    kind: 'sql',
    sql: `${pick(['DELETE FROM usage_row_source_turns', 'DELETE FROM usage_row_source_turns', 'UPDATE usage_row_source_turns SET coverage_only = 1', 'UPDATE usage_row_source_turns SET turn_count = turn_count + 1'])}${where}`,
  };
};

const next = (dbPath, known, at) => {
  known.world ??= worldOf();
  const kind =
    known.changed === undefined ? pick(['pass', 'pass', 'pass', 'rows', 'pairs', 'forget', 'other']) : 'other';
  if (kind === 'pass') {
    const step = passOf(known.world, at);
    known.rows.push(...step.rows.map(({ row }) => row));
    return step;
  }
  if (kind === 'rows') {
    const { rows } = passOf(known.world, at);
    return { at, kind, machine: MACHINE, rows: rows.map(({ row }) => row) };
  }
  if (kind === 'pairs') {
    return pairsOf(known.world, at);
  }
  return kind === 'forget' ? forgetting(dbPath) : nextOf(dbPath, known, at);
};

const answer = async (dbPath, step) => {
  const { harnessKey, machine, rows } = step;
  const operations = {
    pairs: () =>
      supersedeReproducedLocalRows({
        dbPath,
        harnessKey,
        machine,
        pairs: rows.map(({ heldBy, row }) => ({ row, supersededBy: heldBy })),
        ...(step.keyVersion === null ? {} : { sourceTurnKeyVersion: step.keyVersion }),
        supersededAt: new Date(step.at),
      }),
    pass: () =>
      supersedeHeldSourceTurnRows({
        dbPath,
        emittedRows: rows.map(({ row }) => row),
        harnessKey,
        heldTurns: {
          holders: rows.filter(({ turns }) => turns.length > 0),
          keyVersion: step.rules.keyVersion,
          sessionLeadMs: step.rules.leadMs,
        },
        machine,
        rows: rows.map(({ row }) => row),
        supersededAt: new Date(step.at),
      }),
  };
  const operation = operations[step.kind];
  if (operation === undefined) {
    return await answerTo(dbPath, step);
  }
  try {
    const { imported, reactivated, skipped, superseded } = await runPromise(operation());
    if (imported === undefined) {
      return { skipped, superseded };
    }
    const { fleetChanged, inserted, unchanged, updated } = imported;
    return { fleetChanged, inserted, reactivated, skipped, superseded, unchanged, updated };
  } catch (error) {
    if (error.reason === undefined) {
      throw error;
    }
    return { message: error.message.replace(dbPath, '<store>'), reason: error.reason };
  }
};

const CHOICES = { answerTo: answer, nextOf: next };
const operations = {
  compare: async (args) => await compare(args, CHOICES),
  golden: async () => await writeGolden({ name: 'passes.jsonl', seed: 'golden', sequences: 12, steps: 16 }, CHOICES),
};
const [operation = '', ...given] = process.argv.slice(2);
await operations[operation](given);
