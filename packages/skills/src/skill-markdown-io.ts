import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import * as Schema from 'effect/Schema';
import { maxSkillMarkdownBytes, type SkillMarkdownDocument, type SkillMarkdownWriteInput } from './contracts';
import { isMissingPathError, isRecord } from './diagnostics';
import {
  atomicWriteFile,
  existingRegularFileMode,
  readBoundedRegularFile,
  sameFileIdentity,
  syncDirectory,
  withSerializedFileMutation,
  writeExclusiveFile,
} from './filesystem';
import { parseSkillName, SkillNameSchema } from './shared';
import { decodeOrThrow, NonEmptyString, required } from './validation';
import { isPathWithin, resolveCanonicalPath } from './verified-path';

const sha256 = (buffer: Buffer | string): string => createHash('sha256').update(buffer).digest('hex');

const skillMarkdownPathFor = (sourceRepoPath: string, skillName: string): string =>
  path.join(sourceRepoPath, 'skills', parseSkillName(skillName), 'SKILL.md');

interface SkillMarkdownLocation {
  filePath: string;
  markdownPath: string;
}

const resolveSkillMarkdownLocation = async (
  sourceRepoPath: string,
  skillName: string,
): Promise<SkillMarkdownLocation | undefined> => {
  const filePath = skillMarkdownPathFor(sourceRepoPath, skillName);
  try {
    const realSourcePath = await resolveCanonicalPath(sourceRepoPath);
    const realSkillsPath = await resolveCanonicalPath(path.join(realSourcePath, 'skills'));
    const realSkillPath = await resolveCanonicalPath(path.join(realSkillsPath, skillName));
    if (!(isPathWithin(realSourcePath, realSkillsPath) && isPathWithin(realSkillsPath, realSkillPath))) {
      return;
    }
    return { filePath, markdownPath: path.join(realSkillPath, 'SKILL.md') };
  } catch {
    // An unresolvable skill path has no markdown location.
  }
};

export const readSkillMarkdown = async (input: {
  skillName: string;
  sourceRepoPath: string;
}): Promise<SkillMarkdownDocument> => {
  const skillName = parseSkillName(input.skillName);
  const location = await resolveSkillMarkdownLocation(input.sourceRepoPath, skillName);
  if (location === undefined) {
    throw new Error('skill markdown not found');
  }
  return await withSerializedFileMutation(location.markdownPath, async () => {
    const recoveryPaths = recoveryPathsForMarkdown(location.markdownPath);
    if ((await recoverSkillMarkdownWrite(recoveryPaths)) === 'blocked') {
      throw new Error('skill markdown has an unresolved recovery conflict');
    }
    const fileRead = await readBoundedRegularFile(location.markdownPath, maxSkillMarkdownBytes);
    if (fileRead.kind === 'too-large') {
      throw new Error('skill markdown is too large');
    }
    if (fileRead.kind !== 'ok') {
      throw new Error('skill markdown not found');
    }
    return {
      content: fileRead.buffer.toString('utf8'),
      path: location.filePath,
      sha256: sha256(fileRead.buffer),
      skillName,
    };
  });
};

const sha256Pattern = /^[a-f0-9]{64}$/;

// Fields in check order (the first field's message wins); do not sort them.
const SkillMarkdownWriteInputSchema = required(
  Schema.Struct({
    content: required(Schema.String, 'must be a string').check(
      Schema.makeFilter((content: string) => Buffer.byteLength(content, 'utf8') <= maxSkillMarkdownBytes, {
        message: `must be at most ${maxSkillMarkdownBytes} bytes`,
      }),
    ),
    baseSha256: NonEmptyString.check(
      Schema.isPattern(sha256Pattern, { message: 'must be a 64-character lowercase hex string' }),
    ),
    skillName: SkillNameSchema,
  }),
  'must be an object',
);

const decodeSkillMarkdownWriteInput = decodeOrThrow(SkillMarkdownWriteInputSchema, 'skill markdown write input');

/** The fields come back in the key order the hand parser wrote, not in the struct's check order. */
export const parseSkillMarkdownWriteInput = (input: unknown): SkillMarkdownWriteInput => {
  const { baseSha256, content, skillName } = decodeSkillMarkdownWriteInput(input);
  return { baseSha256, content, skillName };
};

const linkClaimedMarkdownNoClobber = async (claimedPath: string, markdownPath: string): Promise<boolean> => {
  try {
    await link(claimedPath, markdownPath);
  } catch (error) {
    if (isRecord(error) && error.code === 'EEXIST') {
      return false;
    }
    throw error;
  }
  return true;
};

