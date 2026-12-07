/**
 * Characterization of the campaign label parsers and the manual merge preview proof parser, recorded
 * on the hand-written parsers before their conversion to Effect Schema (plan 148, packet C5). Each
 * case pins the outcome (accepted or refused), the thrown class, the exact message and, on acceptance,
 * the output (`toStrictEqual`). The table must pass unchanged on the converted parsers: the campaign
 * label messages reach the web action and the control plane, and `isCampaignLabelOverrides` decides
 * whether the home config file reads, so every answer stays byte-identical.
 */
import { describe, expect, test } from 'bun:test';
import {
  isCampaignLabelOverrides,
  MAX_CAMPAIGN_KEY_BYTES,
  MAX_CAMPAIGN_LABEL_OVERRIDES,
  MAX_CAMPAIGN_LABEL_OVERRIDES_BYTES,
  parseCampaignLabelOverrideMutation,
  parseCampaignLabelOverrides,
} from './campaign-label';
import { parseMergeConfirmationToken, parseMergeDocumentDigest, parseMergePreviewProof } from './merge-proof';

type Outcome =
  | { readonly frozen: boolean; readonly kind: 'accepted'; readonly output: unknown }
  | { readonly errorClass: string; readonly kind: 'refused'; readonly message: string };

interface Case {
  readonly input: unknown;
  readonly name: string;
  readonly outcome: Outcome;
}

const accepted = (output: unknown, frozen = false): Outcome => ({ frozen, kind: 'accepted', output });
const refused = (message: string): Outcome => ({ errorClass: 'Error', kind: 'refused', message });

const outcomeOf = (parse: (value: unknown) => unknown, input: unknown): Outcome => {
  try {
    const output = parse(input);
    return { frozen: Object.isFrozen(output), kind: 'accepted', output };
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return {
      errorClass: error.constructor === Error ? 'Error' : `other:${error.constructor.name}`,
      kind: 'refused',
      message: error.message,
    };
  }
};

const runCases = (parse: (value: unknown) => unknown, cases: readonly Case[]): void => {
  const names = new Set<string>();
  for (const entry of cases) {
    if (names.has(entry.name)) {
      throw new Error(`Duplicate characterization case: ${entry.name}`);
    }
    names.add(entry.name);
    test(entry.name, () => {
      const actual = outcomeOf(parse, entry.input);
      expect(actual).toStrictEqual(entry.outcome);
      if (actual.kind === 'accepted' && typeof entry.input === 'object' && entry.input !== null) {
        // A fresh value, never the input.
        expect(actual.output).not.toBe(entry.input);
      }
    });
  }
};

const textEncoder = new TextEncoder();
const jsonBytes = (value: unknown): number => textEncoder.encode(JSON.stringify(value)).byteLength;

const KEY_A = 'campaign:a';
const KEY_B = 'campaign:b';
const keyOfBytes = (bytes: number): string => 'k'.repeat(bytes);
/** 32,768 two-byte characters: the key bound in bytes, half of it in characters. */
const twoByteKeyAtLimit = 'é'.repeat(MAX_CAMPAIGN_KEY_BYTES / 2);

/** A class instance: not a plain object, but a record to the hand parsers. */
class Carrier {
  constructor(entries: Record<string, unknown>) {
    Object.assign(this, entries);
  }
}

const withSymbolKey = (record: Record<string, unknown>): Record<string, unknown> => ({
  ...record,
  [Symbol('extra')]: 1,
});

