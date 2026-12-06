import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  type InitialClosureMeasurement,
  type InitialStaticClosureBytes,
  measureInitialClosure,
} from './initial-closure';

/**
 * The growth of one change, against its own base, that fails CI unless a commit says why (ADR 0105).
 * It sits above the largest legitimate single-commit growth on record (+8,739 B) and below a route
 * node or one of the larger lazy chunks going eager. It is a policy, not a measurement: it never
 * follows the closure upward, and it changes only through an amendment of ADR 0105.
 */
export const CLOSURE_JUMP_TRIPWIRE_GZIP_BYTES = 10_000;

/** How many chunk groups the summary lists, largest absolute change first. */
const SUMMARY_GROUP_LIMIT = 10;
const BUNDLE_GROWTH_LINE_PATTERN = /^Bundle-Growth: (\S.*)$/m;
const ZERO_COMMIT_PATTERN = /^0+$/;
const TABLE_CELL_PIPE_PATTERN = /\|/g;
const LINE_BREAK_PATTERN = /[\r\n]+/g;

export interface BaseNotMeasured {
  readonly _tag: 'BaseNotMeasured';
  readonly reason: string;
}

export type ClosureVerdict = 'accepted' | 'base-not-measured' | 'reported' | 'tripped';

export interface ClosureGroupDelta {
  readonly baseGzipBytes: number;
  readonly deltaGzipBytes: number;
  readonly group: string;
  readonly headGzipBytes: number;
}

export interface ClosureDelta {
  /** The `Bundle-Growth:` reason found in the change's commit messages, if any. */
  readonly acceptance: string | undefined;
  readonly base: BaseNotMeasured | InitialStaticClosureBytes;
  /** Why the comparison base is not the usual one, when it is not (see `chooseComparisonBase`). */
  readonly baseNote: string | undefined;
  /** How many chunk groups changed in total, listed or not. */
  readonly changedGroupCount: number;
  /** Absent when the base was not measured: a missing base is never read as zero. */
  readonly deltaGzipBytes: number | undefined;
  /** Chunk groups that changed, largest absolute delta first, at most ten. */
  readonly groups: readonly ClosureGroupDelta[];
  readonly head: InitialStaticClosureBytes;
  readonly verdict: ClosureVerdict;
}

const totalsOf = ({ assetCount, brotliBytes, gzipBytes, rawBytes }: InitialStaticClosureBytes) => ({
  assetCount,
  brotliBytes,
  gzipBytes,
  rawBytes,
});

const gzipByGroup = (measurement: InitialClosureMeasurement): Map<string, number> => {
  const groups = new Map<string, number>();
  for (const asset of measurement.assets) {
    groups.set(asset.group, (groups.get(asset.group) ?? 0) + asset.gzipBytes);
  }
  return groups;
};

const changedGroups = (base: InitialClosureMeasurement, head: InitialClosureMeasurement): ClosureGroupDelta[] => {
  const baseGroups = gzipByGroup(base);
  const headGroups = gzipByGroup(head);
  return [...new Set([...baseGroups.keys(), ...headGroups.keys()])]
    .map((group) => {
      const baseGzipBytes = baseGroups.get(group) ?? 0;
      const headGzipBytes = headGroups.get(group) ?? 0;
      return { baseGzipBytes, deltaGzipBytes: headGzipBytes - baseGzipBytes, group, headGzipBytes };
    })
    .filter((group) => group.deltaGzipBytes !== 0)
    .sort(
      (left, right) =>
        Math.abs(right.deltaGzipBytes) - Math.abs(left.deltaGzipBytes) || left.group.localeCompare(right.group),
    );
};

const isBaseNotMeasured = (base: BaseNotMeasured | InitialStaticClosureBytes): base is BaseNotMeasured =>
  '_tag' in base && base._tag === 'BaseNotMeasured';

