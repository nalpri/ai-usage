import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { errorCode, VerificationRefusal } from '../refusal';
import type { Scenario } from '../replay/replay';
import { SCENARIOS } from '../scenarios/scenarios';

const KEEP = '--keep';

export interface Requested {
  readonly directory: string;
  /** Where all that was observed is left: a directory that does not exist yet. */
  readonly keep?: string;
  readonly scenarios: readonly Scenario[];
}

/** Where a path leads once every link in the part of it that exists is followed. */
const leadsTo = async (requested: string): Promise<string> => {
  const located = await realpath(requested).catch(() => undefined);
  if (located !== undefined) {
    return located;
  }
  const parent = path.dirname(requested);
  return parent === requested ? requested : path.join(await leadsTo(parent), path.basename(requested));
};

const isWithin = (directory: string, file: string): boolean => {
  const relative = path.relative(directory, file);
  return !(relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative));
};

/** `<directory> [<scenario>...] [--keep <directory>]`, with every scenario when none is named. */
export const requestedOf = async (options: readonly string[], repository: string): Promise<Requested> => {
  const at = options.indexOf(KEEP);
  const kept = at < 0 ? undefined : options[at + 1];
  const [directory, ...names] = at < 0 ? options : [...options.slice(0, at), ...options.slice(at + 2)];
  const isUnderstood =
    directory !== undefined &&
    (at < 0 || kept !== undefined) &&
    [directory, ...names, kept ?? ''].every((option) => !option.startsWith('--'));
  if (!isUnderstood) {
    throw new VerificationRefusal(
      'candidate.invalid-options',
      'Give the directory of the candidate, then any scenarios, and --keep with a directory if it is wanted.',
    );
  }
  const unknown = names.find((name) => !SCENARIOS.some(({ id }) => id === name));
  if (unknown !== undefined) {
    throw new VerificationRefusal('candidate.unknown-scenario', `There is no scenario ${unknown}.`);
  }
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated !== undefined) {
    throw new VerificationRefusal('candidate.repeated-scenario', `The scenario ${repeated} is asked for twice.`);
  }
  const scenarios = SCENARIOS.filter(({ id }) => names.length === 0 || names.includes(id));
  if (kept === undefined) {
    return { directory, scenarios };
  }
  const keep = await leadsTo(path.resolve(kept));
  if (isWithin(await leadsTo(repository), keep)) {
    throw new VerificationRefusal('candidate.keeps-in-repository', 'What is observed is not kept in the repository.');
  }
  if (isWithin(await leadsTo(path.resolve(directory)), keep)) {
    throw new VerificationRefusal('candidate.keeps-in-candidate', 'What is observed is not kept in the candidate.');
  }
  return { directory, keep, scenarios };
};

/**
 * Makes the directory that observations are left in, outside `references`, where the harness keeps the reference and its
 * build for every later run. One that is there already holds something of somebody else.
 */
export const makeKept = async (keep: string, references: string): Promise<void> => {
  if (isWithin(await leadsTo(references), await leadsTo(keep))) {
    throw new VerificationRefusal('candidate.keeps-in-reference', 'What is observed is not kept in the reference.');
  }
  const parent = path.dirname(keep);
  await mkdir(parent, { recursive: true });
  if ((await realpath(parent)) !== parent) {
    throw new VerificationRefusal('candidate.keep-moved', 'The place to keep what is observed leads elsewhere now.');
  }
  try {
    await mkdir(keep, { mode: 0o700 });
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      throw new VerificationRefusal('candidate.keep-not-fresh', 'What is observed is kept in a new directory only.');
    }
    throw error;
  }
};
