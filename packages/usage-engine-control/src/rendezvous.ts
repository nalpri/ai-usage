import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  type BoundaryIssue,
  boundaryFailureMessage,
  decodeForeign,
  decodeOwned,
} from '@ai-usage/report-core/schema-boundary';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import {
  parseUsageEngineInstanceId,
  parseUsageEngineProtocolVersion,
  type UsageEngineInstanceId,
  type UsageEngineProtocolVersion,
  usageEngineControlBounds,
} from './contracts';
import { sameFileIdentity } from './private-file-identity';
import { readOpenedFileBounded } from './read-opened-file';
import { createUsageEngineBearerToken, type UsageEngineBearerToken } from './secret';

export {
  createUsageEngineBearerToken,
  revealUsageEngineBearerToken,
  type UsageEngineBearerToken,
} from './secret';

declare const loopbackOriginBrand: unique symbol;
declare const targetIdBrand: unique symbol;

export type UsageEngineLoopbackOrigin = string & {
  readonly [loopbackOriginBrand]: 'UsageEngineLoopbackOrigin';
};

export type UsageEngineTargetId = string & {
  readonly [targetIdBrand]: 'UsageEngineTargetId';
};

export interface UsageEngineTarget {
  readonly configCwd: string;
  readonly databasePath: string;
}

export interface UsageEngineRendezvous {
  readonly instanceId: UsageEngineInstanceId;
  readonly port: number;
  readonly protocolVersion: UsageEngineProtocolVersion;
  readonly targetId: UsageEngineTargetId;
  readonly token: UsageEngineBearerToken;
}

const loopbackOriginPattern = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/;
const targetIdPattern = /^[a-f0-9]{64}$/;
const RENDEZVOUS_PUBLICATION_DEADLINE_MS = 250;
const RENDEZVOUS_PUBLICATION_POLL_MS = 10;

export type UsageEngineRendezvousErrorReason = 'invalid-rendezvous' | 'protocol-mismatch' | 'target-mismatch';

export class UsageEngineRendezvousError extends Error {
  override readonly name = 'UsageEngineRendezvousError';
  readonly reason: UsageEngineRendezvousErrorReason;

  /** Decoding issues (paths and messages, never values) when the failure comes from a schema. */
  readonly issues: readonly BoundaryIssue[];

  constructor(
    reason: UsageEngineRendezvousErrorReason,
    message: string,
    options?: ErrorOptions,
    issues: readonly BoundaryIssue[] = [],
  ) {
    super(message, options);
    this.reason = reason;
    this.issues = issues;
  }
}

const TargetId = Schema.String.check(Schema.isPattern(targetIdPattern));
const decodeTargetId = decodeOwned(TargetId);

export const parseUsageEngineTargetId = (value: unknown): UsageEngineTargetId => {
  const decoded = decodeTargetId(value);
  if (Result.isFailure(decoded)) {
    throw new Error(boundaryFailureMessage('Usage engine rendezvous target identity is invalid', decoded.failure));
  }
  return decoded.success as UsageEngineTargetId;
};

export const usageEngineTargetIdFor = ({ configCwd, databasePath }: UsageEngineTarget): UsageEngineTargetId => {
  if (!(path.isAbsolute(configCwd) && path.isAbsolute(databasePath))) {
    throw new Error('Usage engine target paths must be absolute.');
  }
  return createHash('sha256')
    .update(JSON.stringify([path.resolve(databasePath), path.resolve(configCwd)]))
    .digest('hex') as UsageEngineTargetId;
};

export const assertUsageEngineRendezvousTarget = (
  rendezvous: UsageEngineRendezvous,
  expectedTargetIdValue: string,
): void => {
  const expectedTargetId = parseUsageEngineTargetId(expectedTargetIdValue);
  if (rendezvous.targetId !== expectedTargetId) {
    throw new UsageEngineRendezvousError('target-mismatch', 'Usage engine rendezvous target mismatch.');
  }
};

const Port = Schema.Number.check(Schema.isInt(), Schema.isBetween({ maximum: 65_535, minimum: 1 }));

/**
 * The rendezvous fields; the version's meaning is each reader's. The instance id and the token keep
 * their own parsers (the contract's instance id, the redacting token constructor).
 */
