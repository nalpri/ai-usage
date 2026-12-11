import type { WorkJournalSkipReason } from '@ai-usage/report-core/work-journal';
import type { WorkJournalEntryWire, WorkJournalOutput, WorkJournalSourceWire } from '@ai-usage/web-contract/work';
import {
  assignProjectColours,
  type ProjectColourSlot,
  projectColourKey,
} from '../../../foundation/presentation/project-colour';

/**
 * The Journal page's presentation: entries grouped by the reader's calendar day, ages and clock times
 * as text, each source's provenance in words, and each project's colour slot. Every time is read
 * against the Journal's own `generatedAt`, so the server render and the browser agree.
 */

export interface JournalDay {
  readonly entries: readonly WorkJournalEntryWire[];
  readonly key: string;
  readonly label: string;
}

const SECOND = 1000;

/** The calendar day of an instant in `timeZone`, as `YYYY-MM-DD`. */
export const journalDayKey = (at: string, timeZone: string): string => {
  const parts = new Map(
    new Intl.DateTimeFormat('en-US', { day: '2-digit', month: '2-digit', timeZone, year: 'numeric' })
      .formatToParts(new Date(at))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`;
};

const previousDayKey = (key: string): string => {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, (day ?? 1) - 1)).toISOString().slice(0, 10);
};

const dayLabel = (key: string, sample: string, todayKey: string, timeZone: string): string => {
  if (key === todayKey) {
    return 'Today';
  }
  if (key === previousDayKey(todayKey)) {
    return 'Yesterday';
  }
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone, weekday: 'long' }).format(
    new Date(sample),
  );
};

/** Entries by calendar day in `timeZone`, newest day first, each day's entries in the order given. */
export const groupJournalDays = (
  entries: readonly WorkJournalEntryWire[],
  generatedAt: string,
  timeZone: string,
): JournalDay[] => {
  const todayKey = journalDayKey(generatedAt, timeZone);
  const days = new Map<string, WorkJournalEntryWire[]>();
  for (const entry of entries) {
    const key = journalDayKey(entry.lastWriteAt, timeZone);
    days.set(key, [...(days.get(key) ?? []), entry]);
  }
  return [...days.entries()]
    .sort(([left], [right]) => (left < right ? 1 : -1))
    .map(([key, dayEntries]) => ({
      entries: dayEntries,
      key,
      label: dayLabel(key, dayEntries[0]?.lastWriteAt ?? generatedAt, todayKey, timeZone),
    }));
};

/** How long before the read an instant was: seconds under 90 s, minutes under 90 min, hours under 36 h, then days. */
export const journalAge = (at: string, generatedAt: string): string => {
  const seconds = Math.max(0, Math.round((Date.parse(generatedAt) - Date.parse(at)) / SECOND));
  if (seconds < 90) {
    return `${seconds} s ago`;
  }
  if (seconds < 5400) {
    return `${Math.round(seconds / 60)} min ago`;
  }
  if (seconds < 129_600) {
    return `${Math.round(seconds / 3600)} h ago`;
  }
  return `${Math.round(seconds / 86_400)} d ago`;
};

/** The 24-hour clock time of an instant in `timeZone`. */
export const journalClock = (at: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, minute: '2-digit', timeZone }).format(
    new Date(at),
  );

const SKIP_WORDS: Readonly<Record<WorkJournalSkipReason, string>> = {
  'duplicate-session': 'duplicate session files',
  'invalid-json': 'not valid JSON',
  'malformed-transcript-lines': 'transcript lines not understood',
  'not-regular-file': 'not regular files',
  oversized: 'over the size bound',
  'rejected-format': 'in a format this version does not read',
  truncated: 'beyond the read bound',
  unreadable: 'unreadable',
};

/** What one source reads, file by file: a source's count is of files read, not of sessions shown. */
const FILE_WORDS: Readonly<Record<WorkJournalSourceWire['key'], string>> = {
  'claude-desktop': 'session file',
  'claude-terminal': 'transcript',
  codex: 'session',
  opencode: 'session',
};

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** One source's provenance in words: how many sessions it gave, what it could not read, or why it was not read. */
export const journalSourceText = (source: WorkJournalSourceWire): string => {
  if (source.outcome === 'failed') {
    return `${source.label}: could not be read. ${source.message}`;
  }
  if (source.outcome === 'not-read') {
    return `${source.label}: not read. ${source.message}`;
  }
  const skipped = source.skipped.map((skip) => `${skip.count} ${SKIP_WORDS[skip.reason]}`).join(', ');
  const read = `${plural(source.filesRead, FILE_WORDS[source.key])} read`;
  const kept = `${source.sessions} in the last ${plural(source.windowDays, 'day')}`;
  return `${source.label}: ${read}, ${kept}${skipped === '' ? '' : ` (${skipped})`}`;
};

/**
 * The key of one open pull request in its list: the link, else the number, with the position so two
 * pull requests of one number in different repositories, or one listed twice, never share a key.
 */
export const journalPullRequestKey = (
  pullRequest: WorkJournalEntryWire['pullRequests']['open'][number],
  index: number,
): string => `${pullRequest.url ?? `#${pullRequest.number}`}@${index}`;

/** The pull-request summary in words: each open one, then the merged and other counts. */
export const journalPullRequestCounts = (entry: WorkJournalEntryWire): readonly string[] => [
  ...(entry.pullRequests.merged > 0 ? [`${entry.pullRequests.merged} merged`] : []),
  ...(entry.pullRequests.other > 0 ? [`${entry.pullRequests.other} closed or other`] : []),
];

/** The colour slot of every project the Journal shows, assigned over the whole set at once. */
export const journalProjectSlots = (journal: WorkJournalOutput): ReadonlyMap<string, ProjectColourSlot> =>
  assignProjectColours(
    [...journal.entries, ...journal.workers].flatMap((entry) => (entry.project === null ? [] : [entry.project])),
  );

export const journalProjectSlot = (
  slots: ReadonlyMap<string, ProjectColourSlot>,
  project: string,
): ProjectColourSlot | null => slots.get(projectColourKey(project)) ?? null;
