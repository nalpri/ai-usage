/**
 * Cases of the provider quota history procedure's input and output schemas (plan 148, packet E2), run
 * through the Standard Schema seam oRPC calls. An outcome is `accepted <digest>` (the digest of the exact
 * value, key order, `undefined` keys and holes included) or `refused <issues>` (the whole issue list, path
 * and message: oRPC answers a refused input with it).
 */
import { MAX_OVERVIEW_REFRESH_BYTES } from '@ai-usage/report-core/report-budgets';
import { reportContract } from './report';
import { type StandardSchemaLike, standardOutcome } from './test-fixtures/standard-schema';

type Json = Record<string, unknown>;
type Case = readonly [name: string, value: unknown];

const AT = '2026-07-01T10:00:00.000Z';
const LATER = '2026-07-01T12:00:00.000Z';
const FINGERPRINT = 'a'.repeat(16);

const describeValue = (value: unknown): string => {
  if (value === undefined) {
    return 'undefined';
  }
  if (typeof value === 'number') {
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      items.push(Object.hasOwn(value, index) ? describeValue(value[index]) : '<hole>');
    }
    return `[${items.join(',')}]`;
  }
  const record = value as Json;
  return `{${Object.keys(record)
    .map((key) => `${JSON.stringify(key)}:${describeValue(record[key])}`)
    .join(',')}}`;
};

/** Key order aside, as the contract compares answers: keys are sorted before the digest. */
const sortedKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    const copy: unknown[] = new Array(value.length);
    for (let index = 0; index < value.length; index += 1) {
      if (Object.hasOwn(value, index)) {
        copy[index] = sortedKeys(value[index]);
      }
    }
    return copy;
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Json;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, sortedKeys(record[key])]),
    );
  }
  return value;
};

/** The digest of an accepted value's text; the test passes it in (`node:crypto` stays out of package code). */
export type OutcomeDigest = (text: string) => string;

const outcomeOf = (digest: OutcomeDigest, schema: StandardSchemaLike, value: unknown): string => {
  const outcome = standardOutcome(schema, value);
  if (outcome.ok) {
    return `accepted ${digest(describeValue(sortedKeys(outcome.value)))}`;
  }
  return `refused ${JSON.stringify(outcome.issues)}`;
};

const request: Json = { from: AT, machineId: 'machine-a', maximumPoints: 500, providerKey: 'codex', to: LATER };

const requestCases = (): Case[] => {
  const with_ = (overrides: Json): Json => ({ ...request, ...overrides });
  const without = (...keys: string[]): Json =>
    Object.fromEntries(Object.entries(request).filter(([key]) => !keys.includes(key)));
  return [
    ['valid', request],
    ['only the range', without('machineId', 'maximumPoints', 'providerKey')],
    ['maximumPoints absent', without('maximumPoints')],
    ['maximumPoints undefined', with_({ maximumPoints: undefined })],
    ['maximumPoints null', with_({ maximumPoints: null })],
    ['maximumPoints at 2', with_({ maximumPoints: 2 })],
    ['maximumPoints at 1', with_({ maximumPoints: 1 })],
    ['maximumPoints at 5000', with_({ maximumPoints: 5000 })],
    ['maximumPoints at 5001', with_({ maximumPoints: 5001 })],
    ['maximumPoints fractional', with_({ maximumPoints: 2.5 })],
    ['maximumPoints -0', with_({ maximumPoints: -0 })],
    ['maximumPoints as text', with_({ maximumPoints: '500' })],
    ['machineId padded', with_({ machineId: ' machine-a ' })],
    ['machineId blank', with_({ machineId: ' ' })],
    ['machineId undefined', with_({ machineId: undefined })],
    ['providerKey padded', with_({ providerKey: '\tcodex\n' })],
    ['providerKey empty', with_({ providerKey: '' })],
    ['from equal to', with_({ to: AT })],
    ['from after to', with_({ from: LATER, to: AT })],
    ['from without milliseconds', with_({ from: '2026-07-01T10:00:00Z' })],
    ['to with an offset', with_({ to: '2026-07-01T14:00:00+02:00' })],
    ['from absent', without('from')],
    ['to as a Date', with_({ to: new Date(LATER) })],
    ['an unknown key', with_({ machine: 'machine-a' })],
    ['an own __proto__ key', JSON.parse(`{"__proto__":{},${JSON.stringify(request).slice(1)}`)],
    ['a class instance', Object.assign(Object.create({ inherited: 1 }), request)],
    ['a list', [request]],
    ['null', null],
    ['a string', 'request'],
  ];
};

const window: Json = {
  blocked: false,
  group: '5h',
  id: 'primary',
  label: '5h',
  limitSeconds: 18_000,
  remainingPercent: 60,
  resetsAt: LATER,
  scope: 'provider',
  usedPercent: 40,
};