export const compareInitialClosures = (
  base: BaseNotMeasured | InitialClosureMeasurement,
  head: InitialClosureMeasurement,
  acceptance: string | undefined,
  baseNote?: string,
): ClosureDelta => {
  if (isBaseNotMeasured(base)) {
    return {
      acceptance,
      base,
      baseNote,
      changedGroupCount: 0,
      deltaGzipBytes: undefined,
      groups: [],
      head: totalsOf(head),
      verdict: 'base-not-measured',
    };
  }
  const deltaGzipBytes = head.gzipBytes - base.gzipBytes;
  const groups = changedGroups(base, head);
  let verdict: ClosureVerdict = 'reported';
  if (deltaGzipBytes > CLOSURE_JUMP_TRIPWIRE_GZIP_BYTES) {
    verdict = acceptance === undefined ? 'tripped' : 'accepted';
  }
  return {
    acceptance,
    base: totalsOf(base),
    baseNote,
    changedGroupCount: groups.length,
    deltaGzipBytes,
    groups: groups.slice(0, SUMMARY_GROUP_LIMIT),
    head: totalsOf(head),
    verdict,
  };
};

/**
 * The reason of the first `Bundle-Growth: <reason>` line anywhere in the change's commit messages.
 * Anywhere, not as a trailer: a GitHub squash message concatenates the bodies of the PR's commits,
 * so a trailer does not stay last. A line with no reason is not an acceptance.
 */
export const acceptedGrowthReason = (commitMessages: string): string | undefined =>
  commitMessages.match(BUNDLE_GROWTH_LINE_PATTERN)?.[1]?.trim() || undefined;

export const closureDeltaExitCode = (delta: ClosureDelta): 0 | 1 => {
  if (delta.verdict === 'tripped') {
    return 1;
  }
  if (delta.verdict === 'base-not-measured' && delta.acceptance === undefined) {
    return 1;
  }
  return 0;
};

const bytes = (value: number): string => `${value.toLocaleString('en-US')} B`;
const signedBytes = (value: number): string => `${value > 0 ? '+' : ''}${bytes(value)}`;
const count = (value: number): string => value.toLocaleString('en-US');
const signedCount = (value: number): string => `${value > 0 ? '+' : ''}${count(value)}`;
const cell = (text: string): string => text.replace(TABLE_CELL_PIPE_PATTERN, '\\|');
const tripwire = bytes(CLOSURE_JUMP_TRIPWIRE_GZIP_BYTES);

const verdictLine = (delta: ClosureDelta): string => {
  const reason = delta.acceptance === undefined ? '' : ` Accepted by \`Bundle-Growth: ${delta.acceptance}\`.`;
  const change = delta.deltaGzipBytes === undefined ? '' : signedBytes(delta.deltaGzipBytes);
  switch (delta.verdict) {
    case 'reported':
      return `**Reported**: the first load changed by ${change} gzip against the base.`;
    case 'accepted':
      return `**Accepted**: the first load grew by ${change} gzip, over the ${tripwire} tripwire.${reason}`;
    case 'tripped':
      return `**Tripped**: the first load grew by ${change} gzip, over the ${tripwire} tripwire, and no commit in the change accepts it.`;
    case 'base-not-measured': {
      const outcome = delta.acceptance === undefined ? ' Nothing accepts it, so the check fails.' : reason;
      const why = isBaseNotMeasured(delta.base) ? delta.base.reason : '';
      return `**Base not measured**: no delta is reported.${outcome} Reason: ${why.replace(LINE_BREAK_PATTERN, ' ')}`;
    }
    default:
      return delta.verdict satisfies never;
  }
};

const totalsTable = (delta: ClosureDelta): string[] => {
  const base = isBaseNotMeasured(delta.base) ? undefined : delta.base;
  const row = (label: string, field: keyof InitialStaticClosureBytes, format: (value: number) => string) => {
    const headValue = delta.head[field];
    if (base === undefined) {
      return `| ${label} | not measured | ${format(headValue)} | n/a |`;
    }
    const signed = format === count ? signedCount : signedBytes;
    return `| ${label} | ${format(base[field])} | ${format(headValue)} | ${signed(headValue - base[field])} |`;
  };
  return [
    '| | Base | Head | Delta |',
    '| --- | ---: | ---: | ---: |',
    row('gzip', 'gzipBytes', bytes),
    row('brotli', 'brotliBytes', bytes),
    row('raw', 'rawBytes', bytes),
    row('assets', 'assetCount', count),
  ];
};

