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
const collectionOf = (conversations, exports, rules = RULES) => {
  const { heldTurns, sessions } = reconcileCursorSessions(conversations, dedupeCursorCsvTurns(exports), rules);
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

const passWith = (rows) => (_last, at) => ({
  at,
  harnessKey: 'cursor',
  kind: 'pass',
  machine: MACHINE,
  rows,
  rules: { keyVersion: 1, leadMs: LEAD },
});
const pairWith = (row, heldBy) => (_last, at) => ({
  at,
  harnessKey: 'cursor',
  keyVersion: null,
  kind: 'pairs',
  machine: MACHINE,
  rows: [{ heldBy: heldBy.row, row: row.row }],
});
/** As a version before the records stored them. */
const rowsWith =
  (...rows) =>
  (_last, at) => ({ at, kind: 'rows', machine: MACHINE, rows });
const requestAt = (minutes, model = 'gpt-5') => ({
  costActual: 0.1,
  costApprox: 0.01,
  costKnown: true,
  costQuota: 0.2,
  date: new Date(DAY + minutes * MINUTE),
  model,
  tokens: { cr: 1, cw: 2, in: minutes, out: 3 },
});
const exportWith = (name, ...turns) => {
  const filePath = `/fixture/${name}.csv`;
  return { filePath, turns: turns.map((turn) => ({ ...turn, artifactPath: filePath })) };
};
const conversationAt = (index, minutes, more = {}) => ({
  ...conversationOf(undefined, index),
  calls: 0,
  cost: { _tag: 'ActualCost', amount: null },
  costQuota: undefined,
  date: new Date(DAY + minutes * MINUTE),
  partial: undefined,
  tokens: { cr: 0, cw: 0, in: 0, out: 0 },
  usageUnavailable: true,
  ...more,
});
const later = (date, seconds) => new Date(date.getTime() + seconds * 1000);
const withoutSegments = ({ modelSegments: _segments, ...row }) => row;
/** A row that was stored without a record is the one of these requests as long as it says what they add up to. */
const ALTERED = [
  (row) => row,
  (row) => ({ ...row, endDate: later(row.endDate, 30) }),
  (row) => ({ ...row, date: later(row.date, -30) }),
  (row) => ({ ...row, calls: row.calls + 1 }),
  (row) => ({ ...row, costActual: row.costActual + 0.5 }),
  (row) => ({ ...row, costActual: row.costActual + 1e-12 }),
  (row) => ({ ...row, costActual: null }),
  (row) => ({ ...row, costQuota: row.costQuota + 0.5 }),
  (row) => ({ ...row, costQuota: null }),
  withoutSegments,
  (row) => ({ ...withoutSegments(row), tokOut: row.tokOut + 1 }),
  (row) => ({ ...withoutSegments(row), models: [row.model, 'another'] }),
  (row) => ({
    ...row,
    modelSegments: row.modelSegments.map((one, index) => ({ ...one, tokOut: one.tokOut + (index === 0 ? 1 : -1) })),
  }),
  (row) => ({ ...row, source: { ...row.source, artifactPath: undefined } }),
];
const TWO = exportWith('two', requestAt(10), requestAt(12, 'composer-1'));
const THREE = exportWith('three', requestAt(7), ...TWO.turns);
const [OF_NOBODY] = collectionOf([], [TWO]);
const [LONGER] = collectionOf([], [THREE]);
const [ANOTHER] = collectionOf([], [exportWith('another', requestAt(11))]);
const [OF_A_CONVERSATION] = collectionOf([conversationAt(1, 12)], [TWO]);
/** Far enough apart for a conversation between requests of nobody. */
const APART = { clusterGapMs: 30 * MINUTE, maxSessionSpanMs: MINUTE, reconcileWindowMs: LEAD };
const AROUND = exportWith('around', requestAt(10), requestAt(20));
const WITHIN = exportWith('within', requestAt(5), requestAt(15));
const FORGET_WHAT_COUNTS = {
  kind: 'sql',
  sql: "DELETE FROM usage_row_source_turns WHERE row_key IN (SELECT row_key FROM usage_rows WHERE status = 'active')",
};
const DAMAGE_WHAT_COUNTS = {
  kind: 'sql',
  sql: "UPDATE usage_row_source_turns SET turn_count = turn_count + 1 WHERE row_key IN (SELECT row_key FROM usage_rows WHERE status = 'active')",
};
const SCRIPTS = [
  // An export that comes later begins the Session of nobody earlier.
  ...ALTERED.map((alter) => [rowsWith(alter(OF_NOBODY.row)), passWith(collectionOf([], [THREE]))]),
  // A conversation that is gone leaves its requests to nobody.
  ...ALTERED.map((alter) => [rowsWith(alter(OF_A_CONVERSATION.row)), passWith(collectionOf([], [THREE]))]),
  // A conversation was found meanwhile that has a request in the time of the row.
  [
    rowsWith(collectionOf([], [AROUND], APART)[0].row),
    passWith(collectionOf([conversationAt(1, 15)], [AROUND, WITHIN], APART)),
  ],
  // The requests of a conversation went to another one, and the first one is there without them.
  [
    rowsWith(OF_A_CONVERSATION.row),
    passWith([...collectionOf([conversationAt(1, 12)], []), ...collectionOf([conversationAt(2, 12)], [TWO])]),
  ],
  // Of two rows with the same requests one counts again once no other row has them.
  [
    passWith(collectionOf([], [TWO])),
    passWith(collectionOf([], [THREE])),
    passWith(collectionOf([conversationAt(1, 12)], [THREE])),
    () => FORGET_WHAT_COUNTS,
    passWith([]),
  ],
  // What this collection holds counts, whatever its record says.
  [
    passWith(collectionOf([], [TWO])),
    passWith(collectionOf([], [THREE])),
    () => DAMAGE_WHAT_COUNTS,
    passWith(collectionOf([], [THREE])),
  ],
  // The store keeps what was counted of the conversation, and that has none of these requests.
  [
    rowsWith(OF_A_CONVERSATION.row, OF_NOBODY.row),
    passWith([{ row: collectionOf([conversationAt(1, 12)], [])[0].row, turns: OF_NOBODY.turns }]),
  ],
  // A row that was made again goes, unless it is of a conversation or the one that has its requests does not count.
  [rowsWith(OF_NOBODY.row, LONGER.row), pairWith(OF_NOBODY, LONGER)],
  [rowsWith(OF_A_CONVERSATION.row, LONGER.row), pairWith(OF_A_CONVERSATION, LONGER)],
  [passWith([OF_NOBODY]), passWith([LONGER]), rowsWith(ANOTHER.row), pairWith(ANOTHER, OF_NOBODY)],
  [passWith([OF_NOBODY, { ...OF_A_CONVERSATION, turns: OF_NOBODY.turns.slice(1) }])],
];

const CHOICES = { answerTo: answer, nextOf: next, scripts: SCRIPTS };
const operations = {
  compare: async (args) => await compare(args, CHOICES),
  golden: async () => await writeGolden({ name: 'passes.jsonl', seed: 'golden', sequences: 12, steps: 16 }, CHOICES),
};
const [operation = '', ...given] = process.argv.slice(2);
await operations[operation](given);
