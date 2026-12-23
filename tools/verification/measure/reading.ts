/** Everything that is measured, by the unit its name ends with. */
export const COUNTERS = [
  'childCpuMs',
  'childResidentPeakBytes',
  'childrenSeen',
  'engineAnonymousPeakBytes',
  'engineCpuMs',
  'engineReadBytes',
  'engineResidentBytes',
  'engineResidentPeakBytes',
  'engineStorageReadBytes',
  'engineStorageWrittenBytes',
  'engineWrittenBytes',
  'groupResidentPeakBytes',
  'longestQueueDelayMs',
  'longestSilenceMs',
  'publicationAttempts',
  'publications',
  'queueDepthPeak',
  'sourceRuns',
  'wallMs',
  'walPeakBytes',
] as const;

export type Counter = (typeof COUNTERS)[number];

/** Which instrument gives which counters. One that failed takes all of its own with it. */
export const INSTRUMENTS = {
  events: ['longestQueueDelayMs', 'publicationAttempts', 'publications', 'queueDepthPeak', 'sourceRuns'],
  kernel: [
    'childCpuMs',
    'engineCpuMs',
    'engineReadBytes',
    'engineResidentBytes',
    'engineResidentPeakBytes',
    'engineStorageReadBytes',
    'engineStorageWrittenBytes',
    'engineWrittenBytes',
  ],
  samples: [
    'childResidentPeakBytes',
    'childrenSeen',
    'engineAnonymousPeakBytes',
    'groupResidentPeakBytes',
    'walPeakBytes',
  ],
} as const satisfies Readonly<Record<string, readonly Counter[]>>;

/** One stretch of the life of an implementation, measured. */
export interface Reading {
  readonly counters: Readonly<Partial<Record<Counter, number>>>;
  /** Why an instrument has nothing to say. Its counters are then absent, never zero. */
  readonly missing: readonly string[];
  readonly phase: string;
}
