import type { ProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';

const MINUTE_MS = 60 * 1000;
const FIVE_HOURS = 5 * 60;
const WEEK = 7 * 24 * 60;
/** Before the run, in minutes, as every time here. */
const FIRST_READING = 6 * 24 * 60;
/** The weekly allowance of the first Codex account came back then. */
const WEEKLY_RESET = 4 * 24 * 60;
/** Close enough for the page to see one uninterrupted line, which its forecast needs. */
const READING_INTERVAL = 20;

type Window = ProviderQuotaObservation['windows'][number];

const windowOf = (group: '5h' | 'weekly', usedPercent: number, resetsAt: string): Window => ({
  blocked: usedPercent === 100,
  group,
  id: group === '5h' ? 'primary' : 'secondary',
  label: group === '5h' ? '5 hours' : 'Weekly',
  limitSeconds: (group === '5h' ? FIVE_HOURS : WEEK) * 60,
  remainingPercent: 100 - usedPercent,
  resetsAt,
  scope: 'global',
  usedPercent,
});

/**
 * Two providers and two machines, up to `now`: Codex on each machine with an account of its own, and Claude on the first.
 * The first Codex account reached 90 % of a week that ended, and is at 48 % of the next, which has three days left.
 */
export const staticQuotaReadings = (now: Date): readonly ProviderQuotaObservation[] => {
  const at = (minutesAgo: number): string => new Date(now.getTime() - minutesAgo * MINUTE_MS).toISOString();
  const endOfWeek = at(WEEKLY_RESET - WEEK);

  const readingsAt = (minutesAgo: number): readonly ProviderQuotaObservation[] => {
    const isBeforeReset = minutesAgo > WEEKLY_RESET;
    const intoFiveHours = (FIRST_READING - minutesAgo) % FIVE_HOURS;
    const first: ProviderQuotaObservation = {
      accountScope: 'account-one',
      machineId: 'machine-one',
      machineLabel: 'Machine one',
      observedAt: at(minutesAgo),
      plan: 'pro',
      providerGeneratedAt: null,
      providerKey: 'codex',
      providerLabel: 'Codex',
      resetCreditSummary: {
        availableCount: 2,
        credits: [{ expiresAt: at(-30 * 24 * 60), grantedAt: null, status: 'available' }],
      },
      source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
      state: 'ok',
      windows: [
        windowOf('5h', 5 + intoFiveHours / 5, at(minutesAgo - FIVE_HOURS + intoFiveHours)),
        isBeforeReset
          ? windowOf('weekly', 90 - (minutesAgo - WEEKLY_RESET - READING_INTERVAL) / 60, at(WEEKLY_RESET))
          : windowOf('weekly', (WEEKLY_RESET - minutesAgo) / 120, endOfWeek),
      ],
    };
    const { resetCreditSummary: _ofTheFirst, ...others } = first;
    return [
      first,
      {
        ...others,
        accountScope: 'account-two',
        machineId: 'machine-two',
        machineLabel: 'Machine two',
        windows: [windowOf('weekly', 71, endOfWeek)],
      },
      {
        ...others,
        accountScope: 'account-three',
        providerKey: 'claude',
        providerLabel: 'Claude',
        source: { confidence: 'authoritative', key: 'claude-usage', mode: 'poll' },
        windows: [windowOf('weekly', 30, endOfWeek)],
      },
    ];
  };

  const count = FIRST_READING / READING_INTERVAL + 1;
  return Array.from({ length: count }, (_, index) => FIRST_READING - index * READING_INTERVAL).flatMap(readingsAt);
};
