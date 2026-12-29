/** Answers of foreign programs with members replaced, for the generators beside this file. */
import { createHash } from 'node:crypto';

/** `isRecorded` for the answers that are kept: the zone of the machine must not decide what one of them says. */
export const datesFor = (isRecorded) => [
  '2026-07-14T10:00:00+02:00',
  '2026-07-14T10:00:00.123456Z',
  ...(isRecorded ? [] : ['2026-07-14T10:00:00']),
  '2026-07-14T10:00Z',
  '2026-07-14',
  '2026-02-30T10:00:00Z',
  '2026-07-14T24:00:00Z',
  '2026-07-14T10:61:00Z',
  ' 2026-07-14T10:00:00Z',
  '2026-07-14 10:00:00Z',
  '',
  'x',
  null,
];
export const LONG = ['x'.repeat(256), 'x'.repeat(257), `${'x'.repeat(255)}🌱`, `${'é'.repeat(254)}🌱x`, '\ud83c'];
export const TEXTS = ['', ' ', 'été 🌱', ...LONG];
/** What a program prints that is no answer at all. */
export const BODIES = ['', ' \n', 'not json', '{"a":', 'null', '"x"', '7', '[]', '{}', '[7]', '[null]'];
const OTHERS = [null, '', 'x', 7, true, {}, []];

/** Each member of a value replaced by each of what it can be besides, by its name. */
export const variantsOf = (base, members) => {
  const variants = [];
  const walk = (value, put) => {
    for (const [name, member] of Object.entries(value)) {
      const replace = (other) =>
        put(Array.isArray(value) ? value.with(Number(name), other) : { ...value, [name]: other });
      variants.push(...(members[name] ?? []).map(replace));
      if (typeof member === 'object' && member !== null) {
        walk(member, replace);
      }
    }
  };
  walk(base, (whole) => whole);
  return variants;
};

/** What chance makes of a value, and always the same for one seed. */
export const chanceOf = (seed, members) => {
  let state = seed ?? '';
  const random = () => {
    state = createHash('sha256').update(state).digest('hex');
    return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
  };
  const pick = (values) => values[Math.floor(random() * values.length)];
  /** Some members replaced, one out of sixteen, and most of them by what they can be. */
  const spoilt = (value, name) => {
    if (name !== undefined && random() < 0.06) {
      return pick(random() < 0.85 ? (members[name] ?? OTHERS) : OTHERS);
    }
    if (Array.isArray(value)) {
      return value.map((member) => spoilt(member));
    }
    return typeof value === 'object' && value !== null
      ? Object.fromEntries(Object.entries(value).map(([key, member]) => [key, spoilt(member, key)]))
      : value;
  };
  return { pick, random, spoilt };
};

/** Each text beside what a reader makes of it, one a line, as a part of a file of answers. */
export const linesOf = async (texts, read) =>
  (await Promise.all(texts.map(async (text) => JSON.stringify([text, await read(text)])))).join(',\n');
export const answersOf = (parts) =>
  `{\n${Object.entries(parts)
    .map(([name, listed]) => `${JSON.stringify(name)}: [\n${listed}\n]`)
    .join(',\n')}\n}\n`;
