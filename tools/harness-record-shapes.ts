import { readFile } from 'node:fs/promises';
import { CLAUDE_SYNTHETIC_MODEL } from '@ai-usage/local-machine/claude-session-facts';
import { usablePrompt } from '@ai-usage/local-machine/text';
import { priceFor } from '@ai-usage/report-core/pricing';

/**
 * Prints the record shapes of one harness session file, every record in order, with no private
 * value in it, so a faithful sample of a real format can be committed after the operator reads it
 * (plan 142, packet G). Usage: `bun tools/harness-record-shapes.ts --harness claude|codex <file.jsonl>`
 * (decompress a `.jsonl.zst` rollout with `zstd -dc` first). It reads only that file and writes only
 * to stdout.
 *
 * Three closed allowlists decide what survives, matched by path (`message.content[].type`):
 * - keys: the field names the parsers read; any other key prints as `k<n>` and its whole value is
 *   scrubbed as unknown, including the keys inside it;
 * - kept values: the discriminator literals the parsers compare against, at their paths; a model
 *   name only when the price catalogue knows it; token counters and durations unchanged, because
 *   the parsers check them against each other (cached input within input, cumulative totals that
 *   only grow, a task's end within its start plus its duration);
 * - time: every instant, ISO strings anywhere and the epoch seconds Codex records at its task
 *   paths, moves by one whole-second shift that puts the first record's timestamp at the start of
 *   its month, so the gaps the parsers measure against their windows stay exact (a replayed task is
 *   one that starts more than two seconds before its rollout) while the day and hour are gone;
 * - text the parsers may take as a prompt prints as `text-<n>` when they would, and as `--` when
 *   they would not (a harness preamble or a text under three characters), so turns count the same;
 * - everything else: strings become `s<n>` (one placeholder per distinct string, so ids still link
 *   records), blank strings stay blank (the parsers test for emptiness), other numbers keep only
 *   their sign, booleans, `null` and array lengths stay.
 * No record is dropped: Codex attributes a token snapshot to the latest open task, and Claude
 * dedupes streamed records across lines, so a missing record can turn valid metrics into rejected
 * ones. A line that is not a JSON object fails the run, naming the line.
 *
 * The scrubbing core (`createShapeScrubber`) is shared with `harness-database-shapes.ts`, which
 * makes OpenCode and Cursor samples from their SQLite databases and Cursor's usage CSV export; the
 * rules it adds for them (epoch milliseconds, model-keyed objects, prefixed keys) are empty here.
 */

export type ShapeHarness = 'claude' | 'codex';

export interface ShapeRules {
  /**
   * Paths holding epoch milliseconds: a value of at least `EARLIEST_PLAUSIBLE_INSTANT_MS` moves by the
   * session's time shift, and a smaller one (a zero placeholder) stays as it is.
   */
  readonly epochMillis: ReadonlySet<string>;
  /** Paths holding epoch seconds, moved by the session's time shift. */
  readonly epochSeconds: ReadonlySet<string>;
  /** Paths holding numbers the parsers check or sum (token counters, durations, costs, line counts), kept unchanged. */
  readonly exactNumbers: ReadonlySet<string>;
  /** Paths holding a JSON object serialized as a string, which the parsers decode and read. */
  readonly jsonStrings: ReadonlySet<string>;
  /** Paths whose value prints unchanged when it is one of the listed literals. */
  readonly kept: ReadonlyMap<string, ReadonlySet<string>>;
  /** Paths whose value prints unchanged when it matches one of the listed generated-id patterns. */
  readonly keptPatterns: ReadonlyMap<string, readonly RegExp[]>;
  /** Every key path the parsers read, containers included. */
  readonly keys: ReadonlySet<string>;
  /**
   * Paths of objects keyed by model name: a key is kept only when the price catalogue knows it,
   * otherwise it prints as `model-<n>`; the values sit at `<path>.*`.
   */
  readonly modelKeys: ReadonlySet<string>;
  /** Paths holding a model name, kept only when the price catalogue knows it. */
  readonly models: ReadonlySet<string>;
  /**
   * Paths holding `<prefix><id>[:<id>…]` keys: a listed prefix stays and each id segment gets the
   * placeholder that id gets anywhere else; a value with any other prefix is scrubbed whole.
   */
  readonly prefixedIds: ReadonlyMap<string, readonly string[]>;
  /** Paths holding text the parsers may take as a prompt. */
  readonly texts: ReadonlySet<string>;
}

