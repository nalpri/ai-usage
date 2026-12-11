#!/usr/bin/env bun
/**
 * Prints, as JSON, what the stored-fact guards of this checkout accept in a usage store (plan 148 phase E):
 * run it on a copy of a store, once on a branch that changes a guard and once on its base with this same
 * file and its `compare-stored-guards-*.ts` modules copied in, and compare the two outputs byte for byte. Any
 * difference is a stored row newly accepted or newly rejected.
 *
 * `bun tools/compare-stored-guards.ts --db <copy of usage.sqlite>`
 *
 * Families: `usageRows` (the stored usage rows), `delegation` (each stored delegation job, evaluation and
 * qualification read through the store's own reads, then each qualification through the engine's re-check),
 * `reviewAttempts` (the stored review attempts read through the store's own read, partition by partition),
 * `collectionFacts` (the Codex work observations, skill observations and session launch edges read through the
 * store's own queries, partition by partition), `servedRevision` (the current served report revision read
 * the way the web server does, see `compare-stored-guards-served-revision.ts`), `workFacts` (the pull
 * request, checkout and Jira issue observations, the Jira checkpoints, the Claude Desktop sessions and their
 * turn declarations read through the store's own readers, partition by partition) and `workThreads` (the Work
 * threads, their links and events read through the store's own reads thread by thread, and every page of both
 * Work tabs, see `compare-stored-guards-work-threads.ts`) and `quotaExecutorsContext` (the provider quota observations,
 * history and latest heads, the executor observations, latest and retained, and the served report local context of
 * every revision, read through the store's own reads, see `compare-stored-guards-quota-executors-context.ts`).
 *
 * Read-only: the reads go through `@ai-usage/usage-store/reader` (`query_only`; the Jira checkpoint read is
 * exported from `@ai-usage/usage-store/writer` but opens a reader too); the census, the id enumeration and the
 * partition listings open the file `readonly` with `query_only` set. The output holds
 * counts and sha256 digests only: no row content, no row key or id, no title, no path. It uses only exports that
 * existed before phase E, so the files run unchanged on the base commit.
 */
import { type CollectionFactsCount, countCollectionFacts } from './compare-stored-guards-collection-facts';
import { censusDelegation, type DelegationComparison } from './compare-stored-guards-delegation';
import {
  countQuotaExecutorsContext,
  type QuotaExecutorsContextCount,
} from './compare-stored-guards-quota-executors-context';
import { countReviewAttempts, type ReviewAttemptsCount } from './compare-stored-guards-review-attempts';
import { compareServedRevision, type ServedRevisionComparison } from './compare-stored-guards-served-revision';
import { describeFailure, nonEmptyString } from './compare-stored-guards-shared';
import { censusUsageRows, countReportRows, type UsageRowsComparison } from './compare-stored-guards-usage-rows';
import { countWorkFacts, type WorkFactsCount } from './compare-stored-guards-work-facts';
import { countWorkThreads, type WorkThreadsCount } from './compare-stored-guards-work-threads';

export { countSkillObservations } from './compare-stored-guards-collection-facts';
export { writeParsedJson } from './compare-stored-guards-usage-rows';

export interface StoredGuardComparison {
  readonly collectionFacts: CollectionFactsCount;
  readonly delegation: DelegationComparison;
  readonly quotaExecutorsContext: QuotaExecutorsContextCount;
  readonly reviewAttempts: ReviewAttemptsCount;
  readonly servedRevision: ServedRevisionComparison;
  readonly usageRows: UsageRowsComparison;
  readonly workFacts: WorkFactsCount;
  readonly workThreads: WorkThreadsCount;
}

/** The page size of the paged served reads: the largest a Session query accepts. */
const SERVED_PAGE_SIZE = 200;

export interface StoredGuardOptions {
  /** A smaller quota read bound, so a test store of a few rows still spans several reads. */
  readonly quotaReadMaximum?: number;
  /** A smaller page size, so a test store of a few rows still spans several pages. */
  readonly servedPageSize?: number;
}

export const compareStoredGuards = async (
  dbPath: string,
  { quotaReadMaximum, servedPageSize = SERVED_PAGE_SIZE }: StoredGuardOptions = {},
): Promise<StoredGuardComparison> => {
  const usageRows = {
    census: censusUsageRows(dbPath),
    reportRows: await countReportRows(dbPath),
    reportRowsEveryStatus: await countReportRows(dbPath, ['active', 'superseded', 'deleted']),
  };
  return {
    collectionFacts: await countCollectionFacts(dbPath),
    delegation: await censusDelegation(dbPath),
    quotaExecutorsContext: await countQuotaExecutorsContext(
      dbPath,
      quotaReadMaximum === undefined ? {} : { quotaReadMaximum },
    ),
    reviewAttempts: await countReviewAttempts(dbPath),
    servedRevision: await compareServedRevision(dbPath, servedPageSize),
    usageRows,
    workFacts: await countWorkFacts(dbPath),
    workThreads: await countWorkThreads(dbPath),
  };
};

const USAGE = 'Usage: bun tools/compare-stored-guards.ts --db <copy of usage.sqlite>';

const parseArguments = (argv: readonly string[]): string | undefined =>
  argv.length === 2 && argv[0] === '--db' && nonEmptyString(argv[1]) ? argv[1] : undefined;

if (import.meta.main) {
  const dbPath = parseArguments(process.argv.slice(2));
  if (dbPath === undefined) {
    process.stderr.write(`compare-stored-guards: ${USAGE}\n`);
    process.exit(1);
  }
  try {
    const comparison = await compareStoredGuards(dbPath);
    process.stdout.write(`${JSON.stringify(comparison, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`compare-stored-guards: failed (${describeFailure(error)})\n`);
    process.exit(1);
  }
}