type SkillMarkdownWriteResult = { ok: true } | { ok: false; reason: 'conflict' | 'not-found' | 'too-large' };

export interface SkillMarkdownPublishPort {
  readonly link: (existingPath: string, newPath: string) => Promise<void>;
  readonly syncDirectory: (directory: string) => Promise<void>;
}

const nodeSkillMarkdownPublishPort: SkillMarkdownPublishPort = {
  link,
  syncDirectory: (directory) => syncDirectory(directory),
};

export interface SkillMarkdownWriteHooks {
  afterClaim?: (paths: SkillMarkdownRecoveryPaths) => Promise<void>;
  /** The publishing link and the directory sync after it; the real calls when absent. */
  publish?: SkillMarkdownPublishPort;
}

interface SkillMarkdownWriteJournal {
  baseSha256: string;
  newSha256: string;
  operationId: string;
  phase: 'claimed' | 'prepared' | 'published';
  tempName: string;
  version: 1;
}

export interface SkillMarkdownRecoveryPaths {
  claimPath: string;
  journalPath: string;
  markdownPath: string;
}

const skillMarkdownJournalMaxBytes = 4096;
const skillMarkdownTempNamePattern = /^\.SKILL\.md\.ai-usage\.[a-z0-9-]+\.tmp$/;

export const recoveryPathsForMarkdown = (markdownPath: string): SkillMarkdownRecoveryPaths => ({
  claimPath: path.join(path.dirname(markdownPath), '.SKILL.md.ai-usage.claim'),
  journalPath: path.join(path.dirname(markdownPath), '.SKILL.md.ai-usage.journal.json'),
  markdownPath,
});

const parseSkillMarkdownWriteJournal = (value: unknown): SkillMarkdownWriteJournal | undefined => {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.baseSha256 !== 'string' ||
    !sha256Pattern.test(value.baseSha256) ||
    typeof value.newSha256 !== 'string' ||
    !sha256Pattern.test(value.newSha256) ||
    typeof value.operationId !== 'string' ||
    value.operationId.length === 0 ||
    (value.phase !== 'prepared' && value.phase !== 'claimed' && value.phase !== 'published') ||
    typeof value.tempName !== 'string' ||
    !skillMarkdownTempNamePattern.test(value.tempName)
  ) {
    return;
  }
  if (value.tempName !== `.SKILL.md.ai-usage.${value.operationId}.tmp`) {
    return;
  }
  return value as unknown as SkillMarkdownWriteJournal;
};

type SkillMarkdownJournalRead =
  | { kind: 'invalid' }
  | { kind: 'missing' }
  | {
      identity: { dev: number | bigint; ino: number | bigint };
      journal: SkillMarkdownWriteJournal;
      kind: 'ok';
    };

type RecoveryArtifactValidation =
  | { kind: 'invalid' }
  | { kind: 'missing' }
  | { identity: { dev: number | bigint; ino: number | bigint }; kind: 'valid' };

const readSkillMarkdownWriteJournal = async (journalPath: string): Promise<SkillMarkdownJournalRead> => {
  const journalRead = await readBoundedRegularFile(journalPath, skillMarkdownJournalMaxBytes);
  if (journalRead.kind === 'missing') {
    return { kind: 'missing' };
  }
  if (journalRead.kind !== 'ok') {
    return { kind: 'invalid' };
  }
  try {
    const journal = parseSkillMarkdownWriteJournal(JSON.parse(journalRead.buffer.toString('utf8')) as unknown);
    return journal === undefined ? { kind: 'invalid' } : { identity: journalRead.identity, journal, kind: 'ok' };
  } catch {
    return { kind: 'invalid' };
  }
};

const writeSkillMarkdownJournal = async (journalPath: string, journal: SkillMarkdownWriteJournal): Promise<void> =>
  atomicWriteFile(journalPath, `${JSON.stringify(journal)}\n`);

const pathExists = async (filePath: string): Promise<boolean> => {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if (isMissingPathError(error)) {
      return false;
    }
    throw error;
  }
};

const validateRecoveryArtifact = async (
  artifactPath: string,
  expectedSha256: string,
): Promise<RecoveryArtifactValidation> => {
  const artifactRead = await readBoundedRegularFile(artifactPath, maxSkillMarkdownBytes);
  if (artifactRead.kind === 'missing') {
    return { kind: 'missing' };
  }
  if (artifactRead.kind !== 'ok' || sha256(artifactRead.buffer) !== expectedSha256) {
    return { kind: 'invalid' };
  }
  return { identity: artifactRead.identity, kind: 'valid' };
};

