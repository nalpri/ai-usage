/** Which instrument gives which counters, each named with its unit. One that failed takes all of its own with it. */
export const INSTRUMENTS = {
  /** What the engine says of its own work. */
  events: [
    'firstAnswerMs',
    'longestQueueDelayMs',
    'publicationAttempts',
    'publications',
    'queueDepthPeak',
    'quotaPublications',
    'settledAfterMs',
    'sourceRuns',
    'unexplainedPublications',
    'unsuccessfulRuns',
  ],
  /** What the kernel counts of one process. */
  kernel: [
    'childCpuMs',
    'cpuMs',
    'readBytes',
    'residentBytes',
    'residentPeakBytes',
    'storageReadBytes',
    'storageWrittenBytes',
    'writtenBytes',
  ],
  /** How long a client waits that asks all the time. */
  probes: [
    'engineAnswerMaxMs',
    'engineAnswerMedianMs',
    'engineAnswers',
    'pageAnswerMaxMs',
    'pageAnswerMedianMs',
    'pageAnswers',
  ],
  /** What was seen by looking every few milliseconds. */
  samples: [
    'anonymousPeakBytes',
    'childResidentPeakBytes',
    'childrenSeen',
    'descendantsResidentPeakBytes',
    'groupResidentPeakBytes',
    'walPeakBytes',
  ],
} as const;

export type Instrument = keyof typeof INSTRUMENTS;
export type Counter = (typeof INSTRUMENTS)[Instrument][number] | 'wallMs';
export type Counters = Readonly<Partial<Record<Counter, number>>>;

/** Counters that an instrument has only sometimes: at the start of an engine, or where there is such a file. */
const OCCASIONAL: ReadonlySet<string> = new Set<Counter>(['firstAnswerMs', 'walPeakBytes']);

/** Whether each of these instruments gave everything that it always gives. */
export const isComplete = (
  { counters, missing }: { readonly counters: Readonly<Record<string, number>>; readonly missing: readonly string[] },
  instruments: readonly Instrument[],
): boolean =>
  missing.length === 0 &&
  counters.wallMs !== undefined &&
  instruments
    .flatMap((instrument): readonly string[] => INSTRUMENTS[instrument])
    .every((counter) => OCCASIONAL.has(counter) || counters[counter] !== undefined);

/** One stretch of the life of an implementation, measured. */
export interface Reading {
  readonly counters: Counters;
  /** The instruments that have nothing to say. Their counters are then absent, never zero. */
  readonly missing: readonly Instrument[];
  readonly phase: string;
}

/** Puts together what each instrument has, and names those that have nothing. */
export const readingOf = (
  phase: string,
  wallMs: number,
  instruments: Readonly<Partial<Record<Instrument, Counters | 'failed'>>>,
): Reading => {
  const read = Object.entries(instruments) as [Instrument, Counters | 'failed'][];
  return {
    counters: Object.assign({ wallMs }, ...read.flatMap(([, counters]) => (counters === 'failed' ? [] : [counters]))),
    missing: read.flatMap(([instrument, counters]) => (counters === 'failed' ? [instrument] : [])),
    phase,
  };
};
