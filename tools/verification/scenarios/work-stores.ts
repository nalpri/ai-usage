import { readFileSync } from 'node:fs';
import { byCodeUnit, canonicalJson, sha256 } from '../digest';
import { identifiersIn } from '../replay/opaque';
import type { Fixture } from '../sandbox/fixture';
import { recordedFile, rowsOf, storeAfter } from './recorded-store';
import { BEFORE_REQUESTS } from './work-found';
import { LINEAGE } from './work-lineage';
import { MORE } from './work-more';
import { BEFORE_REVIEWS } from './work-reviews';
import { RULES } from './work-rules';
import { writesOf } from './work-situations';
import { FEW_TASKS, OLD_REPORT, TASKS } from './work-tasks';
import { BEFORE_TICKETS, MANY_TICKETS } from './work-tickets';
import { sourceRun, type Write } from './work-writes';

const SOURCES = ['checkouts.status', 'github.pull-requests', 'jira.issues'];

/** The stores that `record-work-stores.ts` keeps in a file each, by its name, and what was written to them. */
export const RECORDED_WORK = {
  'work-few': FEW_TASKS,
  'work-found': BEFORE_REQUESTS,
  'work-many-tickets': MANY_TICKETS,
  'work-more': [...writesOf(MORE), ...SOURCES.map((source) => sourceRun(source))],
  'work-old': OLD_REPORT,
  'work-reviews': BEFORE_REVIEWS,
  'work-rules': [...writesOf([...RULES, ...LINEAGE]), ...SOURCES.map((source) => sourceRun(source))],
  'work-tasks': TASKS,
  'work-tickets': BEFORE_TICKETS,
} as const satisfies Readonly<Record<string, readonly Write[]>>;

/** Tells whether a recorded store is the one that was made of these writes. */
export const recordingOf = (name: keyof typeof RECORDED_WORK): { readonly store: string; readonly writes: string } => ({
  store: sha256(readFileSync(recordedFile(name))),
  writes: sha256(canonicalJson(RECORDED_WORK[name])),
});

const STORE = '.config/ai-usage/usage-store.sqlite';

/** The store tells how far a rollout was read by its path, below the home of the implementation that was recorded. */
export const WITHOUT_PLACES = "DELETE FROM provider_quota_source_state WHERE cursor_key LIKE '/work/home/%'";

/** Such a store in the place of the application's, once these statements changed what no writer would. */
export const prepared = (name: keyof typeof RECORDED_WORK, statements = ''): Fixture['files'] => {
  const store = storeAfter(statements, name);
  const identifiers = [...identifiersIn(rowsOf(store))].sort(byCodeUnit);
  return { [STORE]: { content: store.toString('base64'), encoding: 'base64', identifiers } };
};

/** Every task there, also those that the application made of a branch that nobody follows. */
export const tasksOf = (name: keyof typeof RECORDED_WORK): string[] => {
  const { work_threads: tasks = [] } = rowsOf(storeAfter('', name));
  return tasks.map((task) => (task as { readonly thread_id: string }).thread_id);
};
