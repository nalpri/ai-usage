import type { JsonValue } from '../digest';

/** Strings, numbers and the punctuation that opens, closes or separates. White space and literals say nothing here. */
const TOKEN = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:]/g;
const EXACT_INTEGER = /^-?\d+$/;

/** What a parser would lose, and where: the JSON Pointer of the key or of the number. */
export interface WireFault {
  /** `duplicate-key`: one object holds the key twice. `inexact-integer`: a JavaScript number would round it. */
  readonly fault: 'duplicate-key' | 'inexact-integer';
  readonly path: string;
  /** The integer with the digits it was sent with. */
  readonly text?: string;
}

interface Container {
  /** Absent in an array. */
  readonly keys?: Set<string>;
  /** The key or the index being read. */
  place: number | string;
}

const pointerTo = (containers: readonly Container[]): string =>
  containers.map(({ place }) => `/${String(place).replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');

const isInexact = (token: string): boolean => EXACT_INTEGER.test(token) && !Number.isSafeInteger(Number(token));

/** What parsing the text of a JSON value would lose, in the order of the places. The text must already parse. */
export const wireFaultsOf = (text: string): WireFault[] => {
  const faults: WireFault[] = [];
  const open: Container[] = [];
  let previous = '';
  const read = (token: string): void => {
    const container = open.at(-1);
    if (token === '{') {
      open.push({ keys: new Set(), place: '' });
    } else if (token === '[') {
      open.push({ place: 0 });
    } else if (token === '}' || token === ']') {
      open.pop();
    } else if (token === ',' && typeof container?.place === 'number') {
      container.place += 1;
    } else if (token === ':' && container?.keys !== undefined) {
      // Compared once decoded: `"a"` and `"\\u0061"` are one key.
      const key = JSON.parse(previous) as string;
      container.place = key;
      if (container.keys.has(key)) {
        faults.push({ fault: 'duplicate-key', path: pointerTo(open) });
      }
      container.keys.add(key);
    } else if (isInexact(token)) {
      faults.push({ fault: 'inexact-integer', path: pointerTo(open), text: token });
    }
  };
  for (const [token] of text.matchAll(TOKEN)) {
    read(token);
    previous = token;
  }
  return faults.sort((one, other) => (one.path < other.path ? -1 : Number(one.path > other.path)));
};

export interface Member {
  readonly key: string;
  /** The value as it was sent, without the space around it. */
  readonly text: string;
}

/** The members of an object in their order, repeated ones included. None of any other value. The text must parse. */
export const membersOf = (text: string): Member[] => {
  const members: Member[] = [];
  let depth = 0;
  let previous = '';
  let member: { readonly key: string; readonly start: number } | undefined;
  for (const { 0: token, index } of text.matchAll(TOKEN)) {
    if (depth === 0 && token !== '{') {
      return [];
    }
    if (depth === 1 && token === ':') {
      member = { key: JSON.parse(previous) as string, start: index + 1 };
    } else if (depth === 1 && member !== undefined && (token === ',' || token === '}')) {
      members.push({ key: member.key, text: text.slice(member.start, index).trim() });
      member = undefined;
    }
    if (token === '{' || token === '[') {
      depth += 1;
    } else if (token === '}' || token === ']') {
      depth -= 1;
    }
    previous = token;
  }
  return members;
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
  const faults = wireFaultsOf(text) as unknown as JsonValue[];
  return faults.length === 0 ? value : { faults, value };
};
