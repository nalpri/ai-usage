import { describe, expect, test } from 'bun:test';
import type { ReportActivityCell, ReportActivityRange } from '@ai-usage/report-core/report-activity-range';
import {
  blendReliefs,
  FLAT_RELIEF,
  morphShare,
  RELIEF_COLUMNS,
  RELIEF_ROWS,
  reliefBins,
  reliefWall,
  type SceneRelief,
  sampleRelief,
  sceneRelief,
  soften,
  workingCell,
} from './ridgeline-relief';

const CELLS = RELIEF_ROWS * RELIEF_COLUMNS;
const DAY_MS = 86_400_000;
const dayKey = (index: number): string => new Date(Date.UTC(2026, 5, 1) + index * DAY_MS).toISOString().slice(0, 10);

/** An activity range of `days` local days starting on 1 June 2026. */
const range = (
  days: number,
  cells: readonly ReportActivityCell[],
  latest: ReportActivityRange['latest'] = null,
): ReportActivityRange => ({
  cells,
  from: dayKey(0),
  generatedAt: '2026-08-01T10:00:00.000Z',
  latest,
  revision: 'revision-a',
  to: dayKey(days - 1),
});

const at = (grid: Float32Array, row: number, column: number): number => grid[row * RELIEF_COLUMNS + column] ?? 0;

/** The cell where a grid is highest. */
const summit = (grid: Float32Array): { readonly column: number; readonly row: number; readonly value: number } => {
  let best = 0;
  for (let index = 1; index < grid.length; index += 1) {
    if ((grid[index] ?? 0) > (grid[best] ?? 0)) {
      best = index;
    }
  }
  return { column: best % RELIEF_COLUMNS, row: Math.floor(best / RELIEF_COLUMNS), value: grid[best] ?? 0 };
};

const columnOfDay = (day: number, days: number): number => Math.round((day / (days - 1)) * (RELIEF_COLUMNS - 1));
/** The row of a working-day slot: slot 0 (05:00) at the back, slot 23 (04:00) in front. */
const rowOfSlot = (slot: number): number => Math.round((1 - slot / 23) * (RELIEF_ROWS - 1));

describe('bins and working days', () => {
  test('one column per day up to 120 days, one per week beyond', () => {
    expect(reliefBins(1)).toEqual({ count: 1, size: 1 });
    expect(reliefBins(31)).toEqual({ count: 31, size: 1 });
    expect(reliefBins(120)).toEqual({ count: 120, size: 1 });
    expect(reliefBins(121)).toEqual({ count: 18, size: 7 });
    expect(reliefBins(365)).toEqual({ count: 53, size: 7 });
  });

  test('05:00 is at the back, and early hours stay in the same calendar column', () => {
    expect(workingCell(3, 5)).toEqual({ day: 3, slot: 0 });
    expect(workingCell(3, 14)).toEqual({ day: 3, slot: 9 });
    expect(workingCell(3, 23)).toEqual({ day: 3, slot: 18 });
    expect(workingCell(3, 0)).toEqual({ day: 3, slot: 19 });
    expect(workingCell(3, 4)).toEqual({ day: 3, slot: 23 });
    expect(workingCell(0, 2)).toEqual({ day: 0, slot: 21 });
  });
});

describe('the flat relief', () => {
  test('no range draws the shared flat relief', () => {
    expect(sceneRelief(undefined)).toBe(FLAT_RELIEF);
    expect(FLAT_RELIEF).toMatchObject({ days: 0, flat: true, key: 'none', now: null });
    expect(FLAT_RELIEF.heights).toHaveLength(CELLS);
    expect(FLAT_RELIEF.heights.every((height) => height === 0)).toBe(true);
  });

  test('a period without a session is flat over its own days', () => {
    const relief = sceneRelief(range(31, []));
    expect(relief).toMatchObject({ days: 31, flat: true, now: null });
    expect(relief.heights.every((height) => height === 0)).toBe(true);
    expect(relief.wall.every((share) => share === 0)).toBe(true);
    expect(relief.key).not.toBe(FLAT_RELIEF.key);
  });

  test('early activity on the first day contributes to the relief', () => {
    const relief = sceneRelief(range(31, [[0, 2, 9]], { day: 0, hour: 2, minutesAgo: 1 }));
    expect(relief.flat).toBe(false);
    expect(relief.now?.u).toBe(0);
  });
});