const rendezvousDocument = <Version extends Schema.Top>(protocolVersion: Version) =>
  Schema.Struct({
    instanceId: Schema.Unknown,
    port: Port,
    protocolVersion,
    targetId: TargetId,
    token: Schema.Unknown,
  });

/** The live reader checks the version apart, first; the stale-owner reader accepts any positive version. */
const decodeCurrentDocument = decodeOwned(rendezvousDocument(Schema.Unknown));
const decodeStaleDocument = decodeOwned(
  rendezvousDocument(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))),
);
/** Reads only the version, tolerantly, so a mismatch is named before any structural failure. */
const decodeVersionField = decodeForeign(Schema.Struct({ protocolVersion: Schema.Unknown }));

/** Every rendezvous check except the meaning of the version, which each reader decides for itself. */
const parseRendezvousDocument = (
  value: unknown,
  decodeDocument: typeof decodeCurrentDocument | typeof decodeStaleDocument,
) => {
  const decoded = decodeDocument(value);
  if (Result.isFailure(decoded)) {
    throw new Error(boundaryFailureMessage('Usage engine rendezvous is invalid', decoded.failure));
  }
  const document = decoded.success;
  return Object.freeze({
    instanceId: parseUsageEngineInstanceId(document.instanceId),
    port: document.port,
    protocolVersion: document.protocolVersion,
    targetId: document.targetId as UsageEngineTargetId,
    token: createUsageEngineBearerToken(document.token),
  });
};

/** A present, unequal version is a protocol mismatch whatever else the document carries (ADR 0106). */
const assertCurrentRendezvousProtocolVersion = (value: unknown): void => {
  const version = decodeVersionField(value);
  if (Result.isFailure(version)) {
    return;
  }
  try {
    parseUsageEngineProtocolVersion(version.success.protocolVersion);
  } catch (error) {
    throw new UsageEngineRendezvousError('protocol-mismatch', 'Usage engine protocol version mismatch.', {
      cause: error,
    });
  }
};

export const parseUsageEngineRendezvous = (value: unknown): UsageEngineRendezvous => {
  assertCurrentRendezvousProtocolVersion(value);
  const document = parseRendezvousDocument(value, decodeCurrentDocument);
  return Object.freeze({
    ...document,
    protocolVersion: parseUsageEngineProtocolVersion(document.protocolVersion),
  });
};

const LoopbackOrigin = Schema.String.check(
  Schema.makeFilter((origin: string) => {
    const portText = loopbackOriginPattern.exec(origin)?.[1];
    const port = portText === undefined ? Number.NaN : Number(portText);
    return Number.isSafeInteger(port) && port >= 1 && port <= 65_535 && String(port) === portText;
  }),
);
const decodeLoopbackOrigin = decodeOwned(LoopbackOrigin);

export const parseUsageEngineLoopbackOrigin = (value: unknown): UsageEngineLoopbackOrigin => {
  const decoded = decodeLoopbackOrigin(value);
  if (Result.isFailure(decoded)) {
    throw new Error(
      boundaryFailureMessage('Usage engine origin must be canonical numeric loopback HTTP', decoded.failure),
    );
  }
  return decoded.success as UsageEngineLoopbackOrigin;
};

export const usageEngineLoopbackOrigin = (rendezvous: UsageEngineRendezvous): UsageEngineLoopbackOrigin =>
  parseUsageEngineLoopbackOrigin(`http://127.0.0.1:${rendezvous.port}`);

