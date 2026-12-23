import { canonicalJson, type JsonValue } from '../digest';
import { LABEL, mapStrings } from './opaque';

const isObject = (value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Stands for an identifier that corresponds to none yet. */
const UNMATCHED = '<id>';

const labelsIn = (text: string): string[] => text.match(LABEL) ?? [];

/** Entries whose key names an identifier have no fixed place. The others are found by their key. */
const isNamedAfterIdentifier = ([key]: readonly [string, JsonValue]): boolean => labelsIn(key).length > 0;

/** What a value says of the identifiers that already correspond, and that it holds others. */
type ShapeOf = (value: JsonValue) => string;

/**
 * Entries of two lists that stand for each other: those of the same shape first, each used once and in order, then
 * whatever is left, in order. One entry too many then shifts none of the others.
 */
const aligned = (
  ours: readonly JsonValue[],
  theirs: readonly JsonValue[],
  [shapeOfOurs, shapeOfTheirs]: readonly [ShapeOf, ShapeOf],
): (readonly [JsonValue, JsonValue])[] => {
  const waiting = new Map<string, number[]>();
  for (const [index, entry] of theirs.entries()) {
    const shape = shapeOfTheirs(entry);
    waiting.set(shape, [...(waiting.get(shape) ?? []), index]);
  }
  const found: (readonly [JsonValue, JsonValue])[] = [];
  const left: JsonValue[] = [];
  for (const entry of ours) {
    const index = waiting.get(shapeOfOurs(entry))?.shift();
    if (index === undefined) {
      left.push(entry);
    } else {
      found.push([entry, theirs[index] ?? null]);
    }
  }
  const remaining = [...waiting.values()].flat().sort((one, other) => one - other);
  const pairs = remaining
    .slice(0, left.length)
    .map((index, place): readonly [JsonValue, JsonValue] => [left[place] ?? null, theirs[index] ?? null]);
  return [...found, ...pairs];
};

/** Each pair of texts found at the same place of two values. */
function* textsAtOnePlace(
  one: JsonValue | undefined,
  other: JsonValue | undefined,
  shapes: readonly [ShapeOf, ShapeOf],
): Generator<readonly [string, string]> {
  if (typeof one === 'string' && typeof other === 'string') {
    yield [one, other];
  } else if (Array.isArray(one) && Array.isArray(other)) {
    for (const [ours, theirs] of aligned(one, other, shapes)) {
      yield* textsAtOnePlace(ours, theirs, shapes);
    }
  } else if (isObject(one) && isObject(other)) {
    for (const [key, entry] of Object.entries(one).filter((named) => !isNamedAfterIdentifier(named))) {
      yield* textsAtOnePlace(entry, other[key], shapes);
    }
    const [ours, theirs] = [one, other].map((value) => Object.entries(value).filter(isNamedAfterIdentifier));
    yield* textsAtOnePlace(ours, theirs, shapes);
  }
}

const isSameBeside = (one: string, other: string): boolean =>
  one.replaceAll(LABEL, '') === other.replaceAll(LABEL, '') && labelsIn(one).length === labelsIn(other).length;

/**
 * The candidate with its random identifiers named as in the reference, one step after the other. Two identifiers
 * correspond when they first appear at the same place, and one never corresponds to two. A reference to another
 * object then differs, and an identifier too many differs where it stands instead of renaming every later one.
 */
export const withCorrespondingIdentifiers = (
  reference: readonly JsonValue[],
  candidate: readonly JsonValue[],
): JsonValue[] => {
  const names = new Map<string, string>();
  const taken = new Set<string>();
  const learnFrom = (ours: string, theirs: string): void => {
    const theirLabels = labelsIn(theirs);
    for (const [index, ourLabel] of labelsIn(ours).entries()) {
      const theirLabel = theirLabels[index] ?? '';
      if (!(names.has(theirLabel) || taken.has(ourLabel))) {
        names.set(theirLabel, ourLabel);
        taken.add(ourLabel);
      }
    }
  };
  const shapes: readonly [ShapeOf, ShapeOf] = [
    (value) => canonicalJson(value).replaceAll(LABEL, (label) => (taken.has(label) ? label : UNMATCHED)),
    (value) => canonicalJson(value).replaceAll(LABEL, (label) => names.get(label) ?? UNMATCHED),
  ];
  for (const [index, step] of reference.entries()) {
    for (const [ours, theirs] of textsAtOnePlace(step, candidate[index], shapes)) {
      if (isSameBeside(ours, theirs)) {
        learnFrom(ours, theirs);
      }
    }
  }
  return candidate.map((step) =>
    mapStrings(step, (text) => text.replaceAll(LABEL, (label) => names.get(label) ?? `<unmatched ${label.slice(1)}`)),
  );
};
