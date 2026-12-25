/**
 * Writes the golden files of this directory from the TypeScript code: `bun crates/ai-usage-store/tests/golden/make.js`.
 * Synthetic data only. It opens no store.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const { parseProviderQuotaObservation, providerQuotaObservationFingerprintInput } = await import(
  path.join(root, 'packages/report-core/src/provider-quota.ts')
);
const { stableUsageJson } = await import(path.join(root, 'packages/report-core/src/merge-bundle.ts'));

const write = (name, value) => Bun.write(path.join(import.meta.dir, name), `${JSON.stringify(value, null, 2)}\n`);
const digest = (text) => createHash('sha256').update(text).digest('hex');

const TEXTS = [
  'null',
  'true',
  '[]',
  '{}',
  '[1.0, 3e1, -0, -0.0, 0.1, 1e21, 1e20, 123456789012345680000, 1e-6, 1e-7, 5e-324, 1.7976931348623157e308]',
  '[9007199254740993, 12345678901234567890, 0.30000000000000004, 100, 33.333333333333336, 4.35]',
  '{"b": 1, "a": {"d": 2, "c": [3, {"f": 4, "e": 5}]}}',
  '{"10": 1, "b": 2, "9": 3, "a": 4, "01": 5, "-1": 6, "1.5": 7, "4294967294": 8, "4294967295": 9, "0": 10}',
  '{"é": 1, "z": 2, "Z": 3, "_": 4, "": 5, "😀": 6, "ｚ": 7, "\\ue000": 8}',
  '{"a": 1, "b": 2, "a": 3}',
  '{"toString": 1, "constructor": 2}',
  '{"b": {"__proto__": {"c": 1}, "a": 1}, "__proto__": 1, "a": 2, "c": [{"__proto__": null}]}',
  '{"a": 1e400, "b": [-1e400, 1e-400]}',
  '"\\u0000\\u0001\\b\\t\\n\\u000b\\f\\r\\u001f \\"\\\\\\/\\u007f\\u0080\\u2028\\u2029\\ufeff😀"',
];

/** What `JSON.parse` read, and what it is written back as. */
const jsonTexts = () =>
  TEXTS.map((text) => {
    const value = JSON.parse(text);
    const canonical = stableUsageJson(value);
    return { canonical, digest: digest(canonical), stringified: JSON.stringify(value), text };
  });

const NAMES = [
  ...['codex:primary', 'codex:secondary', 'codex:Primary', 'codex-primary', 'codex_primary', 'codex primary', 'codex'],
  ...['weekly', 'weekly-opus', 'weekly_opus', 'weeklyOpus', 'WEEKLY', 'Weekly', 'week', '5h', '10h', '1h', '7d', '07d'],
  ...['a', 'A', 'á', 'à', 'Á', 'a\u0301', 'ä', 'b', 'B', 'z', 'Z', 'æ', 'ae', 'ø', 'o', 'ß', 'ss', 'ñ', 'n', 'ç', 'c'],
  ...['', ' ', '  a', '-', '_', ',', ';', ':', '!', '?', '.', "'", '"', '(', '[', '{', '@', '*', '/', '\\', '&', '#'],
  ...['%', '`', '^', '+', '<', '=', '>', '|', '~', '$', '€', '0', '1', '9', '١', '日本', '中文', 'あ', 'ア', 'я', 'Я'],
  ...['а', 'α', 'Ω', 'א', 'ع', '한국', '😀', '\u0000', '\u0007', '\u00ad', '\u200b', 'a\u0000b', 'ab', '…', '—'],
  ...['github.com/a/b', 'github.com/a-b', 'github.com/a/B', 'macbook', 'MacBook Pro', 'macbook-pro', 'MacBook'],
];

/** Every name against every other one: `-`, `0` or `+` for each, a row per name. */
const textOrder = () => {
  const sign = (order) => (order < 0 ? '-' : '+');
  const compare = (left, right) => {
    const order = left.localeCompare(right);
    return order === 0 ? '0' : sign(order);
  };
  return { names: NAMES, order: NAMES.map((left) => NAMES.map((right) => compare(left, right)).join('')) };
};

