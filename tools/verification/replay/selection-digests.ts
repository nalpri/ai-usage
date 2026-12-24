import { digestJson, type JsonValue } from '../digest';
import { valueAt } from './action';
import type { StoreDump } from './store-content';

const JOBS = 'delegation_jobs';

/** What a choice is known by: the qualification it cites and, unless it declines, the route it takes from it. */
const digestOf = (selection: JsonValue): string => {
  const [kind, qualificationId, routeId] = ['kind', 'qualificationId', 'routeId'].map((key) =>
    valueAt(selection, [key]),
  );
  return digestJson({ kind, qualificationId, ...(kind === 'choice' ? { routeId } : {}) });
};

/** No column holds an object, so that nothing an application stores can read like it. */
const ITS_OWN = { digestOf: 'selection_json' };

/**
 * The content with a mark in place of the digest that a delegated job keeps of the choice beside it. That one holds an
 * identifier drawn at random, so it differs in every run. Anything else there stays as it is, nothing at all included.
 */
export const nameSelectionDigests = (content: StoreDump): StoreDump => {
  const jobs = content.tables?.[JOBS];
  if (jobs === undefined) {
    return content;
  }
  const named = jobs.map((job) => {
    const selection = valueAt(job, ['selection_json', 'json']) ?? null;
    return selection !== null && job.selection_digest === digestOf(selection)
      ? { ...job, selection_digest: ITS_OWN }
      : job;
  });
  return { ...content, tables: { ...content.tables, [JOBS]: named } };
};
