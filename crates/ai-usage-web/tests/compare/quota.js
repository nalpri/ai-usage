/** The questions about `quota.history`, and the readings that they are about. */
import { asking, refused, separately } from './questions.js';

const history = asking('quota.history');

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PROVIDERS = [
  { key: 'codex', label: 'Codex', mode: 'poll', source: 'codex-app-server' },
  { key: 'claude', label: 'Claude', mode: 'push', source: 'claude-statusline' },
];

const instantOf = (ms) => new Date(ms).toISOString();

/** What the providers said during the last hours, for `importProviderQuotaBatch`. */
export const quotaReadings = ({ now, random }) =>
  Array.from({ length: 90 }, (_, number) => {
    const provider = random.pick(PROVIDERS);
    const usedPercent = random.chance(10) ? null : random.below(101);
    return {
      observation: {
        accountScope: random.pick([null, 'account-a', 'account-b']),
        machineId: random.pick(['machine-a', 'machine-b']),
        machineLabel: random.pick([null, 'Machine A']),
        observedAt: instantOf(now - 9 * HOUR + number * 5 * MINUTE + random.below(MINUTE)),
        plan: random.pick([null, 'pro', 'team']),
        providerGeneratedAt: null,
        providerKey: provider.key,
        providerLabel: provider.label,
        source: { confidence: 'authoritative', key: provider.source, mode: provider.mode },
        state: 'ok',
        windows: random.chance(10)
          ? []
          : [
              {
                blocked: usedPercent === 100,
                group: '5h',
                id: 'primary',
                label: '5 hours',
                limitSeconds: 18_000,
                remainingPercent: usedPercent === null ? null : 100 - usedPercent,
                resetsAt: random.pick([null, instantOf(now + HOUR)]),
                scope: 'global',
                usedPercent,
              },
            ],
      },
    };
  });

export const quotaConversations = ({ store }) => {
  const published = Date.parse(store.generatedAt);
  const last = (hours) => ({ from: instantOf(published - hours * HOUR), to: instantOf(published) });
  const day = last(24);
  return separately([
    history('a day', day),
    history('two hours', last(2)),
    history('nothing that was read', { from: '2020-01-01T00:00:00.000Z', to: '2020-01-02T00:00:00.000Z' }),
    ...[2, 5, 40].map((maximumPoints) => history(`${maximumPoints} points`, { ...day, maximumPoints })),
    history('one provider', { ...day, providerKey: 'claude' }),
    history('one machine', { ...day, machineId: ' machine-b ' }),
    history('a provider that nobody has', { ...day, providerKey: 'unknown' }),
    ...(store.number === 0
      ? refused(history, { ...day, machineId: 'machine-a', maximumPoints: 5, providerKey: 'codex' })
      : []),
  ]);
};