const point = (overrides: Json = {}): Json => ({
  accountScope: FINGERPRINT,
  blocked: false,
  firstObservedAt: AT,
  group: '5h',
  lastObservedAt: LATER,
  limitSeconds: 18_000,
  machineId: 'machine-a',
  machineLabel: 'Machine A',
  providerKey: 'codex',
  providerLabel: 'Codex',
  resetAt: LATER,
  source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
  usedPercent: 40,
  windowId: 'primary',
  windowLabel: '5h',
  ...overrides,
});

const coverage: Json = {
  accountScope: null,
  firstObservedAt: AT,
  largestGapMs: 0,
  lastObservedAt: LATER,
  machineId: 'machine-a',
  pointCount: 2,
  providerKey: 'codex',
  sourceConfidence: 'authoritative',
  sourceKey: 'codex-app-server',
  windowId: 'primary',
};

const latest: Json = {
  generatedAt: LATER,
  key: `codex:${FINGERPRINT}`,
  label: 'Codex',
  machineId: 'machine-a',
  plan: 'pro',
  source: 'live-api',
  state: 'ok',
  windows: [window],
};

const result: Json = {
  coverage: [coverage],
  generatedAt: LATER,
  latest: [latest],
  points: [point(), point({ accountScope: null, group: null, limitSeconds: null, resetAt: null, usedPercent: null })],
  skipped: 0,
  truncated: false,
};

const textEncoder = new TextEncoder();
const byteLength = (value: unknown): number => textEncoder.encode(JSON.stringify(value)).byteLength;

/** A result whose one point label is padded so the whole serializes to exactly `bytes` UTF-8 bytes. */
const resultOfBytes = (bytes: number): Json => {
  const build = (padding: string): Json => ({ ...result, points: [point({ windowLabel: `5h${padding}` })] });
  return build('p'.repeat(bytes - byteLength(build(''))));
};

const resultCases = (): Case[] => {
  const with_ = (overrides: Json): Json => ({ ...result, ...overrides });
  return [
    ['valid', result],
    ['empty', with_({ coverage: [], latest: [], points: [] })],
    ['truncated with skipped rows', with_({ skipped: 3, truncated: true })],
    ['skipped -1', with_({ skipped: -1 })],
    ['skipped fractional', with_({ skipped: 1.5 })],
    ['skipped unsafe', with_({ skipped: 2 ** 53 })],
    ['a point over 100 percent', with_({ points: [point({ usedPercent: 101 })] })],
    ['a point with NaN percent', with_({ points: [point({ usedPercent: Number.NaN })] })],
    ['a point with an unknown key', with_({ points: [point({ raw: true })] })],
    ['a point with a blank window label', with_({ points: [point({ windowLabel: ' ' })] })],
    ['a point as a class instance', with_({ points: [Object.assign(Object.create({ inherited: 1 }), point())] })],
    ['a point with a Date', with_({ points: [point({ firstObservedAt: new Date(AT) })] })],
    [
      'a point with an accessor',
      with_({ points: [Object.defineProperty(point(), 'blocked', { enumerable: true, get: () => false })] }),
    ],
    ['points with a hole', with_({ points: Object.assign(new Array(3), { 0: point(), 2: point() }) })],
    ['coverage with a fractional count', with_({ coverage: [{ ...coverage, pointCount: 1.5 }] })],
    // A vocabulary field whose text cannot be read: one issue, as the hand parser bridge answered.
    [
      'coverage with an unreadable source confidence',
      with_({ coverage: [{ ...coverage, sourceConfidence: { toString: 'x' } }] }),
    ],
    [
      'a point with an unreadable source confidence',
      with_({ points: [point({ source: { confidence: { toString: null }, key: 'k', mode: 'poll' } })] }),
    ],
    ['coverage with a gap of Infinity', with_({ coverage: [{ ...coverage, largestGapMs: Number.POSITIVE_INFINITY }] })],
    ['latest without a window list', with_({ latest: [{ ...latest, windows: undefined }] })],
    ['latest with an unknown key', with_({ latest: [{ ...latest, raw: 1 }] })],
    ['generatedAt non-canonical', with_({ generatedAt: '2026-07-01T12:00:00Z' })],
    ['truncated absent', Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'truncated'))],
    ['an unknown key', with_({ credential: 'x' })],
    ['at the byte bound', resultOfBytes(MAX_OVERVIEW_REFRESH_BYTES)],
    ['one byte over the byte bound', resultOfBytes(MAX_OVERVIEW_REFRESH_BYTES + 1)],
    ['a list', [result]],
    ['null', null],
  ];
};

const schemas = () => {
  const procedure = reportContract.quota.history['~orpc'];
  return {
    input: procedure.inputSchema as StandardSchemaLike,
    output: procedure.outputSchema as StandardSchemaLike,
  };
};

/** The outcome of every case by name. */
export const providerQuotaContractOutcomes = (digest: OutcomeDigest): Record<string, string> => {
  const { input, output } = schemas();
  return Object.fromEntries([
    ...requestCases().map(([name, value]) => [`request | ${name}`, outcomeOf(digest, input, value)]),
    ...resultCases().map(([name, value]) => [`result | ${name}`, outcomeOf(digest, output, value)]),
  ]);
};
