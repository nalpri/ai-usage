import type { JsonValue } from '../digest';
import { quotaProviderPoll } from '../scenarios/quota-provider-poll';
import { quotaTwoAccounts } from '../scenarios/quota-two-accounts';
import { quotaWindowCoverage } from '../scenarios/quota-window-coverage';
import { CODEX_MUTATIONS } from './codex';
import type { Mutation } from './mutation';

const WRITER = 'packages/usage-store/src/provider-quota-store.ts';
const OBSERVATION = 'packages/report-core/src/provider-quota.ts';
const STATUS = 'packages/report-core/src/provider-status.ts';

/** The challenge of plan 163: four points and four percentages stay, one confirmation time is lost. */
const withoutLastConfirmation = (answer: JsonValue): JsonValue => {
  const altered = structuredClone(answer) as unknown as {
    answers: { value: { points: { firstObservedAt: string; lastObservedAt: string }[] } }[];
  };
  const [point] = altered.answers[0]?.value.points ?? [];
  if (point === undefined) {
    throw new Error('The history has no point to alter.');
  }
  point.lastObservedAt = point.firstObservedAt;
  return altered as unknown as JsonValue;
};

export const QUOTA_MUTATIONS: readonly Mutation[] = [
  {
    fault: { action: 'history', change: withoutLastConfirmation, kind: 'answer' },
    id: 'answer-loses-last-confirmation',
    invariants: ['history', 'graph'],
    parity: { 'parity.result': ['history', 'plot'] },
    scenario: quotaWindowCoverage,
  },
  {
    fault: {
      file: WRITER,
      from: 'if (Date.parse(observation.observedAt) > Date.parse(latest.last_observed_at)) {',
      kind: 'source',
      to: 'if (Date.parse(observation.observedAt) < Date.parse(latest.last_observed_at)) {',
    },
    id: 'writer-loses-last-confirmation',
    invariants: ['stored-rows', 'history', 'graph'],
    parity: { 'parity.result': ['history', 'plot'], 'parity.stored': ['import', 'store'] },
    scenario: quotaWindowCoverage,
  },
  {
    fault: {
      file: WRITER,
      from: 'elapsedSinceFirst < 30 * 60 * 1000',
      kind: 'source',
      to: 'elapsedSinceFirst < 60 * 60 * 1000',
    },
    id: 'writer-keeps-a-row-for-an-hour',
    invariants: ['import', 'stored-rows', 'history', 'graph'],
    parity: { 'parity.result': ['import', 'history', 'plot'], 'parity.stored': ['import', 'store'] },
    scenario: quotaWindowCoverage,
  },
  {
    fault: { file: WRITER, from: 'result.unchanged++;', kind: 'source', to: 'result.coalesced++;' },
    id: 'replayed-key-counts-as-new',
    invariants: ['replayed-keys'],
    parity: { 'parity.result': ['replay'], 'parity.stored': ['replay'] },
    scenario: quotaWindowCoverage,
  },
  {
    fault: {
      file: STATUS,
      from: 'ageMs > LIVE_PROVIDER_STATUS_MAX_AGE_MS ?',
      kind: 'source',
      to: 'ageMs >= LIVE_PROVIDER_STATUS_MAX_AGE_MS ?',
    },
    id: 'feed-stale-one-millisecond-early',
    invariants: ['feed-at-fifteen-minutes'],
    parity: { 'parity.result': ['feed-at-fifteen-minutes'] },
    scenario: quotaWindowCoverage,
  },
  {
    fault: {
      action: 'feed-at-fifteen-minutes',
      kind: 'excess',
      program: `const { Database } = require('bun:sqlite');
        const store = new Database(process.env.HOME + '/.config/ai-usage/usage-store.sqlite');
        store.run("UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'");
        store.close();`,
    },
    id: 'stored-read-writes-a-row',
    invariants: ['stored-read-effects'],
    parity: { 'parity.stored': ['feed-at-fifteen-minutes'] },
    scenario: quotaWindowCoverage,
  },
  {
    fault: {
      action: 'feed-at-fifteen-minutes',
      change: () => ({ arguments: ['quota', '--json'], kind: 'cli' }),
      kind: 'confusion',
    },
    id: 'stored-read-contacts-the-engine',
    invariants: ['feed-at-fifteen-minutes', 'feed-one-millisecond-later', 'stored-read-effects'],
    parity: {
      'parity.calls': ['feed-at-fifteen-minutes'],
      'parity.result': ['feed-at-fifteen-minutes', 'feed-one-millisecond-later'],
      'parity.stored': ['feed-at-fifteen-minutes'],
    },
    scenario: quotaWindowCoverage,
  },
  {
    fault: {
      file: WRITER,
      from: 'WHERE provider_key = ? AND machine_id = ? AND account_scope IS ? AND source_key = ?\n        ORDER BY first_observed_at DESC, id DESC',
      kind: 'source',
      to: 'WHERE provider_key = ? AND machine_id = ? AND (account_scope IS ? OR 1) AND source_key = ?\n        ORDER BY first_observed_at DESC, id DESC',
    },
    id: 'writer-merges-two-accounts',
    invariants: ['stored-rows', 'history', 'feed'],
    parity: { 'parity.result': ['import', 'history', 'feed'], 'parity.stored': ['import', 'store'] },
    scenario: quotaTwoAccounts,
  },
  {
    // The next poll writes the right instant over it. Only a reading between the two can tell.
    fault: {
      action: 'first',
      kind: 'excess',
      program: `const { Database } = require('bun:sqlite');
        const store = new Database(process.env.HOME + '/.config/ai-usage/usage-store.sqlite');
        store.run("UPDATE provider_quota_observations SET last_observed_at = strftime('%Y-%m-%dT%H:%M:%fZ', last_observed_at, '+1 second')");
        store.close();`,
    },
    id: 'poll-stores-another-instant-until-the-next',
    invariants: [],
    parity: { 'parity.stored': ['first'] },
    scenario: quotaProviderPoll,
  },
  {
    fault: {
      file: OBSERVATION,
      from: 'const codexResetCreditSummary = (value: unknown): typeof ResetCreditSummary.Type | null => {\n  if (!isRecord(value)) {\n    return null;',
      kind: 'source',
      to: 'const codexResetCreditSummary = (value: unknown): typeof ResetCreditSummary.Type | null => {\n  if (!isRecord(value)) {\n    return { availableCount: 0, credits: null };',
    },
    id: 'unknown-credits-become-zero',
    invariants: ['stored-observation', 'feed'],
    parity: { 'parity.result': ['feed'], 'parity.stored': ['first', 'second', 'store'] },
    scenario: quotaProviderPoll,
  },
  // The rollouts that Codex writes are read for its quotas as they are for its Sessions.
  ...CODEX_MUTATIONS,
];