const withHiddenKey = (record: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> => {
  const copy = { ...record };
  Object.defineProperty(copy, key, { enumerable: false, value });
  return copy;
};

const inheriting = (prototype: Record<string, unknown>, own: Record<string, unknown>): Record<string, unknown> =>
  Object.assign(Object.create(prototype) as Record<string, unknown>, own);

const arrayWithKeys = (record: Record<string, unknown>): unknown => Object.assign([], record);

const MUTATION_SHAPE = 'Invalid campaign label mutation: expected exactly campaignKey and label';
const ENTRY_SHAPE = 'Invalid campaign label override: expected exactly campaignKey and label';
const KEY_TYPE = 'Invalid campaign label override: campaignKey must be a non-empty string';
const KEY_BYTES = 'Invalid campaign label override: campaignKey exceeds 65536 bytes';
const LABEL_TYPE = 'Invalid campaign label override: label must be a string';
const LABEL_EMPTY = 'Invalid campaign label override: label must not be empty';
const LABEL_LENGTH = 'Invalid campaign label override: label exceeds 256 characters';
const LABEL_UNTRIMMED = 'Invalid campaign label override: stored labels must be trimmed';
const LIST_TYPE = 'Invalid campaign label overrides: expected an array';
const LIST_ENTRIES = 'Invalid campaign label overrides: exceeds 5000 entries';
const LIST_BYTES = 'Invalid campaign label overrides: exceeds 2097152 bytes';
const duplicate = (key: string): string => `Invalid campaign label overrides: duplicate campaignKey "${key}"`;

/** Label values both modes read: [name, value, mutation outcome, stored outcome]; a string is the accepted label. */
const labelValues: readonly [string, unknown, Outcome | string, Outcome | string][] = [
  ['an ASCII label', 'Release', 'Release', 'Release'],
  ['a number', 1, refused(LABEL_TYPE), refused(LABEL_TYPE)],
  ['a boolean', true, refused(LABEL_TYPE), refused(LABEL_TYPE)],
  ['an object', {}, refused(LABEL_TYPE), refused(LABEL_TYPE)],
  ['undefined', undefined, refused(LABEL_TYPE), refused(LABEL_TYPE)],
  ['an empty string', '', refused(LABEL_EMPTY), refused(LABEL_EMPTY)],
  ['spaces only', '   ', refused(LABEL_EMPTY), refused(LABEL_EMPTY)],
  ['a tab and a newline only', '\t\n', refused(LABEL_EMPTY), refused(LABEL_EMPTY)],
  ['surrounding spaces', '  Release train  ', 'Release train', refused(LABEL_UNTRIMMED)],
  ['a leading space', ' Release', 'Release', refused(LABEL_UNTRIMMED)],
  ['a trailing newline', 'Release\n', 'Release', refused(LABEL_UNTRIMMED)],
  ['surrounding no-break spaces', ' Release ', 'Release', refused(LABEL_UNTRIMMED)],
  ['a surrounding byte order mark', '﻿Release﻿', 'Release', refused(LABEL_UNTRIMMED)],
  ['a leading zero-width space (not trimmed)', '​Release', '​Release', '​Release'],
  ['inner spaces', 'Release  train', 'Release  train', 'Release  train'],
  ['256 characters', 'x'.repeat(256), 'x'.repeat(256), 'x'.repeat(256)],
  ['257 characters', 'x'.repeat(257), refused(LABEL_LENGTH), refused(LABEL_LENGTH)],
  ['256 two-byte characters (512 bytes)', 'é'.repeat(256), 'é'.repeat(256), 'é'.repeat(256)],
  ['128 emoji (256 UTF-16 units)', '😀'.repeat(128), '😀'.repeat(128), '😀'.repeat(128)],
  ['129 emoji (258 UTF-16 units)', '😀'.repeat(129), refused(LABEL_LENGTH), refused(LABEL_LENGTH)],
  ['256 characters inside spaces', `  ${'x'.repeat(256)}  `, 'x'.repeat(256), refused(LABEL_UNTRIMMED)],
  ['257 characters inside spaces', ` ${'x'.repeat(257)} `, refused(LABEL_LENGTH), refused(LABEL_LENGTH)],
];

/** Key values both modes read: [name, value, accepted]. */
const keyValues: readonly [string, unknown, string | null][] = [
  ['an opaque key', KEY_A, null],
  ['a key with surrounding spaces (kept)', ' campaign:key ', null],
  ['a single space key', ' ', null],
  ['an empty key', '', KEY_TYPE],
  ['a number key', 1, KEY_TYPE],
  ['a null key', null, KEY_TYPE],
  ['an undefined key', undefined, KEY_TYPE],
  ['an object key', {}, KEY_TYPE],
  ['an ASCII key at the byte limit', keyOfBytes(MAX_CAMPAIGN_KEY_BYTES), null],
  ['an ASCII key one byte over', keyOfBytes(MAX_CAMPAIGN_KEY_BYTES + 1), KEY_BYTES],
  ['a two-byte key at the byte limit', twoByteKeyAtLimit, null],
  ['a two-byte key one byte over', `${twoByteKeyAtLimit}a`, KEY_BYTES],
  ['a two-byte key under the limit in characters, over it in bytes', 'é'.repeat(32_769), KEY_BYTES],
];

const mutationCases: Case[] = [
  ['undefined', undefined],
  ['null', null],
  ['a string', 'campaign'],
  ['a number', 1],
  ['an empty array', []],
  ['an array carrying both keys', arrayWithKeys({ campaignKey: KEY_A, label: 'Release' })],
  ['a date', new Date(0)],
  ['an empty object', {}],
  ['campaignKey missing', { label: 'Release' }],
  ['label missing', { campaignKey: KEY_A }],
  ['an extra key', { campaignKey: KEY_A, label: 'Release', portable: true }],
  ['an extra key with an invalid key and label', { campaignKey: '', label: 1, portable: true }],
  ['label inherited from the prototype', inheriting({ label: 'Release' }, { campaignKey: KEY_A })],
].map(([name, input]) => ({ input, name: `mutation: ${name as string}`, outcome: refused(MUTATION_SHAPE) }));

mutationCases.push(
  {
    input: new Carrier({ campaignKey: KEY_A, label: ' Release ' }),
    name: 'mutation: a class instance carrying exactly both keys',
    outcome: accepted({ campaignKey: KEY_A, label: 'Release' }),
  },
  {
    input: withSymbolKey({ campaignKey: KEY_A, label: 'Release' }),
    name: 'mutation: an extra symbol key',
    outcome: accepted({ campaignKey: KEY_A, label: 'Release' }),
  },
  {
    input: withHiddenKey({ campaignKey: KEY_A, label: 'Release' }, 'hidden', 1),
    name: 'mutation: an extra non-enumerable key',
    outcome: accepted({ campaignKey: KEY_A, label: 'Release' }),
  },
  {
    input: withHiddenKey({ campaignKey: KEY_A, extra: 1 }, 'label', ' Release '),
    name: 'mutation: a hidden label beside one extra key is read',
    outcome: accepted({ campaignKey: KEY_A, label: 'Release' }),
  },
  {
    input: { campaignKey: KEY_A, label: null },
    name: 'mutation: a null label resets',
    outcome: accepted({ campaignKey: KEY_A, label: null }),
  },
  {
    input: { campaignKey: '', label: null },
    name: 'mutation: a null label with an empty key',
    outcome: refused(KEY_TYPE),
  },
  {
    input: { campaignKey: 1, label: 1 },
    name: 'mutation: an invalid key and an invalid label report the key',
    outcome: refused(KEY_TYPE),
  },
  {
    input: { campaignKey: keyOfBytes(MAX_CAMPAIGN_KEY_BYTES + 1), label: '' },
    name: 'mutation: an over-long key and an empty label report the key',
    outcome: refused(KEY_BYTES),
  },
  {
    input: { label: 'Release', campaignKey: KEY_A },
    name: 'mutation: keys in another order',
    outcome: accepted({ campaignKey: KEY_A, label: 'Release' }),
  },
);

for (const [name, value, error] of keyValues) {
  mutationCases.push({
    input: { campaignKey: value, label: 'Release' },
    name: `mutation key: ${name}`,
    outcome: error === null ? accepted({ campaignKey: value, label: 'Release' }) : refused(error),
  });
}
for (const [name, value, outcome] of labelValues) {
  mutationCases.push({
    input: { campaignKey: KEY_A, label: value },
    name: `mutation label: ${name}`,
    outcome: typeof outcome === 'string' ? accepted({ campaignKey: KEY_A, label: outcome }) : outcome,
  });
}

/** A list of distinct entries labelled `x` whose JSON is exactly `target` bytes, each key within its bound. */
const listOfJsonBytes = (target: number): { campaignKey: string; label: string }[] => {
  const entries: { campaignKey: string; label: string }[] = [];
  for (let index = 0; ; index += 1) {
    const prefix = `${index}:`;
    entries.push({ campaignKey: prefix, label: 'x' });
    const remaining = target - jsonBytes(entries);
    if (remaining < 0) {
      throw new Error('The list overshot its target.');
    }
    const room = MAX_CAMPAIGN_KEY_BYTES - prefix.length;
    if (remaining <= room) {
      entries[index] = { campaignKey: `${prefix}${'k'.repeat(remaining)}`, label: 'x' };
      return entries;
    }
    entries[index] = { campaignKey: `${prefix}${'k'.repeat(room)}`, label: 'x' };
  }
};

const listAtByteLimit = listOfJsonBytes(MAX_CAMPAIGN_LABEL_OVERRIDES_BYTES);
const listOneByteOver = listOfJsonBytes(MAX_CAMPAIGN_LABEL_OVERRIDES_BYTES + 1);
// The last key's final character becomes a quote: one more raw byte would fit, its JSON escape does not.
const listOverOnlyOnceEscaped = listAtByteLimit.map((entry, index) =>
  index === listAtByteLimit.length - 1 ? { ...entry, campaignKey: `${entry.campaignKey.slice(0, -1)}"` } : entry,
);
const entriesOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ campaignKey: `campaign:${index}`, label: 'x' }));
const entriesAtLimit = entriesOf(MAX_CAMPAIGN_LABEL_OVERRIDES);
const entriesOneOver = entriesOf(MAX_CAMPAIGN_LABEL_OVERRIDES + 1);
const quotedKey = 'campaign:"quoted"';