const CLAUDE_USAGE_COUNTERS = [
  'cache_creation_input_tokens',
  'cache_read_input_tokens',
  'input_tokens',
  'output_tokens',
] as const;

// From packages/local-machine/src/claude-session-facts.ts and claude-replayed-records.ts (a
// `forkedFrom` object and the record types a replayed block carries without a `sessionId` mark the
// replayed prefix; the object's contents are scrubbed). A tool call's `input` is read for a few
// names only, so it is listed as a key but not as a container: everything inside it is scrubbed.
const CLAUDE_RULES: ShapeRules = {
  epochMillis: new Set<string>(),
  epochSeconds: new Set<string>(),
  exactNumbers: new Set(['durationMs', ...CLAUDE_USAGE_COUNTERS.map((name) => `message.usage.${name}`)]),
  jsonStrings: new Set<string>(),
  kept: new Map([
    ['message.content[].name', new Set(['Bash', 'Workflow'])],
    ['message.content[].type', new Set(['text', 'tool_result', 'tool_use'])],
    ['message.model', new Set([CLAUDE_SYNTHETIC_MODEL])],
    ['message.role', new Set(['assistant', 'user'])],
    ['message.stop_reason', new Set<string>()],
    ['subtype', new Set(['turn_duration'])],
    [
      'type',
      new Set([
        'ai-title',
        'assistant',
        'file-history-delta',
        'file-history-snapshot',
        'launched',
        'pr-link',
        'started',
        'system',
        'user',
      ]),
    ],
  ]),
  keys: new Set([
    'agentId',
    'aiTitle',
    'cwd',
    'durationMs',
    'forkedFrom',
    'gitBranch',
    'isMeta',
    'isSidechain',
    'isSynthetic',
    'message',
    'message.content',
    'message.content[].content',
    'message.content[].content[].text',
    'message.content[].content[].type',
    'message.content[].id',
    'message.content[].input',
    'message.content[].is_error',
    'message.content[].name',
    'message.content[].text',
    'message.content[].tool_use_id',
    'message.content[].type',
    'message.id',
    'message.model',
    'message.role',
    'message.stop_reason',
    'message.usage',
    ...CLAUDE_USAGE_COUNTERS.map((name) => `message.usage.${name}`),
    'parentUuid',
    'prNumber',
    'prRepository',
    'prUrl',
    'promptId',
    'requestId',
    'sessionId',
    'sourceToolAssistantUUID',
    'sourceToolUseID',
    'subtype',
    'timestamp',
    'toolUseResult',
    'toolUseResult.agentId',
    'toolUseResult.runId',
    'toolUseResult.success',
    'toolUseResult.workflowRunId',
    'type',
    'uuid',
  ]),
  keptPatterns: new Map(),
  modelKeys: new Set<string>(),
  models: new Set(['message.model']),
  prefixedIds: new Map(),
  texts: new Set(['message.content', 'message.content[].text']),
};

const CODEX_USAGE_COUNTERS = [
  'cached_input_tokens',
  'input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'total_tokens',
] as const;
const CODEX_USAGE_PATHS = ['payload.info.last_token_usage', 'payload.info.total_token_usage'] as const;
const CODEX_COUNTER_PATHS = CODEX_USAGE_PATHS.flatMap((usagePath) =>
  CODEX_USAGE_COUNTERS.map((name) => `${usagePath}.${name}`),
);

// Codex names the turns it generates itself; the parser tells them apart by these shapes.
const CODEX_GENERATED_TURN_IDS = [/^rollout-\d+$/u, /^external-import-turn-\d+$/u] as const;

