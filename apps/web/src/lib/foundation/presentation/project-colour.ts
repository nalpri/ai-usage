/**
 * Project identity colours: a fixed categorical palette of eight slots (`project.p1`…`p8` in the
 * design-system preset) and a deterministic assignment of projects to slots. Colour is never the
 * only channel: the colour marks a row or a filter, and the project's name is written beside it.
 *
 * Assignment is stable for a project and distinct among the projects shown together: each key
 * hashes (32-bit FNV-1a over its normalised UTF-8 bytes) to a preferred slot; keys are processed in
 * ascending hash order, and a key whose slot is taken moves to the next free slot upward,
 * cyclically. With more than eight keys the extra ones reuse their preferred slot. A key's slot can
 * therefore change only when a key with a lower hash enters or leaves the set; adding or removing a
 * key with a higher hash never moves it. A change can cascade: a lower-hash key that takes a slot
 * can push the key there to its next free slot, and that one the next.
 */

export const PROJECT_COLOUR_SLOT_COUNT = 8;

/** A palette slot, 0-based: slot `n` is the design token `project.p{n + 1}`. */
export type ProjectColourSlot = number;

const FNV_OFFSET_BASIS = 0x81_1c_9d_c5;
const FNV_PRIME = 0x01_00_01_93;
const encoder = new TextEncoder();

/** The key one project is known by: its name trimmed and lower-cased. */
export const projectColourKey = (name: string): string => name.trim().toLowerCase();

const UINT32_RANGE = 2 ** 32;
const BYTE_RANGE = 256;

/** `hash` (unsigned 32-bit) with its low byte XOR-ed with `byte`, in plain arithmetic. */
const xorLowByte = (hash: number, byte: number): number => {
  const low = hash % BYTE_RANGE;
  let mixed = 0;
  for (let bit = 1; bit < BYTE_RANGE; bit *= 2) {
    if (Math.floor(low / bit) % 2 !== Math.floor(byte / bit) % 2) {
      mixed += bit;
    }
  }
  return hash - low + mixed;
};

/** `Math.imul` answers a signed 32-bit product; read it back as unsigned. */
const unsigned32 = (value: number): number => {
  if (value < 0) {
    return value + UINT32_RANGE;
  }
  return value;
};

/** 32-bit FNV-1a over the UTF-8 bytes of `value`, as an unsigned integer. */
export const fnv1a32 = (value: string): number => {
  let hash = FNV_OFFSET_BASIS;
  for (const byte of encoder.encode(value)) {
    hash = unsigned32(Math.imul(xorLowByte(hash, byte), FNV_PRIME));
  }
  return hash;
};

const freeSlotFrom = (preferred: number, taken: readonly boolean[]): number => {
  for (let step = 0; step < PROJECT_COLOUR_SLOT_COUNT; step++) {
    const slot = (preferred + step) % PROJECT_COLOUR_SLOT_COUNT;
    if (!taken[slot]) {
      return slot;
    }
  }
  return preferred;
};

/**
 * The slot of every project key in the set, keyed by `projectColourKey`. Duplicates and case
 * variants are one key; blank keys get no slot (a session without a project shows no colour).
 */
export const assignProjectColours = (projectKeys: readonly string[]): ReadonlyMap<string, ProjectColourSlot> => {
  const keys = [...new Set(projectKeys.map(projectColourKey))]
    .filter((key) => key !== '')
    .map((key) => ({ hash: fnv1a32(key), key }))
    .sort((left, right) => left.hash - right.hash || (left.key < right.key ? -1 : Number(left.key > right.key)));
  const taken: boolean[] = new Array(PROJECT_COLOUR_SLOT_COUNT).fill(false);
  const slots = new Map<string, ProjectColourSlot>();
  for (const { hash, key } of keys) {
    const preferred = hash % PROJECT_COLOUR_SLOT_COUNT;
    const slot = freeSlotFrom(preferred, taken);
    taken[slot] = true;
    slots.set(key, slot);
  }
  return slots;
};
