import path from 'node:path';
import type { ClaudeSidecarDirectory } from '@ai-usage/local-machine/claude-session-analysis';
import { MAX_CLAUDE_SOURCE_PATHS, MAX_UNRECOGNIZED_CLAUDE_TYPES } from '@ai-usage/local-machine/claude-session-facts';
import { type LocalHistoryDirEntry, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { isRecord } from '@ai-usage/report-core/datasets';
import { parseSessionLaunchEvidence, type SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import type { SkillObservation } from '@ai-usage/report-core/skill-observation';
import { Effect } from 'effect';
import {
  type CollectionCache,
  historyFileFingerprint,
  openCollectionCache,
  reviveCollectorRowsResult,
  reviveSkillObservationsResult,
} from '../collector-cache';
import { parseNonNegativeSafeInteger } from '../metric-validation';
import type { CollectorRow } from '../rtk-enrichment';

/**
 * The Claude collector's per-history-file cache: one collection cache entry per transcript, keyed by path and
 * fingerprinted by its size and mtime, with the pricing provider as the scope every entry shares.
 * Module-internal to the Claude collector.
 */
export type ClaudeProvider = 'Claude sub' | 'Claude API';

export interface ClaudeFileResult {
  /**
   * Explicit launches only, each naming its child by the tool result or a sidecar's `toolUseId`: a
   * SendMessage recipient does not establish parentage.
   */
  declaredChildSourceSessionIds: string[];
  /**
   * The dated launches and messages of a transcript the parser read (ADR 0111); null when it yielded no
   * session. Edges of a forked session come from its own records only, never from the prefix it replays.
   */
  launchEvidence: SessionLaunchEvidence | null;
  lineageIncomplete: boolean;
  observations: SkillObservation[];
  observationsTruncated: boolean;
  /** Cached for the same reason as the reject counts: a warm scan must not look complete. */
  oversizedLines: number;
  /**
   * Every line parsed, within budget, and the transcript still holds no usage and no human
   * prompt: the file positively describes a session that is not a usage row. Never set for a
   * missing, unreadable, oversized or budget-refused transcript.
   */
  parsedWithoutUsage: boolean;
  /**
   * The checkout root is filesystem state outside the transcript's size+mtime key, like the
   * repository: a hit re-resolves it for the recorded folders and re-parses when it changed.
   */
  projectRoot: string | null;
  /**
   * The file held more records than the parser reads: its session, if any, counts only the records
   * within the budget and is a lower bound. Cached so a warm pass reports the same warning.
   */
  recordBudgetTruncated: boolean;
  rejectedMetricRecords: number;
  /** Cached so a warm re-scan reports the same partial-data state as a cold one. */
  rejectedObservations: number;
  /**
   * The project's origin repository is outside the transcript's size+mtime key:
   * a hit re-resolves it for this project path and re-parses when it changed.
   */
  repositoryKey: string | null;
  repositorySourcePath: string | null;
  rows: CollectorRow[];
  /**
   * The other children this session's own `subagents` sidecars name (a Workflow fan-out's agents, a
   * child only messaged): weaker evidence, used only for a child with no other parent evidence.
   */
  sidecarChildSourceSessionIds: string[];
  /**
   * The session's sub-agent sidecars are outside the transcript's size+mtime key: a hit re-lists
   * them (`readClaudeSidecarFingerprint`) and re-parses when they changed. `''` for none.
   */
  sidecarFingerprint: string;
  /** The session's distinct working folders in order of first observation; the first is the launch folder. */
  sourcePaths: string[];
  /** Records of a type the parser does not know; cached so a warm pass reports the same warning. */
  unrecognizedRecords: number;
  /** Their reduced type names, at most `MAX_UNRECOGNIZED_CLAUDE_TYPES`. */
  unrecognizedTypes: readonly string[];
}
// Bumped to 10 because version 9 silently discarded malformed JSONL records.
// Reusing one could certify invocation absence even though an incomplete final
// record hid a Skill call.
// Bumped to 11 because the per-line byte bound rose to 32 MiB and an oversized
// record is now dropped and counted instead of failing the read. A version 10
// entry was written when a pasted-image record could still abort the transcript,
// so it under-reports both the rows and the loss.
// Rows include calculated costs; invalidate them when newly priced models land.
// Bumped to 13 to retain the maximum streamed output per message/request.
// Version 12 cached only the first valid usage and can undercount output.
// Bumped to 14 to count tool uses streamed in later content-block records of a
// message. Version 13 ignored them and can undercount tools.
// Bumped to 15 for per-transcript stat-keyed entries, including partial-data
// counters and the resolved origin repository, with the pricing provider shared
// by the entire cache.
// Bumped to 16 to retain explicit launch identities for cross-transcript lineage.
// Bumped to 17 so unchanged transcripts gain attested Claude-to-Codex delegations.
// Bumped to 18 because resume arguments now require a non-error correlated result,
// and supported launch wrappers and redirects recover previously omitted attestations.
// Bumped to 19 to reject resume evidence masked by later semicolon commands and
// retain matching native thread evidence when a resumed command ends in error.
// Bumped to 21 to reprice rows after the GPT-5.2/gpt-4.1/o4-mini/Haiku 5.5 pricing update.
// 22: several `cwd` of one clone (subdirectories, worktrees) no longer mark the VCS context partial.
// 23: the project is the checkout root of the launch folder (worktrees and subdirectories fold into
// their repository), `<synthetic>` records no longer count as model attributions or calls, and a
// cleanly parsed transcript without usage is retained as a retirement.
// 24: a retirement needs the parser's explicit empty observation. Version 23 also retired
// transcripts the parser rejected (no timestamped record, malformed or missing usage) and lost
// their rejected usage counts.
// 25: a transcript with a record the parser could not place (a non-object line, an undated
// `user`/`assistant`/untyped record) or a model reply whose `message` is not an object is rejected,
// never observed empty; version 24 entries may hold such a retirement.
// 26: a transcript over the record budget yields a lower-bound row from the records within it,
// with `recordBudgetTruncated` cached; version 25 entries hold no row for such a transcript. The
// same bump adds `unrecognizedRecords` and `unrecognizedTypes` (one bump for both, plan 130).
// 27: one bump for three reasons (plans 157, 153 and 154 land together).
// - Replayed calls (plan 157, ADR 0099): a forked or resumed session's rows exclude the prefix it
//   replays from its origin session; version 26 entries count those calls twice.
// - Launch mode (plan 153, ADR 0110): a root session's row records the launch mode its own first
//   `entrypoint` declares; version 26 entries hold no Claude `launchMode`.
// - Launch evidence (plan 154, ADR 0111): an entry holds the session's `launchEvidence`; an entry
//   without it is not revived, so its transcript is parsed once more.
// 28: one reading for collection and the session detail (plan 146 packet A). Each transcript is
// parsed once, with its `subagents` sidecars (`agent-*.meta.json`): a launch whose result was lost
// names its child through a sidecar's `toolUseId`, the agents a Workflow fan-out's sidecars list no
// longer mark the parent's lineage partial, and the children only a sidecar names are kept apart
// (`sidecarChildSourceSessionIds`) as evidence weaker than a recorded parent or an explicit launch.
// An entry holds the `sidecarFingerprint` its hit is checked against; an entry without it is not revived.
// The same version carries the one collection cache entry contract (plan 146 packet F, which rides 28
// because packets A and F reach the operator together): the file is `{ version, scope, entries }`, the
// scope is the pricing provider, an entry is `{ fingerprint, reading }` and the fingerprint is the
// transcript's size and mtime from the walk's listing. A file in packet A's layout holds no `entries`.
// 29: retires the version 28 entries an earlier build of this branch wrote before GPT-6.2 Sol had a
// price. Claude rows are priced when parsed and the cost is stored in the entry, so such an entry
// holds that model's rows unpriced and would serve them so until something forces a re-parse: the
// transcript's size or mtime, its session's sidecar fingerprint, its resolved origin repository or its
// project root changing, or another pricing provider (the scope every entry shares).
// Reprice cached rows for the December 13 catalog update.
// 31: re-read transcripts that could have lost an exact-limit record at a split CRLF.
const CLAUDE_CACHE_VERSION = 31;
const MAX_DECLARED_CLAUDE_CHILDREN = 512;
const UNRECOGNIZED_TYPE_NAME = /^[a-zA-Z0-9._-]{1,64}$/;
const SIDECAR_FINGERPRINT = /^(?:[0-9a-f]{64})?$/;

/** A stored reading of one transcript, or null when any part of it is invalid (the transcript is then read again). */
const reviveClaudeReading = (value: unknown, provider: ClaudeProvider): ClaudeFileResult | null => {
  if (!isRecord(value)) {
    return null;
  }
  const revived = reviveCollectorRowsResult(value.rows);
  const observations = reviveSkillObservationsResult(value.observations);
  const launchEvidence = value.launchEvidence === null ? null : parseSessionLaunchEvidence(value.launchEvidence);
  const oversizedLines = parseNonNegativeSafeInteger(value.oversizedLines);
  const rejectedMetricRecords = parseNonNegativeSafeInteger(value.rejectedMetricRecords);
  const rejectedObservations = parseNonNegativeSafeInteger(value.rejectedObservations);
  const unrecognizedRecords = parseNonNegativeSafeInteger(value.unrecognizedRecords);
  const { projectRoot, repositoryKey, repositorySourcePath, sidecarFingerprint, sourcePaths, unrecognizedTypes } =
    value;
  if (
    !(
      Array.isArray(sourcePaths) &&
      sourcePaths.length <= MAX_CLAUDE_SOURCE_PATHS &&
      sourcePaths.every((folder: unknown) => typeof folder === 'string' && folder.length > 0) &&
      typeof value.parsedWithoutUsage === 'boolean' &&
      typeof value.recordBudgetTruncated === 'boolean' &&
      (projectRoot === null || typeof projectRoot === 'string') &&
      oversizedLines.ok &&
      rejectedMetricRecords.ok &&
      rejectedObservations.ok &&
      unrecognizedRecords.ok &&
      Array.isArray(unrecognizedTypes) &&
      unrecognizedTypes.length <= MAX_UNRECOGNIZED_CLAUDE_TYPES &&
      unrecognizedTypes.every((name: unknown) => typeof name === 'string' && UNRECOGNIZED_TYPE_NAME.test(name)) &&
      revived.valid &&
      revived.rejectedMetricRecords === 0 &&
      revived.rows.length <= 1 &&
      revived.rows.every((row) => row.provider === provider) &&
      Array.isArray(value.declaredChildSourceSessionIds) &&
      value.declaredChildSourceSessionIds.length <= MAX_DECLARED_CLAUDE_CHILDREN &&
      value.declaredChildSourceSessionIds.every((id: unknown) => typeof id === 'string' && id.length > 0) &&
      Array.isArray(value.sidecarChildSourceSessionIds) &&
      value.sidecarChildSourceSessionIds.length <= MAX_DECLARED_CLAUDE_CHILDREN &&
      value.sidecarChildSourceSessionIds.every((id: unknown) => typeof id === 'string' && id.length > 0) &&
      typeof value.lineageIncomplete === 'boolean' &&
      (value.launchEvidence === null || launchEvidence !== null) &&
      observations.valid &&
      typeof value.observationsTruncated === 'boolean' &&
      (repositoryKey === null || typeof repositoryKey === 'string') &&
      (repositorySourcePath === null || typeof repositorySourcePath === 'string') &&
      typeof sidecarFingerprint === 'string' &&
      SIDECAR_FINGERPRINT.test(sidecarFingerprint)
    )
  ) {
    return null;
  }
  return {
    declaredChildSourceSessionIds: value.declaredChildSourceSessionIds,
    launchEvidence,
    lineageIncomplete: value.lineageIncomplete,
    observations: observations.observations,
    observationsTruncated: value.observationsTruncated,
    oversizedLines: oversizedLines.value,
    parsedWithoutUsage: value.parsedWithoutUsage,
    projectRoot,
    recordBudgetTruncated: value.recordBudgetTruncated,
    rejectedMetricRecords: rejectedMetricRecords.value,
    rejectedObservations: rejectedObservations.value,
    repositoryKey,
    repositorySourcePath,
    rows: revived.rows,
    sidecarChildSourceSessionIds: value.sidecarChildSourceSessionIds,
    sidecarFingerprint,
    sourcePaths,
    unrecognizedRecords: unrecognizedRecords.value,
    unrecognizedTypes,
  };
};

/** The pass's Claude cache, scoped to its pricing provider: an entry written under another provider is a miss. */
export const openClaudeCache = (
  storage: LocalHistoryStorage,
  provider: ClaudeProvider,
): Effect.Effect<CollectionCache<ClaudeFileResult>> =>
  openCollectionCache(storage, {
    fileName: 'claude-cache.json',
    revive: (reading) => reviveClaudeReading(reading, provider),
    scope: provider,
    version: CLAUDE_CACHE_VERSION,
  });

/**
 * A transcript's fingerprint: from the walk's listing of its directory when the walk listed it (no call per
 * file), otherwise from the storage; `null` when it is not a regular file or cannot be inspected.
 */
export const claudeFileFingerprint = (
  walked: WalkedListings,
  filePath: string,
): string | null | Effect.Effect<string | null, never, LocalHistoryStorage> => {
  const listed = walked.entry(filePath);
  if (listed !== undefined) {
    return listed === null ? null : historyFileFingerprint(listed);
  }
  return Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    return yield* storage.readFileMetadata(filePath).pipe(
      Effect.map(historyFileFingerprint),
      Effect.catch(() => Effect.succeed(null)),
    );
  });
};

