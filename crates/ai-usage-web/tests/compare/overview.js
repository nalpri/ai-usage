/** The questions about `report.focusedOverview`. */
import { asking, refused, separately } from './questions.js';
import { ALWAYS, CELLS, filters, RANGES, SEARCHES } from './session.js';

const overview = asking('report.focusedOverview');

const DIMENSIONS = ['campaign', 'harness', 'machine', 'model', 'origin', 'project', 'provider'];
const GRANULARITIES = ['day', 'week', 'month'];
const FORMS = [
  { includeAdvanced: true, includeCounterCoverage: true },
  { includeAdvanced: true },
  { includeAdvanced: false },
  { includeAdvanced: false, includeCounterCoverage: true },
];
/** Periods of whole days on the clocks of New York, some with a change of them. */
const DAYS = [
  { from: '2026-06-10T04:00:00.000Z', to: '2026-06-11T03:59:59.999Z' },
  { from: '2026-06-01T04:00:00.000Z', to: '2026-07-01T03:59:59.999Z' },
  { from: '2025-11-02T04:00:00.000Z', to: '2026-03-09T03:59:59.999Z' },
  { from: '2025-11-02T04:00:00.000Z', to: '2025-11-03T04:59:59.999Z' },
  { from: '2026-03-08T05:00:00.000Z', to: '2026-03-09T03:59:59.999Z' },
  { from: '2026-01-01T05:00:00.000Z', to: '2027-01-01T04:59:59.999Z' },
];

const request = ({ filter, range = ALWAYS, revision = 'revision-current', form = FORMS[0], ...timeline } = {}) => ({
  ...form,
  query: { filters: filters(filter), range, revision },
  timeline: { dimension: 'harness', granularity: 'day', ...timeline },
});

const filtered = ({ campaigns, harnesses, machines, models, projects, providers }) => {
  const usable = (values) => values.filter((value) => value.trim() === value && value !== '').slice(0, 6);
  return [
    ...usable(harnesses).map((value) => ({ harness: [value] })),
    ...usable(machines).map((value) => ({ machine: [value] })),
    ...usable(campaigns).map((campaign) => ({ fields: { campaign } })),
    ...usable(models).map((model) => ({ fields: { model } })),
    ...usable(projects).map((project) => ({ fields: { project } })),
    ...usable(providers).map((provider) => ({ fields: { provider } })),
    ...[['human'], ['subagent'], ['classifier'], ['human', 'classifier']].map((origin) => ({ origin })),
    ...CELLS.map((localTimeCell) => ({ localTimeCell })),
    { query: 'zzz-nothing' },
  ];
};

const mixed = (choices, count, { chance, pick }) =>
  Array.from({ length: count }, (_, number) => {
    const [first, second] = [pick(choices), pick(choices)];
    const filter = {
      ...first,
      ...second,
      ...(chance(20) ? { query: pick(SEARCHES) } : {}),
      fields: { ...first.fields, ...second.fields },
    };
    return overview(
      `mixed ${number}`,
      request({
        dimension: pick(DIMENSIONS),
        filter: chance(70) ? filter : {},
        form: pick(FORMS),
        granularity: pick(GRANULARITIES),
        range: pick([ALWAYS, ...RANGES, ...DAYS]),
      }),
    );
  });

export const overviewConversations = ({ store, count, random }) => {
  if (store.kind === 'support') {
    return [];
  }
  const some = (questions) => questions.filter(() => random.chance(10));
  const choices = filtered(store);
  const answered = [
    ...DIMENSIONS.flatMap((dimension) =>
      GRANULARITIES.flatMap((granularity) =>
        FORMS.map((form) => overview(`${dimension} by ${granularity}`, request({ dimension, form, granularity }))),
      ),
    ),
    ...[...RANGES, ...DAYS].map((range) => overview(`from ${range.from} to ${range.to}`, request({ range }))),
    ...choices.map((filter) => overview(`of ${JSON.stringify(filter)}`, request({ dimension: 'model', filter }))),
    ...[...store.revisions.map(({ revision }) => revision), 'revision-unknown', 'r'.repeat(161)].map((revision) =>
      overview(`of ${revision}`, request({ revision })),
    ),
  ];
  const refusals = refused(
    overview,
    request({ filter: { harness: ['Codex'], origin: ['human'] }, range: DAYS[0] }),
    // What is in the filter is broken as the one of a Session query.
    3,
  );
  if (store.kind === 'refused') {
    return separately(some(answered));
  }
  return separately([
    ...answered,
    ...(store.number === 0 ? refusals : some(refusals)),
    ...mixed(choices, 2 * count, random),
  ]);
};