const sparse = (length: number, entries: Record<number, unknown>): unknown[] => {
  const list: unknown[] = new Array(length);
  for (const [index, value] of Object.entries(entries)) {
    list[Number(index)] = value;
  }
  return list;
};

const storedCases: Case[] = [
  { input: undefined, name: 'stored: undefined', outcome: refused(LIST_TYPE) },
  { input: null, name: 'stored: null', outcome: refused(LIST_TYPE) },
  { input: {}, name: 'stored: an object', outcome: refused(LIST_TYPE) },
  { input: 'x', name: 'stored: a string', outcome: refused(LIST_TYPE) },
  {
    input: { 0: { campaignKey: KEY_A, label: 'x' }, length: 1 },
    name: 'stored: an array-like',
    outcome: refused(LIST_TYPE),
  },
  { input: [], name: 'stored: an empty list', outcome: accepted([]) },
  {
    input: [
      { campaignKey: KEY_A, label: 'Release' },
      { label: 'Migration', campaignKey: KEY_B },
    ],
    name: 'stored: two entries keep their order',
    outcome: accepted([
      { campaignKey: KEY_A, label: 'Release' },
      { campaignKey: KEY_B, label: 'Migration' },
    ]),
  },
  {
    input: [
      { campaignKey: KEY_A, label: 'Release' },
      { campaignKey: KEY_B, label: 'Release' },
    ],
    name: 'stored: a shared label',
    outcome: accepted([
      { campaignKey: KEY_A, label: 'Release' },
      { campaignKey: KEY_B, label: 'Release' },
    ]),
  },
  { input: entriesAtLimit, name: 'stored: the entry bound', outcome: accepted(entriesAtLimit) },
  { input: entriesOneOver, name: 'stored: one entry over the bound', outcome: refused(LIST_ENTRIES) },
  {
    input: [...entriesOneOver.slice(1), entriesOneOver[1]],
    name: 'stored: one entry over the bound with a duplicate reports the bound',
    outcome: refused(LIST_ENTRIES),
  },
  {
    input: Array.from({ length: MAX_CAMPAIGN_LABEL_OVERRIDES + 1 }, () => null),
    name: 'stored: one entry over the bound of invalid entries reports the bound',
    outcome: refused(LIST_ENTRIES),
  },
  { input: listAtByteLimit, name: 'stored: the byte bound', outcome: accepted(listAtByteLimit) },
  { input: listOneByteOver, name: 'stored: one byte over the byte bound', outcome: refused(LIST_BYTES) },
  {
    input: listOverOnlyOnceEscaped,
    name: 'stored: over the byte bound only once a quote is escaped',
    outcome: refused(LIST_BYTES),
  },
  {
    input: [...listOneByteOver, { campaignKey: '', label: 'x' }],
    name: 'stored: over the byte bound with a later invalid key reports the key',
    outcome: refused(KEY_TYPE),
  },
  {
    input: [...listOneByteOver, { ...listOneByteOver[0] }],
    name: 'stored: over the byte bound with a later duplicate reports the duplicate',
    outcome: refused(duplicate(listOneByteOver[0]?.campaignKey ?? '')),
  },
  { input: [null], name: 'stored: a null entry', outcome: refused(ENTRY_SHAPE) },
  { input: ['x'], name: 'stored: a string entry', outcome: refused(ENTRY_SHAPE) },
  { input: [[]], name: 'stored: an array entry', outcome: refused(ENTRY_SHAPE) },
  { input: [{}], name: 'stored: an empty object entry', outcome: refused(ENTRY_SHAPE) },
  { input: [{ campaignKey: KEY_A }], name: 'stored: an entry without its label', outcome: refused(ENTRY_SHAPE) },
  { input: [{ label: 'x' }], name: 'stored: an entry without its key', outcome: refused(ENTRY_SHAPE) },
  {
    input: [{ campaignKey: KEY_A, label: 'x', extra: 1 }],
    name: 'stored: an entry with an extra key',
    outcome: refused(ENTRY_SHAPE),
  },
  {
    input: [inheriting({ label: 'x' }, { campaignKey: KEY_A })],
    name: 'stored: an entry whose label is inherited',
    outcome: refused(ENTRY_SHAPE),
  },
  {
    input: [new Carrier({ campaignKey: KEY_A, label: 'x' })],
    name: 'stored: a class instance entry carrying exactly both keys',
    outcome: accepted([{ campaignKey: KEY_A, label: 'x' }]),
  },
  {
    input: [withSymbolKey({ campaignKey: KEY_A, label: 'x' })],
    name: 'stored: an entry with an extra symbol key',
    outcome: accepted([{ campaignKey: KEY_A, label: 'x' }]),
  },
  {
    input: [withHiddenKey({ campaignKey: KEY_A, label: 'x' }, 'hidden', 1)],
    name: 'stored: an entry with an extra non-enumerable key',
    outcome: accepted([{ campaignKey: KEY_A, label: 'x' }]),
  },
  {
    input: [{ campaignKey: KEY_A, label: null }],
    name: 'stored: a null label is refused',
    outcome: refused(LABEL_TYPE),
  },
  { input: sparse(1, {}), name: 'stored: a list of one hole', outcome: refused(ENTRY_SHAPE) },
  {
    input: sparse(2, { 0: { campaignKey: KEY_A, label: 'x' } }),
    name: 'stored: a trailing hole',
    outcome: refused(ENTRY_SHAPE),
  },
  {
    input: sparse(2, { 1: { campaignKey: '', label: 'x' } }),
    name: 'stored: a leading hole before an invalid key reports the hole',
    outcome: refused(ENTRY_SHAPE),
  },
  {
    input: [
      { campaignKey: KEY_A, label: 'x' },
      { campaignKey: KEY_A, label: 'y' },
    ],
    name: 'stored: a duplicate key',
    outcome: refused(duplicate(KEY_A)),
  },
  {
    input: [
      { campaignKey: quotedKey, label: 'x' },
      { campaignKey: quotedKey, label: 'y' },
    ],
    name: 'stored: a duplicate key carrying quotes is quoted as is',
    outcome: refused(duplicate(quotedKey)),
  },
  {
    input: [
      { campaignKey: KEY_A, label: 'x' },
      { campaignKey: KEY_A, label: ' y' },
    ],
    name: 'stored: a duplicate key with an untrimmed label reports the duplicate',
    outcome: refused(duplicate(KEY_A)),
  },
  {
    input: [
      { campaignKey: KEY_A, label: 'x' },
      { campaignKey: KEY_A, label: 1 },
    ],
    name: 'stored: a duplicate key with a non-string label reports the duplicate',
    outcome: refused(duplicate(KEY_A)),
  },
  {
    input: [
      { campaignKey: KEY_A, label: ' x' },
      { campaignKey: KEY_A, label: 'y' },
    ],
    name: 'stored: an untrimmed label before a duplicate reports the label',
    outcome: refused(LABEL_UNTRIMMED),
  },
  {
    input: [
      { campaignKey: KEY_A, label: 'x' },
      { campaignKey: KEY_A, label: 'y', extra: 1 },
    ],
    name: 'stored: a duplicate key in an entry with an extra key reports the shape',
    outcome: refused(ENTRY_SHAPE),
  },
  {
    input: [
      { campaignKey: KEY_A, label: 'x' },
      { campaignKey: KEY_B, label: ' y' },
      { campaignKey: KEY_A, label: 'z' },
    ],
    name: 'stored: an untrimmed label before a later duplicate reports the label',
    outcome: refused(LABEL_UNTRIMMED),
  },
  {
    input: [
      { campaignKey: 1, label: 1 },
      { campaignKey: KEY_A, label: 'x', extra: 1 },
    ],
    name: 'stored: an invalid key and label before an invalid entry report the key',
    outcome: refused(KEY_TYPE),
  },
  {
    input: [{ campaignKey: KEY_A, label: 'x' }, { campaignKey: KEY_B, label: '' }, null],
    name: 'stored: an empty label before a null entry reports the label',
    outcome: refused(LABEL_EMPTY),
  },
];

