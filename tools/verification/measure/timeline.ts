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

/** The part of an engine's events that tells its work apart. Whatever else an event says is not looked at. */
const Line = Schema.Union([
  Schema.Struct({ atMs: Schema.Number, kind: Schema.Literals(['closed', 'open']) }),
  Schema.Struct({
    atMs: Schema.Number,
    event: Schema.Union([
      Schema.Struct({ event: Schema.Literal('source-control'), snapshot: View }),
      Schema.Struct({ event: Schema.Literal('status'), status: Schema.Struct({ sourceControl: View }) }),
      Schema.Struct({ event: Schema.Literal('report-published') }),
      Schema.Struct({ event: Schema.Literal('command-completed') }),
    ]),
    kind: Schema.Literal('event'),
  }),
]);

export interface Publication {
  readonly atMs: number;
  /** The sources whose run made the report out of date since the one before. None when it was only asked for. */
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

const finishedBetween = (before: View, after: View): View['sources'] =>
  after.sources.filter(({ id, lastFinishedAt }) => {
    const earlier = before.sources.find((source) => source.id === id);
    return lastFinishedAt !== undefined && lastFinishedAt !== earlier?.lastFinishedAt;
  });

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
}

/** The runs that ended in one change, and whether they made the report out of date. */
const runsIn = ({ after, atMs, before }: Change): readonly SourceRun[] =>
  finishedBetween(before, after).map(({ id, lastOutcome, queueDelayMs = 0 }) => ({
    atMs,
    id,
    outcome: lastOutcome,
    queueDelayMs,
  }));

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

/** Reads what `watch-engine.ts` printed from the start of an engine to its end. */
export const readTimeline = (output: string): Timeline => {
  const lines = decodeLines(output);
  const seen = lines.flatMap((line) => {
    const view = viewIn(line);
    return view === undefined ? [] : [{ atMs: line.atMs, view }];
  });
  const changes = seen.map(
    ({ atMs, view }, index): Change => ({
      after: view,
      atMs,
      before: seen[index - 1]?.view ?? AT_REST,
    }),
  );
  const attempts = changes.filter(isPublishingFrom);
  // A source that finishes while a report is written makes the next one necessary, not this one.
  const causesOf = (attempt: Change | undefined): string[] => {
    const start = attempt === undefined ? changes.length : changes.indexOf(attempt);
    const earlier = changes.slice(0, start).findLastIndex(isPublishingFrom);
    const outdating = changes.slice(earlier + 1, start).filter(isOutdatedBy);
    return [...new Set(outdating.flatMap(runsIn).map(({ id }) => id))].sort();
  };
  const publications = lines.flatMap((line, position) => {
    if (line.kind !== 'event' || line.event.event !== 'report-published') {
      return [];
    }
    const views = lines.slice(0, position).filter((earlier) => viewIn(earlier) !== undefined).length;
    return [{ atMs: line.atMs, causes: causesOf(changes.slice(0, views).findLast(isPublishingFrom)) }];
  });
  const dateOf = (kind: 'closed' | 'open'): number | null => lines.findLast((line) => line.kind === kind)?.atMs ?? null;
  return {
    attempts: attempts.map(({ atMs }) => atMs),
    closedAtMs: dateOf('closed'),
    openedAtMs: dateOf('open'),
    publications,
    queueDepths: seen.map(({ atMs, view }) => ({ atMs, depth: view.queueDepth })),
    runs: changes.flatMap(runsIn),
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
  const { closedAtMs, openedAtMs } = timeline;
  if (openedAtMs === null || openedAtMs > toMs || closedAtMs === null || closedAtMs < toMs) {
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
    workMs: Math.max(0, ...ends),
  };
};

/** Longer than a provider takes to be asked, shorter than any cadence. */
const POLL_MS = 1000;

/** When a source ended a run that the provider can confirm: the engine alone could claim a poll it never made. */
export const pollsOf = (
  { runs }: Timeline,
  id: string,
  arrivals: readonly { readonly atMs: number }[],
): readonly number[] =>
  runs
    .filter((run) => run.id === id && arrivals.some(({ atMs }) => atMs <= run.atMs && atMs > run.atMs - POLL_MS))
    .map(({ atMs }) => atMs);
