import type { JsonValue } from '../digest';
import { NO_EFFECTS, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { effectsOfActions, pick, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { codexTool, engineRequest, machineFiles } from './synthetic';

const FIRST = '2026-07-15T10:00:00.000Z';
const SECOND = '2026-07-15T10:13:00.000Z';
const RESETS_AT = '2026-07-15T13:00:00.000Z';
const FEED = { arguments: ['quota', '--stored', '--json'], kind: 'cli' } as const;

const poll = (sequence: number) =>
  ({ kind: 'engine-once', request: engineRequest(sequence, { command: 'collect-fresh-quota' }) }) as const;

const CONVERSATION = {
  arguments: ['app-server', '--stdio'],
  requests: [
    { method: 'initialize', parameters: { capabilities: null, clientInfo: { name: 'ai-usage', version: '0.1.0' } } },
    { method: 'initialized', parameters: null },
    // Asking for a fresh token would sign the person's own tool in again behind their back.
    { method: 'account/read', parameters: { refreshToken: false } },
    { method: 'account/rateLimits/read', parameters: {} },
  ],
  tool: 'codex',
};

/**
 * A quota poll through the provider's own protocol. The provider reports nothing about reset credits, which is not
 * the same as reporting none left.
 */
export const quotaProviderPoll: Scenario = {
  cases: [
    ...sharedCases('quota.provider-poll'),
    {
      expected: [[CONVERSATION], [CONVERSATION]],
      id: 'quota.provider-poll/conversation',
      project: (observation) =>
        ['first', 'second'].map((name) => recordOf(observation, name).calls as unknown as JsonValue),
    },
    {
      expected: [
        {
          first_observed_at: FIRST,
          last_observed_at: SECOND,
          plan: 'pro',
          provider_key: 'codex',
          reset_credits_json: null,
          source_confidence: 'authoritative',
          state: 'ok',
        },
      ],
      id: 'quota.provider-poll/stored-observation',
      project: (observation) =>
        rowsOf(observation, 'store', 'provider_quota_observations').map((row) =>
          pick(row, [
            'first_observed_at',
            'last_observed_at',
            'plan',
            'provider_key',
            'reset_credits_json',
            'source_confidence',
            'state',
          ]),
        ),
    },
    {
      expected: {
        provider: { label: 'Codex', plan: 'pro', resetCreditsAvailable: '<absent>', state: 'ok' },
        window: { label: '5h', limitSeconds: 18_000, remainingPercent: 80, resetsAt: RESETS_AT, usedPercent: 20 },
      },
      id: 'quota.provider-poll/feed',
      project: (observation) => {
        const provider = (valueAt(recordOf(observation, 'feed').result, ['stdout', 'providers', 0]) ?? {}) as Record<
          string,
          JsonValue
        >;
        const window = (valueAt(provider, ['windows', 0]) ?? {}) as Record<string, JsonValue>;
        return {
          provider: pick(provider, ['label', 'plan', 'resetCreditsAvailable', 'state']),
          window: pick(window, ['label', 'limitSeconds', 'remainingPercent', 'resetsAt', 'usedPercent']),
        };
      },
    },
    {
      expected: [NO_EFFECTS],
      id: 'quota.provider-poll/stored-read-effects',
      project: (observation) => effectsOfActions(observation, ['feed']),
    },
  ],
  collects: ['collection.source/codex.usage-limits'],
  fixture: { files: machineFiles, id: 'quota.provider-poll', tools: { codex: codexTool(20, RESETS_AT) }, version: 1 },
  id: 'quota.provider-poll',
  perform: async ({ play }) => {
    await play('first', poll(1), FIRST);
    await play('second', poll(2), SECOND);
    await play('store', { kind: 'store' }, SECOND);
    await play('feed', FEED, SECOND);
  },
  portCases: [
    {
      // An engine publishes once when it starts. A reading asks for nothing more, and is in the next report anyhow.
      expected: { first: { asked: 0, written: 1 }, second: { asked: 0, written: 1 } },
      id: 'quota.provider-poll/reading-publishes-no-report',
      project: (observation) =>
        Object.fromEntries(
          ['first', 'second'].map((name) => {
            const publication = ['stdout', 'status', 'sourceControl', 'publication', 'requestedGeneration'];
            return [
              name,
              {
                asked: valueAt(recordOf(observation, name).result, publication) ?? null,
                written: rowsOf(observation, name, 'served_report_revisions').length,
              },
            ];
          }),
        ),
    },
  ],
};