for (const [name, value, error] of keyValues) {
  storedCases.push({
    input: [{ campaignKey: value, label: 'x' }],
    name: `stored key: ${name}`,
    outcome: error === null ? accepted([{ campaignKey: value, label: 'x' }]) : refused(error),
  });
}
for (const [name, value, , outcome] of labelValues) {
  storedCases.push({
    input: [{ campaignKey: KEY_A, label: value }],
    name: `stored label: ${name}`,
    outcome: typeof outcome === 'string' ? accepted([{ campaignKey: KEY_A, label: outcome }]) : outcome,
  });
}

const DIGEST = 'a'.repeat(64);
const TOKEN = `v1.${'b'.repeat(64)}`;
const PROOF_SHAPE = 'Merge preview proof contains unknown or missing fields';
const PROOF_TYPE = 'Merge preview proof must be an object';
const TOKEN_MESSAGE = 'Merge confirmation token must be a supported canonical token';
const DIGEST_MESSAGE = 'Merge document digest must be a lowercase SHA-256 digest';
const proof = (overrides: Record<string, unknown> = {}) => ({
  confirmationToken: TOKEN,
  documentDigest: DIGEST,
  ...overrides,
});

const proofCases: Case[] = [
  { input: undefined, name: 'proof: undefined', outcome: refused(PROOF_TYPE) },
  { input: null, name: 'proof: null', outcome: refused(PROOF_TYPE) },
  { input: 'proof', name: 'proof: a string', outcome: refused(PROOF_TYPE) },
  { input: 1, name: 'proof: a number', outcome: refused(PROOF_TYPE) },
  { input: [], name: 'proof: an empty array', outcome: refused(PROOF_TYPE) },
  { input: arrayWithKeys(proof()), name: 'proof: an array carrying both keys', outcome: refused(PROOF_TYPE) },
  { input: {}, name: 'proof: an empty object', outcome: refused(PROOF_SHAPE) },
  { input: new Date(0), name: 'proof: a date', outcome: refused(PROOF_SHAPE) },
  { input: { documentDigest: DIGEST }, name: 'proof: the token missing', outcome: refused(PROOF_SHAPE) },
  { input: { confirmationToken: TOKEN }, name: 'proof: the digest missing', outcome: refused(PROOF_SHAPE) },
  { input: proof({ extra: 1 }), name: 'proof: an extra key', outcome: refused(PROOF_SHAPE) },
  {
    input: proof({ confirmationToken: 1, documentDigest: 1, extra: 1 }),
    name: 'proof: an extra key with invalid values reports the shape',
    outcome: refused(PROOF_SHAPE),
  },
  {
    input: { confirmationToken: TOKEN, extra: 1 },
    name: 'proof: the digest replaced by another key',
    outcome: refused(PROOF_SHAPE),
  },
  {
    input: inheriting({ documentDigest: DIGEST }, { confirmationToken: TOKEN }),
    name: 'proof: the digest inherited from the prototype',
    outcome: refused(PROOF_SHAPE),
  },
  {
    input: withHiddenKey({ confirmationToken: TOKEN, extra: 1 }, 'documentDigest', DIGEST),
    name: 'proof: a hidden digest beside one extra key is read',
    outcome: accepted({ confirmationToken: TOKEN, documentDigest: DIGEST }, true),
  },
  { input: proof(), name: 'proof: a valid proof', outcome: accepted(proof(), true) },
  {
    input: { documentDigest: DIGEST, confirmationToken: TOKEN },
    name: 'proof: keys in another order',
    outcome: accepted(proof(), true),
  },
  {
    input: new Carrier(proof()),
    name: 'proof: a class instance carrying exactly both keys',
    outcome: accepted(proof(), true),
  },
  { input: withSymbolKey(proof()), name: 'proof: an extra symbol key', outcome: accepted(proof(), true) },
  {
    input: withHiddenKey(proof(), 'hidden', 1),
    name: 'proof: an extra non-enumerable key',
    outcome: accepted(proof(), true),
  },
  {
    input: proof({ confirmationToken: 1, documentDigest: 1 }),
    name: 'proof: both values invalid report the token',
    outcome: refused(TOKEN_MESSAGE),
  },
  {
    input: proof({ documentDigest: 'A'.repeat(64) }),
    name: 'proof: an uppercase digest',
    outcome: refused(DIGEST_MESSAGE),
  },
];