// From packages/local-machine/src/internal/codex-history.ts (public through codex-session-reading.ts)
// and codex-session-analysis.ts (and the launch mode packages/local-collectors/src/codex-history.ts
// derives). Tool arguments, rate limits and free text are listed as keys only, so their contents are
// scrubbed.
const CODEX_RULES: ShapeRules = {
  epochMillis: new Set<string>(),
  epochSeconds: new Set(['payload.completed_at', 'payload.started_at']),
  exactNumbers: new Set(['payload.duration_ms', ...CODEX_COUNTER_PATHS]),
  jsonStrings: new Set(['payload.source']),
  kept: new Map([
    ['payload.model', new Set(['codex'])],
    ['payload.name', new Set(['exec', 'exec_command', 'local_shell', 'shell'])],
    ['payload.role', new Set(['developer', 'user'])],
    ['payload.source', new Set(['exec'])],
    ['payload.source.subagent', new Set(['review'])],
    ['payload.source.subagent.other', new Set(['guardian'])],
    ['payload.thread_source', new Set(['subagent'])],
    [
      'payload.type',
      new Set([
        'custom_tool_call',
        'function_call',
        'local_shell_call',
        'message',
        'task_complete',
        'task_started',
        'token_count',
        'tool_search_call',
        'turn_aborted',
        'turn_context',
        'user_message',
        'web_search_call',
      ]),
    ],
    ['type', new Set(['compacted', 'event_msg', 'response_item', 'session_meta', 'turn_context'])],
  ]),
  keys: new Set([
    'payload',
    'payload.action',
    'payload.action.command',
    'payload.arguments',
    'payload.call_id',
    'payload.completed_at',
    'payload.content',
    'payload.content[].input_text',
    'payload.content[].text',
    'payload.content[].type',
    'payload.cwd',
    'payload.duration_ms',
    'payload.effort',
    'payload.forked_from',
    'payload.forked_from_id',
    'payload.forked_from_thread_id',
    'payload.git',
    'payload.git.branch',
    'payload.git.commit_hash',
    'payload.git.repository_url',
    'payload.id',
    'payload.info',
    ...CODEX_USAGE_PATHS,
    ...CODEX_COUNTER_PATHS,
    'payload.info.model_context_window',
    'payload.input',
    'payload.internal_chat_message_metadata_passthrough',
    'payload.internal_chat_message_metadata_passthrough.turn_id',
    'payload.message',
    'payload.model',
    'payload.name',
    'payload.parent_thread_id',
    'payload.rate_limits',
    'payload.reasoning_effort',
    'payload.role',
    'payload.source',
    'payload.source.subagent',
    'payload.source.subagent.other',
    'payload.source.subagent.thread_spawn',
    'payload.source.subagent.thread_spawn.agent_nickname',
    'payload.source.subagent.thread_spawn.agent_role',
    'payload.source.subagent.thread_spawn.depth',
    'payload.source.subagent.thread_spawn.parent_thread_id',
    'payload.started_at',
    'payload.subagent_history_start_ordinal',
    'payload.text',
    'payload.thread_source',
    'payload.timestamp',
    'payload.turn_id',
    'payload.type',
    'timestamp',
    'type',
  ]),
  keptPatterns: new Map([
    ['payload.internal_chat_message_metadata_passthrough.turn_id', CODEX_GENERATED_TURN_IDS],
    ['payload.turn_id', CODEX_GENERATED_TURN_IDS],
  ]),
  modelKeys: new Set<string>(),
  models: new Set(['payload.model']),
  prefixedIds: new Map(),
  texts: new Set([
    'payload.content',
    'payload.content[].input_text',
    'payload.content[].text',
    'payload.message',
    'payload.text',
  ]),
};

const RULES: Readonly<Record<ShapeHarness, ShapeRules>> = { claude: CLAUDE_RULES, codex: CODEX_RULES };

const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
// A catalogue model name is short and plain; anything else is treated as private even when known.
const PLAIN_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,63}$/;
const MS_PER_SECOND = 1000;
/** A text the parsers would not take as a prompt: non-blank, shorter than three characters. */
const UNUSABLE_TEXT = '--';

export type JsonValue = boolean | number | string | null | JsonValue[] | { [key: string]: JsonValue };

