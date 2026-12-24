/** The questions about `report.focusedBreakdown`. */
import { asking, refused, separately } from './questions.js';
import { ALWAYS, filters, filtersOf, RANGES, SEARCHES } from './session.js';

const breakdown = asking('report.focusedBreakdown');

const DIMENSIONS = ['campaign', 'harness', 'machine', 'model', 'origin', 'provider', 'project'];
const FLOW = { includeObservatory: true };
const PARTITIONS = [
  [],
  ...DIMENSIONS.map((dimension) => [dimension]),
  ...DIMENSIONS.flatMap((first) => DIMENSIONS.filter((second) => second !== first).map((second) => [first, second])),
];
/** Parts of the names of the stores and of the dimensions, and words that stand for no name. */
const TEXTS = ['a', 'A', 'code', 'mo', 'machine-', 'MACHINE', 'p', '1', ':', 'Unknown', 'recorded', 'é', 'É', '\u212a'];

const request = ({ filter, form, range = ALWAYS, revision = 'revision-current' } = {}) => ({
  ...form,
  query: { filters: filters(filter), range, revision },
});

const mixed = (choices, count, { chance, pick }) => {
  const formOf = () => {
    const partition = pick(PARTITIONS);
    return pick([
      {},
      FLOW,
      { partition },
      { partition, partitionText: pick([...TEXTS, ...SEARCHES]) },
      { ...FLOW, partition },
    ]);
  };
  return Array.from({ length: count }, (_, number) => {
    const [first, second] = [pick(choices), pick(choices)];
    const filter = {
      ...first,
      ...second,
      ...(chance(20) ? { query: pick(SEARCHES) } : {}),
      fields: { ...first.fields, ...second.fields },
    };
    return breakdown(
      `mixed ${number}`,
      request({ filter: chance(70) ? filter : {}, form: formOf(), range: pick([ALWAYS, ...RANGES]) }),
    );
  });
};

export const breakdownConversations = ({ store, count, random }) => {
  if (store.kind === 'support') {
    return [];
  }
  const some = (questions) => questions.filter(() => random.chance(10));
  const choices = filtersOf(store);
  const forms = [{}, FLOW, { ...FLOW, partition: [] }];
  const revisions = [...store.revisions.map(({ revision }) => revision), 'revision-unknown', 'r'.repeat(161)];
  const answered = [
    ...forms.map((form) => breakdown(`the form ${JSON.stringify(form)}`, request({ form }))),
    ...PARTITIONS.map((partition) => breakdown(`the values of ${partition}`, request({ form: { partition } }))),
    ...[...TEXTS, ...SEARCHES].map((partitionText) =>
      breakdown(`the values with ${partitionText}`, request({ form: { partition: [], partitionText } })),
    ),
    breakdown(
      'the values with half of a surrogate pair',
      request({ form: { partition: [], partitionText: '\ud800' } }),
    ),
    ...RANGES.map((range) => breakdown(`from ${range.from} to ${range.to}`, request({ form: FLOW, range }))),
    ...choices.flatMap((filter) => [
      breakdown(`of ${JSON.stringify(filter)}`, request({ filter, form: FLOW })),
      breakdown(`values of ${JSON.stringify(filter)}`, request({ filter, form: { partition: ['harness', 'model'] } })),
    ]),
    ...revisions.flatMap((revision) => [
      breakdown(`of ${revision}`, request({ revision })),
      breakdown(`values of ${revision}`, request({ form: { partition: [] }, revision })),
    ]),
  ];
  const refusals = refused(
    breakdown,
    request({
      filter: { harness: ['Codex'], origin: ['human'] },
      form: { ...FLOW, partition: ['harness', 'model'], partitionText: 'code' },
    }),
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