/** The directory listings one pass's walk made, and a storage that replays them. */
export interface WalkedListings {
  /**
   * A file's entry in the walk's listing of its directory; `null` when that listing does not name it,
   * `undefined` when the walk did not list the directory.
   */
  readonly entry: (filePath: string) => LocalHistoryDirEntry | null | undefined;
  /**
   * A directory as the walk saw it: its entries, `'missing'` when the nearest listed directory above
   * it does not name the next folder down, `undefined` when the walk did not list it.
   */
  readonly listed: (directory: string) => ClaudeSidecarDirectory | undefined;
  /**
   * The pass's storage: a directory the walk listed is not listed again, and a path in a listed
   * directory exists exactly when that listing names it. Everything else goes to the storage.
   */
  readonly storage: LocalHistoryStorage;
}

/**
 * Record the listings a pass's walk makes. The walk lists every session's `subagents` directory, so
 * checking a cached transcript's sidecars lists nothing twice; a sidecar written after the walk is
 * seen by the next pass.
 */
export const recordWalkedListings = (storage: LocalHistoryStorage): WalkedListings => {
  const listings = new Map<string, LocalHistoryDirEntry[]>();
  const names = new Map<string, ReadonlyMap<string, LocalHistoryDirEntry>>();
  const listedNames = (directory: string): ReadonlyMap<string, LocalHistoryDirEntry> | undefined => {
    const listing = listings.get(directory);
    return listing && names.getOrInsertComputed(directory, () => new Map(listing.map((entry) => [entry.name, entry])));
  };
  /**
   * Whether `target` exists by the walk's listings: its listed parent names it, or the nearest listed
   * directory above it lacks the next folder down. `undefined` when the listings cannot tell.
   */
  const namedByListing = (target: string): boolean | undefined => {
    for (
      let child = target, parent = path.dirname(target);
      parent !== child;
      child = parent, parent = path.dirname(parent)
    ) {
      const siblings = listedNames(parent);
      if (siblings) {
        if (!siblings.has(path.basename(child))) {
          return false;
        }
        // A folder its parent names but the walk did not list (not a directory to the walk) is unknown.
        return child === target ? true : undefined;
      }
    }
    return undefined;
  };
  return {
    entry: (filePath) =>
      listedNames(path.dirname(filePath))?.get(path.basename(filePath)) ??
      (listings.has(path.dirname(filePath)) ? null : undefined),
    listed: (directory) => listings.get(directory) ?? (namedByListing(directory) === false ? 'missing' : undefined),
    storage: {
      home: storage.home,
      exists: (filePath) => {
        const named = namedByListing(filePath);
        return named === undefined ? storage.exists(filePath) : Effect.succeed(named);
      },
      openDatabase: (dbPath) => storage.openDatabase(dbPath),
      readConfigText: (filePath, maxBytes) => storage.readConfigText(filePath, maxBytes),
      readDir: (dirPath) => {
        const listing = listings.get(dirPath);
        return listing
          ? Effect.succeed(listing)
          : Effect.map(storage.readDir(dirPath), (entries) => {
              listings.set(dirPath, entries);
              return entries;
            });
      },
      readFileMetadata: (filePath) => storage.readFileMetadata(filePath),
      readLines: (filePath, visit, limits) => storage.readLines(filePath, visit, limits),
      readText: (filePath, maxBytes) => storage.readText(filePath, maxBytes),
      readTextRange: (filePath, offset, maximumBytes) => storage.readTextRange(filePath, offset, maximumBytes),
    },
  };
};
