import { constants } from 'node:fs';
import { access, copyFile, lstat, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { formatLocalHistoryError } from '@ai-usage/local-machine/errors';
import { readRepoAiUsageConfig } from '@ai-usage/local-machine/machine-config';
import { Effect, Result } from 'effect';
import schema from '../crates/ai-usage-config/ai-usage.config.schema.json';

/**
 * Writes the `ai-usage.config.ts` of an installation as `ai-usage.config.json`: `bun tools/export-config.ts`, with
 * `AI_USAGE_ROOT_DIR` for another installation than this checkout.
 *
 * The Rust candidate reads the second file and never runs the first. This runs it once, as the application does, and
 * refuses what the JSON file would not say or the candidate would not accept. The module itself is left alone.
 */

const MODULE = 'ai-usage.config.ts';
const EXPORTED = 'ai-usage.config.json';
const SCHEMA = 'crates/ai-usage-config/ai-usage.config.schema.json';

/** The settings the schema describes at one place. */
interface Known {
  readonly additionalProperties?: boolean | Known;
  readonly items?: Known;
  readonly properties?: Readonly<Record<string, Known>>;
  readonly [keyword: string]: unknown;
}

const { $schema: _namesTheSchema, ...settings } = schema.properties;
const installation: Known = { additionalProperties: false, properties: settings };

const knownMember = ({ additionalProperties, properties }: Known, name: string): Known | undefined => {
  if (properties !== undefined && Object.hasOwn(properties, name)) {
    return properties[name];
  }
  if (typeof additionalProperties === 'object') {
    return additionalProperties;
  }
  return additionalProperties === false ? undefined : {};
};

const memberProblems = (
  value: object,
  key: string | symbol,
  known: Known,
  place: string,
  above: readonly object[],
): readonly string[] => {
  const at = `${place}${place === '' ? '' : '.'}${String(key)}`;
  const member = typeof key === 'string' ? knownMember(known, key) : undefined;
  if (member === undefined) {
    return [`${at} is not a setting of an installation`];
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!(descriptor?.enumerable && 'value' in descriptor)) {
    return [`${at} is computed each time it is read`];
  }
  return problemsIn(descriptor.value, member, at, above);
};

const objectProblems = (value: object, known: Known, place: string, above: readonly object[]): readonly string[] => {
  if (above.includes(value)) {
    return [`${place} contains itself`];
  }
  const inside = [...above, value];
  if (Array.isArray(value)) {
    // `Array.from` also visits the holes.
    return Array.from(value, (item: unknown, index) =>
      problemsIn(item, known.items ?? {}, `${place}[${index}]`, inside),
    ).flat();
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return [`${place || 'The configuration'} is not a plain object`];
  }
  return Reflect.ownKeys(value).flatMap((key) => memberProblems(value, key, known, place, inside));
};

/** What the JSON file would leave out, change or get refused for, with the place of each. */
const problemsIn = (value: unknown, known: Known, place: string, above: readonly object[]): readonly string[] => {
  switch (typeof value) {
    case 'boolean':
      return [];
    case 'number':
      return Number.isFinite(value) ? [] : [`${place} is not a finite number`];
    case 'string':
      return value.isWellFormed() ? [] : [`${place} has half of a character`];
    case 'object':
      return value === null ? [] : objectProblems(value, known, place, above);
    default:
      return [`${place} is ${typeof value === 'undefined' ? 'undefined' : `a ${typeof value}`}`];
  }
};

const exists = async (file: string): Promise<boolean> =>
  await access(file).then(
    () => true,
    () => false,
  );

/** Copies what is there, unless it says the same already. Answers where the copy is. */
const keepPrevious = async (file: string, text: string): Promise<'absent' | 'same' | { readonly copy: string }> => {
  const previous = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return;
    }
    throw error;
  });
  if (previous === undefined) {
    return 'absent';
  }
  if (!previous.isFile()) {
    throw new Error(`${file} is not a regular file.`);
  }
  if ((await readFile(file, 'utf8')) === text) {
    return 'same';
  }
  const copy = `${file}.${new Date().toISOString().replaceAll(':', '-')}.bak`;
  await copyFile(file, copy, constants.COPYFILE_EXCL);
  return { copy };
};

const replaceFile = async (file: string, text: string, mode: number): Promise<void> => {
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    const handle = await open(temporary, 'wx', mode);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
};

/** Exports the configuration of the installation in `directory`, and answers what to tell whoever asked for it. */
export const exportConfig = async (directory: string): Promise<string> => {
  const module = path.join(directory, MODULE);
  if (!(await exists(module))) {
    throw new Error(`There is no ${MODULE} in ${directory}, so there is nothing to export.`);
  }
  const read = await Effect.runPromise(Effect.result(readRepoAiUsageConfig(directory)));
  if (Result.isFailure(read)) {
    throw new Error(formatLocalHistoryError(read.failure));
  }
  const problems = problemsIn(read.success, installation, '', []);
  if (problems.length > 0) {
    throw new Error([`${module} cannot be written as JSON:`, ...problems.map((problem) => `  ${problem}`)].join('\n'));
  }
  const editor = (await exists(path.join(directory, SCHEMA))) ? { $schema: `./${SCHEMA}` } : {};
  const text = `${JSON.stringify({ ...editor, ...read.success }, null, 2)}\n`;
  const exported = path.join(directory, EXPORTED);
  const previous = await keepPrevious(exported, text);
  if (previous === 'same') {
    return `${exported} already says what ${MODULE} says.`;
  }
  // Whoever closed the module to other people wants this file closed too.
  await replaceFile(exported, text, (await lstat(module)).mode % 0o1000);
  const written = `Wrote ${exported}. ${MODULE} stays as it is.`;
  return previous === 'absent' ? written : `${written}\nThe previous file is now ${previous.copy}.`;
};

const installationDirectory = (configured: string | undefined): string => {
  if (configured === undefined) {
    return path.resolve(import.meta.dir, '..');
  }
  if (!path.isAbsolute(configured)) {
    throw new Error('AI_USAGE_ROOT_DIR must be an absolute path.');
  }
  return path.resolve(configured);
};

if (import.meta.main) {
  try {
    if (Bun.argv.length > 2) {
      throw new Error('Usage: bun tools/export-config.ts, with AI_USAGE_ROOT_DIR for another installation.');
    }
    console.log(await exportConfig(installationDirectory(process.env.AI_USAGE_ROOT_DIR)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
