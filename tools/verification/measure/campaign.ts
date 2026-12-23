import { mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { concurrently } from '../concurrently';
import { VerificationRefusal } from '../refusal';
import type { Adapter } from '../replay/adapter';
import { INNER } from '../sandbox/environment';
import type { ProductTree } from '../sandbox/namespace';
import { withSandbox } from '../sandbox/sandbox';
import {
  BASELINE_PATH,
  type Baseline,
  digestMachine,
  failuresOf,
  isSameGround,
  REPETITIONS,
  type Repetition,
} from './baseline';
import type { Reading } from './reading';
import { AT, machineWith, prepareMachine, type Workload } from './workloads';

const PATIENCE_MS = 600_000;
const LIFETIME_MS = 1_800_000;

/** What is measured. */
export interface Subject {
  readonly adapter: Adapter;
  readonly tree: ProductTree;
}

export interface CampaignOptions {
  readonly onRun: (line: string) => void;
  readonly subject: Subject;
  /** Every run gets a directory of its own below it. */
  readonly temporaryDirectory: string;
}

/** One workload on a machine of its own, from nothing to the end. */
export const runWorkload = async (
  {
    machine,
    memoryBytes,
    patienceMs = PATIENCE_MS,
    run,
  }: Pick<Workload, 'machine' | 'memoryBytes' | 'patienceMs' | 'run'>,
  { adapter, tree }: Subject,
  temporaryDirectory: string,
): Promise<readonly Reading[]> => {
  const options = { adapter, clock: { at: AT, mode: 'advancing' }, patienceMs } as const;
  const root = path.join(await mkdtemp(path.join(temporaryDirectory, 'run-')), 'sandbox');
  const { home, product } = adapter.places;
  return await withSandbox(
    {
      fixture: machineWith(machine, path.posix.relative(INNER.work, home)),
      layout: { home, product },
      limits: { lifetimeMs: LIFETIME_MS, memoryBytes },
      root,
      tree,
    },
    async (sandbox) => {
      await prepareMachine(sandbox, options, machine);
      return await run(sandbox, options);
    },
  );
};

/** A run that fails is an attempt like the others and is kept as one: it must not make room for a better one. */
const attempt = async (workload: Workload, options: CampaignOptions): Promise<Repetition> => {
  const startedAt = performance.now();
  let repetition: Repetition;
  let reason = 'measured';
  try {
    repetition = { readings: await runWorkload(workload, options.subject, options.temporaryDirectory) };
  } catch (error) {
    if (!(error instanceof VerificationRefusal)) {
      throw error;
    }
    repetition = { failure: error.code };
    reason = `${error.code}: ${error.message}`;
  }
  const seconds = Math.round((performance.now() - startedAt) / 1000);
  options.onRun(`${workload.id}: ${reason} in ${seconds} s`);
  return repetition;
};

/** Runs one workload as often as it takes, one run at a time unless it mostly waits. */
export const measureWorkload = async (
  workload: Workload,
  options: CampaignOptions,
): Promise<Omit<Baseline['workloads'][string], 'failedBefore'>> => {
  const runs = Array.from({ length: REPETITIONS }, () => workload);
  const repetitions = await concurrently(runs, workload.isWaiting === true ? REPETITIONS : 1, (each) =>
    attempt(each, options),
  );
  return {
    fixtureSha256: digestMachine(workload.machine),
    measuredOn: new Date().toISOString().slice(0, 'YYYY-MM-DD'.length),
    repetitions: repetitions as Baseline['workloads'][string]['repetitions'],
  };
};

/**
 * Adds one workload to the file. Numbers taken on other ground cannot stand beside the new ones and are dropped. On the
 * same ground, new runs take the place of the ones before, and the file goes on saying how many of those had failed.
 */
export const withWorkload = (
  previous: Baseline | undefined,
  ground: Baseline,
  workload: Workload,
  measured: Omit<Baseline['workloads'][string], 'failedBefore'>,
): Baseline => {
  const kept = previous !== undefined && isSameGround(previous, ground) ? previous.workloads : {};
  const replaced = kept[workload.id];
  const failedBefore = replaced === undefined ? 0 : replaced.failedBefore + failuresOf(workload, replaced);
  return { ...ground, workloads: { ...kept, [workload.id]: { ...measured, failedBefore } } };
};

export const writeBaseline = (baseline: Baseline, file: string = BASELINE_PATH): Promise<void> =>
  writeFile(file, `${JSON.stringify(baseline, null, 2)}\n`);
