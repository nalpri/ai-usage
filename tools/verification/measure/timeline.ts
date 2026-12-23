import { Schema } from 'effect';
import { decodePart, parseJsonText } from '../decode';
import type { Counters } from './reading';

const View = Schema.Struct({
  publication: Schema.Struct({
    dirtyGeneration: Schema.Int,
    requestedGeneration: Schema.Int,
    running: Schema.Boolean,
  }),
  queueDepth: Schema.Int,
  sources: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      lastFinishedAt: Schema.optionalKey(Schema.String),
      lastOutcome: Schema.String,
      lastStartedAt: Schema.optionalKey(Schema.String),
      queueDelayMs: Schema.optionalKey(Schema.Number),
    }),
  ),
});
type View = typeof View.Type;

/** Events are numbered without a gap, apart from the first one, which tells the state they start from. */
const numbered = { sequence: Schema.Int };

/** The part of an engine's events that tells its work apart. Whatever else an event says is not looked at. */
const Line = Schema.Union([
  Schema.Struct({ atMs: Schema.Number, kind: Schema.Literals(['closed', 'open']) }),
  Schema.Struct({
    atMs: Schema.Number,
    event: Schema.Union([
      Schema.Struct({ ...numbered, event: Schema.Literal('source-control'), snapshot: View }),
      Schema.Struct({ ...numbered, event: Schema.Literal('status'), status: Schema.Struct({ sourceControl: View }) }),
      Schema.Struct({ ...numbered, event: Schema.Literal('report-published') }),
      Schema.Struct({ ...numbered, event: Schema.Literal('command-completed') }),
    ]),
    kind: Schema.Literal('event'),
  }),
]);

export interface Publication {
  readonly atMs: number;
  /**
   * The sources whose run made the report out of date since the start of the one before, or `UNKNOWN` where no run ended
   * as it became so. None when it was only asked for.
   */
  readonly causes: readonly string[];
}

export interface SourceRun {
  readonly atMs: number;
  readonly id: string;
  readonly outcome: string;
  readonly queueDelayMs: number;
}

/** What an engine did by its own account, dated by the clock of the host. */
export interface Timeline {
  /** Times it set out to publish. It may then find nothing new to write. */
  readonly attempts: readonly number[];
  readonly closedAtMs: number | null;
  /** It begins with the state of the engine, and no event is missing after it. */
  readonly isWhole: boolean;
  readonly openedAtMs: number | null;
  /** Reports written whole. */
  readonly publications: readonly Publication[];
  readonly queueDepths: readonly { readonly atMs: number; readonly depth: number }[];
  readonly runs: readonly SourceRun[];
}

const decodeLines = (output: string) =>
  output
    .split('\n')
    .filter((line) => line !== '')
    .map((line) =>
      decodePart(Line, parseJsonText(line, 'measure.invalid-event', 'An event'), 'measure.invalid-event', 'An event'),
    );

type Line = typeof Line.Type;

const viewIn = (line: Line): View | undefined => {
  if (line.kind !== 'event') {
    return;
  }
  const { event } = line;
  if (event.event === 'status') {
    return event.status.sourceControl;
  }
  return event.event === 'source-control' ? event.snapshot : undefined;
};

interface Change {
  readonly after: View;
  readonly atMs: number;
  readonly before: View;
  /** The runs that ended since the view before. */
  readonly runs: readonly SourceRun[];
}

const isPublishingFrom = ({ after, before }: Change): boolean =>
  after.publication.running && !before.publication.running;

const isOutdatedBy = ({ after, before }: Change): boolean =>
  after.publication.dirtyGeneration > before.publication.dirtyGeneration;

/** What an engine shows before it did anything. What the first view shows it did before anybody could look. */
const AT_REST: View = {
  publication: { dirtyGeneration: 0, requestedGeneration: 0, running: false },
  queueDepth: 0,
  sources: [],
};

const readChanges = (seen: readonly { readonly atMs: number; readonly view: View }[]): readonly Change[] => {
  /** When each source ended its latest run so far. A view that is older than the one before it tells nothing new. */
  const latest = new Map<string, string>();
  return seen.map(({ atMs, view }, index) => {
    const finished = view.sources.filter(({ id, lastFinishedAt = '' }) => lastFinishedAt > (latest.get(id) ?? ''));
    for (const { id, lastFinishedAt = '' } of finished) {
      latest.set(id, lastFinishedAt);
    }
    return {
      after: view,
      atMs,
      before: seen[index - 1]?.view ?? AT_REST,
      runs: finished.map(({ id, lastOutcome, queueDelayMs = 0 }) => ({ atMs, id, outcome: lastOutcome, queueDelayMs })),
    };
  });
};

const isWholeStream = (lines: readonly Line[]): boolean => {
  const [first, ...events] = lines.flatMap((line) => (line.kind === 'event' ? [line.event] : []));
  return (
    first?.event === 'status' &&
    events.every(({ sequence }, index) => index === 0 || sequence === (events[index - 1]?.sequence ?? 0) + 1)
  );
};

