import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access,
  chmod,
  copyFile,
  link,
  lstat,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isProjectGroupConfigArray } from '@ai-usage/report-core/project-group';
import schema from '../crates/ai-usage-config/ai-usage.config.schema.json';
import { createProductionEnvironment } from './start-production';

/**
 * Writes the `ai-usage.config.ts` of an installation as `ai-usage.config.json`:
 * `bun --no-env-file tools/export-config.ts`, with `AI_USAGE_ROOT_DIR` for another installation than this checkout.
 *
 * The Rust candidate reads the second file and never runs the first. This runs it once, in a process of its own with the
 * environment the application gives it, and refuses what the JSON file would not say or the candidate would not accept.
 * The module itself is left alone.
 */

const MODULE = 'ai-usage.config.ts';
const EXPORTED = 'ai-usage.config.json';
const SCHEMA = 'crates/ai-usage-config/ai-usage.config.schema.json';
const EVALUATE = '--evaluate';
const ROOT = path.resolve(import.meta.dir, '..');
const LONGEST_EVALUATION_MS = 30_000;
const PLAIN_NAME = /^[A-Za-z\-_.$]{1,40}$/;
const PLACE_IN_MODULE = /ai-usage\.config\.ts:(\d+):\d+/;
/** What the Rust reader takes at most. */
const MAXIMUM_BYTES = 128 * 1024 * 1024;

/** What the process that ran the module answers. */
type Evaluated = { readonly config: unknown; readonly problems: readonly string[] } | { readonly failure: string };

/**
 * The place of a member, as the Rust reader tells it: a name may hold something private or a line break, so one that is
 * no short plain word is told by its position.
 */
const placeOf = (place: string, name: string | symbol, position: number): string => {
  if (typeof name === 'symbol' || !PLAIN_NAME.test(name)) {
    return `${place}[${position}]`;
  }
  return place === '' ? name : `${place}.${name}`;
};

