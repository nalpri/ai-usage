import type { JsonValue } from '../digest';

/** Strings, numbers and the punctuation that opens, closes or separates. White space and literals say nothing here. */
const TOKEN = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:]/g;
const NUMBER = /^-?\d/;

/** A number JavaScript cannot hold exactly keeps the digits it was sent with. */
const EXACT_INTEGER = /^-?\d+$/;

const isInexact = (token: string): boolean => EXACT_INTEGER.test(token) && !Number.isSafeInteger(Number(token));

export interface WireFaults {
  /** Keys written twice in one object, which a parser silently reduces to one. */
  readonly duplicateKeys: readonly string[];
  /** Integers a JavaScript number would round. */
  readonly inexactIntegers: readonly string[];
}

/** What parsing the text of a JSON value would lose. The text must already parse. */
export const wireFaultsOf = (text: string): WireFaults => {
  const duplicateKeys: string[] = [];
  const inexactIntegers: string[] = [];
  const open: (Set<string> | undefined)[] = [];
  let previous = '';
  for (const [token] of text.matchAll(TOKEN)) {
    if (token === '{') {
      open.push(new Set());
    } else if (token === '[') {
      open.push(undefined);
    } else if (token === '}' || token === ']') {
      open.pop();
    } else if (token === ':') {
      // Compared once decoded: `"a"` and `"\\u0061"` are one key.
      const key = JSON.parse(previous) as string;
      const keys = open.at(-1);
      if (keys?.has(key)) {
        duplicateKeys.push(key);
      }
      keys?.add(key);
    } else if (NUMBER.test(token) && isInexact(token)) {
      inexactIntegers.push(token);
    }
    previous = token;
  }
  return { duplicateKeys, inexactIntegers };
};

/**
 * JSON as it was sent, or the text itself when it is not JSON. `1.0` and `1` are one number, and spacing and the order
 * of keys mean nothing. What a parser would drop without a word is kept beside the value.
 */
export const readWire = (text: string): JsonValue => {
  let value: JsonValue;
  try {
    value = JSON.parse(text) as JsonValue;
  } catch {
    return text;
  }
  const faults = wireFaultsOf(text);
  return faults.duplicateKeys.length === 0 && faults.inexactIntegers.length === 0
    ? value
    : { faults: { ...faults }, value };
};
