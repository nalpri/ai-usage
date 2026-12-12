import { describe, expect, test } from 'bun:test';
import { nextHeatmapFocusIndex, punchcardSessionMark, SESSION_SHAPE_POINT_RADIUS } from './overview-model';

describe('overview model', () => {
  test('moves heatmap focus by day and week while staying inside the calendar', () => {
    expect(nextHeatmapFocusIndex(10, 30, 'ArrowLeft')).toBe(3);
    expect(nextHeatmapFocusIndex(10, 30, 'ArrowRight')).toBe(17);
    expect(nextHeatmapFocusIndex(10, 30, 'ArrowUp')).toBe(9);
    expect(nextHeatmapFocusIndex(10, 30, 'ArrowDown')).toBe(11);
    expect(nextHeatmapFocusIndex(2, 30, 'Home')).toBe(0);
    expect(nextHeatmapFocusIndex(2, 30, 'End')).toBe(29);
    expect(nextHeatmapFocusIndex(1, 30, 'ArrowLeft')).toBe(0);
    expect(nextHeatmapFocusIndex(28, 30, 'ArrowRight')).toBe(29);
    expect(nextHeatmapFocusIndex(10, 30, 'Enter')).toBeNull();
  });

  test('makes busier Punchcard cells larger and brighter on the same relative scale', () => {
    expect(punchcardSessionMark(0, 4)).toEqual({ sizePx: 0, opacity: 0 });
    expect(punchcardSessionMark(1, 0)).toEqual({ sizePx: 0, opacity: 0 });
    const low = punchcardSessionMark(1, 100);
    const medium = punchcardSessionMark(50, 100);
    const high = punchcardSessionMark(100, 100);
    expect(low.sizePx).toBeGreaterThanOrEqual(4);
    expect(low.sizePx).toBeLessThan(5);
    expect(low.opacity).toBeGreaterThan(0);
    expect(low.opacity).toBeLessThan(medium.opacity);
    expect(medium.sizePx).toBe(9);
    expect(medium.sizePx).toBeLessThan(high.sizePx);
    expect(medium.opacity).toBeLessThan(high.opacity);
    expect(high).toEqual({ sizePx: 14, opacity: 1 });
    expect(punchcardSessionMark(1, 2)).toEqual(medium);
    expect(punchcardSessionMark(150, 100)).toEqual(high);
  });

  test('keeps Session Shape points at a fixed size', () => {
    expect(SESSION_SHAPE_POINT_RADIUS).toBe(4);
  });
});
