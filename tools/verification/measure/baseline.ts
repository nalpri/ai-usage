import { arch, cpus, release, totalmem } from 'node:os';
import path from 'node:path';
import { Schema } from 'effect';
import type { Rejection } from '../checks';
import { readRecordFile } from '../decode';
import { digestJson, sha256 } from '../digest';
import type { ReferencePin } from '../reference/pin';
import { digestFixture } from '../sandbox/fixture';
import type { Reading } from './reading';
import { type Machine, machineWith, WORKLOADS, type Workload } from './workloads';

export const BASELINE_PATH = path.join(import.meta.dir, 'baseline.json');
/** Fewer say nothing of how far apart two runs lie. */
export const REPETITIONS = 5;
const GIBIBYTE = 2 ** 30;

/** The files that decide what a number means. After a change of one, the old numbers are of something else. */
const INSTRUMENT_FILES = [
  'measure/answers.ts',
  'measure/counters.ts',
  'measure/engine-run.ts',
  'measure/meter.ts',
  'measure/reading.ts',
  'measure/timeline.ts',
  'measure/workloads.ts',
  'sandbox/clock.ts',
  'sandbox/fake-tool.ts',
  'sandbox/http-client.ts',
  'sandbox/probe-latency.ts',
  'sandbox/seed-opencode.ts',
  'sandbox/watch-engine.ts',
] as const;

const Sha256 = Schema.String;

const ReadingRecord = Schema.Struct({
  counters: Schema.Record(Schema.String, Schema.Number),
  missing: Schema.Array(Schema.String),
  phase: Schema.String,
});

/** One run from an empty machine to the end, or the reason why there is none. */
const Repetition = Schema.Union([
  Schema.Struct({ readings: Schema.Array(ReadingRecord) }),
  Schema.Struct({ failure: Schema.String }),
]);

const Baseline = Schema.Struct({
  host: Schema.Struct({
    architecture: Schema.String,
    cores: Schema.Int,
    kernel: Schema.String,
    memoryGiB: Schema.Int,
  }),
  instrumentsSha256: Sha256,
  referenceCommit: Schema.String,
  runtime: Schema.String,
  version: Schema.Literal(1),
  workloads: Schema.Record(
    Schema.String,
    Schema.Struct({
      fixtureSha256: Sha256,
      measuredOn: Schema.String,
      repetitions: Schema.Array(Repetition),
    }),
  ),
});

export type Baseline = typeof Baseline.Type;
export type Repetition = { readonly failure: string } | { readonly readings: readonly Reading[] };

export const loadBaseline = (file: string = BASELINE_PATH): Promise<Baseline> =>
  readRecordFile(Baseline, file, 'measure.invalid-baseline', 'The measured baseline');

export const digestInstruments = async (): Promise<string> => {
  const contents = await Promise.all(
    INSTRUMENT_FILES.map(async (file) => [
      file,
      sha256(await Bun.file(path.join(import.meta.dir, '..', file)).bytes()),
    ]),
  );
  return digestJson(Object.fromEntries(contents));
};

const fixtureDigests = new Map<string, string>();

/** The files of the machine, and the size of what a program writes there before the start. */
export const digestMachine = (machine: Machine): string => {
  const key = digestJson({ ...machine });
  const known = fixtureDigests.get(key);
  const digest = known ?? digestJson({ fixture: digestFixture(machineWith(machine, 'home')), machine: { ...machine } });
  fixtureDigests.set(key, digest);
  return digest;
};

/** What the numbers depend on, apart from the code that is measured. No name of the machine or of its owner. */
export const describeHost = (): Baseline['host'] => ({
  architecture: arch(),
  cores: cpus().length,
  kernel: release(),
  memoryGiB: Math.round(totalmem() / GIBIBYTE),
});

export const emptyBaseline = async (pin: ReferencePin): Promise<Baseline> => ({
  host: describeHost(),
  instrumentsSha256: await digestInstruments(),
  referenceCommit: pin.commit,
  runtime: `bun ${pin.toolchain.bun}`,
  version: 1,
  workloads: {},
});

/** Whether two sets of numbers may stand beside each other in one file. */
export const isSameGround = (left: Baseline, right: Baseline): boolean =>
  digestJson({ ...left, workloads: {} }) === digestJson({ ...right, workloads: {} });

const STALE = 'measure.baseline-stale';
const INCOMPLETE = 'measure.baseline-incomplete';

/** Why the runs of one workload cannot stand for what the reference does. */
const rejectWorkload = (
  { id, isBeyondReference, machine }: Workload,
  measured: Baseline['workloads'][string] | undefined,
): Rejection[] => {
  if (measured === undefined || measured.repetitions.length < REPETITIONS) {
    return [{ code: INCOMPLETE, identity: id }];
  }
  if (measured.fixtureSha256 !== digestMachine(machine)) {
    return [{ code: STALE, identity: id }];
  }
  const failures = measured.repetitions.filter((repetition) => 'failure' in repetition).length;
  if (failures !== (isBeyondReference === true ? measured.repetitions.length : 0)) {
    return [{ code: 'measure.baseline-failed', identity: id }];
  }
  const readings = measured.repetitions.flatMap((repetition) => ('readings' in repetition ? repetition.readings : []));
  return readings.some(({ missing }) => missing.length > 0) ? [{ code: INCOMPLETE, identity: id }] : [];
};

/** Refuses numbers of another reference, of other instruments or of other machines, and those that are not whole. */
export const rejectBaseline = async (baseline: Baseline, pin: ReferencePin): Promise<Rejection[]> => {
  const { instrumentsSha256, referenceCommit, runtime } = await emptyBaseline(pin);
  const ground = Object.entries({ instrumentsSha256, referenceCommit, runtime }).filter(
    ([name, value]) => baseline[name as keyof Baseline] !== value,
  );
  const unknown = Object.keys(baseline.workloads).filter((id) => WORKLOADS.every((workload) => workload.id !== id));
  return [
    ...ground.map(([name]) => ({ code: STALE, identity: name })),
    ...unknown.map((id) => ({ code: 'measure.unknown-workload', identity: id })),
    ...WORKLOADS.flatMap((workload) => rejectWorkload(workload, baseline.workloads[workload.id])),
  ];
};