/** Reads the rendezvous JSON through the owner-only, no-symlink, single-link, bounded file checks. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const readRendezvousDocument = async (filePath: string): Promise<unknown> => {
  const absolutePath = path.resolve(filePath);
  const parentPath = path.dirname(absolutePath);
  const [parent, canonicalParent] = await Promise.all([
    lstat(parentPath).catch(() => undefined),
    realpath(parentPath).catch(() => undefined),
  ]);
  const currentUid = process.getuid?.();
  if (
    !parent?.isDirectory() ||
    parent.isSymbolicLink() ||
    canonicalParent !== parentPath ||
    (currentUid !== undefined && parent.uid !== currentUid) ||
    parent.mode % 0o100 !== 0
  ) {
    throw new Error('Usage engine rendezvous directory must be owner-only.');
  }
  const publicationDeadline = Date.now() + RENDEZVOUS_PUBLICATION_DEADLINE_MS;
  let file: Awaited<ReturnType<typeof open>>;
  let opened: Awaited<ReturnType<Awaited<ReturnType<typeof open>>['stat']>>;
  while (true) {
    try {
      file = await open(absolutePath, fs.constants.O_RDONLY + fs.constants.O_NOFOLLOW + fs.constants.O_NONBLOCK);
    } catch (error) {
      throw new Error('Usage engine rendezvous must be an owner-only regular file.', { cause: error });
    }
    opened = await file.stat();
    const transientPublicationLink =
      opened.isFile() &&
      opened.nlink === 2 &&
      (currentUid === undefined || opened.uid === currentUid) &&
      opened.mode % 0o100 === 0;
    if (!(transientPublicationLink && Date.now() < publicationDeadline)) {
      break;
    }
    await file.close().catch(() => undefined);
    await Bun.sleep(RENDEZVOUS_PUBLICATION_POLL_MS);
  }

  try {
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      (currentUid !== undefined && opened.uid !== currentUid) ||
      opened.mode % 0o100 !== 0
    ) {
      throw new Error('Usage engine rendezvous must be an owner-only regular file.');
    }
    if (opened.size <= 0 || opened.size > usageEngineControlBounds.maxRendezvousBytes) {
      throw new Error('Usage engine rendezvous exceeds its byte limit.');
    }

    const bytes = await readOpenedFileBounded(file, opened.size);
    const afterOpen = await file.stat();
    if (
      bytes.byteLength !== opened.size ||
      !sameFileIdentity(opened, afterOpen) ||
      afterOpen.size !== opened.size ||
      afterOpen.nlink !== 1 ||
      (currentUid !== undefined && afterOpen.uid !== currentUid) ||
      afterOpen.mode % 0o100 !== 0
    ) {
      throw new Error('Usage engine rendezvous changed while it was read.');
    }
    const current = await lstat(absolutePath).catch(() => undefined);
    if (
      !(
        current?.isFile() &&
        !current.isSymbolicLink() &&
        sameFileIdentity(opened, current) &&
        current.size === opened.size &&
        current.nlink === 1 &&
        (currentUid === undefined || current.uid === currentUid) &&
        current.mode % 0o100 === 0
      )
    ) {
      throw new Error('Usage engine rendezvous changed while it was read.');
    }

    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
      throw new Error('Usage engine rendezvous must contain valid UTF-8 JSON.', { cause: error });
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // No cause: redaction boundary, a JSON parse error quotes the token-bearing rendezvous document.
      throw new Error('Usage engine rendezvous must contain valid JSON.');
    }
  } finally {
    await file.close().catch(() => undefined);
  }
};

/** The live client loader: a rendezvous published under any other protocol fails as `protocol-mismatch`. */
export const loadUsageEngineRendezvous = async (filePath: string): Promise<UsageEngineRendezvous> =>
  parseUsageEngineRendezvous(await readRendezvousDocument(filePath));

/**
 * Stale-lock recovery only: names the engine instance that published a rendezvous a dead writer
 * left behind. That engine may predate this build, so any positive protocol version is accepted;
 * every other field and file check still applies, and only the owner is returned so the result
 * can never be used to connect. Live clients use `loadUsageEngineRendezvous`.
 */
export const loadStaleUsageEngineRendezvousOwner = async (filePath: string): Promise<UsageEngineInstanceId> =>
  parseRendezvousDocument(await readRendezvousDocument(filePath), decodeStaleDocument).instanceId;

export {
  errorHasCode,
  type FileIdentity,
  hasCurrentOwner,
  isOwnerOnly,
  isProcessStartTimeTicks,
  processIsAlive,
  readProcessStartTimeTicks,
  sameFileIdentity,
} from './private-file-identity';
export { readOpenedFileBounded } from './read-opened-file';
export { resolveUsageRuntimePaths, type UsageRuntimePaths } from './runtime-paths';
export {
  formatUsageEngineStartupDiagnostic,
  parseUsageEngineStartupDiagnostic,
  USAGE_ENGINE_STARTUP_DIAGNOSTIC_MAX_LENGTH,
  type UsageEngineStartupDiagnosticFields,
  usageEngineStartupDiagnosticFieldsText,
} from './startup-diagnostic';
