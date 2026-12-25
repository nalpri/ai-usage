import { existsSync } from 'node:fs';
import { readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Schema } from 'effect';
import { readRecordFile } from '../decode';
import { digestTree, type JsonValue } from '../digest';
import type { Implementation } from '../packets/comparisons';
import { errorCode, VerificationRefusal } from '../refusal';
import { CANDIDATE_PROGRAMS, candidateAdapter } from '../replay/native-adapter';
import { readElf, systemLibrariesOf } from '../sandbox/elf';
import { resolveHostTools, withLibraries } from '../sandbox/host-tools';
import type { ProductTree } from '../sandbox/namespace';
import { configurationOf, configure } from './configuration';
import { copySnapshot } from './snapshot';

/** What a build says of itself. The names of its programs are not believed: what counts is what the directory holds. */
const CandidateRecord = Schema.Struct({
  binaries: Schema.Array(Schema.String),
  commit: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/))),
  profile: Schema.String,
  /** Built with the seams of the harness. One that is not has nothing to interrupt or to import with. */
  verification: Schema.Boolean,
  version: Schema.Literal(1),
});

/** What a whole candidate is made of, whether or not a scenario starts it yet. */
const AGREED = [...Object.values(CANDIDATE_PROGRAMS), 'seams/plot.js', 'web'].sort();

export interface Candidate {
  /** The agreed parts it lacks. Nothing was judged of them, whatever the verdict. */
  readonly absent: readonly string[];
  readonly commit: string | null;
  /** The private copy that is digested, read and run, with the configuration that the harness gave it. */
  readonly directory: string;
  readonly implementation: Implementation;
  /** Its programs that are no native ones: a script needs what interprets it. */
  readonly interpreted: readonly string[];
  /** Of what was built. The configuration of the installation is no part of it. */
  readonly sha256: string;
}

/** Its programs. Without any, each is found missing by the scenarios that start it. */
const programsOf = async (directory: string): Promise<string[]> => {
  const programs = path.join(directory, 'bin');
  const entries = await readdir(programs, { withFileTypes: true }).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT') {
      return [];
    }
    throw error;
  });
  return entries.filter((entry) => entry.isFile()).map(({ name }) => path.join(programs, name));
};

/**
 * Copies a candidate into `directory`, which must not exist, and opens the copy without running any of it: its record,
 * its digest and the headers of its programs are read. The original is not looked at again. The copy is the installation
 * as well, so it is then given the configuration that the reference has.
 */
export const openCandidate = async (
  requested: string,
  { bun, configuration }: Pick<ProductTree, 'bun'> & { readonly configuration: JsonValue },
  directory: string,
): Promise<Candidate> => {
  const original = await realpath(requested).catch(() => {
    throw new VerificationRefusal('candidate.not-found', 'There is no candidate at this place.');
  });
  await copySnapshot(original, directory);
  const record = await readRecordFile(
    CandidateRecord,
    path.join(directory, 'candidate.json'),
    'candidate.invalid-record',
    'The record of the candidate',
  );
  if (!record.verification) {
    throw new VerificationRefusal(
      'candidate.without-seams',
      'The candidate was built without the seams of the harness, so it can be neither interrupted nor given quota events.',
    );
  }
  const programs = await programsOf(directory);
  const interpreted: string[] = [];
  // One after the other: what a program makes its reader hold is then held once.
  for (const program of programs) {
    if ((await readElf(program)) === undefined) {
      interpreted.push(path.relative(directory, program));
    }
  }
  const { sha256 } = await digestTree(directory);
  await configure(directory, configuration);
  return {
    absent: AGREED.filter((part) => !existsSync(path.join(directory, part))),
    commit: record.commit,
    directory,
    implementation: {
      adapter: candidateAdapter,
      hostTools: withLibraries(await resolveHostTools(), await systemLibrariesOf(programs)),
      tree: { bun, directory },
    },
    interpreted,
    sha256,
  };
};

/** The same with the configuration of the reference it is compared with. `temporaryDirectory` gets the copy. */
export const openLikeReference = async (
  requested: string,
  reference: ProductTree,
  temporaryDirectory: string,
): Promise<Candidate> => {
  const configuration = await configurationOf(reference, path.join(temporaryDirectory, 'configuration'));
  const { bun } = reference;
  return await openCandidate(requested, { bun, configuration }, path.join(temporaryDirectory, 'candidate'));
};
