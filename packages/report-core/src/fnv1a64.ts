// FNV-1a 64 over the code points of a string, as 16 lowercase hex digits. Row identities and
// request fingerprints are built on it and appear in URLs and cursors, so its output for a given
// string never changes; `fnv1a64.test.ts` freezes literal vectors.
//
// The 64-bit state is held in four 16-bit limbs (`h0` lowest) so every step stays exact in
// doubles without a `BigInt` per character. The FNV prime is 2^40 + 0x1b3: the product is
// `h * 0x1b3` plus `h` shifted left by 40 bits, i.e. `h0` and `h1` moved up two limbs and 8 bits.
// Every intermediate stays below 2^27.

const FNV_PRIME_LOW = 0x1_b3;
const LIMB_MASK = 0xff_ff;
const LIMB_BITS = 16;
const SHIFT_40_WITHIN_LIMB = 256;

const hexLimb = (limb: number): string => limb.toString(16).padStart(4, '0');

export const fnv1a64 = (value: string): string => {
  let h0 = 0x23_25;
  let h1 = 0x84_22;
  let h2 = 0x9c_e4;
  let h3 = 0xcb_f2;
  // `for…of` walks code points; a lone surrogate comes through as its own unit.
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    // FNV-1a is deliberately defined in terms of an XOR step; a code point spans at most 21 bits.
    // biome-ignore lint/suspicious/noBitwiseOperators: The bitwise operation is intrinsic to this hash.
    h0 ^= codePoint & LIMB_MASK;
    // biome-ignore lint/suspicious/noBitwiseOperators: The bitwise operation is intrinsic to this hash.
    h1 ^= codePoint >>> LIMB_BITS;
    const t0 = h0 * FNV_PRIME_LOW;
    let t1 = h1 * FNV_PRIME_LOW;
    let t2 = h2 * FNV_PRIME_LOW + h0 * SHIFT_40_WITHIN_LIMB;
    let t3 = h3 * FNV_PRIME_LOW + h1 * SHIFT_40_WITHIN_LIMB;
    // biome-ignore lint/suspicious/noBitwiseOperators: Limb carry propagation is intrinsic to this hash.
    t1 += t0 >>> LIMB_BITS;
    // biome-ignore lint/suspicious/noBitwiseOperators: Limb carry propagation is intrinsic to this hash.
    t2 += t1 >>> LIMB_BITS;
    // biome-ignore lint/suspicious/noBitwiseOperators: Limb carry propagation is intrinsic to this hash.
    t3 += t2 >>> LIMB_BITS;
    // biome-ignore lint/suspicious/noBitwiseOperators: Truncation to 16-bit limbs is intrinsic to this hash.
    h0 = t0 & LIMB_MASK;
    // biome-ignore lint/suspicious/noBitwiseOperators: Truncation to 16-bit limbs is intrinsic to this hash.
    h1 = t1 & LIMB_MASK;
    // biome-ignore lint/suspicious/noBitwiseOperators: Truncation to 16-bit limbs is intrinsic to this hash.
    h2 = t2 & LIMB_MASK;
    // biome-ignore lint/suspicious/noBitwiseOperators: Truncation to 16-bit limbs is intrinsic to this hash (mod 2^64).
    h3 = t3 & LIMB_MASK;
  }
  return `${hexLimb(h3)}${hexLimb(h2)}${hexLimb(h1)}${hexLimb(h0)}`;
};
