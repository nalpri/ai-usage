/** The questions about `report.*` and `runtime.*`. */
import { asking, refused, separately } from './questions.js';
import { ALWAYS, filters } from './session.js';
import { supportsOf, written } from './supports.js';

const manifest = asking('report.revisionManifest');
const bootstrap = asking('report.revisionBootstrap');
const measured = asking('runtime.reportPerfEnabled');
const focused = asking('report.focusedSupport');
const breakdown = asking('report.focusedBreakdown');
/** Two operations answer with the support, each in a member of another name. */
const CURRENT_SUPPORT = [
  { ask: (label) => bootstrap(label, {}), member: 'bootstrap' },
  { ask: (label) => focused(label, { revision: 'revision-current' }), member: 'data' },
];

/** The largest answer, in bytes. Lists are cut to stay below it. */
const MAXIMUM_BYTES = 512 * 1024;
/** More than is sent of any answer. The breakdown is the only one here that has no smaller limit of its own. */
const TOO_LARGE_BYTES = 13 * 1024 * 1024;
/** What the store holds from this question on. */
const after = (support, question) => ({
  ...question,
  support: typeof support === 'string' ? support : written(support),
});

/** One case for each rule about a support. */
const cases = ({ machines, plain, small, statuses, warnings }, generatedAt) => {
  const freshness = (change) => ({
    machineFreshness: {
      kind: 'available',
      machines: [],
      observedAt: generatedAt,
      omittedMachines: 0,
      skippedRows: 0,
      ...change,
    },
  });
  const groups = (first, second, ids = ['a', 'b']) => ({
    projectGroupConfigs: [first, second].map((sources, number) => ({ id: ids[number], name: ids[number], sources })),
  });
  const support = (change) => ({ ...plain(), ...change });
  const longInstant = `2026-07-01T00:00:00.${'1'.repeat(600_000)}Z`;
  return {
    '100 long machines': support(freshness({ machines: machines(100, () => 7000) })),
    '130 long statuses': support({ datasets: { providerStatus: statuses(130, () => 9000) } }),
    '130 long warnings': support({ warnings: warnings(130, () => 9000) }),
    '300 statuses': support({ datasets: { providerStatus: statuses(300, small) } }),
    'a cost below zero': support({ analytics: { ...plain().analytics, meanCost: -1 } }),
    'a duration below zero': support({ analytics: { ...plain().analytics, averageDurationMs: -1 } }),
    'a freshness of another time': support(freshness({ observedAt: '2026-07-01T00:00:00.000Z' })),
    'a list': '[]',
    'a machine that never fits': support(freshness({ machines: machines(1, () => 600_000) })),
    'a member twice': written(plain()).replace('"omittedRows":0', '"omittedRows":-1,"omittedRows":4'),
    'a null': 'null',
    'a short warning after one that never fits': support({
      warnings: [{ message: 'a'.repeat(600_000) }, { message: 'b' }],
    }),
    'a status that is wrong beside a facet that is not': support({
      datasets: { providerStatus: {} },
      facets: { providerStatus: statuses(2, small) },
    }),
    'a text': '"a"',
    'a zone by an old name': support({ timeZone: 'US/Eastern' }),
    'a zone in small letters': support({ timeZone: 'europe/paris' }),
    'an infinity': '1e400',
    'an instant that fills the answer': support({
      datasets: { providerStatus: { ...statuses(0, small), generatedAt: longInstant } },
    }),
    'an offset as a zone': support({ timeZone: '+02:00' }),
    'groups of one identity': support(groups([{ project: 'a' }], [{ project: 'b' }], ['a', 'a'])),
    'groups that do not share a source': support(
      groups([{ machineId: 'n', project: 'a' }], [{ machineId: 'm', project: 'a' }]),
    ),
    'groups that share a source': support(groups([{ project: 'Straße' }], [{ machineId: 'm', project: 'STRAßE' }])),
    'more machines than a double counts': support(
      freshness({ machines: machines(3, () => 200_000), omittedMachines: Number.MAX_SAFE_INTEGER - 1 }),
    ),
    'no JSON': '{',
    'no zone': support({ timeZone: 'Mars/Olympus' }),
    'nothing more than it must': plain(),
    'numbers written in other ways': written(plain())
      .replace('"omittedRows":0', '"omittedRows":1.20e1')
      .replace('"minTokens":0', '"minTokens":-0.0'),
    'rows in it': support({ rows: [] }),
    'rows of a table in it': support({ tableRows: [] }),
    'the selector of nothing in a warning': support({ warnings: [{ message: '', selectors: [{}] }] }),
  };
};

const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value));