export const isJsonObject = (value: unknown): value is { [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isIsoTimestamp = (value: string): boolean =>
  ISO_TIMESTAMP_PATTERN.test(value) && Number.isFinite(Date.parse(value));

/** Whether a model name prints unchanged: a plain name the price catalogue knows. */
export const isKeptModelName = (value: string): boolean => PLAIN_MODEL_PATTERN.test(value) && priceFor(value).known;

/**
 * Before this instant no harness history exists: a smaller epoch-millisecond value at a time path
 * (a zero placeholder, a missing date) neither anchors the time shift nor moves with it.
 */
export const EARLIEST_PLAUSIBLE_INSTANT_MS = Date.UTC(2000, 0, 1);

/**
 * The whole-second shift that puts an instant at the start of its month: whole seconds because
 * Codex records task starts in epoch seconds, so every instant of a sample keeps its exact gaps.
 */
export const monthStartShiftMs = (earliestMs: number): number => {
  if (!Number.isFinite(earliestMs)) {
    return 0;
  }
  const first = new Date(earliestMs);
  const monthStart = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1);
  return monthStart - Math.floor(earliestMs / MS_PER_SECOND) * MS_PER_SECOND;
};

/** The earliest instant in a value: ISO strings anywhere, epoch seconds at the listed paths. */
const earliestInstant = (value: JsonValue, path: string, epochSeconds: ReadonlySet<string>): number => {
  if (typeof value === 'string') {
    return isIsoTimestamp(value) ? Date.parse(value) : Number.POSITIVE_INFINITY;
  }
  if (typeof value === 'number') {
    return epochSeconds.has(path) && Number.isFinite(value) ? value * MS_PER_SECOND : Number.POSITIVE_INFINITY;
  }
  let earliest = Number.POSITIVE_INFINITY;
  if (Array.isArray(value)) {
    for (const item of value) {
      earliest = Math.min(earliest, earliestInstant(item, `${path}[]`, epochSeconds));
    }
  } else if (isJsonObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      earliest = Math.min(earliest, earliestInstant(item, path === '' ? key : `${path}.${key}`, epochSeconds));
    }
  }
  return earliest;
};

/**
 * The one shift every instant of the file moves by (`monthStartShiftMs`), anchored on the earliest
 * record `timestamp`. An older instant elsewhere (a date inside a tool result) moves too but does
 * not anchor the shift; only a file whose records carry no timestamp anchors on its earliest
 * instant anywhere.
 */
const timeShiftMs = (records: readonly JsonValue[], epochSeconds: ReadonlySet<string>): number => {
  let earliest = Number.POSITIVE_INFINITY;
  for (const record of records) {
    if (isJsonObject(record) && record.timestamp !== undefined) {
      earliest = Math.min(earliest, earliestInstant(record.timestamp, 'timestamp', epochSeconds));
    }
  }
  if (!Number.isFinite(earliest)) {
    for (const record of records) {
      earliest = Math.min(earliest, earliestInstant(record, '', epochSeconds));
    }
  }
  return monthStartShiftMs(earliest);
};

