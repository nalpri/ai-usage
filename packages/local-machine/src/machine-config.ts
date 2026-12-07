import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { isCampaignLabelOverrides } from '@ai-usage/report-core/campaign-label';
import { isDelegationConfigShape } from '@ai-usage/report-core/delegation-policy';
import type {
  AiUsageConfig,
  AiUsageGitHubAccountConfig,
  AiUsageGitHubConfig,
  AiUsageJiraConfig,
} from '@ai-usage/report-core/project-alias';
import { isProjectGroupConfigArray } from '@ai-usage/report-core/project-group';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import { isSourcePolicyOverrides } from '@ai-usage/report-core/source-control';
import { isRoutingConfigShape } from '@ai-usage/report-core/work-executors';
import { parseSkillConfigInput, type SkillManagementConfig } from '@ai-usage/skills';
import { Effect } from 'effect';
import { LocalHistoryError } from './errors';
import { runConfigLockReclaimHook } from './internal/config-lock-reclaim-hook';
import { LocalHistoryStorage, type LocalHistoryStorage as LocalHistoryStorageService } from './local-history';
import { assertPrivateAuthoritativeFile, ensurePrivateDirectory } from './private-storage';

const machineConfigError = (operation: string, filePath: string) => (cause: unknown) =>
  new LocalHistoryError({ operation, path: filePath, cause });

/**
 * Parses the text of a config file (`config.json` or `machine.json`). The engine's `SyntaxError` quotes
 * the offending token, which can be any part of the file, and `formatLocalHistoryError` prints a cause's
 * message, so a parse failure is replaced by a message that holds none of it.
 */
