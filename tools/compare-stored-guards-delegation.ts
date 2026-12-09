import { Database } from 'bun:sqlite';
import { parseDelegationQualification } from '@ai-usage/report-core/delegation-qualification';
import {
  queryDelegationEvaluations,
  queryDelegationJobs,
  readDelegationQualification,
} from '@ai-usage/usage-store/reader';
import { Effect, Result } from 'effect';
import { describeFailure, sha256 } from './compare-stored-guards-shared';

/** Stored rows of one verdict, by count and the sha256 of their sorted ids (never the ids themselves). */
export interface IdCensus {
  readonly count: number;
  readonly idsSha256: string;
}

/** Rows the store's own read returned, with the sha256 of what it returned, in id order. */
export interface ReadCensus extends IdCensus {
  readonly outputSha256: string;
}

export interface DelegationComparison {
  readonly evaluations: {
    /** Per job id that has evaluations, the store's read of them (`queryDelegationEvaluations`). */
    readonly jobs: number;
    readonly read: ReadCensus;
    /** Job ids whose read failed, by failure (tag and reason). */
    readonly readFailures: Readonly<Record<string, IdCensus>>;
    readonly skipped: number;
  };
  readonly jobs: {
    /** Per stored job id, the store's read (`queryDelegationJobs({ jobId })`). */
    readonly ok: ReadCensus;
    /** Job ids whose read failed, by failure (tag and reason). */
    readonly readFailures: Readonly<Record<string, IdCensus>>;
    readonly rows: number;
    /** Skipped rows the read can no longer release (counted in `skipped` only). */
    readonly skipped: IdCensus;
    /** Skipped rows returned as a releasable tuple, with the sha256 of the tuples themselves. */
    readonly unreadable: ReadCensus;
  };
  readonly qualifications: {
    /** Of the qualifications the store returned, those `parseDelegationQualification` accepts (the engine's re-check). */
    readonly reparsed: ReadCensus;
    /** Of the qualifications the store returned, those `parseDelegationQualification` refuses. */
    readonly reparseRefused: IdCensus;
    /** Qualifications whose read failed, by failure (tag and reason). */
    readonly readFailures: Readonly<Record<string, IdCensus>>;
    readonly readSkipped: IdCensus;
    readonly rows: number;
  };
  /** `false` for a store without the delegation tables: every count is then zero. */
  readonly tables: boolean;
}

/** Ids grouped under a verdict; each census digests its ids sorted, so the read order never matters. */
class IdTally {
  private readonly ids: string[] = [];
  private readonly outputs = new Map<string, string>();

  add(id: string, output?: unknown): void {
    this.ids.push(id);
    if (output !== undefined) {
      this.outputs.set(id, JSON.stringify(output));
    }
  }

  census(): IdCensus {
    return { count: this.ids.length, idsSha256: sha256([...this.ids].sort().join('\n')) };
  }

  readCensus(): ReadCensus {
    const sorted = [...this.ids].sort();
    return {
      count: sorted.length,
      idsSha256: sha256(sorted.join('\n')),
      outputSha256: sha256(sorted.map((id) => this.outputs.get(id) ?? '').join('\n')),
    };
  }
}

class FailureTally {
  private readonly byFailure = new Map<string, IdTally>();

  add(failure: string, id: string): void {
    const tally = this.byFailure.get(failure) ?? new IdTally();
    tally.add(id);
    this.byFailure.set(failure, tally);
  }

  census(): Readonly<Record<string, IdCensus>> {
    return Object.fromEntries(
      [...this.byFailure.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([failure, tally]) => [failure, tally.census()]),
    );
  }
}

const DELEGATION_TABLES = ['delegation_evaluations', 'delegation_jobs', 'delegation_qualifications'];