/** A copy that JSON says whole. What it cannot say goes to `problems` with its place. Nothing in `value` is run. */
const plainCopy = (value: unknown, place: string, above: readonly object[], problems: string[]): unknown => {
  const refuse = (problem: string): null => {
    problems.push(`${place || 'The configuration'} ${problem}`);
    return null;
  };
  if (value === null || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    return value.isWellFormed() ? value : refuse('has half of a character');
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : refuse('is not a finite number');
  }
  if (typeof value !== 'object') {
    return refuse(value === undefined ? 'is undefined' : `is a ${typeof value}`);
  }
  if (above.includes(value)) {
    return refuse('contains itself');
  }
  const names = Reflect.ownKeys(value);
  const isList = Array.isArray(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  const isPlain = isList
    ? prototype === Array.prototype && names.length <= value.length + 1
    : prototype === Object.prototype || prototype === null;
  if (!isPlain) {
    return refuse('is not a plain object or list');
  }
  const copyOf = (name: string | symbol, at: string): unknown => {
    const member = Object.getOwnPropertyDescriptor(value, name);
    if (member !== undefined && (typeof name === 'symbol' || !member.enumerable || !('value' in member))) {
      problems.push(`${at} is computed or hidden`);
      return null;
    }
    return plainCopy(member?.value, at, [...above, value], problems);
  };
  if (isList) {
    return Array.from({ length: value.length }, (_, index) => copyOf(String(index), `${place}[${index}]`));
  }
  return Object.fromEntries(
    names.map((name, position) => [String(name), copyOf(name, placeOf(place, name, position))]),
  );
};

const lineOf = (error: unknown): string => {
  const position: unknown = error instanceof Error && 'position' in error ? error.position : undefined;
  if (typeof position === 'object' && position !== null && 'line' in position && typeof position.line === 'number') {
    return ` at line ${position.line}`;
  }
  const [, line] = (error instanceof Error && error.stack?.match(PLACE_IN_MODULE)) || [];
  return line === undefined ? '' : ` at line ${line}`;
};

/** Runs in a process of its own. The answer goes to a file, since the module may write to the output. */
const evaluate = async (module: string, answer: string): Promise<never> => {
  let evaluated: Evaluated;
  try {
    // The path is only known now, and the module may fail.
    const loaded: { readonly config?: unknown; readonly default?: unknown } = await import(pathToFileURL(module).href);
    const problems: string[] = [];
    evaluated = { config: plainCopy(loaded.default ?? loaded.config, '', [], problems), problems };
  } catch (thrown) {
    // Several mistakes in the syntax come together.
    const error: unknown = thrown instanceof AggregateError ? thrown.errors[0] : thrown;
    // The message may quote something private.
    const kind = error instanceof Error && PLAIN_NAME.test(error.name) ? error.name : 'a value was thrown';
    evaluated = { failure: `${kind}${lineOf(error)}` };
  }
  await writeFile(answer, JSON.stringify(evaluated), { flag: 'wx', mode: 0o600 });
  // The module may have left something that runs.
  process.exit(0);
};

const evaluated = async (
  module: string,
  directory: string,
  environment: Readonly<Record<string, string>>,
  longestMs: number,
): Promise<Evaluated> => {
  const answer = path.join(directory, 'answer.json');
  const child = Bun.spawn(
    [process.execPath, '--no-orphans', '--no-env-file', import.meta.path, EVALUATE, module, answer],
    { cwd: ROOT, env: environment, killSignal: 'SIGKILL', stdio: ['ignore', 'ignore', 'ignore'], timeout: longestMs },
  );
  const status = await child.exited;
  // An answer without this status may be the first half of one.
  const text = status === 0 ? await readFile(answer, 'utf8').catch(() => undefined) : undefined;
  if (text === undefined) {
    return {
      failure: child.signalCode === 'SIGKILL' ? `it did not end within ${longestMs / 1000} s` : 'it ended the process',
    };
  }
  return JSON.parse(text);
};

/** The part of a JSON schema that this one uses. */
interface Rule {
  readonly additionalProperties?: boolean | Rule;
  readonly enum?: readonly unknown[];
  readonly exclusiveMinimum?: number;
  readonly items?: Rule;
  readonly minItems?: number;
  readonly minLength?: number;
  readonly minProperties?: number;
  readonly pattern?: string;
  readonly properties?: Readonly<Record<string, Rule>>;
  readonly propertyNames?: Rule;
  readonly required?: readonly string[];
  readonly type?: string;
  readonly [keyword: string]: unknown;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isOfType: Readonly<Record<string, (value: unknown) => boolean>> = {
  array: Array.isArray,
  boolean: (value) => typeof value === 'boolean',
  integer: Number.isInteger,
  number: (value) => typeof value === 'number',
  object: isRecord,
  string: (value) => typeof value === 'string',
};

const isAccepted = (value: unknown, rule: Rule): boolean =>
  (rule.type === undefined || isOfType[rule.type]?.(value) === true) &&
  (rule.enum === undefined || rule.enum.includes(value)) &&
  (typeof value !== 'number' || value > (rule.exclusiveMinimum ?? Number.NEGATIVE_INFINITY)) &&
  (typeof value !== 'string' ||
    (value.length >= (rule.minLength ?? 0) && new RegExp(rule.pattern ?? '').test(value))) &&
  (!Array.isArray(value) || value.length >= (rule.minItems ?? 0)) &&
  (!isRecord(value) || Object.keys(value).length >= (rule.minProperties ?? 0));

/** What the schema refuses in plain data, with the place of each. */
const refusals = (value: unknown, rule: Rule, place: string): readonly string[] => {
  if (!isAccepted(value, rule)) {
    return [`${place || 'The configuration'} has a value that is not accepted`];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => refusals(item, rule.items ?? {}, `${place}[${index}]`));
  }
  if (!isRecord(value)) {
    return [];
  }
  const missing = (rule.required ?? []).filter((name) => !Object.hasOwn(value, name));
  const { additionalProperties: others = true, properties = {}, propertyNames = {} } = rule;
  const members = Object.entries(value).flatMap(([name, member], position) => {
    const at = placeOf(place, name, position);
    const known = Object.hasOwn(properties, name) ? properties[name] : others;
    if (known === undefined || known === false || !isAccepted(name, propertyNames)) {
      return [`${at} is not a setting of an installation`];
    }
    return refusals(member, known === true ? {} : known, at);
  });
  return [...missing.map((name) => `${placeOf(place, name, 0)} is missing`), ...members];
};

/** What the candidate refuses in the settings of a module: first what the schema says, then what it cannot say. */
const problemsOf = (config: unknown): readonly string[] => {
  const problems = refusals(config, schema, '');
  if (problems.length > 0 || !isRecord(config) || config.projectGroups === undefined) {
    return problems;
  }
  return isProjectGroupConfigArray(config.projectGroups)
    ? []
    : ['projectGroups has two groups with the same id or with a source in common'];
};

const refusal = (module: string, problems: readonly string[]): Error =>
  new Error([`${module} cannot be written as JSON:`, ...problems.map((problem) => `  ${problem}`)].join('\n'));

/** The settings of the module as plain data that the candidate accepts. */
const readModule = async (
  module: string,
  environment: Readonly<Record<string, string>>,
  longestMs: number,
): Promise<Readonly<Record<string, unknown>>> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-export-config-'));
  try {
    const answer = await evaluated(module, directory, environment, longestMs);
    if ('failure' in answer) {
      throw new Error(`${module} cannot be loaded: ${answer.failure}.`);
    }
    const { config } = answer;
    const problems = answer.problems.length > 0 ? answer.problems : problemsOf(config);
    if (problems.length > 0 || !isRecord(config)) {
      throw refusal(module, problems);
    }
    return config;
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

/** What `find` answers, or `undefined` when there is no such file. Any other failure is one. */
const ifThere = async <Found>(find: Promise<Found>): Promise<Found | undefined> =>
  await find.catch((error: NodeJS.ErrnoException): undefined => {
    if (error.code === 'ENOENT') {
      return;
    }
    throw error;
  });

/** The mode of a file that is no more open to other people than any of these. */
const closedLike = async (...files: readonly string[]): Promise<number> => {
  const found = await Promise.all(files.map((file) => stat(file)));
  // biome-ignore lint/suspicious/noBitwiseOperators: the bits of a mode
  return found.reduce((mode, { mode: other }) => mode & other, 0o644);
};

/**
 * Puts `bytes` in the place of `previous`, or where there was no file. Whatever came there meanwhile stays. The file is
 * no more open than `module`, which says the same, and than the file it replaces.
 */
export const publish = async (
  file: string,
  bytes: Uint8Array,
  module: string,
  previous: Uint8Array | undefined,
): Promise<void> => {
  const temporary = `${file}.${randomUUID()}.tmp`;
  // Somebody else's file of that name stays.
  const made = await open(temporary, 'wx', await closedLike(module));
  try {
    try {
      await made.writeFile(bytes);
      await made.sync();
    } finally {
      await made.close();
    }
    // Both may have been closed since.
    const replaced = previous === undefined ? [] : [file];
    await chmod(temporary, await closedLike(temporary, module, ...replaced));
    if (previous === undefined) {
      // Unlike a rename, this fails when somebody else's file came meanwhile.
      await link(temporary, file);
    } else if ((await readFile(file)).equals(previous)) {
      await rename(temporary, file);
    } else {
      throw new Error(`${file} was changed meanwhile. Nothing was replaced.`);
    }
  } finally {
    await rm(temporary, { force: true });
  }
  if (!(await readFile(file)).equals(bytes)) {
    throw new Error(`${file} does not hold what was written.`);
  }
};

/** Exports the configuration of the installation the environment names, and answers what to tell whoever asked for it. */
export const exportConfig = async (
  environment: Readonly<Record<string, string>>,
  longestMs = LONGEST_EVALUATION_MS,
): Promise<string> => {
  const directory = environment.AI_USAGE_ROOT_DIR ?? ROOT;
  const module = path.join(directory, MODULE);
  if ((await ifThere(lstat(module))) === undefined) {
    throw new Error(`There is no ${MODULE} in ${directory}, so there is nothing to export.`);
  }
  if ((await ifThere(stat(module))) === undefined) {
    throw new Error(`${module} is a link that leads nowhere.`);
  }
  const config = await readModule(module, environment, longestMs);
  const editor = (await ifThere(access(path.join(directory, SCHEMA)).then(() => true)))
    ? { $schema: `./${SCHEMA}` }
    : {};
  const bytes = Buffer.from(`${JSON.stringify({ ...editor, ...config }, null, 2)}\n`);
  if (bytes.length > MAXIMUM_BYTES) {
    throw new Error(`${module} says more than the ${MAXIMUM_BYTES} bytes the candidate reads.`);
  }
  const exported = path.join(directory, EXPORTED);
  const previousFile = await ifThere(lstat(exported));
  if (previousFile !== undefined && !previousFile.isFile()) {
    throw new Error(`${exported} is not a regular file.`);
  }
  const written = `Wrote ${exported}. ${MODULE} stays as it is.`;
  if (previousFile === undefined) {
    await publish(exported, bytes, module, undefined);
    return written;
  }
  const previous = await readFile(exported);
  if (previous.equals(bytes)) {
    await chmod(exported, await closedLike(exported, module));
    return `${exported} already says what ${MODULE} says.`;
  }
  const copy = `${exported}.${new Date().toISOString().replaceAll(':', '-')}.bak`;
  await copyFile(exported, copy, constants.COPYFILE_EXCL);
  await publish(exported, bytes, module, previous);
  return `${written}\nThe previous file is now ${copy}.`;
};

if (import.meta.main) {
  const [first, module, answer] = Bun.argv.slice(2);
  if (first === EVALUATE && module !== undefined && answer !== undefined) {
    await evaluate(module, answer);
  }
  try {
    // The application reads no `.env`, whose variables could change what the module says or which one is read.
    if (first !== undefined || !process.execArgv.includes('--no-env-file')) {
      throw new Error(
        'Usage: bun --no-env-file tools/export-config.ts, with AI_USAGE_ROOT_DIR for another installation.',
      );
    }
    console.log(await exportConfig(createProductionEnvironment(ROOT)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