const groupsTable = (delta: ClosureDelta): string[] => {
  if (delta.deltaGzipBytes === undefined) {
    return [];
  }
  if (delta.groups.length === 0) {
    return ['No chunk group changed.'];
  }
  return [
    `Chunk groups that changed (${delta.groups.length} of ${delta.changedGroupCount}, largest first):`,
    '',
    '| Chunk group | Base gzip | Head gzip | Delta |',
    '| --- | ---: | ---: | ---: |',
    ...delta.groups.map(
      (group) =>
        `| \`${cell(group.group)}\` | ${bytes(group.baseGzipBytes)} | ${bytes(group.headGzipBytes)} | ${signedBytes(group.deltaGzipBytes)} |`,
    ),
  ];
};

export const renderClosureDeltaSummary = (delta: ClosureDelta): string =>
  [
    '## Report first load',
    '',
    verdictLine(delta),
    ...(delta.baseNote === undefined ? [] : ['', `Comparison base: ${delta.baseNote}`]),
    '',
    ...totalsTable(delta),
    '',
    ...groupsTable(delta),
    '',
    `The check fails when one change grows the first load by more than ${tripwire} gzip against its base, ` +
      'unless a commit message in the change carries a line `Bundle-Growth: <reason>`.',
    '',
  ].join('\n');

export class UnsupportedComparisonEvent extends Error {
  readonly _tag = 'UnsupportedComparisonEvent';
  readonly event: string;

  constructor(event: string) {
    super(`No comparison base is defined for the ${JSON.stringify(event)} event`);
    this.event = event;
  }
}

export interface ComparisonBaseFacts {
  readonly before: string | undefined;
  readonly beforeIsAncestor: boolean;
  readonly beforeKnown: boolean;
  readonly event: string;
  readonly parent: string;
}

export interface ComparisonBase {
  readonly base: string;
  readonly note: string | undefined;
}

const pushBase = ({ before, beforeIsAncestor, beforeKnown, parent }: ComparisonBaseFacts): ComparisonBase => {
  const fallback = (why: string): ComparisonBase => ({ base: parent, note: `the parent commit, because ${why}.` });
  if (before === undefined || before === '') {
    return fallback('the push event named no previous tip');
  }
  if (ZERO_COMMIT_PATTERN.test(before)) {
    return fallback('this is the first push of the branch');
  }
  if (!beforeKnown) {
    return fallback(`the previous tip ${before} was not fetched`);
  }
  if (!beforeIsAncestor) {
    return fallback(`the previous tip ${before} is not an ancestor (force push)`);
  }
  return { base: before, note: undefined };
};

/**
 * The commit a change is measured against, also the start of its commit-message range. A pull
 * request is checked out as its merge commit, so the parent is the base branch tip; a push to
 * `main` can carry several commits, so it is measured against the previous tip, falling back to
 * the parent, with a note, only when that tip cannot serve. Any other event is refused.
 */
export const chooseComparisonBase = (facts: ComparisonBaseFacts): ComparisonBase => {
  switch (facts.event) {
    case 'pull_request':
    case 'workflow_dispatch':
      return { base: facts.parent, note: undefined };
    case 'push':
      return pushBase(facts);
    default:
      throw new UnsupportedComparisonEvent(facts.event);
  }
};

const USAGE = [
  'Usage:',
  '  bun bundle/closure-delta.ts --head <appDir> [--base <appDir>] [--commit-messages <file>]',
  '                             [--base-note <text>] [--summary <file>]',
  '  bun bundle/closure-delta.ts choose-base --event <name> --before <sha|""> --parent <sha>',
  '                             --before-known <true|false> --before-ancestor <true|false>',
].join('\n');

class UsageError extends Error {
  readonly _tag = 'UsageError';
}

interface MeasureOptions {
  readonly base: string | undefined;
  readonly baseNote: string | undefined;
  readonly commitMessages: string | undefined;
  readonly head: string;
  readonly summary: string | undefined;
}

