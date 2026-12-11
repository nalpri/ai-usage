import { describe, expect, test } from 'bun:test';
import {
  assignProjectColours,
  fnv1a32,
  PROJECT_COLOUR_SLOT_COUNT,
  projectColourKey,
  projectMonogram,
} from './project-colour';

const NAMES = [
  'ai-usage',
  'nixos',
  'pixdesignsystem',
  'dotfiles',
  'website',
  'notes',
  'infra',
  'blog',
  'scratch',
  'api',
  'mobile',
  'docs',
] as const;

const slotsOf = (keys: readonly string[]) => [...assignProjectColours(keys).values()];

describe('fnv1a32', () => {
  test('matches the published FNV-1a 32-bit vectors', () => {
    expect(fnv1a32('')).toBe(0x81_1c_9d_c5);
    expect(fnv1a32('a')).toBe(0xe4_0c_29_2c);
    expect(fnv1a32('foobar')).toBe(0xbf_9c_f9_68);
  });
});

describe('assignProjectColours', () => {
  test('an empty set assigns nothing', () => {
    expect(assignProjectColours([]).size).toBe(0);
    expect(assignProjectColours(['', '  ']).size).toBe(0);
  });

  test('is deterministic and independent of input order', () => {
    const forward = assignProjectColours(NAMES);
    const reversed = assignProjectColours([...NAMES].reverse());
    expect([...reversed.entries()].sort()).toEqual([...forward.entries()].sort());
    expect(assignProjectColours(NAMES)).toEqual(forward);
  });

  test('up to eight keys always take eight distinct slots', () => {
    for (let start = 0; start + PROJECT_COLOUR_SLOT_COUNT <= NAMES.length; start++) {
      for (let size = 1; size <= PROJECT_COLOUR_SLOT_COUNT; size++) {
        const slots = slotsOf(NAMES.slice(start, start + size));
        expect(new Set(slots).size).toBe(size);
        expect(slots.every((slot) => slot >= 0 && slot < PROJECT_COLOUR_SLOT_COUNT)).toBe(true);
      }
    }
  });

  test('past eight keys, the extra ones reuse their preferred slot', () => {
    const assignment = assignProjectColours(NAMES);
    expect(assignment.size).toBe(NAMES.length);
    const ordered = [...NAMES].map(projectColourKey).sort((left, right) => fnv1a32(left) - fnv1a32(right));
    for (const key of ordered.slice(PROJECT_COLOUR_SLOT_COUNT)) {
      expect(assignment.get(key)).toBe(fnv1a32(key) % PROJECT_COLOUR_SLOT_COUNT);
    }
  });

  test('duplicates and case variants are one key', () => {
    const assignment = assignProjectColours(['AI-Usage', 'ai-usage', ' ai-usage ', 'nixos']);
    expect([...assignment.keys()].sort()).toEqual(['ai-usage', 'nixos']);
  });

  test('adding or removing a key with a higher hash never moves an existing key', () => {
    const keys = NAMES.map(projectColourKey);
    // Every window of the sample names as the shown set, with every other name added or removed.
    for (let start = 0; start < keys.length; start++) {
      const shown = keys.slice(start, start + 6);
      for (const other of keys) {
        const without = assignProjectColours(shown.filter((key) => key !== other));
        const withOther = assignProjectColours([...shown, other]);
        for (const key of shown.filter((candidate) => fnv1a32(candidate) < fnv1a32(other))) {
          expect(withOther.get(key), `${key} with ${other}`).toBe(without.get(key));
        }
      }
    }
  });

  test('a key moves when a lower-hash key claiming its slot enters, and returns when it leaves', () => {
    const keys = NAMES.map(projectColourKey);
    const pair = keys
      .flatMap((first) => keys.map((second) => [first, second] as const))
      .find(
        ([first, second]) =>
          fnv1a32(first) < fnv1a32(second) &&
          fnv1a32(first) % PROJECT_COLOUR_SLOT_COUNT === fnv1a32(second) % PROJECT_COLOUR_SLOT_COUNT,
      );
    if (pair === undefined) {
      throw new Error('The sample names hold no two keys with one preferred slot.');
    }
    const [low, high] = pair;
    const alone = assignProjectColours([high]).get(high);
    const together = assignProjectColours([high, low]);
    expect(alone).toBe(fnv1a32(high) % PROJECT_COLOUR_SLOT_COUNT);
    expect(together.get(low)).toBe(alone);
    expect(together.get(high)).toBe(((alone ?? 0) + 1) % PROJECT_COLOUR_SLOT_COUNT);
  });
});

describe('projectMonogram', () => {
  test('two words give their initials, one word its first two letters', () => {
    expect(projectMonogram('ai-usage')).toBe('AU');
    expect(projectMonogram('nixos')).toBe('NI');
    expect(projectMonogram('pixdesignsystem')).toBe('PI');
    expect(projectMonogram('myProject')).toBe('MP');
    expect(projectMonogram('HTTPServer')).toBe('HS');
    expect(projectMonogram('dot_files.v2')).toBe('DF');
  });

  test('a one-letter or empty name still answers', () => {
    expect(projectMonogram('x')).toBe('X');
    expect(projectMonogram('--')).toBe('?');
    expect(projectMonogram('')).toBe('?');
  });
});