const tokenValues: readonly [string, unknown, boolean][] = [
  ['a number', 1, false],
  ['null', null, false],
  ['an empty string', '', false],
  ['the bare digest', 'b'.repeat(64), false],
  ['version 2', `v2.${'b'.repeat(64)}`, false],
  ['uppercase hex', `v1.${'B'.repeat(64)}`, false],
  ['63 hex digits', `v1.${'b'.repeat(63)}`, false],
  ['65 hex digits', `v1.${'b'.repeat(65)}`, false],
  ['a trailing newline', `${TOKEN}\n`, false],
  ['a leading space', ` ${TOKEN}`, false],
  ['digits only', `v1.${'0'.repeat(64)}`, true],
];
for (const [name, value, valid] of tokenValues) {
  proofCases.push({
    input: proof({ confirmationToken: value }),
    name: `proof token: ${name}`,
    outcome: valid ? accepted(proof({ confirmationToken: value }), true) : refused(TOKEN_MESSAGE),
  });
}
const digestValues: readonly [string, unknown, boolean][] = [
  ['a number', 1, false],
  ['null', null, false],
  ['an empty string', '', false],
  ['63 hex digits', 'a'.repeat(63), false],
  ['65 hex digits', 'a'.repeat(65), false],
  ['a non-hex letter', `${'a'.repeat(63)}g`, false],
  ['a trailing newline', `${DIGEST}\n`, false],
  ['a token in its place', TOKEN, false],
  ['mixed digits', '0123456789abcdef'.repeat(4), true],
];
for (const [name, value, valid] of digestValues) {
  proofCases.push({
    input: proof({ documentDigest: value }),
    name: `proof digest: ${name}`,
    outcome: valid ? accepted(proof({ documentDigest: value }), true) : refused(DIGEST_MESSAGE),
  });
}