const UNKNOWN = 'unknown';
/** A source that could not read its provider ends with a warning, and goes on showing what it knew. */
export const SUCCESS = 'success';

/** Reads what `watch-engine.ts` printed from the start of an engine to its end. */
export const readTimeline = (output: string): Timeline => {
  const lines = decodeLines(output);
  const seen = lines.flatMap((line) => {
    const view = viewIn(line);
    return view === undefined ? [] : [{ atMs: line.atMs, view }];
  });
  const changes = readChanges(seen);
  const attempts = changes.filter(isPublishingFrom);
  // A source that finishes while a report is written makes the next one necessary, not this one. What made an attempt
  // necessary that wrote nothing still makes the next one so.
  const causesBetween = (previousStart: number, start: number): string[] => {
    const outdating = changes.slice(previousStart + 1, start + 1).filter(isOutdatedBy);
    const causes = outdating.flatMap(({ runs }) => (runs.length === 0 ? [UNKNOWN] : runs.map(({ id }) => id)));
    return [...new Set(causes)].sort();
  };
  const published = lines.flatMap((line, position) => {
    if (line.kind !== 'event' || line.event.event !== 'report-published') {
      return [];
    }
    const views = lines.slice(0, position).filter((earlier) => viewIn(earlier) !== undefined).length;
    return [{ atMs: line.atMs, startedBy: changes.slice(0, views).findLastIndex(isPublishingFrom) }];
  });
  const publications = published.map(({ atMs, startedBy }, index) => ({
    atMs,
    causes: causesBetween(published[index - 1]?.startedBy ?? -1, startedBy),
  }));
  const dateOf = (kind: 'closed' | 'open'): number | null => lines.findLast((line) => line.kind === kind)?.atMs ?? null;
  return {
    attempts: attempts.map(({ atMs }) => atMs),
    closedAtMs: dateOf('closed'),
    isWhole: isWholeStream(lines),
    openedAtMs: dateOf('open'),
    publications,
    queueDepths: seen.map(({ atMs, view }) => ({ atMs, depth: view.queueDepth })),
    runs: changes.flatMap(({ runs }) => runs),
  };
};

const QUOTA_SOURCES: ReadonlySet<string> = new Set([
  'claude.usage-limits',
  'codex.usage-limits',
  'opencode.usage-limits',
]);

/** Nothing but a new quota made it necessary to write the report again. */
const isForQuotaOnly = ({ causes }: Publication): boolean =>
  causes.length > 0 && causes.every((id) => QUOTA_SOURCES.has(id));

/** What it did between two moments. The stream must have been open all that time, or from the start of the engine. */
export const countersOf = (timeline: Timeline, fromMs: number, toMs: number): Counters | 'failed' => {
  const { closedAtMs, isWhole, openedAtMs } = timeline;
  if (!isWhole || openedAtMs === null || openedAtMs > toMs || closedAtMs === null || closedAtMs < toMs) {
    return 'failed';
  }
  const isWithin = ({ atMs }: { readonly atMs: number }): boolean => atMs >= fromMs && atMs <= toMs;
  const runs = timeline.runs.filter(isWithin);
  const publications = timeline.publications.filter(isWithin);
  const ends = [...runs, ...publications].map(({ atMs }) => atMs - fromMs);
  return {
    ...(isWithin({ atMs: openedAtMs }) ? { firstAnswerMs: openedAtMs - fromMs } : {}),
    longestQueueDelayMs: Math.max(0, ...runs.map(({ queueDelayMs }) => queueDelayMs)),
    publicationAttempts: timeline.attempts.filter((atMs) => isWithin({ atMs })).length,
    publications: publications.length,
    queueDepthPeak: Math.max(0, ...timeline.queueDepths.filter(isWithin).map(({ depth }) => depth)),
    quotaPublications: publications.filter(isForQuotaOnly).length,
    sourceRuns: runs.length,
    unsuccessfulRuns: runs.filter(({ outcome }) => outcome !== SUCCESS).length,
    unexplainedPublications: publications.filter(({ causes }) => causes.length === 0 || causes.includes(UNKNOWN))
      .length,
    /** From the start of the stretch until the last thing it did was done, the time it waited for it included. */
    settledAfterMs: Math.max(0, ...ends),
  };
};

/**
 * The runs of a source that the provider can confirm: the engine alone could claim a poll it never made. A request
 * confirms the first run that ended after it.
 */
export const pollsOf = (
  { runs }: Timeline,
  id: string,
  arrivals: readonly { readonly atMs: number }[],
): readonly SourceRun[] =>
  runs
    .filter((run) => run.id === id)
    .filter((run, index, all) => {
      const sinceMs = all[index - 1]?.atMs ?? Number.NEGATIVE_INFINITY;
      return arrivals.some(({ atMs }) => atMs <= run.atMs && atMs > sinceMs);
    });
