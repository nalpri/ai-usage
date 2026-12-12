/**
 * The relief the ridgeline scene draws for one activity range: a grid of heights and the wall they
 * stand on, in data space. Across is time (the period, oldest on the left), depth is the hour of the
 * working day (05:00 at the back, the end of the night in front). Pure and deterministic: no DOM, no
 * canvas, no layout. `ridgeline-scene.ts` projects it and `ridgeline-scene-renderer.ts` draws it.
 */
import { type ReportActivityRange, reportActivityDayCount } from '@ai-usage/report-core/report-activity-range';

/** The grid every relief is resampled to: rows along the depth, columns along the width. */
export const RELIEF_ROWS = 80;
export const RELIEF_COLUMNS = 120;
const CELLS = RELIEF_ROWS * RELIEF_COLUMNS;
const HOURS = 24;
/** Rotate the depth to put 05:00 at the back without changing the calendar date. */
const WORKING_DAY_START = 5;
/** Daily bins up to this many days, weekly bins beyond (the timeline's own limit). */
const DAILY_BIN_LIMIT = 120;
const WEEK = 7;
/** Heights are a count over the busiest cell, raised to this exponent so quiet hours still read. */
const HEIGHT_EXPONENT = 0.42;
const WALL_EXPONENT = 0.7;
const WALL_SOFTENING = 44;
// A single busy hour should lift the surrounding contours without cutting a vertical cliff.
const LOCAL_RISE = 0.28;
/** One day draws a single chain across its hours, standing at this depth. */
const DAY_CHAIN_DEPTH = 0.34;
const DAY_CHAIN_SPREAD = 0.1;
/** The latest session counts as the present for this long after it. */
const PRESENT_MINUTES = 30;
const KEY_MODULUS = 2_147_483_647;

/** A point of the relief in data space: `u` across (0 oldest, 1 latest), `v` in depth (0 in front). */
export interface ReliefPoint {
  readonly u: number;
  readonly v: number;
}

export interface SceneRelief {
  /** The local days the relief covers; 0 when there is no range to draw. */
  readonly days: number;
  /** True when no session stands in it: the ground stays flat and no wall rises. */
  readonly flat: boolean;
  /** `RELIEF_ROWS × RELIEF_COLUMNS` heights in 0..1, row 0 in front. */
  readonly heights: Float32Array;
  /** Changes exactly when the range's window or counts change. */
  readonly key: string;
  /** Where the latest session sits, while it still counts as the present. */
  readonly now: ReliefPoint | null;
  /**
   * `RELIEF_ROWS × RELIEF_COLUMNS` shares in 0..1: how high on the wall each cell stands, the heights
   * piled up from the front row and eased along the slope of their column.
   */
  readonly wall: Float32Array;
}

const unit = (value: number): number => Math.min(1, Math.max(0, value));

/** The flat relief: nothing to draw. One shared instance; reliefs are never mutated. */
export const FLAT_RELIEF: SceneRelief = {
  days: 0,
  flat: true,
  heights: new Float32Array(CELLS),
  key: 'none',
  now: null,
  wall: new Float32Array(CELLS),
};

/** Use whole weeks once days crowd. Never shrink more source bins than there
 * are grid columns: interpolation would skip some of them entirely. */
export const reliefBins = (days: number): { readonly count: number; readonly size: number } => {
  const size = days <= DAILY_BIN_LIMIT ? 1 : WEEK * Math.ceil(days / (WEEK * RELIEF_COLUMNS));
  return { count: Math.ceil(days / size), size };
};

/* The horizontal axis uses the same dates as the calendar and the interactive selection. */
export const workingCell = (day: number, hour: number): { readonly day: number; readonly slot: number } => ({
  day,
  slot: (hour + HOURS - WORKING_DAY_START) % HOURS,
});

/** The period from left to right, the hours of the working day in depth (05:00 at the back). */
const chronicle = (
  range: ReportActivityRange,
  days: number,
): { readonly columns: number; readonly raw: Float32Array } => {
  const { count, size } = reliefBins(days);
  const hourly = new Float32Array(HOURS * count);
  for (const [day, hour, sessions] of range.cells) {
    const cell = workingCell(day, hour);
    const column = Math.floor(cell.day / size);
    // A column is the daily rate of the days it holds: the last week may be short.
    const held = Math.min(size, days - column * size);
    const index = cell.slot * count + column;
    hourly[index] = (hourly[index] ?? 0) + sessions / held;
  }
  const raw = new Float32Array(RELIEF_ROWS * count);
  for (let row = 0; row < RELIEF_ROWS; row += 1) {
    const position = (1 - row / (RELIEF_ROWS - 1)) * (HOURS - 1);
    const slot = Math.floor(position);
    const next = Math.min(HOURS - 1, slot + 1);
    const share = position - slot;
    for (let column = 0; column < count; column += 1) {
      raw[row * count + column] =
        (hourly[slot * count + column] ?? 0) * (1 - share) + (hourly[next * count + column] ?? 0) * share;
    }
  }
  return { columns: count, raw };
};