const parseFlags = (argv: readonly string[], names: readonly string[]): Record<string, string | undefined> => {
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: Object.fromEntries(names.map((name) => [name, { type: 'string' as const }])),
      strict: true,
    });
    return values as Record<string, string | undefined>;
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
};

const requiredFlag = (values: Record<string, string | undefined>, name: string): string => {
  const value = values[name];
  if (value === undefined) {
    throw new UsageError(`--${name} is required`);
  }
  return value;
};

const booleanFlag = (values: Record<string, string | undefined>, name: string): boolean => {
  const value = requiredFlag(values, name);
  if (value !== 'true' && value !== 'false') {
    throw new UsageError(`--${name} must be true or false, not ${JSON.stringify(value)}`);
  }
  return value === 'true';
};

const parseChooseBaseArgs = (argv: readonly string[]): ComparisonBaseFacts => {
  const values = parseFlags(argv, ['event', 'before', 'parent', 'before-known', 'before-ancestor']);
  return {
    before: requiredFlag(values, 'before'),
    beforeIsAncestor: booleanFlag(values, 'before-ancestor'),
    beforeKnown: booleanFlag(values, 'before-known'),
    event: requiredFlag(values, 'event'),
    parent: requiredFlag(values, 'parent'),
  };
};

/** `path.resolve('')` is the current directory, so an empty build path would compare a build with itself. */
const buildDirectory = (value: string, name: string): string => {
  if (value === '') {
    throw new UsageError(`--${name} must not be empty`);
  }
  return path.resolve(value);
};

const parseMeasureArgs = (argv: readonly string[]): MeasureOptions => {
  const values = parseFlags(argv, ['head', 'base', 'commit-messages', 'base-note', 'summary']);
  const base = values.base;
  return {
    base: base === undefined ? undefined : buildDirectory(base, 'base'),
    baseNote: values['base-note'] || undefined,
    commitMessages: values['commit-messages'],
    head: buildDirectory(requiredFlag(values, 'head'), 'head'),
    summary: values.summary,
  };
};

const runChooseBase = (argv: readonly string[]): number => {
  const choice = chooseComparisonBase(parseChooseBaseArgs(argv));
  console.log(`base=${choice.base}`);
  if (choice.note !== undefined) {
    console.log(`note=${choice.note.replace(LINE_BREAK_PATTERN, ' ')}`);
  }
  return 0;
};

const measureBase = (appDir: string): BaseNotMeasured | InitialClosureMeasurement => {
  try {
    return measureInitialClosure(appDir);
  } catch (error) {
    return { _tag: 'BaseNotMeasured', reason: error instanceof Error ? error.message : String(error) };
  }
};

const runMeasure = (argv: readonly string[]): number => {
  const options = parseMeasureArgs(argv);
  const head = measureInitialClosure(options.head);
  if (options.base === undefined) {
    console.log(
      `Report first load: ${bytes(head.gzipBytes)} gzip, ${bytes(head.brotliBytes)} brotli, ` +
        `${bytes(head.rawBytes)} raw, ${count(head.assetCount)} assets`,
    );
    return 0;
  }
  const acceptance =
    options.commitMessages === undefined
      ? undefined
      : acceptedGrowthReason(readFileSync(options.commitMessages, 'utf8'));
  const delta = compareInitialClosures(measureBase(options.base), head, acceptance, options.baseNote);
  const summary = renderClosureDeltaSummary(delta);
  console.log(summary);
  if (options.summary !== undefined) {
    appendFileSync(options.summary, summary);
  }
  return closureDeltaExitCode(delta);
};

const runCli = (argv: readonly string[]): number => {
  try {
    return argv[0] === 'choose-base' ? runChooseBase(argv.slice(1)) : runMeasure(argv);
  } catch (error) {
    if (error instanceof UsageError || error instanceof UnsupportedComparisonEvent) {
      console.error(`${error.message}\n${USAGE}`);
      return 2;
    }
    throw error;
  }
};

if (import.meta.main) {
  process.exitCode = runCli(process.argv.slice(2));
}
