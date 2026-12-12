import { describe, expect, test } from 'bun:test';
import { fnv1a64 } from './fnv1a64';

// Literal vectors written from the original BigInt implementation before it was replaced. Row
// identities and fingerprints appear in URLs and cursors: a changed vector is a changed identity.
const GOLDEN_VECTORS: readonly (readonly [label: string, input: string, hash: string])[] = [
  ['empty string', '', 'cbf29ce484222325'],
  ['one ASCII character', 'a', 'af63dc4c8601ec8c'],
  ['ASCII text', 'session-row-v1 hello world', 'e018ca40d64f6b1c'],
  ['4 KB string', 'abcdefghijklmnop'.repeat(256), '40426a355f7fe325'],
  ['BMP non-ASCII', 'é', 'af64644c8602d3a4'],
  ['CJK', '会话记录', '376db348d60da8af'],
  ['astral emoji', '\u{1F600}', 'b115bd4c88e32ddf'],
  ['astral musical symbol', '\u{1D11E}', 'b132d34c89149a41'],
  ['lone high surrogate', '\uD83D', 'b03bb04c8770a9c8'],
  ['lone low surrogate', '\uDE00', 'b03dbd4c877425df'],
  ['NUL character', '\u0000', 'af63bd4c8601b7df'],
  ['largest BMP code unit', '￿', 'b01d724c873d466e'],
  ['largest code point', '\u{10FFFF}', 'c01d724ca26d466e'],
  ['mixed planes and a lone surrogate', 'aé会\u{1F600}\uD800z\u0000', '414f72f1c31cbeb5'],
  [
    'identity-shaped JSON',
    JSON.stringify(['m', 's', '', '/p', '', '2026-06-10T12:00:00.000Z', 'Codex']),
    '2a2a70bbc38a93f9',
  ],
];

// The original implementation, kept here only as the differential oracle.
const bigIntReference = (value: string): string => {
  let hash = 0xcbf29ce484222325n;
  for (const character of value) {
    // biome-ignore lint/suspicious/noBitwiseOperators: The reference FNV-1a XOR step.
    hash ^= BigInt(character.codePointAt(0) ?? 0);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
};

// Deterministic generator (mulberry32) so a failure reproduces.
const seededRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    // biome-ignore lint/suspicious/noBitwiseOperators: mulberry32 is defined with bitwise steps.
    state = (state + 0x6d_2b_79_f5) | 0;
    // biome-ignore lint/suspicious/noBitwiseOperators: mulberry32 is defined with bitwise steps.
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    // biome-ignore lint/suspicious/noBitwiseOperators: mulberry32 is defined with bitwise steps.
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    // biome-ignore lint/suspicious/noBitwiseOperators: mulberry32 is defined with bitwise steps.
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const randomString = (random: () => number): string => {
  const length = Math.floor(random() * 64);
  let value = '';
  for (let index = 0; index < length; index += 1) {
    const kind = Math.floor(random() * 4);
    if (kind === 0) {
      value += String.fromCharCode(Math.floor(random() * 0x80));
    } else if (kind === 1) {
      // BMP outside the surrogate range.
      const unit = 0x80 + Math.floor(random() * (0xd8_00 - 0x80));
      value += String.fromCharCode(unit);
    } else if (kind === 2) {
      value += String.fromCodePoint(0x1_00_00 + Math.floor(random() * (0x10_ff_ff - 0x1_00_00 + 1)));
    } else {
      // A lone surrogate, high or low.
      value += String.fromCharCode(0xd8_00 + Math.floor(random() * 0x8_00));
    }
  }
  return value;
};

describe('fnv1a64', () => {
  test.each(GOLDEN_VECTORS)('keeps the literal hash of the %s', (_label, input, hash) => {
    expect(fnv1a64(input)).toBe(hash);
  });

  test('equals the BigInt reference on 2,000 seeded strings mixing every plane and lone surrogates', () => {
    const random = seededRandom(0x14_3e);
    const mismatches: string[] = [];
    for (let index = 0; index < 2000; index += 1) {
      const input = randomString(random);
      if (fnv1a64(input) !== bigIntReference(input)) {
        mismatches.push(JSON.stringify(input));
      }
    }
    expect(mismatches).toEqual([]);
  });
});