/** One day: a single chain across the hours of that day, midnight on the left. */
const dayChain = (range: ReportActivityRange): { readonly columns: number; readonly raw: Float32Array } => {
  const hourly = new Float32Array(HOURS);
  for (const [, hour, sessions] of range.cells) {
    hourly[hour] = (hourly[hour] ?? 0) + sessions;
  }
  const raw = new Float32Array(RELIEF_ROWS * HOURS);
  for (let row = 0; row < RELIEF_ROWS; row += 1) {
    const profile = Math.exp(-(((row / (RELIEF_ROWS - 1) - DAY_CHAIN_DEPTH) / DAY_CHAIN_SPREAD) ** 2));
    for (let hour = 0; hour < HOURS; hour += 1) {
      raw[row * HOURS + hour] = profile * (hourly[hour] ?? 0);
    }
  }
  return { columns: HOURS, raw };
};

/** Stretches `columns` columns to the grid's width, linearly. */
const resample = (raw: Float32Array, columns: number): Float32Array => {
  const out = new Float32Array(CELLS);
  for (let row = 0; row < RELIEF_ROWS; row += 1) {
    for (let column = 0; column < RELIEF_COLUMNS; column += 1) {
      const position = (column / (RELIEF_COLUMNS - 1)) * (columns - 1);
      const left = Math.floor(position);
      const right = Math.min(columns - 1, left + 1);
      const share = position - left;
      out[row * RELIEF_COLUMNS + column] =
        (raw[row * columns + left] ?? 0) * (1 - share) + (raw[row * columns + right] ?? 0) * share;
    }
  }
  return out;
};

/** Binomial passes along the width: they round the tents a linear resample leaves between two columns. */
export const soften = (grid: Float32Array, passes: number): Float32Array => {
  const line = new Float32Array(RELIEF_COLUMNS);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let row = 0; row < RELIEF_ROWS; row += 1) {
      const start = row * RELIEF_COLUMNS;
      for (let column = 0; column < RELIEF_COLUMNS; column += 1) {
        const before = grid[start + Math.max(0, column - 1)] ?? 0;
        const after = grid[start + Math.min(RELIEF_COLUMNS - 1, column + 1)] ?? 0;
        line[column] = (before + 2 * (grid[start + column] ?? 0) + after) / 4;
      }
      grid.set(line, start);
    }
  }
  return grid;
};

/** Heights as a share of the busiest raw cell, softened, then raised to the height exponent. */
const finish = (raw: Float32Array, columns: number, passes: number): Float32Array => {
  let busiest = 0;
  for (const value of raw) {
    busiest = Math.max(busiest, value);
  }
  const heights = soften(resample(raw, columns), passes);
  if (busiest > 0) {
    for (let index = 0; index < heights.length; index += 1) {
      heights[index] = ((heights[index] ?? 0) / busiest) ** HEIGHT_EXPONENT;
    }
  }
  return heights;
};

/**
 * The wall under a grid of heights: per column, the heights piled up from the front row, scaled so
 * the tallest column reaches 1 and the others their share of it raised to the wall exponent.
 */
export const reliefWall = (heights: Float32Array): Float32Array => {
  const wall = new Float32Array(CELLS);
  let tallest = 1e-6;
  for (let column = 0; column < RELIEF_COLUMNS; column += 1) {
    let sum = 0;
    for (let row = 0; row < RELIEF_ROWS; row += 1) {
      sum += heights[row * RELIEF_COLUMNS + column] ?? 0;
      wall[row * RELIEF_COLUMNS + column] = sum;
    }
    tallest = Math.max(tallest, sum);
  }
  for (let column = 0; column < RELIEF_COLUMNS; column += 1) {
    const total = wall[(RELIEF_ROWS - 1) * RELIEF_COLUMNS + column] ?? 0;
    const scale = total > 0 ? (total / tallest) ** WALL_EXPONENT / total : 0;
    for (let row = 0; row < RELIEF_ROWS; row += 1) {
      const index = row * RELIEF_COLUMNS + column;
      const slope = (total * (row + 1)) / RELIEF_ROWS;
      wall[index] = (slope + ((wall[index] ?? 0) - slope) * LOCAL_RISE) * scale;
    }
  }
  return soften(wall, WALL_SOFTENING);
};

