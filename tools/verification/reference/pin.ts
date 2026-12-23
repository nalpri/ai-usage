import path from 'node:path';
import { Schema } from 'effect';
import { readRecordFile } from '../decode';
import { VerificationRefusal } from '../refusal';

const FULL_SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;

const FullSha = Schema.String.check(Schema.isPattern(FULL_SHA));
const Sha256 = Schema.String.check(Schema.isPattern(SHA256));

const ReferencePinRecord = Schema.Struct({
  /** Pull requests the reference must contain, with the commit that carries each on the default branch. */
  contains: Schema.Array(Schema.Struct({ commit: FullSha, pullRequest: Schema.Int })),
  commit: Schema.String,
  /** `digestTree` of the installed `node_modules`: the locks name packages, this names their files. */
  dependencySha256: Sha256,
  /** SHA-256 of each lockfile, by path. */
  locks: Schema.Record(Schema.String, Sha256),
  /** The two inputs of plan 163, which the integrated commit reconciles. */
  planning: Schema.Struct({ main: FullSha, quotas: FullSha }),
  platforms: Schema.Array(Schema.String),
  repository: Schema.String,
  /** `digestTree` of the tracked source, so a run needs no Git object to verify its reference. */
  sourceSha256: Sha256,
  toolchain: Schema.Struct({ bun: Schema.String }),
  tree: FullSha,
  version: Schema.Literal(1),
  /** Digest of the production web build, modification times aside. */
  webBuildSha256: Sha256,
});

export type ReferencePin = typeof ReferencePinRecord.Type;

export const REFERENCE_PIN_PATH = path.join(import.meta.dir, 'reference.json');

/** A branch, a tag or an abbreviated SHA can name another commit tomorrow. Only a full SHA is a pin. */
export const assertPinnedCommit = (commit: string): void => {
  if (!FULL_SHA.test(commit)) {
    throw new VerificationRefusal(
      'reference.unpinned',
      `The reference must be a full 40-character commit SHA, not ${JSON.stringify(commit)}.`,
    );
  }
};

export const loadReferencePin = async (filePath: string = REFERENCE_PIN_PATH): Promise<ReferencePin> => {
  const pin = await readRecordFile(ReferencePinRecord, filePath, 'reference.invalid-pin', 'The reference pin');
  assertPinnedCommit(pin.commit);
  return pin;
};

export const hostPlatform = (): string => `${process.platform}-${process.arch}`;

export const assertSupportedPlatform = (pin: ReferencePin, platform: string = hostPlatform()): void => {
  if (!pin.platforms.includes(platform)) {
    throw new VerificationRefusal(
      'environment.unsupported-platform',
      `The harness supports ${pin.platforms.join(', ')}; this host is ${platform}.`,
    );
  }
};