const removeArtifactWithIdentity = async (
  artifactPath: string,
  identity: { dev: number | bigint; ino: number | bigint },
): Promise<boolean> => {
  try {
    const artifactStat = await lstat(artifactPath);
    if (!sameFileIdentity(artifactStat, identity)) {
      return false;
    }
    await unlink(artifactPath);
    return true;
  } catch (error) {
    if (isMissingPathError(error)) {
      return false;
    }
    throw error;
  }
};

const journalsEqual = (left: SkillMarkdownWriteJournal, right: SkillMarkdownWriteJournal): boolean =>
  left.baseSha256 === right.baseSha256 &&
  left.newSha256 === right.newSha256 &&
  left.operationId === right.operationId &&
  left.phase === right.phase &&
  left.tempName === right.tempName &&
  left.version === right.version;

const cleanupValidatedSkillMarkdownJournal = async (
  paths: SkillMarkdownRecoveryPaths,
  journal: SkillMarkdownWriteJournal,
  expected?: {
    journalIdentity: { dev: number | bigint; ino: number | bigint };
    tempValidation: RecoveryArtifactValidation;
  },
): Promise<boolean> => {
  const temporaryPath = path.join(path.dirname(paths.markdownPath), journal.tempName);
  const tempValidation = await validateRecoveryArtifact(temporaryPath, journal.newSha256);
  if (tempValidation.kind === 'invalid') {
    return false;
  }
  const journalRead = await readSkillMarkdownWriteJournal(paths.journalPath);
  if (journalRead.kind !== 'ok' || !journalsEqual(journalRead.journal, journal)) {
    return false;
  }
  if (expected !== undefined) {
    if (!sameFileIdentity(journalRead.identity, expected.journalIdentity)) {
      return false;
    }
    if (expected.tempValidation.kind !== tempValidation.kind) {
      return false;
    }
    if (
      expected.tempValidation.kind === 'valid' &&
      tempValidation.kind === 'valid' &&
      !sameFileIdentity(expected.tempValidation.identity, tempValidation.identity)
    ) {
      return false;
    }
  }
  if (tempValidation.kind === 'valid' && !(await removeArtifactWithIdentity(temporaryPath, tempValidation.identity))) {
    return false;
  }
  return await removeArtifactWithIdentity(paths.journalPath, journalRead.identity);
};

const journalReadIsUnchanged = async (
  journalPath: string,
  expected: Extract<SkillMarkdownJournalRead, { kind: 'ok' }>,
): Promise<boolean> => {
  const current = await readSkillMarkdownWriteJournal(journalPath);
  return (
    current.kind === 'ok' &&
    sameFileIdentity(current.identity, expected.identity) &&
    journalsEqual(current.journal, expected.journal)
  );
};

/**
 * Recovery syncs the SKILL.md directory through `sync` before it clears a publication or a restore: the name
 * SKILL.md stands under is durable before the journal, the temporary file or the claim that could recover it goes.
 */