const reliefKey = (range: ReportActivityRange): string => {
  let hash = 7;
  for (const [day, hour, sessions] of range.cells) {
    hash = (hash * 31 + day * HOURS + hour + 1) % KEY_MODULUS;
    hash = (hash * 131 + sessions) % KEY_MODULUS;
  }
  const present = range.latest && range.latest.minutesAgo <= PRESENT_MINUTES ? 'p' : '';
  return `${range.from}..${range.to}/${range.cells.length}/${hash.toString(36)}${present}`;
};

const presentPoint = (range: ReportActivityRange, days: number): ReliefPoint | null => {
  const latest = range.latest;
  if (latest === null || latest.minutesAgo > PRESENT_MINUTES) {
    return null;
  }
  if (days === 1) {
    return { u: latest.hour / (HOURS - 1), v: DAY_CHAIN_DEPTH };
  }
  const cell = workingCell(latest.day, latest.hour);
  const { count, size } = reliefBins(days);
  return { u: unit(Math.floor(cell.day / size) / (count - 1)), v: 1 - cell.slot / (HOURS - 1) };
};

/**
 * The relief of an activity range; the flat relief when there is none. A single day draws one chain
 * across its hours. Longer periods keep whole calendar days, matching the report and its date control.
 */
export const sceneRelief = (range: ReportActivityRange | undefined): SceneRelief => {
  if (range === undefined) {
    return FLAT_RELIEF;
  }
  const days = reportActivityDayCount(range);
  const { columns, raw } = days === 1 ? dayChain(range) : chronicle(range, days);
  let softening = 0;
  if (days > 1) {
    softening = columns <= 40 ? 3 : 1;
  }
  const heights = finish(raw, columns, softening);
  const flat = !heights.some((height) => height > 0);
  return {
    days,
    flat,
    heights,
    key: reliefKey(range),
    now: flat ? null : presentPoint(range, days),
    wall: reliefWall(heights),
  };
};

/**
 * How far a row has moved at progress `progress` (0..1) of a change of relief: the front rows move
 * first and the wave runs to the back (`depth` 0 in front, 1 at the back), eased at both ends.
 */
export const morphShare = (progress: number, depth: number): number => {
  const local = unit(progress * 1.6 - unit(depth) * 0.6);
  return local * local * (3 - 2 * local);
};

/** The relief on screen at `progress` of a change from one relief to the next: each row at its own share. */
export const blendReliefs = (
  from: Pick<SceneRelief, 'heights' | 'wall'>,
  to: Pick<SceneRelief, 'heights' | 'wall'>,
  progress: number,
): { readonly heights: Float32Array; readonly wall: Float32Array } => {
  const heights = new Float32Array(CELLS);
  const wall = new Float32Array(CELLS);
  for (let row = 0; row < RELIEF_ROWS; row += 1) {
    const share = morphShare(progress, row / (RELIEF_ROWS - 1));
    for (let column = 0; column < RELIEF_COLUMNS; column += 1) {
      const index = row * RELIEF_COLUMNS + column;
      heights[index] = (from.heights[index] ?? 0) + ((to.heights[index] ?? 0) - (from.heights[index] ?? 0)) * share;
      wall[index] = (from.wall[index] ?? 0) + ((to.wall[index] ?? 0) - (from.wall[index] ?? 0)) * share;
    }
  }
  return { heights, wall };
};

/** The height and wall share at a point of a relief, bilinear between its four cells. */
export const sampleRelief = (
  relief: Pick<SceneRelief, 'heights' | 'wall'>,
  u: number,
  v: number,
): { readonly height: number; readonly wall: number } => {
  const across = unit(u) * (RELIEF_COLUMNS - 1);
  const left = Math.floor(across);
  const right = Math.min(RELIEF_COLUMNS - 1, left + 1);
  const along = across - left;
  const depth = unit(v) * (RELIEF_ROWS - 1);
  const front = Math.floor(depth);
  const back = Math.min(RELIEF_ROWS - 1, front + 1);
  const between = depth - front;
  const at = (grid: Float32Array): number => {
    const near =
      (grid[front * RELIEF_COLUMNS + left] ?? 0) * (1 - along) + (grid[front * RELIEF_COLUMNS + right] ?? 0) * along;
    const far =
      (grid[back * RELIEF_COLUMNS + left] ?? 0) * (1 - along) + (grid[back * RELIEF_COLUMNS + right] ?? 0) * along;
    return near * (1 - between) + far * between;
  };
  return { height: at(relief.heights), wall: at(relief.wall) };
};