/** The ids to read, from a connection opened `readonly` with `query_only` set; `null` without the delegation tables. */
const delegationIds = (
  dbPath: string,
): {
  readonly evaluationJobIds: readonly string[];
  readonly jobIds: readonly string[];
  readonly qualifications: readonly { readonly machineId: string; readonly qualificationId: string }[];
} | null => {
  const db = new Database(dbPath, { readonly: true, strict: true });
  try {
    db.run('PRAGMA query_only = ON');
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'delegation_%'")
      .all()
      .map(({ name }) => name);
    if (!DELEGATION_TABLES.every((table) => tables.includes(table))) {
      return null;
    }
    return {
      evaluationJobIds: db
        .query<{ job_id: string }, []>('SELECT DISTINCT job_id FROM delegation_evaluations ORDER BY job_id')
        .all()
        .map(({ job_id }) => job_id),
      jobIds: db
        .query<{ job_id: string }, []>('SELECT DISTINCT job_id FROM delegation_jobs ORDER BY job_id')
        .all()
        .map(({ job_id }) => job_id),
      qualifications: db
        .query<{ machine_id: string; qualification_id: string }, []>(
          'SELECT machine_id, qualification_id FROM delegation_qualifications ORDER BY machine_id, qualification_id',
        )
        .all()
        .map((row) => ({ machineId: row.machine_id, qualificationId: row.qualification_id })),
    };
  } finally {
    db.close();
  }
};

const settle = async <Value, Failure>(
  effect: Effect.Effect<Value, Failure>,
): Promise<{ readonly failure: string } | { readonly value: Value }> => {
  const result = await Effect.runPromise(Effect.result(effect));
  return Result.isSuccess(result) ? { value: result.success } : { failure: describeFailure(result.failure) };
};

const censusDelegationJobs = async (
  dbPath: string,
  jobIds: readonly string[],
): Promise<DelegationComparison['jobs']> => {
  const ok = new IdTally();
  const unreadable = new IdTally();
  const skipped = new IdTally();
  const failures = new FailureTally();
  let rows = 0;
  for (const jobId of jobIds) {
    const read = await settle(queryDelegationJobs({ dbPath, jobId }));
    if ('failure' in read) {
      failures.add(read.failure, jobId);
      continue;
    }
    const { jobs, unreadable: tuples } = read.value;
    rows += jobs.length + read.value.skipped;
    for (const job of jobs) {
      ok.add(jobId, job);
    }
    for (const tuple of tuples) {
      unreadable.add(tuple.jobId, tuple);
    }
    for (let index = tuples.length; index < read.value.skipped; index += 1) {
      skipped.add(jobId);
    }
  }
  return {
    ok: ok.readCensus(),
    readFailures: failures.census(),
    rows,
    skipped: skipped.census(),
    unreadable: unreadable.readCensus(),
  };
};

const censusDelegationEvaluations = async (
  dbPath: string,
  jobIds: readonly string[],
): Promise<DelegationComparison['evaluations']> => {
  const read = new IdTally();
  const failures = new FailureTally();
  let skipped = 0;
  for (const jobId of jobIds) {
    const result = await settle(queryDelegationEvaluations({ dbPath, jobIds: [jobId] }));
    if ('failure' in result) {
      failures.add(result.failure, jobId);
      continue;
    }
    skipped += result.value.skipped;
    if (result.value.evaluations.length > 0) {
      read.add(jobId, result.value.evaluations);
    }
  }
  return { jobs: jobIds.length, read: read.readCensus(), readFailures: failures.census(), skipped };
};

const censusDelegationQualifications = async (
  dbPath: string,
  keys: readonly { readonly machineId: string; readonly qualificationId: string }[],
): Promise<DelegationComparison['qualifications']> => {
  const reparsed = new IdTally();
  const reparseRefused = new IdTally();
  const readSkipped = new IdTally();
  const failures = new FailureTally();
  for (const key of keys) {
    const id = JSON.stringify([key.machineId, key.qualificationId]);
    const read = await settle(readDelegationQualification({ dbPath, ...key }));
    if ('failure' in read) {
      failures.add(read.failure, id);
      continue;
    }
    if (read.value.record === null) {
      readSkipped.add(id);
      continue;
    }
    const parsed = parseDelegationQualification(read.value.record.qualification);
    if (parsed === null) {
      reparseRefused.add(id);
    } else {
      reparsed.add(id, parsed);
    }
  }
  return {
    readFailures: failures.census(),
    readSkipped: readSkipped.census(),
    reparsed: reparsed.readCensus(),
    reparseRefused: reparseRefused.census(),
    rows: keys.length,
  };
};

export const censusDelegation = async (dbPath: string): Promise<DelegationComparison> => {
  const ids = delegationIds(dbPath);
  return {
    evaluations: await censusDelegationEvaluations(dbPath, ids?.evaluationJobIds ?? []),
    jobs: await censusDelegationJobs(dbPath, ids?.jobIds ?? []),
    qualifications: await censusDelegationQualifications(dbPath, ids?.qualifications ?? []),
    tables: ids !== null,
  };
};