type SkillMarkdownRecovery = (
  paths: SkillMarkdownRecoveryPaths,
  sync?: (directory: string) => Promise<void>,
) => Promise<'blocked' | 'ready'>;

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
export const recoverSkillMarkdownWrite: SkillMarkdownRecovery = async (paths, sync = syncDirectory) => {
  const journalRead = await readSkillMarkdownWriteJournal(paths.journalPath);
  if (journalRead.kind === 'invalid') {
    return 'blocked';
  }
  if (journalRead.kind === 'missing') {
    const claimRead = await readBoundedRegularFile(paths.claimPath, maxSkillMarkdownBytes);
    if (claimRead.kind === 'missing') {
      return 'ready';
    }
    const markdownRead = await readBoundedRegularFile(paths.markdownPath, maxSkillMarkdownBytes);
    if (
      claimRead.kind !== 'ok' ||
      markdownRead.kind !== 'ok' ||
      !sameFileIdentity(claimRead.identity, markdownRead.identity)
    ) {
      return 'blocked';
    }
    const currentMarkdownStat = await lstat(paths.markdownPath);
    if (!sameFileIdentity(currentMarkdownStat, markdownRead.identity)) {
      return 'blocked';
    }
    // An earlier restore may have stopped before its sync; the claim is the last copy that could recover SKILL.md.
    await sync(path.dirname(paths.markdownPath));
    return (await removeArtifactWithIdentity(paths.claimPath, claimRead.identity)) ? 'ready' : 'blocked';
  }
  const { journal } = journalRead;
  const tempValidation = await validateRecoveryArtifact(
    path.join(path.dirname(paths.markdownPath), journal.tempName),
    journal.newSha256,
  );
  if (tempValidation.kind === 'invalid') {
    return 'blocked';
  }
  // The writer persists prepared -> claims Markdown -> persists claimed -> creates temp.
  // Therefore any prepared journal accompanied by a temp is not an ai-usage state.
  if (journal.phase === 'prepared' && tempValidation.kind !== 'missing') {
    return 'blocked';
  }
  const cleanupExpected = { journalIdentity: journalRead.identity, tempValidation };
  const claimValidation = await validateRecoveryArtifact(paths.claimPath, journal.baseSha256);
  if (claimValidation.kind === 'invalid') {
    return 'blocked';
  }
  const markdownRead = await readBoundedRegularFile(paths.markdownPath, maxSkillMarkdownBytes);
  if (claimValidation.kind === 'missing') {
    if (markdownRead.kind !== 'ok') {
      return 'blocked';
    }
    const markdownSha = sha256(markdownRead.buffer);
    const isPreparedRollback =
      journal.phase === 'prepared' && tempValidation.kind === 'missing' && markdownSha === journal.baseSha256;
    const isLaterPublication =
      journal.phase !== 'prepared' &&
      markdownSha === journal.newSha256 &&
      (tempValidation.kind === 'missing' || sameFileIdentity(tempValidation.identity, markdownRead.identity));
    if (!(isPreparedRollback || isLaterPublication)) {
      return 'blocked';
    }
    return (await cleanupValidatedSkillMarkdownJournal(paths, journal, cleanupExpected)) ? 'ready' : 'blocked';
  }
  if (markdownRead.kind === 'missing') {
    const currentClaimStat = await lstat(paths.claimPath);
    if (
      !(
        sameFileIdentity(currentClaimStat, claimValidation.identity) &&
        (await journalReadIsUnchanged(paths.journalPath, journalRead))
      )
    ) {
      return 'blocked';
    }
    if (!(await linkClaimedMarkdownNoClobber(paths.claimPath, paths.markdownPath))) {
      return 'blocked';
    }
    // A failing sync rejects and leaves the journal, the temporary file and the claim for the next attempt.
    await sync(path.dirname(paths.markdownPath));
    if (!(await cleanupValidatedSkillMarkdownJournal(paths, journal, cleanupExpected))) {
      return 'blocked';
    }
    return (await removeArtifactWithIdentity(paths.claimPath, claimValidation.identity)) ? 'ready' : 'blocked';
  }
  if (markdownRead.kind !== 'ok') {
    return 'blocked';
  }
  const markdownSha = sha256(markdownRead.buffer);
  const isPublished =
    journal.phase !== 'prepared' &&
    markdownSha === journal.newSha256 &&
    tempValidation.kind === 'valid' &&
    sameFileIdentity(tempValidation.identity, markdownRead.identity);
  const isRollback =
    markdownSha === journal.baseSha256 && sameFileIdentity(markdownRead.identity, claimValidation.identity);
  if (!(isPublished || isRollback)) {
    return 'blocked';
  }
  if (!(await journalReadIsUnchanged(paths.journalPath, journalRead))) {
    return 'blocked';
  }
  if (isRollback) {
    // The restoring link may not be durable yet: an earlier restore can have failed at its sync.
    await sync(path.dirname(paths.markdownPath));
    if (!(await cleanupValidatedSkillMarkdownJournal(paths, journal, cleanupExpected))) {
      return 'blocked';
    }
    return (await removeArtifactWithIdentity(paths.claimPath, claimValidation.identity)) ? 'ready' : 'blocked';
  }
  // The publishing write may have failed at its directory sync: sync the published name before the evidence goes.
  // A failing sync rejects and leaves the recovery artifacts in place for the next attempt.
  await sync(path.dirname(paths.markdownPath));
  if (!(await removeArtifactWithIdentity(paths.claimPath, claimValidation.identity))) {
    return 'blocked';
  }
  return (await cleanupValidatedSkillMarkdownJournal(paths, journal, cleanupExpected)) ? 'ready' : 'blocked';
};