describe('the chronicle of a period', () => {
  test('heights and wall shares stay within 0..1 on the whole grid', () => {
    const cells: ReportActivityCell[] = Array.from({ length: 31 * 6 }, (_, index) => [
      Math.floor(index / 6),
      6 + (index % 6) * 3,
      1 + ((index * 7) % 11),
    ]);
    const relief = sceneRelief(range(31, cells));
    expect(relief.heights).toHaveLength(CELLS);
    expect(relief.wall).toHaveLength(CELLS);
    for (const grid of [relief.heights, relief.wall]) {
      for (const value of grid) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
    expect(relief.flat).toBe(false);
  });

  test('time runs from left to right: a session stands at the column of its day', () => {
    for (const day of [0, 7, 15, 30]) {
      const peak = summit(sceneRelief(range(31, [[day, 14, 3]])).heights);
      // Day 15 of 31 falls between two columns: either neighbour is its summit.
      expect(Math.abs(peak.column - (day / 30) * (RELIEF_COLUMNS - 1))).toBeLessThanOrEqual(0.5);
      expect(peak.value).toBeGreaterThan(0.75);
    }
  });

  test('the hour is the depth: 05:00 at the back, the end of the night in front', () => {
    expect(summit(sceneRelief(range(31, [[10, 5, 1]])).heights).row).toBe(RELIEF_ROWS - 1);
    expect(summit(sceneRelief(range(31, [[10, 14, 1]])).heights).row).toBe(rowOfSlot(9));
    expect(summit(sceneRelief(range(31, [[10, 23, 1]])).heights).row).toBe(rowOfSlot(18));
    // 04:00 on the eleventh stays on the eleventh, in the front row.
    const night = summit(sceneRelief(range(31, [[11, 4, 1]])).heights);
    expect(night.row).toBe(0);
    expect(night.column).toBe(columnOfDay(11, 31));
  });

  test('quiet hours stay visible below busier hours and empty hours stay flat', () => {
    const relief = sceneRelief(
      range(31, [
        [8, 14, 4],
        [12, 14, 2],
        [22, 14, 1],
      ]),
    );
    const row = rowOfSlot(9);
    const busiest = at(relief.heights, row, columnOfDay(8, 31));
    const middle = at(relief.heights, row, columnOfDay(12, 31));
    const quiet = at(relief.heights, row, columnOfDay(22, 31));
    expect(quiet / busiest).toBeGreaterThan(0.25);
    expect(quiet).toBeLessThan(middle);
    expect(middle).toBeLessThan(busiest);
    expect(at(relief.heights, row, columnOfDay(15, 31))).toBe(0);
  });

  test('beyond 120 days the columns are weeks', () => {
    const days = 210;
    const weeks = 30;
    const columnOfWeek = (week: number): number => Math.round((week / (weeks - 1)) * (RELIEF_COLUMNS - 1));
    expect(summit(sceneRelief(range(days, [[0, 14, 1]])).heights).column).toBe(columnOfWeek(0));
    expect(summit(sceneRelief(range(days, [[6, 14, 1]])).heights).column).toBe(columnOfWeek(0));
    expect(summit(sceneRelief(range(days, [[7, 14, 1]])).heights).column).toBe(columnOfWeek(1));
    expect(summit(sceneRelief(range(days, [[209, 14, 1]])).heights).column).toBe(RELIEF_COLUMNS - 1);
  });

  test('a short last week stands as high as a full week of the same daily rate', () => {
    // 121 days: seventeen full weeks, then a week of two days.
    const days = 121;
    const everyDay = Array.from({ length: days }, (_, day): ReportActivityCell => [day, 14, 1]);
    const relief = sceneRelief(range(days, everyDay));
    const row = rowOfSlot(9);
    const fullWeek = at(relief.heights, row, Math.round(RELIEF_COLUMNS / 2));
    expect(fullWeek).toBeGreaterThan(0.9);
    expect(at(relief.heights, row, RELIEF_COLUMNS - 1)).toBeCloseTo(fullWeek, 2);
  });

  test('is deterministic and never mutates the range', () => {
    const cells: ReportActivityCell[] = [
      [3, 9, 2],
      [3, 10, 5],
      [20, 22, 1],
    ];
    const source = range(31, cells);
    const frozen = JSON.stringify(source);
    const first = sceneRelief(source);
    const second = sceneRelief(source);
    expect(JSON.stringify(source)).toBe(frozen);
    expect(first.heights).toEqual(second.heights);
    expect(first.wall).toEqual(second.wall);
    expect(first.key).toBe(second.key);
  });
});

describe('a single day', () => {
  test('draws one chain across its plain hours, midnight on the left', () => {
    const chainRow = Math.round(0.34 * (RELIEF_ROWS - 1));
    const midnight = summit(sceneRelief(range(1, [[0, 0, 2]])).heights);
    const noon = summit(sceneRelief(range(1, [[0, 12, 2]])).heights);
    const late = summit(sceneRelief(range(1, [[0, 23, 2]])).heights);
    expect(midnight).toMatchObject({ column: 0, row: chainRow });
    expect(noon.column).toBe(Math.round((12 / 23) * (RELIEF_COLUMNS - 1)));
    expect(late).toMatchObject({ column: RELIEF_COLUMNS - 1, row: chainRow });
    expect(noon.value).toBeGreaterThan(0.95);
  });

  test('keeps its small hours: nothing moves to a day before', () => {
    const relief = sceneRelief(range(1, [[0, 2, 4]]));
    expect(relief.flat).toBe(false);
    expect(summit(relief.heights).column).toBe(Math.round((2 / 23) * (RELIEF_COLUMNS - 1)));
  });
});

describe('the wall', () => {
  const plateaus = (): Float32Array => {
    const heights = new Float32Array(CELLS);
    for (let row = 0; row < RELIEF_ROWS; row += 1) {
      for (let column = 0; column < RELIEF_COLUMNS; column += 1) {
        heights[row * RELIEF_COLUMNS + column] = column < RELIEF_COLUMNS / 2 ? 1 : 0.25;
      }
    }
    return heights;
  };

  test('piles the heights up from the front row: the busiest column reaches 1 at the back', () => {
    const wall = reliefWall(plateaus());
    expect(at(wall, RELIEF_ROWS - 1, 10)).toBeCloseTo(1, 4);
    expect(at(wall, 39, 10)).toBeCloseTo(0.5, 4);
    expect(at(wall, 0, 10)).toBeCloseTo(1 / RELIEF_ROWS, 4);
  });

  test('a quieter column reaches its share of the busiest raised to 0.7', () => {
    const wall = reliefWall(plateaus());
    expect(at(wall, RELIEF_ROWS - 1, 110)).toBeCloseTo(0.25 ** 0.7, 4);
    expect(at(wall, 39, 110)).toBeCloseTo(0.25 ** 0.7 / 2, 4);
  });

  test('never falls from the front row to the back', () => {
    const relief = sceneRelief(
      range(31, [
        [4, 9, 3],
        [4, 16, 1],
        [18, 21, 6],
        [27, 3, 2],
      ]),
    );
    for (let column = 0; column < RELIEF_COLUMNS; column += 1) {
      for (let row = 1; row < RELIEF_ROWS; row += 1) {
        expect(at(relief.wall, row, column)).toBeGreaterThanOrEqual(at(relief.wall, row - 1, column) - 1e-6);
      }
    }
  });

  test('is softened along the width: a step between two plateaus becomes a slope', () => {
    const wall = reliefWall(plateaus());
    const back = RELIEF_ROWS - 1;
    const middle = at(wall, back, RELIEF_COLUMNS / 2);
    expect(middle).toBeLessThan(at(wall, back, 10));
    expect(middle).toBeGreaterThan(at(wall, back, 110));
    for (let column = RELIEF_COLUMNS / 2 - 8; column < RELIEF_COLUMNS / 2 + 8; column += 1) {
      expect(at(wall, back, column + 1)).toBeLessThanOrEqual(at(wall, back, column));
    }
  });

  test('a single hour lifts its neighbours while the wall still rises fastest at that hour', () => {
    const spike = new Float32Array(CELLS);
    const row = Math.floor(RELIEF_ROWS / 2);
    spike.fill(1, row * RELIEF_COLUMNS, (row + 1) * RELIEF_COLUMNS);
    const wall = reliefWall(spike);
    const before = at(wall, row - 1, 10);
    const crest = at(wall, row, 10);
    const after = at(wall, row + 1, 10);
    expect(before).toBeGreaterThan(0);
    expect(crest - before).toBeGreaterThan(after - crest);
    expect(after).toBeLessThan(1);
    expect(at(wall, RELIEF_ROWS - 1, 10)).toBeCloseTo(1);
  });

  test('flat heights raise no wall', () => {
    expect(reliefWall(new Float32Array(CELLS)).every((share) => share === 0)).toBe(true);
  });
});

describe('softening', () => {
  test('one binomial pass spreads a spike over its neighbours and keeps a level ground level', () => {
    const spike = new Float32Array(CELLS);
    spike[5 * RELIEF_COLUMNS + 40] = 1;
    soften(spike, 1);
    expect([at(spike, 5, 39), at(spike, 5, 40), at(spike, 5, 41)]).toEqual([0.25, 0.5, 0.25]);
    expect(at(spike, 4, 40)).toBe(0);
    expect(at(spike, 6, 40)).toBe(0);

    const level = new Float32Array(CELLS).fill(0.4);
    soften(level, 12);
    expect(level.every((value) => Math.abs(value - 0.4) < 1e-6)).toBe(true);
  });

  test('no pass changes nothing', () => {
    const grid = new Float32Array(CELLS);
    grid[17] = 0.7;
    expect(soften(grid, 0)[17]).toBeCloseTo(0.7, 6);
  });
});

describe('the relief key', () => {
  const cells: ReportActivityCell[] = [
    [3, 9, 2],
    [20, 22, 1],
  ];
  const base = sceneRelief(range(31, cells)).key;

  test('changes with a count, an hour, a day and the window', () => {
    const variants = [
      range(31, [
        [3, 9, 3],
        [20, 22, 1],
      ]),
      range(31, [
        [3, 10, 2],
        [20, 22, 1],
      ]),
      range(31, [
        [4, 9, 2],
        [20, 22, 1],
      ]),
      range(31, [[3, 9, 2]]),
      range(32, cells),
    ];
    const keys = variants.map((variant) => sceneRelief(variant).key);
    expect(new Set([base, ...keys]).size).toBe(variants.length + 1);
  });

  test('a new revision with the same counts keeps the key, so nothing moves', () => {
    const republished = { ...range(31, cells), generatedAt: '2026-08-01T11:00:00.000Z', revision: 'revision-b' };
    expect(sceneRelief(republished).key).toBe(base);
  });

  test('changes when the latest session starts or stops counting as the present', () => {
    const recent = sceneRelief(range(31, cells, { day: 20, hour: 22, minutesAgo: 30 })).key;
    const old = sceneRelief(range(31, cells, { day: 20, hour: 22, minutesAgo: 31 })).key;
    expect(recent).not.toBe(base);
    expect(old).toBe(base);
  });
});

describe('the present', () => {
  const cells: ReportActivityCell[] = [
    [12, 14, 1],
    [30, 9, 2],
  ];

  test('is where the latest session sits, for thirty minutes after it', () => {
    expect(sceneRelief(range(31, cells, { day: 30, hour: 9, minutesAgo: 0 })).now).toEqual({ u: 1, v: 1 - 4 / 23 });
    expect(sceneRelief(range(31, cells, { day: 12, hour: 14, minutesAgo: 30 })).now).toEqual({
      u: 12 / 30,
      v: 1 - 9 / 23,
    });
    expect(sceneRelief(range(31, cells, { day: 30, hour: 9, minutesAgo: 31 })).now).toBeNull();
    expect(sceneRelief(range(31, cells)).now).toBeNull();
  });

  test('an early session sits at the front of its own date', () => {
    const relief = sceneRelief(
      range(
        31,
        [
          [12, 14, 1],
          [30, 2, 1],
        ],
        { day: 30, hour: 2, minutesAgo: 5 },
      ),
    );
    expect(relief.now).toEqual({ u: 1, v: 1 - 21 / 23 });
  });

  test('on a single day it sits on the chain at its plain hour', () => {
    expect(sceneRelief(range(1, [[0, 9, 2]], { day: 0, hour: 9, minutesAgo: 3 })).now).toEqual({ u: 9 / 23, v: 0.34 });
  });
});

describe('moving from one relief to the next', () => {
  test('every row starts at 0 and ends at 1', () => {
    for (const depth of [0, 0.3, 0.7, 1]) {
      expect(morphShare(0, depth)).toBe(0);
      expect(morphShare(1, depth)).toBe(1);
    }
  });

  test('the front rows move first and the wave runs to the back', () => {
    expect(morphShare(0.3, 0)).toBeGreaterThan(0.4);
    expect(morphShare(0.3, 1)).toBe(0);
    expect(morphShare(0.625, 0)).toBe(1);
    expect(morphShare(0.625, 1)).toBeLessThan(0.5);
    for (const progress of [0.2, 0.4, 0.6, 0.8]) {
      expect(morphShare(progress, 0)).toBeGreaterThanOrEqual(morphShare(progress, 0.5));
      expect(morphShare(progress, 0.5)).toBeGreaterThanOrEqual(morphShare(progress, 1));
    }
  });

  test('a row never moves back', () => {
    for (const depth of [0, 0.5, 1]) {
      let previous = 0;
      for (let step = 0; step <= 50; step += 1) {
        const share = morphShare(step / 50, depth);
        expect(share).toBeGreaterThanOrEqual(previous);
        previous = share;
      }
    }
  });

  test('progress and depth outside 0..1 are clamped', () => {
    expect(morphShare(-1, 0)).toBe(0);
    expect(morphShare(2, 1)).toBe(1);
    expect(morphShare(0.5, -3)).toBe(morphShare(0.5, 0));
    expect(morphShare(0.5, 3)).toBe(morphShare(0.5, 1));
  });

  const level = (height: number, wall: number): Pick<SceneRelief, 'heights' | 'wall'> => ({
    heights: new Float32Array(CELLS).fill(height),
    wall: new Float32Array(CELLS).fill(wall),
  });

  test('a blend is the first relief at 0, the second at 1, and in between each row at its own share', () => {
    const from = level(0.2, 0.1);
    const to = level(0.8, 0.9);
    expect(blendReliefs(from, to, 0).heights).toEqual(from.heights);
    expect(blendReliefs(from, to, 1).wall).toEqual(to.wall);

    const middle = blendReliefs(from, to, 0.4);
    for (const row of [0, 20, 40, RELIEF_ROWS - 1]) {
      const share = morphShare(0.4, row / (RELIEF_ROWS - 1));
      expect(at(middle.heights, row, 60)).toBeCloseTo(0.2 + 0.6 * share, 5);
      expect(at(middle.wall, row, 60)).toBeCloseTo(0.1 + 0.8 * share, 5);
    }
    expect(at(middle.heights, 0, 60)).toBeGreaterThan(at(middle.heights, RELIEF_ROWS - 1, 60));
  });

  test('a point is read between its four cells', () => {
    const heights = new Float32Array(CELLS);
    heights[0] = 1;
    heights[1] = 0.5;
    heights[RELIEF_COLUMNS] = 0.25;
    const relief = { heights, wall: new Float32Array(CELLS).fill(0.3) };
    const column = 1 / (RELIEF_COLUMNS - 1);
    const row = 1 / (RELIEF_ROWS - 1);

    expect(sampleRelief(relief, 0, 0)).toEqual({ height: 1, wall: expect.closeTo(0.3, 6) });
    expect(sampleRelief(relief, column, 0).height).toBeCloseTo(0.5, 6);
    expect(sampleRelief(relief, column / 2, 0).height).toBeCloseTo(0.75, 6);
    expect(sampleRelief(relief, 0, row / 2).height).toBeCloseTo(0.625, 6);
    expect(sampleRelief(relief, -4, -4).height).toBe(1);
    expect(sampleRelief(relief, 9, 9).height).toBe(0);
  });
});

test('an isolated week is still visible at the five-year limit', () => {
  const days = 1830;
  expect(sceneRelief(range(days, [[7, 12, 42]])).flat).toBe(false);
  expect(reliefBins(days).count).toBeLessThanOrEqual(RELIEF_COLUMNS);
});
