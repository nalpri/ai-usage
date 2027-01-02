import { byCodeUnit, canonicalJson, type JsonValue } from '../digest';

interface Row {
  readonly [key: string]: JsonValue;
}

const isRow = (value: JsonValue | undefined): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What is said of the file that keeps the state of a library, in the order of that file. */
const OF_THE_STATE: ReadonlySet<JsonValue | undefined> = new Set(['InvalidSkillOriginMetadata', 'InvalidSourceState']);

/** The Skill, or the directory that is none, of which something was said while the library was read. */
const readIn = (found: JsonValue): string | undefined => {
  if (!isRow(found) || OF_THE_STATE.has(found.code) || typeof found.targetId === 'string') {
    return;
  }
  return canonicalJson(found.skillName ?? found.path ?? null);
};

/** One Skill after the other by its name, where the library was read. All else keeps its place. */
const levelled = (diagnostics: readonly JsonValue[]): JsonValue => {
  const names = diagnostics.map(readIn);
  const places = [...names.keys()].filter((place) => names[place] !== undefined);
  // Those of one Skill stay in their order, since this one is stable.
  const sorted = places.toSorted((one, other) => byCodeUnit(names[one] ?? '', names[other] ?? ''));
  const from = new Map(places.map((place, index) => [place, sorted[index] ?? place]));
  return diagnostics.map((found, place) => diagnostics[from.get(place) ?? place] ?? found);
};

/**
 * An answer with what was said of the Skills of a library in the order of their names. An implementation says it as it
 * reads the directory, and the disk gives the names there in an order that no two trees share.
 */
export const withoutDiskOrder = (value: JsonValue): JsonValue => {
  if (Array.isArray(value)) {
    return value.map(withoutDiskOrder);
  }
  if (!isRow(value)) {
    return value;
  }
  const isLibrary = Array.isArray(value.skills) && Array.isArray(value.projections);
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      isLibrary && key === 'diagnostics' && Array.isArray(entry) ? levelled(entry) : withoutDiskOrder(entry),
    ]),
  );
};