const claimSkillMarkdown = async (paths: SkillMarkdownRecoveryPaths): Promise<boolean> => {
  if (await pathExists(paths.claimPath)) {
    return false;
  }
  try {
    await rename(paths.markdownPath, paths.claimPath);
    return true;
  } catch (error) {
    if (isMissingPathError(error)) {
      return false;
    }
    throw error;
  }
};

const restoreClaimAndCleanupJournal = async (
  paths: SkillMarkdownRecoveryPaths,
  journal: SkillMarkdownWriteJournal,
  reason: 'conflict' | 'not-found' | 'too-large',
  sync: (directory: string) => Promise<void>,
): Promise<SkillMarkdownWriteResult> => {
  const journalRead = await readSkillMarkdownWriteJournal(paths.journalPath);
  const tempValidation = await validateRecoveryArtifact(
    path.join(path.dirname(paths.markdownPath), journal.tempName),
    journal.newSha256,
  );
  if (journalRead.kind !== 'ok' || !journalsEqual(journalRead.journal, journal) || tempValidation.kind === 'invalid') {
    return { ok: false, reason: 'conflict' };
  }
  const claimValidation = await validateRecoveryArtifact(paths.claimPath, journal.baseSha256);
  if (claimValidation.kind !== 'valid') {
    return { ok: false, reason: 'conflict' };
  }
  const currentClaimStat = await lstat(paths.claimPath);
  if (
    !(
      sameFileIdentity(currentClaimStat, claimValidation.identity) &&
      (await journalReadIsUnchanged(paths.journalPath, journalRead))
    )
  ) {
    return { ok: false, reason: 'conflict' };
  }
  if (!(await linkClaimedMarkdownNoClobber(paths.claimPath, paths.markdownPath))) {
    return { ok: false, reason: 'conflict' };
  }
  // The restored name is durable before the journal, the temporary file and the claim go. A failing sync rejects
  // with all three in place; the next recovery finds the rollback, syncs again and only then cleans up.
  await sync(path.dirname(paths.markdownPath));
  if (
    !(
      (await cleanupValidatedSkillMarkdownJournal(paths, journal, {
        journalIdentity: journalRead.identity,
        tempValidation,
      })) && (await removeArtifactWithIdentity(paths.claimPath, claimValidation.identity))
    )
  ) {
    return { ok: false, reason: 'conflict' };
  }
  return { ok: false, reason };
};

/** Restores the claim after a failed change step, then rethrows that failure; a failed restore is reported beside it. */
const restoreClaimAndRethrow = async (
  paths: SkillMarkdownRecoveryPaths,
  journal: SkillMarkdownWriteJournal,
  sync: (directory: string) => Promise<void>,
  failure: unknown,
): Promise<never> => {
  try {
    await restoreClaimAndCleanupJournal(paths, journal, 'conflict', sync);
  } catch (restoreFailure) {
    throw new AggregateError([failure, restoreFailure], 'skill markdown change failed and its restore did not finish');
  }
  throw failure;
};

