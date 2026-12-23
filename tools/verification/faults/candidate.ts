import { engineCommandRefusal } from '../scenarios/engine-command-refusal';
import { quotaProviderPoll } from '../scenarios/quota-provider-poll';
import { quotaTwoAccounts } from '../scenarios/quota-two-accounts';
import { quotaWindowCoverage } from '../scenarios/quota-window-coverage';
import { storeInterruptedWrite } from '../scenarios/store-interrupted-write';
import { storeMissing } from '../scenarios/store-missing';
import { APPROVED_BEHAVIOURS } from '../traceability/approved-behaviours';
import type { Mutation } from './mutation';

const SERVER = 'stand-in/web.ts';

/** A port that does as the reference did, against one decision. */
const ignoring = (id: string): Mutation['fault'] => {
  const behaviour = APPROVED_BEHAVIOURS.find((approved) => approved.id === id);
  if (behaviour === undefined) {
    throw new Error(`There is no approved behaviour ${id}.`);
  }
  const { file, from, to } = behaviour.alteration;
  return { file: `application/${file}`, from: to, kind: 'source', to: from };
};

/** Faults that only a candidate can have: in how it is asked and built, and in what was decided for it. */
export const CANDIDATE_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: SERVER,
      from: 'return await answerOf(response, isRead);',
      kind: 'source',
      to: `const answered = await answerOf(response, isRead);
    answered.headers.delete('x-content-type-options');
    return answered;`,
    },
    id: 'answers-without-a-security-header',
    invariants: [],
    parity: { 'parity.result': ['pages'] },
    scenario: storeMissing,
  },
  {
    fault: {
      file: SERVER,
      from: 'return new Response(refusal(code, message, data), { headers, status });',
      kind: 'source',
      to: "return new Response(refusal('Refused', message, data), { headers, status });",
    },
    id: 'refuses-under-another-name',
    invariants: [],
    parity: { 'parity.result': ['refused-by-web'] },
    scenario: engineCommandRefusal,
  },
  {
    fault: {
      file: SERVER,
      from: 'JSON.stringify(sent.json)',
      kind: 'source',
      to: 'JSON.stringify(sent)',
    },
    id: 'keeps-the-envelope-of-the-reference',
    // The scenario reads its history from the same answer.
    invariants: ['history'],
    parity: { 'parity.result': ['history'] },
    scenario: quotaTwoAccounts,
  },
  {
    fault: ignoring('a-quota-reading-publishes-no-report'),
    id: 'publishes-a-report-for-each-quota-reading',
    invariants: ['reading-publishes-no-report'],
    parity: { 'parity.result': ['first', 'second'], 'parity.stored': ['first', 'second', 'store'] },
    scenario: quotaProviderPoll,
  },
  {
    fault: {
      file: 'application/packages/usage-store/src/provider-quota-store.ts',
      from: "process.env.VERIFICATION_INTERRUPTION === 'quota-import'",
      kind: 'source',
      to: "process.env.VERIFICATION_INTERRUPTION === 'none'",
    },
    id: 'is-built-without-an-interruption-point',
    // It ends well, so it also takes its lock away. The import is over at an earlier instant, which the store keeps.
    invariants: [
      'endings',
      'public-files',
      'killed-while-writing',
      'nothing-half-imported',
      'nothing-pretended-after-restart',
    ],
    parity: {
      'parity.files': ['import-interrupted', 'restart'],
      'parity.result': ['import-interrupted'],
      'parity.stored': [
        'import-interrupted',
        'restart',
        'import',
        'import-again',
        'settle',
        'publish-interrupted',
        'publish-again',
      ],
    },
    scenario: storeInterruptedWrite,
  },
  {
    fault: {
      file: 'seams/plot.js',
      from: 'buildPlot(points, window, partial)',
      kind: 'source',
      to: 'buildPlot(points.slice(1), window, partial)',
    },
    id: 'draws-one-reading-less',
    invariants: ['graph'],
    parity: { 'parity.result': ['plot'] },
    scenario: quotaWindowCoverage,
  },
];
