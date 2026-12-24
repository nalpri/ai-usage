/** The questions about `report.activityRange`. */
import { asking, refused, separately } from './questions.js';
import { filtersOf, SEARCHES } from './session.js';

const activity = asking('report.activityRange');

const PERIODS = [
  'today',
  '7d',
  '30d',
  '90d',
  'all',
  'custom',
  '..',
  '2026-06-15..2026-06-15',
  '2026-06-01..2026-06-30',
  '2026-06-20..',
  '..2026-06-10',
  '2030-01-01..',
  '..2000-01-01',
  // It ends before it begins.
  '2026-06-20..2026-06-10',
  // It is longer than an answer.
  '2020-01-01..2026-06-30',
  '..2040-01-01',
  '0000-01-01..9999-12-31',
  // The first and the last day that can be asked for, and two on which the clocks change.
  '0000-01-01..0000-01-01',
  '9999-12-31..9999-12-31',
  '2026-03-08..2026-03-08',
  '2026-11-01..2026-11-01',
];
const NO_PERIODS = [
  '1d',
  'ALL',
  ' all',
  '2026-06-01',
  '2026-02-30..',
  '2026-6-1..',
  '2026-06-01...2026-06-30',
  '..2026-06-10..',
  '2026-06-01T00:00:00.000Z..',
  '+010000-01-01..',
  '-000001-01-01..',
];

const selection = (change = {}) => ({ harness: [], machine: [], origin: [], range: 'all', ...change });

const mixed = (filters, count, { below, chance, pick }) => {
  const day = () => `2026-0${5 + below(3)}-${String(1 + below(30)).padStart(2, '0')}`;
  return Array.from({ length: count }, (_, number) => {
    const [first, second] = [pick(filters), pick(filters)];
    const change = {
      ...first,
      ...second,
      ...(chance(20) ? { query: pick(SEARCHES) } : {}),
      fields: { ...first.fields, ...second.fields },
    };
    const range = pick([pick(PERIODS), `${day()}..${day()}`, `${day()}..`, `..${day()}`]);
    return activity(`mixed ${number}`, selection({ ...(chance(70) ? change : {}), range }));
  });
};

export const activityConversations = ({ store, count, random }) => {
  if (store.kind === 'support') {
    return [];
  }
  const some = (questions) => questions.filter(() => random.chance(10));
  const filters = filtersOf(store);
  const revisions = [...store.revisions.map(({ revision }) => revision), 'revision-unknown', 'r'.repeat(161)];
  const answered = [
    ...PERIODS.map((range) => activity(`of ${range}`, selection({ range }))),
    ...filters.map((filter) => activity(`of ${JSON.stringify(filter)}`, selection(filter))),
    ...revisions.map((revision) => activity(`of ${revision}`, selection({ revision }))),
  ];
  if (store.kind === 'refused') {
    return separately(some(answered));
  }
  const refusals = [
    ...NO_PERIODS.map((range) => activity(`the period ${range}`, selection({ range }))),
    ...refused(
      activity,
      selection({
        fields: { campaign: ['a'], model: 'b' },
        harness: ['Codex'],
        localTimeCell: { hour: 1, weekday: 2 },
        machine: ['machine-a'],
        origin: ['human', 'subagent'],
        query: 'text',
        revision: 'revision-current',
      }),
    ),
    ...[[' human '], ['human', 'human', 'human', 'human'], ['robot']].map((origin) =>
      activity(`the origins ${origin}`, selection({ origin })),
    ),
  ];
  return separately([
    ...answered,
    ...(store.number === 0 ? refusals : some(refusals)),
    ...mixed(filters, 2 * count, random),
  ]);
};