/** Fills an answer to within two bytes of the budget: the support in it, then the whole of it. */
function* filled(ask, label, support, member) {
  const answer = yield ask(label, support);
  if (answer[member] === undefined) {
    return;
  }
  for (const [part, bytes] of [
    ['its support', bytesOf(answer[member])],
    ['all of it', bytesOf(answer)],
  ]) {
    for (const more of [-2, -1, 0, 1, 2]) {
      const message = 'a'.repeat(Math.max(0, MAXIMUM_BYTES - bytes - '{"message":""},'.length + more));
      const warnings = [...support.warnings, { message }];
      yield ask(`${label}, ${part} ${more} bytes from the budget`, { ...support, warnings });
      // The empty one fits where the long one before it does not.
      yield ask(`${label}, ${part} ${more} bytes from the budget, and a warning more`, {
        ...support,
        warnings: [...warnings, { message: '' }],
      });
    }
  }
}

/** Supports that fill an answer before its lists to choose from are tried, each longer by as many bytes as it is asked. */
const fillers = ({ machines, plain, small }, generatedAt) => {
  const support = plain();
  const seen = machines(100, small).map(({ id }) => ({ id, label: 'a'.repeat(5000), lastSeenAt: generatedAt }));
  const last = seen.pop();
  return {
    'the instant of the statuses': (more) => ({
      ...support,
      datasets: {
        providerStatus: {
          generatedAt: `2026-07-01T00:00:00.${'1'.repeat(1 + more)}Z`,
          providers: [],
          schemaVersion: 1,
        },
      },
    }),
    'the last machine that was seen': (more) => ({
      ...support,
      machineFreshness: {
        kind: 'available',
        machines: [...seen, { ...last, label: 'a'.repeat(1 + more) }],
        observedAt: generatedAt,
        omittedMachines: 0,
        skippedRows: 0,
      },
    }),
  };
};

/** Asks around the budget. How long the counts of what is left out are is not known before, so the steps are many. */
function* filledBefore(ask, label, filler, member) {
  const answer = yield ask(label, filler(0));
  const support = answer[member];
  if (support === undefined) {
    return;
  }
  const filterOptions = { ...support.filterOptions, harness: [], machine: [] };
  const room = MAXIMUM_BYTES - bytesOf({ ...support, filterOptions, providerRows: [] });
  for (let more = -8; more <= 8; more += 1) {
    yield ask(`${label}, ${more} bytes from the budget`, filler(room + more));
  }
}

/** Gives the store one support after another, so nothing else may be asked meanwhile. */
function* supported({ store, count, random }) {
  const supports = supportsOf(random, store.generatedAt);
  const both = function* both(label, support) {
    for (const { ask } of CURRENT_SUPPORT) {
      yield after(support, ask(label));
    }
  };
  for (const [label, support] of Object.entries(cases(supports, store.generatedAt))) {
    yield* both(label, support);
  }
  yield after(
    { ...supports.plain(), warnings: [{ message: 'a'.repeat(TOO_LARGE_BYTES) }] },
    breakdown('more than is sent', {
      query: { filters: filters(), range: ALWAYS, revision: 'revision-current' },
    }),
  );
  for (const [label, filler] of Object.entries(fillers(supports, store.generatedAt))) {
    for (const { ask, member } of CURRENT_SUPPORT) {
      yield* filledBefore((name, filling) => after(filling, ask(name)), label, filler, member);
    }
  }
  for (let round = 0; round < count / 4; round += 1) {
    yield* both(`support ${round}`, supports.varied());
    yield* both(`support ${round}, large`, supports.around());
    const damaged = supports.varied();
    const damage = supports.damage(damaged);
    yield* both(`support ${round}, ${damage}`, damaged);
  }
  for (let round = 0; round < count / 40; round += 1) {
    const support = { ...supports.varied(), warnings: supports.warnings(1 + random.below(12), supports.small) };
    for (const { ask, member } of CURRENT_SUPPORT) {
      yield* filled((label, filling) => after(filling, ask(label)), `support ${round} that is filled`, support, member);
    }
  }
}

export const reportConversations = (asked) => {
  if (asked.store.kind === 'support') {
    return [supported(asked)];
  }
  const requests = asked.store.kind === 'whole' ? ['null', '[]', '"a"', '{"a":1}', '{"a":1,"b":null}'] : [];
  const revisions = [...asked.store.revisions.map(({ revision }) => revision), 'revision-unknown', 'r'.repeat(160)];
  return separately([
    ...revisions.map((revision) => focused(`of ${revision}`, { revision })),
    ...(asked.store.kind === 'whole' ? refused(focused, { revision: 'revision-current' }) : []),
    ...[manifest, bootstrap, measured].flatMap((ask) => [
      ask('the current one', {}),
      ...requests.map((body) => ask(`the request ${body}`, body)),
    ]),
  ]);
};
