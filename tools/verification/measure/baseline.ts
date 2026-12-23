import { arch, cpus, release, totalmem } from 'node:os';
import path from 'node:path';
import { Schema } from 'effect';
import type { Rejection } from '../checks';
import { readRecordFile } from '../decode';
import { digestJson, sha256 } from '../digest';
import type { ReferencePin } from '../reference/pin';
import { referenceAdapter } from '../replay/adapter';
import { digestFixture } from '../sandbox/fixture';
import { isComplete, type Reading } from './reading';
import { MANIFEST, type Machine, machineWith, requestTo, WORKLOADS, type Workload } from './workloads';

export const BASELINE_PATH = path.join(import.meta.dir, 'baseline.json');
/** Fewer say nothing of how far apart two runs lie. */
export const REPETITIONS = 5;
const GIBIBYTE = 2 ** 30;

/**
 * The files that decide what a number means. After a change of one, the old numbers are of something else. Files that
 * also serve much else are left out: what they say of a server, of a request and of a history is read from them.
 */
const INSTRUMENT_FILES = [
  'measure/answers.ts',
  'measure/campaign.ts',
  'measure/counters.ts',
  'measure/engine-run.ts',
  'measure/meter.ts',
  'measure/reading.ts',
  'measure/timeline.ts',
  'measure/workloads.ts',
  'sandbox/call-log.ts',
  'sandbox/client-exit.ts',
  'sandbox/clock.ts',
  'sandbox/environment.ts',
  'sandbox/event-stream.ts',
  'sandbox/fake-tool.ts',
  'sandbox/http-client.ts',
  'sandbox/namespace.ts',
  'sandbox/probe-latency.ts',
  'sandbox/sandbox.ts',
  'sandbox/seed-opencode.ts',
  'sandbox/setup.sh',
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
      /** Runs that failed in campaigns before this one, on the same ground. */
      failedBefore: Schema.Int,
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
  const { servers } = referenceAdapter;
  const requests = [requestTo(1, {}), MANIFEST];
  return digestJson({
    files: Object.fromEntries(contents),
    requests: JSON.stringify(requests),
    servers: JSON.stringify(servers),
  });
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

/** Whether two sets of numbers may stand beside each other in one file. The host counts too. */
export const isSameGround = (left: Baseline, right: Baseline): boolean =>
  digestJson({ ...left, workloads: {} }) === digestJson({ ...right, workloads: {} });

const STALE = 'measure.baseline-stale';
const INCOMPLETE = 'measure.baseline-incomplete';

/** The runs of a workload that did not end the way they end in the reference. */
export const failuresOf = ({ failsWith }: Workload, { repetitions }: Baseline['workloads'][string]): number =>
  repetitions.filter((repetition) => ('failure' in repetition ? repetition.failure : undefined) !== failsWith).length;

/** Every phase in its order, each with all that its instruments give. */
const isWhole = ({ phases }: Workload, repetition: Baseline['workloads'][string]['repetitions'][number]): boolean => {
  if ('failure' in repetition) {
    return true;
  }
  const { readings } = repetition;
  const expected = Object.entries(phases);
  return (
    readings.length === expected.length &&
    expected.every(([phase, instruments], index) => {
      const reading = readings[index];
      return reading?.phase === phase && isComplete(reading, instruments);
    })
  );
};

/** Why the runs of one workload cannot stand for what the reference does. */
const rejectWorkload = (workload: Workload, measured: Baseline['workloads'][string] | undefined): Rejection[] => {
  const { id, machine } = workload;
  if (measured === undefined || measured.repetitions.length < REPETITIONS) {
    return [{ code: INCOMPLETE, identity: id }];
  }
  if (measured.fixtureSha256 !== digestMachine(machine)) {
    return [{ code: STALE, identity: id }];
  }
  if (failuresOf(workload, measured) > 0) {
    return [{ code: 'measure.baseline-failed', identity: id }];
  }
  return measured.repetitions.every((repetition) => isWhole(workload, repetition))
    ? []
    : [{ code: INCOMPLETE, identity: id }];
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
