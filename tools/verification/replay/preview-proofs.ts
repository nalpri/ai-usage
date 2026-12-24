import type { JsonValue } from '../digest';

const FIELD = 'confirmationToken';
/** What a server takes for one. Any other text is refused before anything is compared with it. */
const PROOF = /^v1\.[0-9a-f]{64}$/;

const ITS_OWN = { proofOf: 'preview' };

/** What is compared of a token. Whatever is none is set apart, so that nothing an application says can read like the mark. */
const comparedProof = (token: JsonValue): JsonValue =>
  typeof token === 'string' && PROOF.test(token) ? ITS_OWN : { said: token };

/**
 * An answer with a mark in place of the token that proves what a preview showed. An implementation takes it from its
 * store as it is written there, in statements and in JSON that may be spelled otherwise. What it proves is seen when it
 * is given back: a scenario repeats it to the letter.
 */
export const namePreviewProofs = (value: JsonValue): JsonValue => {
  if (Array.isArray(value)) {
    return value.map(namePreviewProofs);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      key === FIELD ? comparedProof(entry as JsonValue) : namePreviewProofs(entry as JsonValue),
    ]),
  );
};
