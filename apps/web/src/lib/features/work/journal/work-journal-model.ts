import type { WorkJournalSkipReason } from '@ai-usage/report-core/work-journal';
import type { WorkJournalEntryWire, WorkJournalOutput, WorkJournalSourceWire } from '@ai-usage/web-contract/work';
import {
  assignProjectColours,
  type ProjectColourSlot,
  projectColourKey,
} from '../../../foundation/presentation/project-colour';

/**
 * The Journal page's presentation: entries grouped by the reader's calendar day, ages and clock times
 * as text, each source's provenance in words, each project's colour slot, and the page's own filters.
 * Every time is read against the Journal's own `generatedAt`, so the server render and the browser
 * agree.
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

const NOW_AGE_STEP_SECONDS = 60;

/**
 * The age of a write inside the Now window, in whole minutes: it changes once a minute, not at every
 * refresh, so a session that keeps writing reads "just now" without its label moving.
 */
export const journalNowAge = (at: string, generatedAt: string): string => {
  const seconds = Math.max(0, (Date.parse(generatedAt) - Date.parse(at)) / SECOND);
  if (seconds < NOW_AGE_STEP_SECONDS) {
    return 'just now';
  }
  return `${Math.floor(seconds / NOW_AGE_STEP_SECONDS)} min ago`;
};

/** The day and 24-hour time of an instant in `timeZone`, for a detail line. */
export const journalDateTime = (at: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    hour: '2-digit',
    hour12: false,
    minute: '2-digit',
    month: 'short',
    timeZone,
  }).format(new Date(at));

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

/** The pull-request summary of a row in words, `null` when the session declared none. */
export const journalPullRequestWords = (entry: WorkJournalEntryWire): string | null => {
  const { merged, open, other } = entry.pullRequests;
  const words = [
    ...(open.length > 0 ? [`${open.length} open`] : []),
    ...(merged.length > 0 ? [`${merged.length} merged`] : []),
    ...(other > 0 ? [`${other} closed`] : []),
  ];
  return words.length === 0 ? null : words.join(', ');
};

/** What the operator narrowed the Journal to. Held by the page; nothing is stored. */
export interface JournalFilter {
  /** A project's colour key ({@link projectColourKey}), `null` for every project. */
  readonly project: string | null;
  readonly search: string;
  readonly yourMoveOnly: boolean;
}

export const NO_JOURNAL_FILTER: JournalFilter = { project: null, search: '', yourMoveOnly: false };

export const isJournalFiltered = (filter: JournalFilter): boolean =>
  filter.project !== null || filter.yourMoveOnly || filter.search.trim() !== '';

const matchesSearch = (entry: WorkJournalEntryWire, needle: string): boolean =>
  [entry.title, entry.project ?? '', entry.status?.text ?? ''].some((text) => text.toLowerCase().includes(needle));

/** The entries a filter keeps, in the order given. The search reads titles, project names and status text. */
export const filterJournalEntries = (
  entries: readonly WorkJournalEntryWire[],
  filter: JournalFilter,
): WorkJournalEntryWire[] => {
  const needle = filter.search.trim().toLowerCase();
  return entries.filter((entry) => {
    if (filter.project !== null && (entry.project === null || projectColourKey(entry.project) !== filter.project)) {
      return false;
    }
    if (filter.yourMoveOnly && entry.status?.kind !== 'your-move') {
      return false;
    }
    return needle === '' || matchesSearch(entry, needle);
  });
};

export interface JournalProjectTally {
  readonly count: number;
  /** The project's colour key, what a filter holds. */
  readonly key: string;
  readonly name: string;
  readonly slot: ProjectColourSlot | null;
}

/** Each project of the operator's sessions with its session count, the busiest first, then by name. */
export const journalProjectTally = (
  entries: readonly WorkJournalEntryWire[],
  slots: ReadonlyMap<string, ProjectColourSlot>,
): JournalProjectTally[] => {
  const tally = new Map<string, { count: number; name: string }>();
  for (const entry of entries) {
    if (entry.project === null) {
      continue;
    }
    const key = projectColourKey(entry.project);
    tally.set(key, { count: (tally.get(key)?.count ?? 0) + 1, name: tally.get(key)?.name ?? entry.project });
  }
  return [...tally.entries()]
    .map(([key, { count, name }]) => ({ count, key, name, slot: slots.get(key) ?? null }))
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name, 'en'));
};

/**
 * The Now entries in a steady order: an entry already shown keeps its place, a new one goes first.
 * The Journal itself sorts by last write, which would swap two sessions that both keep writing at
 * every refresh.
 */
export const steadyJournalOrder = (
  shown: readonly string[],
  entries: readonly WorkJournalEntryWire[],
): WorkJournalEntryWire[] => {
  const place = new Map(shown.map((id, index) => [id, index]));
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => {
      const leftPlace = place.get(left.entry.id);
      const rightPlace = place.get(right.entry.id);
      if (leftPlace !== undefined && rightPlace !== undefined) {
        return leftPlace - rightPlace;
      }
      if (leftPlace === undefined && rightPlace === undefined) {
        return left.index - right.index;
      }
      return leftPlace === undefined ? -1 : 1;
    })
    .map(({ entry }) => entry);
};

/** The colour slot of every project the Journal shows, assigned over the whole set at once. */
export const journalProjectSlots = (journal: WorkJournalOutput): ReadonlyMap<string, ProjectColourSlot> =>
  assignProjectColours(
    [...journal.entries, ...journal.workers].flatMap((entry) => (entry.project === null ? [] : [entry.project])),
  );

export const journalProjectSlot = (
  slots: ReadonlyMap<string, ProjectColourSlot>,
  project: string,
): ProjectColourSlot | null => slots.get(projectColourKey(project)) ?? null;