const window = (change = {}) => ({
  blocked: false,
  group: null,
  id: 'codex:primary',
  label: '5h',
  limitSeconds: 18_000,
  remainingPercent: 80,
  resetsAt: '2026-07-15T13:00:00.000Z',
  scope: 'global',
  usedPercent: 20,
  ...change,
});
const observation = (change = {}) => ({
  accountScope: 'account-a',
  machineId: 'machine-one',
  machineLabel: 'Machine one',
  observedAt: '2026-07-15T10:00:00.000Z',
  plan: 'pro',
  providerGeneratedAt: null,
  providerKey: 'codex',
  providerLabel: 'Codex',
  source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
  state: 'ok',
  windows: [window()],
  ...change,
});
const without = (key, value = observation()) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
const windows = (...changes) => observation({ windows: changes.map(window) });
const source = (change) => observation({ source: { ...observation().source, ...change } });
const credit = (change = {}) => ({
  expiresAt: '2026-08-01T00:00:00.000Z',
  grantedAt: null,
  status: 'available',
  ...change,
});
const credits = (availableCount, list) => observation({ resetCreditSummary: { availableCount, credits: list } });

const OBSERVATIONS = [
  observation(),
  ...Object.keys(observation()).map((key) => without(key)),
  ...Object.keys(observation()).map((key) => observation({ [key]: null })),
  ...Object.keys(observation()).map((key) => observation({ [key]: 1 })),
  ...['machineId', 'providerKey', 'providerLabel', 'accountScope', 'plan', 'machineLabel'].flatMap((key) =>
    ['', ' \t', '\u00a0\ufeff', '\u0085', '\u180e', ' padded '].map((text) => observation({ [key]: text })),
  ),
  observation({ surprise: 1 }),
  null,
  [],
  'text',
  ...[
    '2026-07-15T10:00:00Z',
    '2026-07-15T10:00:00.0000Z',
    '2026-07-15 10:00:00.000Z',
    '2026-07-15T12:00:00.000+02:00',
  ].map((observedAt) => observation({ observedAt })),
  ...[
    '2026-02-29T00:00:00.000Z',
    '2028-02-29T00:00:00.000Z',
    '2026-07-15T10:00:60.000Z',
    '2026-07-15T24:00:00.000Z',
  ].map((observedAt) => observation({ observedAt })),
  ...['0000-01-01T00:00:00.000Z', '1969-12-31T23:59:59.999Z', '9999-12-31T23:59:59.999Z', '', 'now'].map((observedAt) =>
    observation({ observedAt }),
  ),
  ...['+010000-01-01T00:00:00.000Z', '-000001-12-31T23:59:59.999Z', '+002026-07-15T10:00:00.000Z'].flatMap((at) => [
    observation({ observedAt: at, providerGeneratedAt: at }),
    windows({ resetsAt: at }),
  ]),
  observation({ providerGeneratedAt: '2026-07-15T09:59:59.123Z' }),
  observation({ providerGeneratedAt: '2026-07-15T09:59:59Z' }),
  ...['partial', 'auth-required', 'unsupported', 'stale', 'error', 'OK', 'toString'].map((state) =>
    observation({ state }),
  ),
  ...['derived', 'historical', 'certain'].map((confidence) => source({ confidence })),
  ...['push', 'backfill', 'pull'].map((mode) => source({ mode })),
  source({ key: ' ' }),
  source({ surprise: 1 }),
  observation({ source: 'codex' }),
  observation({ windows: {} }),
  observation({ windows: [] }),
  observation({ windows: [null] }),
  ...Object.keys(window()).map((key) => observation({ windows: [without(key, window())] })),
  ...Object.keys(window()).map((key) => windows({ [key]: null })),
  windows({ surprise: 1 }),
  windows({ blocked: true, group: 'weekly', limitSeconds: 0.5, remainingPercent: 0, scope: 'model', usedPercent: 100 }),
  ...[-0, 0, 100, 33.333_333_333_333_336, 1e-7, -0.1, 100.1, '20'].map((usedPercent) => windows({ usedPercent })),
  ...[0, -1, 604_800, 1e21, '18000'].map((limitSeconds) => windows({ limitSeconds })),
  ...['provider', 'unknown', 'account', 'constructor'].map((scope) => windows({ scope })),
  windows({ group: '' }),
  ...['2026-07-15T13:00:00Z', '2026-07-15T13:00:00.5+02:00', '2026-07-15T13:00:00.123456789-23:59'].map((resetsAt) =>
    windows({ resetsAt }),
  ),
  ...['2026-07-15T13:00:00', '2026-07-15T13:00:00.Z', '2026-07-15T13:00:00+24:00', '2026-07-15T13:00:00+0200'].map(
    (resetsAt) => windows({ resetsAt }),
  ),
  ...['2026-13-15T13:00:00Z', '2026-06-31T13:00:00Z', '2026-07-15t13:00:00z', '2026-07-15T13:60:00Z', 'é026-07-15'].map(
    (resetsAt) => windows({ resetsAt }),
  ),
  windows({}, {}),
  windows(
    { id: 'weekly' },
    { id: 'Weekly' },
    { id: 'codex:primary' },
    { id: 'codex-primary' },
    { id: '10' },
    { id: '9' },
  ),
  windows({ id: 'e\u0301', label: 'one' }, { id: '\u00e9', label: 'two' }),
  windows({ id: '\u00e9', label: 'two' }, { id: 'e\u0301', label: 'one' }),
  credits(0, null),
  credits(0, []),
  credits(3, [credit(), credit({ expiresAt: null, grantedAt: '2026-07-01T00:00:00.000Z', status: 'redeemed' })]),
  observation({
    resetCreditSummary: { credits: [{ status: 'unknown', grantedAt: null, expiresAt: null }], availableCount: 1 },
  }),
  ...[-1, 1.5, 2 ** 53, 2 ** 53 - 1, null, '1'].map((count) => credits(count, null)),
  credits(1, [credit({ status: 'lost' })]),
  credits(1, [credit({ surprise: 1 })]),
  credits(1, [credit({ expiresAt: '2026-08-01T00:00:00Z' })]),
  // An observation may be from before the year 0, and a credit may not: its instants have at most 24 characters.
  observation({ observedAt: '-000001-07-15T10:00:00.000Z' }),
  credits(1, [credit({ expiresAt: '-000001-07-15T10:00:00.000Z' })]),
  credits(1, [credit({ grantedAt: '-000001-07-15T10:00:00.000Z' })]),
  credits(1, [without('grantedAt', credit())]),
  credits(
    64,
    Array.from({ length: 64 }, () => credit()),
  ),
  credits(
    65,
    Array.from({ length: 65 }, () => credit()),
  ),
  observation({ resetCreditSummary: { availableCount: 1 } }),
  observation({ resetCreditSummary: { availableCount: 1, credits: null, surprise: 1 } }),
  // Texts that were cut inside of a character.
  observation({ plan: 'cut \ud83d' }),
  observation({ windows: [window({ id: '\udc00', label: 'cut \ud83d', group: '\ud83d\ude00 \ud83d' })] }),
];
const CUT = /\\u[Dd][89a-fA-F]/;

/** Each value as a source could hand it over, with the text that is hashed, or null when it is refused. */
const quotaObservations = () =>
  OBSERVATIONS.map((candidate) => {
    const text = JSON.stringify(candidate);
    const value = JSON.parse(text);
    // Not every reader of JSON takes a text that was cut.
    const given = CUT.test(text) ? { text } : { value };
    const parsed = parseProviderQuotaObservation(value);
    if (parsed === null) {
      return { fingerprint: null, ...given };
    }
    const fingerprint = digest(providerQuotaObservationFingerprintInput(parsed));
    const summary = parsed.resetCreditSummary;
    return {
      fingerprint,
      resetCredits: summary === undefined ? null : JSON.stringify(summary),
      ...given,
      windows: parsed.windows.length,
    };
  });

await write('json-texts.json', jsonTexts());
await write('text-order.json', textOrder());
await Bun.write(
  path.join(import.meta.dir, 'quota-observations.json'),
  `[\n${quotaObservations()
    .map((line) => JSON.stringify(line))
    .join(',\n')}\n]\n`,
);