export const parseJsonObject = (value: string): { [key: string]: JsonValue } | null => {
  try {
    const parsed: unknown = JSON.parse(value);
    return isJsonObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

/** Numbered placeholders, one per distinct original, in order of first appearance. */
export const placeholders = (prefix: string): ((original: string) => string) => {
  const assigned = new Map<string, string>();
  return (original) => {
    let placeholder = assigned.get(original);
    if (placeholder === undefined) {
      placeholder = `${prefix}${assigned.size + 1}`;
      assigned.set(original, placeholder);
    }
    return placeholder;
  };
};

const parseRecords = (lines: readonly string[]): JsonValue[] =>
  lines.flatMap((line, index) => {
    if (line.trim() === '') {
      return [];
    }
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      throw new Error(`Line ${index + 1} is not valid JSON; choose a session whose file is complete.`);
    }
    if (!isJsonObject(record)) {
      throw new Error(`Line ${index + 1} is not a JSON object.`);
    }
    return [record];
  });

/**
 * One sample's scrubber: every value it is given goes through the same rules, the same time shift
 * and the same placeholders, so an id keeps one placeholder across records, rows and tables. The
 * value is read at `path` (`''` for a whole record, `<table>` for a database row).
 */
export const createShapeScrubber = (
  rules: ShapeRules,
  shiftMs: number,
): ((value: JsonValue, path: string) => JsonValue) => {
  const keyPlaceholder = placeholders('k');
  const stringPlaceholder = placeholders('s');
  const modelPlaceholder = placeholders('model-');
  const textPlaceholder = placeholders('text-');

  const scrubModel = (value: string): string => (isKeptModelName(value) ? value : modelPlaceholder(value));

  /** A listed prefix followed by id segments, each replaced by its placeholder; `null` otherwise. */
  const scrubPrefixedId = (value: string, path: string): string | null => {
    const prefix = rules.prefixedIds.get(path)?.find((candidate) => value.startsWith(candidate));
    if (prefix === undefined) {
      return null;
    }
    const segments = value.slice(prefix.length).split(':');
    return `${prefix}${segments.map((segment) => (segment === '' ? segment : stringPlaceholder(segment))).join(':')}`;
  };

  /** A value at a path the parsers read, or `null` when it is scrubbed like any other string. */
  const scrubKnownString = (value: string, path: string): string | null => {
    if (rules.kept.get(path)?.has(value) || rules.keptPatterns.get(path)?.some((pattern) => pattern.test(value))) {
      return value;
    }
    if (rules.models.has(path)) {
      return scrubModel(value);
    }
    if (rules.texts.has(path)) {
      return usablePrompt(value) === null ? UNUSABLE_TEXT : textPlaceholder(value);
    }
    if (rules.prefixedIds.has(path)) {
      return scrubPrefixedId(value, path);
    }
    const encoded = rules.jsonStrings.has(path) ? parseJsonObject(value) : null;
    return encoded ? JSON.stringify(scrubObject(encoded, path, true)) : null;
  };

  const scrubString = (value: string, path: string, known: boolean): string => {
    if (value.trim() === '') {
      return value;
    }
    const kept = known ? scrubKnownString(value, path) : null;
    if (kept !== null) {
      return kept;
    }
    return isIsoTimestamp(value) ? new Date(Date.parse(value) + shiftMs).toISOString() : stringPlaceholder(value);
  };

  const scrubNumber = (value: number, path: string, known: boolean): number => {
    if (known && rules.exactNumbers.has(path)) {
      return value;
    }
    if (known && rules.epochSeconds.has(path)) {
      return value + shiftMs / MS_PER_SECOND;
    }
    if (known && rules.epochMillis.has(path)) {
      // An implausible instant (a zero placeholder) says nothing about when the session ran and
      // stays as it is, so a reader that refuses a negative instant reads the sample like the original.
      return value >= EARLIEST_PLAUSIBLE_INSTANT_MS ? value + shiftMs : value;
    }
    return Math.sign(value) + 0;
  };

  const scrub = (value: JsonValue, path: string, known: boolean): JsonValue => {
    if (typeof value === 'string') {
      return scrubString(value, path, known);
    }
    if (typeof value === 'number') {
      return scrubNumber(value, path, known);
    }
    if (Array.isArray(value)) {
      return value.map((item) => scrub(item, `${path}[]`, known));
    }
    return isJsonObject(value) ? scrubObject(value, path, known) : value;
  };

  const scrubObject = (value: { [key: string]: JsonValue }, path: string, known: boolean): JsonValue => {
    const scrubbed: { [key: string]: JsonValue } = {};
    if (known && rules.modelKeys.has(path)) {
      for (const [key, item] of Object.entries(value)) {
        scrubbed[scrubModel(key)] = scrub(item, `${path}.*`, true);
      }
      return scrubbed;
    }
    for (const [key, item] of Object.entries(value)) {
      const itemPath = path === '' ? key : `${path}.${key}`;
      const itemKnown = known && rules.keys.has(itemPath);
      scrubbed[itemKnown ? key : keyPlaceholder(key)] = scrub(item, itemPath, itemKnown);
    }
    return scrubbed;
  };

  return (value, path) => scrub(value, path, true);
};

/** Every record of one session, scrubbed, as JSON lines in the original order. */
export const scrubHarnessRecords = (harness: ShapeHarness, lines: readonly string[]): string[] => {
  const rules = RULES[harness];
  const records = parseRecords(lines);
  const scrub = createShapeScrubber(rules, timeShiftMs(records, rules.epochSeconds));
  return records.map((record) => JSON.stringify(scrub(record, '')));
};

const USAGE_TEXT = 'Usage: bun tools/harness-record-shapes.ts --harness claude|codex <file.jsonl>';

const parseArguments = (argv: readonly string[]): { file: string; harness: ShapeHarness } => {
  const [flag, harness, file, ...rest] = argv;
  if (flag !== '--harness' || (harness !== 'claude' && harness !== 'codex') || !file || rest.length > 0) {
    throw new Error(USAGE_TEXT);
  }
  return { file, harness };
};

if (import.meta.main) {
  const { file, harness } = parseArguments(process.argv.slice(2));
  const text = await readFile(file, 'utf8');
  for (const line of scrubHarnessRecords(harness, text.split('\n'))) {
    process.stdout.write(`${line}\n`);
  }
}
