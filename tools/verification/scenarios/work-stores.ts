import { byCodeUnit, canonicalJson, sha256 } from '../digest';
import { identifiersIn } from '../replay/opaque';
import type { Fixture } from '../sandbox/fixture';
import { rowsOf, storeAfter } from './recorded-store';
import { LINEAGE } from './work-lineage';
import { RULES } from './work-rules';
import { writesOf } from './work-situations';
import { FEW_TASKS, OLD_REPORT, TASKS } from './work-tasks';
import { sourceRun, type Write } from './work-writes';

const SOURCES = ['checkouts.status', 'github.pull-requests', 'jira.issues'];

/** The stores that `record-work-stores.ts` keeps in a file each, by its name, and what was written to them. */
export const RECORDED_WORK = {
  'work-few': FEW_TASKS,
  'work-old': OLD_REPORT,
  'work-rules': [...writesOf([...RULES, ...LINEAGE]), ...SOURCES.map((source) => sourceRun(source))],
  'work-tasks': TASKS,
} as const satisfies Readonly<Record<string, readonly Write[]>>;

/** Tells whether these are the writes that a recorded store has behind it. */
export const writesDigest = (writes: readonly Write[]): string => sha256(canonicalJson(writes));

const STORE = '.config/ai-usage/usage-store.sqlite';

/** Such a store in the place of the application's, once these statements changed what no writer would. */
export const prepared = (name: keyof typeof RECORDED_WORK, statements = ''): Fixture['files'] => {
  const store = storeAfter(statements, name);
  const identifiers = [...identifiersIn(rowsOf(store))].sort(byCodeUnit);
  return { [STORE]: { content: store.toString('base64'), encoding: 'base64', identifiers } };
};

const TASK_IDENTIFIER = /^7/;

/** Every task that was made there, in the order of the writes. */
export const tasksOf = (name: keyof typeof RECORDED_WORK): string[] =>
  RECORDED_WORK[name].flatMap(({ draws }) => draws.filter((drawn) => TASK_IDENTIFIER.test(drawn)));
