import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { canonicalBundleJson } from './peer-merge';

// Recorded once from the implementation before plan 144 packet C and pasted as literals. Peers on other
// versions compare the digests built on this text, so it must not move. The fixture carries keys whose
// `localeCompare` order differs from code-unit order, `undefined` members in an object and in an array,
// and a character outside the Basic Multilingual Plane.
describe('canonical bundle JSON golden', () => {
  const value = { a: [1, undefined, { c: undefined, d: 'x' }], B: 1, skipped: undefined, é: 'é\u{1F600}' };

  test('keeps undefined members and orders keys with localeCompare', () => {
    expect(canonicalBundleJson(value)).toBe(
      '{"a":[1,,{"c":undefined,"d":"x"}],"B":1,"é":"é\u{1F600}","skipped":undefined}',
    );
  });

  test('keeps its literal digest', () => {
    expect(createHash('sha256').update(canonicalBundleJson(value)).digest('hex')).toBe(
      'e27228dcdaeb03fa2a93e952c0bd5157b7d7b94e803dd42a2152416fa4370fd3',
    );
  });
});