const parseConfigJson = (text: string, file: 'ai-usage config' | 'machine config'): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${file} is not valid JSON`);
  }
};

const aiUsageConfigUpdateTails = new Map<string, Promise<void>>();
const configLockAcquireTimeoutMs = 15_000;
// A holder keeps the lock for one parse and one atomic rename (milliseconds): a minute-old lock has no
// live holder, whatever its PID says (PIDs are reused).
const configLockHardExpirationMs = 60_000;
const configLockRetryMs = 10;
const maxConfigLockMetadataBytes = 1024;
const exclusiveConfigLockFlags = 'wx+';
const noFollowConfigLockReadFlags = fs.constants.O_NOFOLLOW;

interface ConfigLockMetadata {
  createdAt: string;
  hostname: string;
  ownerId: string;
  pid: number;
  version: 1;
}

interface FileIdentity {
  dev: number;
  ino: number;
}

/** The lock a holder created: its file identity and the owner id it wrote into it. */
interface ConfigLockHold {
  readonly identity: FileIdentity;
  readonly ownerId: string;
}

/** The config lock was taken by another writer while its holder ran, so the holder must not write. */
class ConfigLockLostError extends Error {
  override readonly name = 'ConfigLockLostError';

  constructor(filePath: string) {
    super(`ai-usage config lock was lost before writing ${filePath}`);
  }
}

const errorHasCode = (error: unknown, code: string): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === code;

const sameFileIdentity = (left: FileIdentity, right: FileIdentity): boolean =>
  left.dev === right.dev && left.ino === right.ino;

/**
 * The lock as a writer judged it: its file identity, plus the owner id it named or, for a lock without
 * readable metadata (`ownerId` undefined), its size and modification time.
 */
interface ConfigLockJudgement {
  readonly identity: FileIdentity;
  readonly mtimeMs: number;
  readonly ownerId: string | undefined;
  readonly size: number;
}

/** The owner id of the lock file at `lockPath`, read synchronously; undefined when it has no readable metadata. */
const configLockOwnerIdSync = (lockPath: string): string | undefined => {
  const descriptor = fs.openSync(lockPath, noFollowConfigLockReadFlags);
  try {
    return configLockMetadataFrom(fs.readFileSync(descriptor, 'utf8'))?.ownerId;
  } finally {
    fs.closeSync(descriptor);
  }
};

const configLockStillJudged = (lockPath: string, judgement: ConfigLockJudgement): boolean => {
  const current = fs.lstatSync(lockPath);
  if (!(current.isFile() && sameFileIdentity(current, judgement.identity))) {
    return false;
  }
  if (judgement.ownerId === undefined) {
    return current.size === judgement.size && current.mtimeMs === judgement.mtimeMs;
  }
  return current.size <= maxConfigLockMetadataBytes && configLockOwnerIdSync(lockPath) === judgement.ownerId;
};

/**
 * Removes the lock only while it is still the lock that was judged: same file identity and same owner id
 * (or, without readable metadata, same size and mtime). A freed inode is reused at once, so the identity
 * alone cannot tell a lock another writer re-created from the judged one; the owner id can.
 *
 * Narrowed, not closed: the re-read and the unlink are separated only by synchronous calls, but another
 * writer can still land inside them. Writers B and C both judge the same expired lock X stale; between
 * B's re-read and B's unlink, C unlinks X and creates Y; B then unlinks Y. C's `assertLockHeld` then
 * usually throws `ConfigLockLostError` (a visible, typed failure), rarely one config update is lost. That
 * residual is accepted: closing it needs cross-process exclusion around reclamation, and a rename-based
 * protocol was rejected because putting back a live lock renamed by mistake is itself racy. It is not
 * the window `withConfigFileLock` documents, which needs a fresh lock to expire during a long stall.
 */
const removeConfigLockIfUnchanged = (lockPath: string, judgement: ConfigLockJudgement): boolean => {
  try {
    if (!configLockStillJudged(lockPath, judgement)) {
      return false;
    }
    fs.unlinkSync(lockPath);
    return true;
  } catch {
    return false;
  }
};

const configLockJudgementOf = (stat: FileIdentity & { mtimeMs: number; size: number }, ownerId?: string) => ({
  identity: { dev: stat.dev, ino: stat.ino },
  mtimeMs: stat.mtimeMs,
  ownerId,
  size: stat.size,
});

const configLockMetadataFrom = (text: string): ConfigLockMetadata | undefined => {
  try {
    const value = JSON.parse(text) as unknown;
    if (
      typeof value === 'object' &&
      value !== null &&
      'version' in value &&
      value.version === 1 &&
      'createdAt' in value &&
      typeof value.createdAt === 'string' &&
      'hostname' in value &&
      typeof value.hostname === 'string' &&
      'ownerId' in value &&
      typeof value.ownerId === 'string' &&
      'pid' in value &&
      typeof value.pid === 'number' &&
      Number.isSafeInteger(value.pid) &&
      value.pid > 0
    ) {
      return value as ConfigLockMetadata;
    }
  } catch {
    // Unparseable lock metadata reads as absent.
  }
};

const localProcessIsAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !errorHasCode(error, 'ESRCH');
  }
};

const removeStaleConfigLock = async (lockPath: string): Promise<boolean> => {
  let lockFile: Awaited<ReturnType<typeof open>>;
  try {
    lockFile = await open(lockPath, noFollowConfigLockReadFlags);
  } catch {
    return false;
  }
  try {
    const lockStat = await lockFile.stat();
    if (!lockStat.isFile()) {
      return false;
    }
    const metadata =
      lockStat.size <= maxConfigLockMetadataBytes ? configLockMetadataFrom(await lockFile.readFile('utf8')) : undefined;
    const ownerExited = metadata?.hostname === os.hostname() && !localProcessIsAlive(metadata.pid);
    const lockExpired = Date.now() - lockStat.mtimeMs >= configLockHardExpirationMs;
    if (!(ownerExited || lockExpired)) {
      return false;
    }
    runConfigLockReclaimHook(lockPath);
    return removeConfigLockIfUnchanged(lockPath, configLockJudgementOf(lockStat, metadata?.ownerId));
  } finally {
    await lockFile.close().catch(() => undefined);
  }
};

/**
 * Whether the lock file is still the one `hold` created. File systems reuse a freed inode at once, so a
 * lock another writer re-created after this one expired can carry the same identity: the owner id written
 * at acquisition tells them apart. Synchronous, so a writer can check it right before its write.
 */
const configLockHeld = (lockPath: string, hold: ConfigLockHold): boolean => {
  let descriptor: number | undefined;
  try {
    const current = fs.lstatSync(lockPath);
    if (!(current.isFile() && sameFileIdentity(current, hold.identity) && current.size <= maxConfigLockMetadataBytes)) {
      return false;
    }
    descriptor = fs.openSync(lockPath, noFollowConfigLockReadFlags);
    return configLockMetadataFrom(fs.readFileSync(descriptor, 'utf8'))?.ownerId === hold.ownerId;
  } catch {
    return false;
  } finally {
    if (descriptor !== undefined) {
      fs.closeSync(descriptor);
    }
  }
};

/**
 * Releases the lock only while it is still this holder's. A failure before the hold was recorded (the
 * metadata write) falls back to the file identity, size and mtime of the lock this process created.
 */
const releaseConfigLock = async (
  lockPath: string,
  hold: ConfigLockHold | undefined,
  created: ConfigLockJudgement | undefined,
): Promise<void> => {
  if (hold) {
    if (configLockHeld(lockPath, hold)) {
      await unlink(lockPath).catch(() => undefined);
    }
    return;
  }
  if (created) {
    removeConfigLockIfUnchanged(lockPath, created);
  }
};

/**
 * Runs `update` under the cross-process config lock. `update` receives `assertLockHeld`, which throws
 * `ConfigLockLostError` once the lock expired and another writer took it; a writer calls it immediately
 * before `writeJsonAtomically`, with no `await` between the two. What remains: from that check to the
 * rename this process runs only synchronous file calls (the temporary file's write and sync), so another
 * writer takes the lock in between only if this process stalls over a minute inside them. That is accepted.
 */
const withConfigFileLock = async <A>(
  filePath: string,
  update: (assertLockHeld: () => void) => A | Promise<A>,
): Promise<A> => {
  ensurePrivateDirectory(path.dirname(filePath));
  const canonicalFilePath = path.join(fs.realpathSync(path.dirname(filePath)), path.basename(filePath));
  const lockPath = `${canonicalFilePath}.lock`;
  const deadline = Date.now() + configLockAcquireTimeoutMs;
  let lockFile: Awaited<ReturnType<typeof open>> | undefined;

  while (lockFile === undefined) {
    try {
      lockFile = await open(lockPath, exclusiveConfigLockFlags, 0o600);
    } catch (error) {
      if (!errorHasCode(error, 'EEXIST')) {
        throw error;
      }
      const lockStat = await lstat(lockPath).catch(() => undefined);
      if (lockStat?.isSymbolicLink()) {
        throw new Error(`ai-usage config lock must not be a symlink: ${lockPath}`, { cause: error });
      }
      if (await removeStaleConfigLock(lockPath)) {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`timed out waiting for ai-usage config lock: ${canonicalFilePath}`, { cause: error });
      }
      await delay(configLockRetryMs);
    }
  }

  const metadata: ConfigLockMetadata = {
    createdAt: new Date().toISOString(),
    hostname: os.hostname(),
    ownerId: randomUUID(),
    pid: process.pid,
    version: 1,
  };
  let hold: ConfigLockHold | undefined;
  try {
    await lockFile.writeFile(`${JSON.stringify(metadata)}\n`, 'utf8');
    await lockFile.sync();
    const held: ConfigLockHold = { identity: await lockFile.stat(), ownerId: metadata.ownerId };
    hold = held;
    return await update(() => {
      if (!configLockHeld(lockPath, held)) {
        throw new ConfigLockLostError(canonicalFilePath);
      }
    });
  } finally {
    const createdStat = hold ? undefined : await lockFile.stat().catch(() => undefined);
    await lockFile.close().catch(() => undefined);
    await releaseConfigLock(lockPath, hold, createdStat && configLockJudgementOf(createdStat));
  }
};

/** The file operations `writeJsonAtomically` performs, `node:fs` by default. */
export interface AtomicJsonFileSystem {
  readonly chmodSync: (filePath: string, mode: number) => void;
  readonly closeSync: (descriptor: number) => void;
  readonly fsyncSync: (descriptor: number) => void;
  readonly openSync: (filePath: string, flags: string, mode?: number) => number;
  readonly renameSync: (from: string, to: string) => void;
  readonly rmSync: (filePath: string, options: { force: boolean }) => void;
  readonly writeSync: (descriptor: number, buffer: Uint8Array, offset: number, length: number) => number;
}

const syncAndClose = (fileSystem: AtomicJsonFileSystem, descriptor: number): void => {
  try {
    fileSystem.fsyncSync(descriptor);
  } finally {
    fileSystem.closeSync(descriptor);
  }
};

const writeSyncedFile = (fileSystem: AtomicJsonFileSystem, filePath: string, text: string): void => {
  const descriptor = fileSystem.openSync(filePath, 'wx', 0o600);
  try {
    const bytes = Buffer.from(text, 'utf8');
    for (let offset = 0; offset < bytes.length; ) {
      offset += fileSystem.writeSync(descriptor, bytes, offset, bytes.length - offset);
    }
    fileSystem.fsyncSync(descriptor);
  } finally {
    fileSystem.closeSync(descriptor);
  }
};

/**
 * Replaces `filePath` (the operator config or the machine identity) durably: the new content is synced
 * before the rename and the directory after it, so a power loss leaves the previous file or the complete
 * new one, never an empty file. Directories cannot be synced on Windows. Exported for its test only; not
 * part of the package interface.
 */
export const writeJsonAtomically = (filePath: string, value: unknown, fileSystem: AtomicJsonFileSystem = fs): void => {
  const directory = path.dirname(filePath);
  ensurePrivateDirectory(directory);
  assertPrivateAuthoritativeFile(filePath);
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeSyncedFile(fileSystem, temporaryPath, `${JSON.stringify(value, null, 2)}\n`);
    fileSystem.renameSync(temporaryPath, filePath);
    if (process.platform !== 'win32') {
      fileSystem.chmodSync(filePath, 0o600);
      syncAndClose(fileSystem, fileSystem.openSync(directory, 'r'));
    }
  } catch (error) {
    fileSystem.rmSync(temporaryPath, { force: true });
    throw error;
  }
};

const enqueueAiUsageConfigUpdate = async <A>(
  filePath: string,
  update: (assertLockHeld: () => void) => A | Promise<A>,
): Promise<A> => {
  const previousTail = aiUsageConfigUpdateTails.get(filePath) ?? Promise.resolve();
  const result = previousTail.catch(() => undefined).then(() => withConfigFileLock(filePath, update));
  const currentTail = result.then(
    () => undefined,
    () => undefined,
  );
  aiUsageConfigUpdateTails.set(filePath, currentTail);

  try {
    return await result;
  } finally {
    if (aiUsageConfigUpdateTails.get(filePath) === currentTail) {
      aiUsageConfigUpdateTails.delete(filePath);
    }
  }
};

export const machineConfigPath = (storage: LocalHistoryStorageService) =>
  path.join(storage.home, '.config', 'ai-usage', 'machine.json');

export const aiUsageConfigPath = (storage: LocalHistoryStorageService) =>
  path.join(storage.home, '.config', 'ai-usage', 'config.json');

export const repoAiUsageConfigPath = (cwd = process.cwd()) => path.join(cwd, 'ai-usage.config.ts');

const isUsageMachine = (value: unknown): value is UsageMachine => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.id === 'string' && record.id.length > 0 && typeof record.label === 'string';
};

const GITHUB_CONFIG_KEYS = new Set(['accounts', 'enabled', 'hostAliases', 'sharedBranches']);
const HOST_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;
const MAX_GITHUB_CONFIG_ENTRIES = 32;
const GITHUB_ACCOUNT_KEYS = new Set(['ghUser', 'host', 'owner']);
const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

const isGitHubAccountConfig = (value: unknown): value is AiUsageGitHubAccountConfig => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).every((key) => GITHUB_ACCOUNT_KEYS.has(key)) &&
    record.host === 'github.com' &&
    typeof record.owner === 'string' &&
    GITHUB_OWNER_PATTERN.test(record.owner) &&
    typeof record.ghUser === 'string' &&
    record.ghUser.trim().length > 0 &&
    record.ghUser.length <= 256
  );
};

/** Strict: unknown keys, a non-boolean flag or a malformed account make the whole config invalid. */
const isGitHubConfig = (value: unknown): value is AiUsageGitHubConfig => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).every((key) => GITHUB_CONFIG_KEYS.has(key)) &&
    (record.enabled === undefined || typeof record.enabled === 'boolean') &&
    (record.accounts === undefined ||
      (Array.isArray(record.accounts) && record.accounts.every(isGitHubAccountConfig))) &&
    (record.hostAliases === undefined ||
      (typeof record.hostAliases === 'object' &&
        record.hostAliases !== null &&
        !Array.isArray(record.hostAliases) &&
        Object.entries(record.hostAliases).length <= MAX_GITHUB_CONFIG_ENTRIES &&
        Object.entries(record.hostAliases).every(
          ([alias, host]) => HOST_NAME_PATTERN.test(alias) && typeof host === 'string' && HOST_NAME_PATTERN.test(host),
        ))) &&
    (record.sharedBranches === undefined ||
      (Array.isArray(record.sharedBranches) &&
        record.sharedBranches.length <= MAX_GITHUB_CONFIG_ENTRIES &&
        record.sharedBranches.every(
          (branch) => typeof branch === 'string' && branch.trim().length > 0 && branch.length <= 255,
        )))
  );
};

const JIRA_CONFIG_KEYS = new Set(['enabled', 'handedOffStatuses', 'site']);
const MAX_JIRA_HANDED_OFF_STATUSES = 32;
/** A host name such as `example.atlassian.net`: labels of letters, digits and dashes, at least one dot. */
const JIRA_SITE_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/** Strict (ADR 0054): unknown keys, a non-boolean flag or a site that is not a host name invalidate the config. */
const isJiraConfig = (value: unknown): value is AiUsageJiraConfig => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).every((key) => JIRA_CONFIG_KEYS.has(key)) &&
    (record.enabled === undefined || typeof record.enabled === 'boolean') &&
    (record.handedOffStatuses === undefined ||
      (Array.isArray(record.handedOffStatuses) &&
        record.handedOffStatuses.length <= MAX_JIRA_HANDED_OFF_STATUSES &&
        record.handedOffStatuses.every(
          (status) => typeof status === 'string' && status.trim().length > 0 && status.length <= 128,
        ))) &&
    (record.site === undefined ||
      (typeof record.site === 'string' && record.site.length <= 256 && JIRA_SITE_PATTERN.test(record.site)))
  );
};

const isSkillManagementConfig = (value: unknown): value is SkillManagementConfig => {
  try {
    parseSkillConfigInput(value);
    return true;
  } catch {
    return false;
  }
};

export const ensureMachineConfig: Effect.Effect<UsageMachine, LocalHistoryError, LocalHistoryStorageService> =
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const filePath = machineConfigPath(storage);
    return yield* Effect.tryPromise({
      try: async () =>
        await enqueueAiUsageConfigUpdate(filePath, (assertLockHeld) => {
          if (fs.existsSync(filePath)) {
            assertPrivateAuthoritativeFile(filePath);
            const parsed = parseConfigJson(fs.readFileSync(filePath, 'utf8'), 'machine config');
            if (!isUsageMachine(parsed)) {
              throw new Error(`Invalid machine config: ${filePath}`);
            }
            return parsed;
          }
          const machine: UsageMachine = { id: randomUUID(), label: os.hostname() || 'This machine' };
          assertLockHeld();
          writeJsonAtomically(filePath, machine);
          return machine;
        }),
      catch: machineConfigError('writeMachineConfig', filePath),
    });
  });

/**
 * Reads this machine's identity without creating one. Readers that must not write (Web, CLI stored
 * reads) use this; the engine owns creation through `ensureMachineConfig`.
 */
export const readMachineConfigIfPresent: Effect.Effect<
  UsageMachine | null,
  LocalHistoryError,
  LocalHistoryStorageService
> = Effect.gen(function* () {
  const storage = yield* LocalHistoryStorage;
  const filePath = machineConfigPath(storage);
  if (!(yield* storage.exists(filePath).pipe(Effect.catch(() => Effect.succeed(false))))) {
    return null;
  }
  const text = yield* storage.readText(filePath);
  return yield* Effect.try({
    try: () => {
      assertPrivateAuthoritativeFile(filePath);
      const parsed = parseConfigJson(text, 'machine config');
      if (!isUsageMachine(parsed)) {
        throw new Error(`Invalid machine config: ${filePath}`);
      }
      return parsed;
    },
    catch: machineConfigError('readMachineConfig', filePath),
  });
});

export const writeMachineConfig = (
  machine: UsageMachine,
): Effect.Effect<void, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const filePath = machineConfigPath(storage);
    yield* Effect.tryPromise({
      try: async () =>
        await enqueueAiUsageConfigUpdate(filePath, (assertLockHeld) => {
          assertLockHeld();
          writeJsonAtomically(filePath, machine);
        }),
      catch: machineConfigError('writeMachineConfig', filePath),
    });
  });

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const isAiUsageConfig = (value: unknown): value is AiUsageConfig => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const config = value as Record<string, unknown>;
  const campaignLabelOverrides = config.campaignLabelOverrides;
  if (campaignLabelOverrides !== undefined && !isCampaignLabelOverrides(campaignLabelOverrides)) {
    return false;
  }
  const aliases = config.projectAliases;
  if (aliases !== undefined) {
    if (!Array.isArray(aliases)) {
      return false;
    }
    if (
      !aliases.every((alias) => {
        if (typeof alias !== 'object' || alias === null || Array.isArray(alias)) {
          return false;
        }
        const record = alias as Record<string, unknown>;
        return (
          typeof record.name === 'string' &&
          Array.isArray(record.match) &&
          record.match.every((v) => typeof v === 'string')
        );
      })
    ) {
      return false;
    }
  }

  const projectGroups = config.projectGroups;
  if (projectGroups !== undefined && !isProjectGroupConfigArray(projectGroups)) {
    return false;
  }

  const cursor = config.cursor;
  if (cursor !== undefined) {
    if (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor)) {
      return false;
    }
    const cursorConfig = cursor as Record<string, unknown>;
    const usageExportPaths = cursorConfig.usageExportPaths;
    if (
      usageExportPaths !== undefined &&
      !(Array.isArray(usageExportPaths) && usageExportPaths.every((v) => typeof v === 'string'))
    ) {
      return false;
    }
    const usageExportDir = cursorConfig.usageExportDir;
    if (usageExportDir !== undefined && typeof usageExportDir !== 'string') {
      return false;
    }
    const reconcileWindowMs = cursorConfig.reconcileWindowMs;
    if (
      reconcileWindowMs !== undefined &&
      (typeof reconcileWindowMs !== 'number' || !Number.isInteger(reconcileWindowMs) || reconcileWindowMs <= 0)
    ) {
      return false;
    }
    const clusterGapMs = cursorConfig.clusterGapMs;
    if (
      clusterGapMs !== undefined &&
      (typeof clusterGapMs !== 'number' || !Number.isInteger(clusterGapMs) || clusterGapMs <= 0)
    ) {
      return false;
    }
    const maxSessionSpanMs = cursorConfig.maxSessionSpanMs;
    if (
      maxSessionSpanMs !== undefined &&
      (typeof maxSessionSpanMs !== 'number' || !Number.isInteger(maxSessionSpanMs) || maxSessionSpanMs <= 0)
    ) {
      return false;
    }
    const user = cursorConfig.user;
    if (user !== undefined && typeof user !== 'string') {
      return false;
    }
  }

  const skills = config.skills;
  if (skills !== undefined && !isSkillManagementConfig(skills)) {
    return false;
  }

  const sourcePolicies = config.sourcePolicies;
  if (sourcePolicies !== undefined && !isSourcePolicyOverrides(sourcePolicies)) {
    return false;
  }

  // Only the section shape is checked here; each `routing.executors[]` entry is validated by
  // `parseExecutorDeclarations`, which reports an invalid entry without hiding the others.
  const routing = config.routing;
  if (routing !== undefined && !isRoutingConfigShape(routing)) {
    return false;
  }
  // Likewise for the home `delegation` section (ADR 0077): the shape here, each entry by
  // `parseDelegationConfig`, which locates a bad entry without hiding its neighbours.
  const delegation = config.delegation;
  if (delegation !== undefined && !isDelegationConfigShape(delegation)) {
    return false;
  }
  const github = config.github;
  if (github !== undefined && !isGitHubConfig(github)) {
    return false;
  }
  const jira = config.jira;
  if (jira !== undefined && !isJiraConfig(jira)) {
    return false;
  }
  return true;
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const mergeSkillsConfig = (base: unknown, override: unknown): SkillManagementConfig | undefined => {
  if (base === undefined && override === undefined) {
    return;
  }

  const baseSkills = base === undefined ? undefined : parseSkillConfigInput(base);
  const overrideSkills = override === undefined ? undefined : parseSkillConfigInput(override);

  if (baseSkills === undefined) {
    return overrideSkills;
  }
  if (overrideSkills === undefined) {
    return baseSkills;
  }

  const merged: SkillManagementConfig = { ...baseSkills, ...overrideSkills };
  if (overrideSkills.targets === undefined && baseSkills.targets !== undefined) {
    merged.targets = baseSkills.targets;
  } else if (baseSkills.targets !== undefined || overrideSkills.targets !== undefined) {
    merged.targets = { ...(baseSkills.targets ?? {}), ...(overrideSkills.targets ?? {}) };
  }
  if (overrideSkills.connectors === undefined && baseSkills.connectors !== undefined) {
    merged.connectors = baseSkills.connectors;
  } else if (baseSkills.connectors !== undefined || overrideSkills.connectors !== undefined) {
    merged.connectors = { ...(baseSkills.connectors ?? {}), ...(overrideSkills.connectors ?? {}) };
  }
  if (overrideSkills.tokenThresholds === undefined && baseSkills.tokenThresholds !== undefined) {
    merged.tokenThresholds = baseSkills.tokenThresholds;
  }
  if (overrideSkills.ignoredTargetFindings === undefined && baseSkills.ignoredTargetFindings !== undefined) {
    merged.ignoredTargetFindings = baseSkills.ignoredTargetFindings;
  }
  if (overrideSkills.projectPaths === undefined && baseSkills.projectPaths !== undefined) {
    merged.projectPaths = baseSkills.projectPaths;
  }
  return merged;
};

const invalidAiUsageConfigMessage = (filePath: string) => `Invalid ai-usage config: ${filePath}`;

const parseAiUsageConfig = (value: unknown, filePath: string): AiUsageConfig => {
  if (!isAiUsageConfig(value)) {
    throw new Error(invalidAiUsageConfigMessage(filePath));
  }
  return value;
};

/**
 * The typed failure of a read whose config parsed but cannot be used: a value of the wrong shape, a
 * field of the wrong type, a repository module without the expected export, or an export that throws
 * while it is inspected. Its message is the sentence this check used to die with, so a caller that
 * shows `error.message` shows the same text as before; what was thrown stays the cause.
 */
const invalidAiUsageConfigError = (operation: string, filePath: string) => (cause: unknown) => {
  // `LocalHistoryError` declares no message field; the Effect error base hands `message` to `Error`.
  const fields: ConstructorParameters<typeof LocalHistoryError>[0] & { readonly message: string } = {
    operation,
    path: filePath,
    cause,
    message: invalidAiUsageConfigMessage(filePath),
  };
  return new LocalHistoryError(fields);
};

const mergeAiUsageConfig = (base: AiUsageConfig, override: AiUsageConfig): AiUsageConfig => {
  const merged: AiUsageConfig = { ...base, ...override };
  if (override.projectAliases === undefined && base.projectAliases !== undefined) {
    merged.projectAliases = base.projectAliases;
  }
  if (override.projectGroups === undefined && base.projectGroups !== undefined) {
    merged.projectGroups = base.projectGroups;
  }
  if (base.cursor || override.cursor) {
    merged.cursor = { ...(base.cursor ?? {}), ...(override.cursor ?? {}) };
  }
  const skills = mergeSkillsConfig(base.skills, override.skills);
  if (skills !== undefined) {
    merged.skills = skills;
  }
  return merged;
};

const homeOnlyConfigFields = ['campaignLabelOverrides', 'delegation', 'github', 'jira', 'routing', 'sourcePolicies'];
const repoConfigFields = ['cursor', 'projectAliases', 'projectGroups', 'skills'];

/**
 * Copies a value as data, reading each own string-keyed property exactly once (getters included, so
 * a getter runs here and never again). Functions and symbols are kept as they are: nothing calls them,
 * and a value under a key the config does not define must not make the config unusable.
 */
const plainConfigData = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return Array.from({ length: value.length }, (_, index) => plainConfigData(value[index]));
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const copy: Record<string, unknown> = {};
  for (const key of Object.getOwnPropertyNames(record)) {
    copy[key] = plainConfigData(record[key]);
  }
  return copy;
};

/**
 * Reads a repository config export once. A home-only section the export declares, own or inherited,
 * is reported by name. Only the supported fields are read, by ordinary property reads, so a field is
 * validated and kept whether it is enumerable, inherited or behind a Proxy, and keys the config does
 * not define are never read. A value that is not an object is returned as it is, for the shape check.
 */
const snapshotRepoConfigExport = (exported: unknown): { exportedConfig: unknown; homeOnlyField?: string } => {
  if (typeof exported !== 'object' || exported === null || Array.isArray(exported)) {
    return { exportedConfig: exported };
  }
  const homeOnlyField = homeOnlyConfigFields.find((field) => Object.hasOwn(exported, field) || field in exported);
  if (homeOnlyField !== undefined) {
    return { exportedConfig: exported, homeOnlyField };
  }
  const record = exported as Record<string, unknown>;
  const snapshot: Record<string, unknown> = {};
  for (const field of repoConfigFields) {
    const value = record[field];
    if (value !== undefined) {
      snapshot[field] = plainConfigData(value);
    }
  }
  return { exportedConfig: snapshot };
};

export const readAiUsageConfig: Effect.Effect<AiUsageConfig, LocalHistoryError, LocalHistoryStorageService> =
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const filePath = aiUsageConfigPath(storage);
    if (!(yield* storage.exists(filePath).pipe(Effect.catch(() => Effect.succeed(false))))) {
      return {};
    }
    const readFailure = machineConfigError('readAiUsageConfig', filePath);
    yield* Effect.try({ try: () => assertPrivateAuthoritativeFile(filePath), catch: readFailure });
    const text = yield* storage.readText(filePath);
    const parsed = yield* Effect.try({ try: () => parseConfigJson(text, 'ai-usage config'), catch: readFailure });
    return yield* Effect.try({
      try: () => parseAiUsageConfig(parsed, filePath),
      catch: invalidAiUsageConfigError('readAiUsageConfig', filePath),
    });
  });

export const readRepoAiUsageConfig = (cwd = process.cwd()): Effect.Effect<AiUsageConfig, LocalHistoryError> =>
  Effect.gen(function* () {
    const filePath = repoAiUsageConfigPath(cwd);
    if (!fs.existsSync(filePath)) {
      return {};
    }
    const module = yield* Effect.tryPromise({
      try: () => import(/* @vite-ignore */ `${pathToFileURL(filePath).href}?t=${Date.now()}`),
      catch: machineConfigError('importAiUsageConfig', filePath),
    });
    const invalidConfig = invalidAiUsageConfigError('importAiUsageConfig', filePath);
    // The module is code: reading its export or its own keys can throw, and that is an unusable config.
    // Everything after this step reads a plain-data snapshot, so the module never runs again (merge included).
    const { exportedConfig, homeOnlyField } = yield* Effect.try({
      try: () =>
        snapshotRepoConfigExport(
          (module as { default?: unknown; config?: unknown }).default ??
            (module as { default?: unknown; config?: unknown }).config,
        ),
      catch: invalidConfig,
    });
    if (homeOnlyField) {
      return yield* Effect.fail(
        machineConfigError(
          'importAiUsageConfig',
          filePath,
        )(new Error(`${homeOnlyField} may only be configured in the user home config`)),
      );
    }
    return yield* Effect.try({ try: () => parseAiUsageConfig(exportedConfig, filePath), catch: invalidConfig });
  });

export const readMergedAiUsageConfigFrom = (
  cwd = process.cwd(),
): Effect.Effect<AiUsageConfig, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const homeConfig = yield* readAiUsageConfig;
    const repoConfig = yield* readRepoAiUsageConfig(cwd);
    return mergeAiUsageConfig(homeConfig, repoConfig);
  });

export const readMergedAiUsageConfig = readMergedAiUsageConfigFrom();

export type AiUsageConfigUpdater = (config: AiUsageConfig) => AiUsageConfig | Promise<AiUsageConfig>;

export const updateAiUsageConfig = (
  update: AiUsageConfigUpdater,
): Effect.Effect<AiUsageConfig, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const filePath = aiUsageConfigPath(storage);
    return yield* Effect.tryPromise({
      try: () =>
        enqueueAiUsageConfigUpdate(filePath, async (assertLockHeld) => {
          assertPrivateAuthoritativeFile(filePath);
          const current = fs.existsSync(filePath)
            ? parseAiUsageConfig(parseConfigJson(fs.readFileSync(filePath, 'utf8'), 'ai-usage config'), filePath)
            : {};
          const next = parseAiUsageConfig(await update(current), filePath);
          assertLockHeld();
          writeJsonAtomically(filePath, next);
          return next;
        }),
      catch: machineConfigError('updateAiUsageConfig', filePath),
    });
  });

export const writeAiUsageConfig = (
  config: AiUsageConfig,
): Effect.Effect<void, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const filePath = aiUsageConfigPath(storage);
    yield* Effect.tryPromise({
      try: () =>
        enqueueAiUsageConfigUpdate(filePath, (assertLockHeld) => {
          const next = parseAiUsageConfig(config, filePath);
          assertLockHeld();
          writeJsonAtomically(filePath, next);
        }),
      catch: machineConfigError('writeAiUsageConfig', filePath),
    });
  });
