import type { JsonValue } from '../digest';

/** The start of a string, a number or the punctuation that opens, closes or separates. The rest says nothing here. */
const TOKEN = /"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:]/g;
const EXACT_INTEGER = /^-?\d+$/;

/** What a parser would lose, and where: the JSON Pointer of the key or of the number. */
export interface WireFault {
  /** `duplicate-key`: one object holds the key twice. `inexact-integer`: a JavaScript number would round it. */
  readonly fault: 'duplicate-key' | 'inexact-integer';
  readonly path: string;
  /** The integer with the digits it was sent with. */
  readonly text?: string;
}

const isEscaped = (text: string, at: number): boolean => {
  let before = at;
  while (text[before - 1] === '\\') {
    before -= 1;
  }
  return (at - before) % 2 === 1;
};

/** Strings, numbers and punctuation in their order. A string is as long as it is: no pattern could hold every one. */
function* tokensOf(text: string): Generator<{ readonly index: number; readonly token: string }> {
  const pattern = new RegExp(TOKEN);
  for (let found = pattern.exec(text); found !== null; found = pattern.exec(text)) {
    const { 0: token, index } = found;
    if (token === '"') {
      let end = text.indexOf('"', index + 1);
      while (isEscaped(text, end)) {
        end = text.indexOf('"', end + 1);
      }
      if (end < 0) {
        throw new Error('The tokens of a text that is no JSON were asked for.');
      }
      pattern.lastIndex = end + 1;
      yield { index, token: text.slice(index, end + 1) };
    } else {
      yield { index, token };
    }
  }
}

/** Each fault holds its whole path, and a text may be nothing but faults. The first ones tell what is wrong with it. */
const MOST_FAULTS = 100;

interface Container {
  /** Absent in an array. */
  readonly keys?: Set<string>;
  /** The key or the index being read. */
  place: number | string;
}

const pointerTo = (containers: readonly Container[]): string =>
  containers.map(({ place }) => `/${String(place).replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');

const isInexact = (token: string): boolean => EXACT_INTEGER.test(token) && !Number.isSafeInteger(Number(token));

const faultsOf = (text: string, isEnough: (faults: readonly WireFault[]) => boolean): WireFault[] => {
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
  for (const { token } of tokensOf(text)) {
    read(token);
    previous = token;
    if (isEnough(faults)) {
      break;
    }
  }
  return faults.sort((one, other) => (one.path < other.path ? -1 : Number(one.path > other.path)));
};

/** The first things that parsing a JSON value would lose, in the order of the places. The text must already parse. */
export const wireFaultsOf = (text: string): WireFault[] => faultsOf(text, (faults) => faults.length >= MOST_FAULTS);

/** The first key that an object holds twice. Nothing behind it is read. */
export const firstKeyTwice = (text: string): WireFault | undefined =>
  faultsOf(text, (faults) => faults.at(-1)?.fault === 'duplicate-key').find(({ fault }) => fault === 'duplicate-key');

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
  for (const { index, token } of tokensOf(text)) {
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

/** The value a text spells in JSON, with what a parser would drop without a word beside it. None if it spells none. */
export const parsedWire = (text: string): { readonly value: JsonValue } | undefined => {
  let value: JsonValue;
  try {
    value = JSON.parse(text) as JsonValue;
  } catch {
    return;
  }
  const faults = wireFaultsOf(text) as unknown as JsonValue[];
  return { value: faults.length === 0 ? value : { faults, value } };
};

/**
 * JSON as it was sent, or the text itself when it is not JSON. `1.0` and `1` are one number, and spacing and the order
 * of keys mean nothing. A text in JSON keeps its quotation marks: `""` is an answer, and no text at all is none.
 */
export const readWire = (text: string): JsonValue => {
  const parsed = parsedWire(text);
  if (parsed === undefined) {
    return text;
  }
  return typeof parsed.value === 'string' ? JSON.stringify(parsed.value) : parsed.value;
};