/** The scalar parsers refuse with the message the proof parser reports for the same value. */
const scalarCases = (values: readonly [string, unknown, boolean][], message: string): Case[] =>
  values.map(([name, value, valid]) => ({
    input: value,
    name: `scalar: ${name}`,
    // A string reads as frozen (`Object.isFrozen` of a primitive is true).
    outcome: valid ? accepted(value, true) : refused(message),
  }));

describe('characterization: parseMergeConfirmationToken', () => {
  runCases(parseMergeConfirmationToken, scalarCases(tokenValues, TOKEN_MESSAGE));
});

describe('characterization: parseMergeDocumentDigest', () => {
  runCases(parseMergeDocumentDigest, scalarCases(digestValues, DIGEST_MESSAGE));
});

describe('characterization: parseCampaignLabelOverrideMutation', () => {
  runCases(parseCampaignLabelOverrideMutation, mutationCases);
});

describe('characterization: parseCampaignLabelOverrides', () => {
  runCases(parseCampaignLabelOverrides, storedCases);
});

describe('characterization: isCampaignLabelOverrides agrees with parseCampaignLabelOverrides', () => {
  test('every stored case: true exactly when the parser accepts', () => {
    const answers = storedCases.map(({ input, name }) => [name, isCampaignLabelOverrides(input)]);
    const expected = storedCases.map(({ name, outcome }) => [name, outcome.kind === 'accepted']);
    expect(answers).toStrictEqual(expected);
  });
});

describe('characterization: parseMergePreviewProof', () => {
  runCases(parseMergePreviewProof, proofCases);
});

test('characterization: the byte-bound lists are as long as they claim', () => {
  expect(jsonBytes(listAtByteLimit)).toBe(MAX_CAMPAIGN_LABEL_OVERRIDES_BYTES);
  expect(jsonBytes(listOneByteOver)).toBe(MAX_CAMPAIGN_LABEL_OVERRIDES_BYTES + 1);
  expect(jsonBytes(listOverOnlyOnceEscaped)).toBe(MAX_CAMPAIGN_LABEL_OVERRIDES_BYTES + 1);
  expect(textEncoder.encode(listOverOnlyOnceEscaped.map(({ campaignKey }) => campaignKey).join('')).byteLength).toBe(
    textEncoder.encode(listAtByteLimit.map(({ campaignKey }) => campaignKey).join('')).byteLength,
  );
});
