import { readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Schema } from 'effect';
import { readRecordFile } from '../decode';
import { digestTree } from '../digest';
import type { Implementation } from '../packets/comparisons';
import { errorCode, VerificationRefusal } from '../refusal';
import { candidateAdapter } from '../replay/native-adapter';
import { systemLibrariesOf } from '../sandbox/elf';
import { resolveHostTools, withLibraries } from '../sandbox/host-tools';

/** What a build says of itself. The names of its programs are not believed: what counts is what the directory holds. */
const CandidateRecord = Schema.Struct({
  binaries: Schema.Array(Schema.String),
  commit: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/))),
  profile: Schema.String,
  /** Built with the seams of the harness. One that is not has nothing to interrupt or to import with. */
  verification: Schema.Boolean,
  version: Schema.Literal(1),
});

export interface Candidate {
  readonly commit: string | null;
  readonly directory: string;
  readonly implementation: Implementation;
  readonly sha256: string;
}

/** Programs of a product, and none of the links to a file of somebody else. Without any, each is found missing. */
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

/** Opens a candidate without running any of it: its record, its digest and the headers of its programs are read. */
export const openCandidate = async (requested: string, bun: string): Promise<Candidate> => {
  const directory = await realpath(requested).catch(() => {
    throw new VerificationRefusal('candidate.not-found', 'There is no candidate at this place.');
  });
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
  return {
    commit: record.commit,
    directory,
    implementation: {
      adapter: candidateAdapter,
      hostTools: withLibraries(await resolveHostTools(), await systemLibrariesOf(programs)),
      tree: { bun, directory },
    },
    sha256: (await digestTree(directory)).sha256,
  };
};

/** A build that goes on while it is judged leaves a verdict about no candidate at all. */
export const assertUnchanged = async ({ directory, sha256 }: Candidate): Promise<void> => {
  if ((await digestTree(directory)).sha256 !== sha256) {
    throw new VerificationRefusal('candidate.changed', 'The candidate changed while it was judged.');
  }
};