export const writeSkillMarkdownWithHooks = async (
  input: {
    baseSha256: string;
    content: string;
    skillName: string;
    sourceRepoPath: string;
  },
  hooks: SkillMarkdownWriteHooks,
): Promise<SkillMarkdownWriteResult> => {
  const skillName = parseSkillName(input.skillName);
  if (Buffer.byteLength(input.content, 'utf8') > maxSkillMarkdownBytes) {
    return { ok: false, reason: 'too-large' };
  }
  if (!sha256Pattern.test(input.baseSha256)) {
    throw new Error('baseSha256 must be a 64-character lowercase hex string');
  }
  const location = await resolveSkillMarkdownLocation(input.sourceRepoPath, skillName);
  if (location === undefined) {
    return { ok: false, reason: 'not-found' };
  }
  const recoveryPaths = recoveryPathsForMarkdown(location.markdownPath);
  const publish = hooks.publish ?? nodeSkillMarkdownPublishPort;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  return await withSerializedFileMutation(location.markdownPath, async () => {
    if ((await recoverSkillMarkdownWrite(recoveryPaths, publish.syncDirectory)) === 'blocked') {
      return { ok: false, reason: 'conflict' };
    }
    const currentRead = await readBoundedRegularFile(location.markdownPath, maxSkillMarkdownBytes);
    if (currentRead.kind === 'too-large') {
      return { ok: false, reason: 'too-large' };
    }
    if (currentRead.kind !== 'ok') {
      return { ok: false, reason: 'not-found' };
    }
    if (sha256(currentRead.buffer) !== input.baseSha256) {
      return { ok: false, reason: 'conflict' };
    }
    const operationId = randomUUID();
    let journal: SkillMarkdownWriteJournal = {
      baseSha256: input.baseSha256,
      newSha256: sha256(input.content),
      operationId,
      phase: 'prepared',
      tempName: `.SKILL.md.ai-usage.${operationId}.tmp`,
      version: 1,
    };
    await writeSkillMarkdownJournal(recoveryPaths.journalPath, journal);
    if (!(await claimSkillMarkdown(recoveryPaths))) {
      return (await cleanupValidatedSkillMarkdownJournal(recoveryPaths, journal))
        ? { ok: false, reason: 'not-found' }
        : { ok: false, reason: 'conflict' };
    }
    await hooks.afterClaim?.(recoveryPaths);
    journal = { ...journal, phase: 'claimed' };
    await writeSkillMarkdownJournal(recoveryPaths.journalPath, journal);
    const claimedRead = await readBoundedRegularFile(recoveryPaths.claimPath, maxSkillMarkdownBytes);
    if (claimedRead.kind === 'too-large') {
      return await restoreClaimAndCleanupJournal(recoveryPaths, journal, 'too-large', publish.syncDirectory);
    }
    if (claimedRead.kind !== 'ok') {
      return await restoreClaimAndCleanupJournal(recoveryPaths, journal, 'not-found', publish.syncDirectory);
    }
    if (sha256(claimedRead.buffer) !== input.baseSha256) {
      return await restoreClaimAndCleanupJournal(recoveryPaths, journal, 'conflict', publish.syncDirectory);
    }
    const temporaryPath = path.join(path.dirname(location.markdownPath), journal.tempName);
    try {
      const mode = await existingRegularFileMode(recoveryPaths.claimPath, 0o600);
      await writeExclusiveFile(temporaryPath, input.content, mode);
    } catch (error) {
      return await restoreClaimAndRethrow(recoveryPaths, journal, publish.syncDirectory, error);
    }
    try {
      await publish.link(temporaryPath, location.markdownPath);
    } catch (error) {
      if (isRecord(error) && error.code === 'EEXIST') {
        await cleanupValidatedSkillMarkdownJournal(recoveryPaths, journal);
        return { ok: false, reason: 'conflict' };
      }
      return await restoreClaimAndRethrow(recoveryPaths, journal, publish.syncDirectory, error);
    }
    // The new name is durable only once its directory is synced. A failing sync rejects with the journal still
    // `claimed`; the next read, write or scan finds the publication complete, syncs the directory again and only
    // then finishes its cleanup.
    await publish.syncDirectory(path.dirname(location.markdownPath));
    journal = { ...journal, phase: 'published' };
    await writeSkillMarkdownJournal(recoveryPaths.journalPath, journal);
    const publishedJournalRead = await readSkillMarkdownWriteJournal(recoveryPaths.journalPath);
    const publishedTempValidation = await validateRecoveryArtifact(temporaryPath, journal.newSha256);
    const publishedMarkdownRead = await readBoundedRegularFile(location.markdownPath, maxSkillMarkdownBytes);
    const claimValidation = await validateRecoveryArtifact(recoveryPaths.claimPath, journal.baseSha256);
    if (
      publishedJournalRead.kind !== 'ok' ||
      !journalsEqual(publishedJournalRead.journal, journal) ||
      publishedTempValidation.kind !== 'valid' ||
      publishedMarkdownRead.kind !== 'ok' ||
      !sameFileIdentity(publishedTempValidation.identity, publishedMarkdownRead.identity) ||
      claimValidation.kind !== 'valid' ||
      !(await journalReadIsUnchanged(recoveryPaths.journalPath, publishedJournalRead)) ||
      !(await removeArtifactWithIdentity(recoveryPaths.claimPath, claimValidation.identity)) ||
      !(await cleanupValidatedSkillMarkdownJournal(recoveryPaths, journal, {
        journalIdentity: publishedJournalRead.identity,
        tempValidation: publishedTempValidation,
      }))
    ) {
      throw new Error('skill markdown recovery artifacts changed before cleanup');
    }
    return { ok: true };
  });
};

export const writeSkillMarkdown = async (input: {
  baseSha256: string;
  content: string;
  skillName: string;
  sourceRepoPath: string;
}): Promise<SkillMarkdownWriteResult> => await writeSkillMarkdownWithHooks(input, {});
