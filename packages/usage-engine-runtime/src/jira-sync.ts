import { discoverChangedJiraIssues, JIRA_CHANGE_SEARCH_KEYS } from '@ai-usage/local-collectors/jira-issue-discovery';
import { JIRA_ISSUE_DEFAULTS } from '@ai-usage/local-collectors/jira-issues';
import type { BoundedProcessRunner } from '@ai-usage/local-machine/bounded-process';
import { getCollectionSourceDefinition, type SourceWarning } from '@ai-usage/report-core/source-control';
import {
  MAX_WORK_FACT_QUERY_LIMIT,
  queryJiraSyncState,
  queryLatestJiraIssueObservations,
  recordJiraSyncState,
} from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';

const FULL_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

type JiraSyncState = Parameters<typeof recordJiraSyncState>[0]['state'];

/** The one writer of the Jira sync state: the plan a pass persists first, then the backlog it leaves. */
const writeJiraSyncState = (input: {
  readonly dbPath: string;
  readonly machineId: string;
  readonly state: JiraSyncState;
}) => recordJiraSyncState({ dbPath: input.dbPath, machineId: input.machineId, state: input.state });

/** A successful search and its pending details are committed together before reading details.
 * A restart can repeat work, but cannot skip a change whose details were not stored.
 * `warnings` name what this pass could not do; `notices` name what it did instead of the usual pass
 * (a checkpoint reset): the run states them, but they are no failure and do not hold back its continuation. */
export const prepareJiraSync = (input: {
  readonly dbPath: string;
  readonly machineId: string;
  readonly candidates: readonly string[];
  readonly now: Date;
  readonly completeCandidates: boolean;
  readonly run?: BoundedProcessRunner;
  readonly signal?: AbortSignal;
}) =>
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  Effect.gen(function* () {
    const stored = yield* queryJiraSyncState(input).pipe(
      Effect.catch((error) =>
        error.reason === 'store-missing' ? Effect.succeed({ kind: 'absent' as const }) : Effect.fail(error),
      ),
    );
    // An unreadable checkpoint is replaced by a full check below, never left to fail every run.
    const previous = stored.kind === 'present' ? stored.state : null;
    const allCandidates = [
      ...new Set([
        ...(previous?.pendingKeys.filter((key) => !input.completeCandidates || input.candidates.includes(key)) ?? []),
        ...input.candidates,
        ...(input.completeCandidates ? [] : (previous?.knownKeys ?? [])),
      ]),
    ];
    const candidates = allCandidates.slice(0, MAX_WORK_FACT_QUERY_LIMIT);
    const latest =
      previous === null || candidates.length === 0
        ? { items: [] }
        : yield* queryLatestJiraIssueObservations({
            dbPath: input.dbPath,
            machineId: input.machineId,
            keys: candidates,
            limit: MAX_WORK_FACT_QUERY_LIMIT,
          });
    const settled = new Set(
      latest.items
        .filter((item) => item.latest.outcome === 'observed' || item.latest.outcome === 'not-found')
        .map((item) => item.latest.key),
    );
    const missing = candidates.filter((key) => !(settled.has(key) && previous?.knownKeys.includes(key)));
    const failedKeys = new Set(
      latest.items.filter((item) => !settled.has(item.latest.key)).map((item) => item.latest.key),
    );
    const unattempted = previous?.pendingKeys.filter((key) => !failedKeys.has(key)) ?? [];

    const warnings: SourceWarning[] = [];
    const notices: SourceWarning[] =
      stored.kind === 'unreadable'
        ? [
            {
              code: 'jira-checkpoint-reset',
              message:
                'The stored Jira synchronization checkpoint could not be read; a full check runs and replaces it.',
            },
          ]
        : [];
    if (allCandidates.length > candidates.length) {
      warnings.push({
        code: 'jira-scope-truncated',
        message: 'Jira synchronization scope exceeds 500 tickets; additional tickets may be omitted.',
      });
    }
    let state = previous;
    if (
      previous &&
      previous.pendingKeys.length > 0 &&
      input.now.getTime() >= Date.parse(previous.checkedThrough) &&
      input.now.getTime() - Date.parse(previous.checkedThrough) < getCollectionSourceDefinition('jira.issues').cadenceMs
    ) {
      state = {
        ...previous,
        knownKeys: candidates,
        pendingKeys: [...new Set([...previous.pendingKeys, ...missing])].filter((key) => candidates.includes(key)),
      };
    } else {
      const now = input.now.toISOString();
      const full =
        previous === null ||
        input.now.getTime() < Date.parse(previous.checkedThrough) ||
        input.now.getTime() < Date.parse(previous.fullScanAt) ||
        input.now.getTime() - Date.parse(previous.fullScanAt) >= FULL_CHECK_INTERVAL_MS;
      const changed: string[] = [];
      let changeSearchIncomplete = false;
      if (!full) {
        for (let start = 0; start < candidates.length; start += JIRA_CHANGE_SEARCH_KEYS) {
          const result = yield* discoverChangedJiraIssues({
            keys: candidates.slice(start, start + JIRA_CHANGE_SEARCH_KEYS),
            since: previous.checkedThrough,
            now: input.now,
            ...(input.run ? { run: input.run } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
          });
          if (result.outcome !== 'observed' || result.truncated) {
            changeSearchIncomplete = true;
            warnings.push({
              code: `jira-changes-${result.truncated ? 'truncated' : result.outcome}`,
              message:
                result.outcomeMessage ?? 'Jira change search was incomplete; the last complete checkpoint is retained.',
            });
            break;
          }
          changed.push(...result.keys);
        }
      }
      state = {
        knownKeys: candidates,
        checkedThrough: changeSearchIncomplete ? (previous?.checkedThrough ?? now) : now,
        fullScanAt: full ? now : (previous?.fullScanAt ?? now),
        pendingKeys: [
          ...new Set([
            ...(full ? candidates : unattempted),
            ...changed.filter((key) => !failedKeys.has(key)),
            ...missing.filter((key) => !failedKeys.has(key)),
            ...(previous?.pendingKeys ?? []),
            ...changed,
            ...missing,
          ]),
        ].filter((key) => candidates.includes(key)),
      };
    }
    // Persist before a detail read: even a killed run resumes this exact backlog.
    yield* writeJiraSyncState({ dbPath: input.dbPath, machineId: input.machineId, state });
    return { state, keys: state.pendingKeys.slice(0, JIRA_ISSUE_DEFAULTS.maxKeys), notices, warnings };
  });

/**
 * After a pass's detail reads: the state `prepareJiraSync` planned, with the keys the pass leaves
 * pending, so the next pass resumes from what this one did not complete.
 */
export const settleJiraSync = (input: {
  readonly dbPath: string;
  readonly machineId: string;
  readonly pendingKeys: readonly string[];
  readonly state: JiraSyncState;
}) =>
  writeJiraSyncState({
    dbPath: input.dbPath,
    machineId: input.machineId,
    state: { ...input.state, pendingKeys: input.pendingKeys },
  });
