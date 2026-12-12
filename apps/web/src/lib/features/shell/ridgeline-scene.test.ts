import { describe, expect, test } from 'bun:test';
import {
  activityShares,
  CAMERA,
  clearingBoxes,
  colourAlpha,
  FALLBACK_GROUND,
  FAR_DEPTH,
  freeGap,
  grainTile,
  headGeometry,
  MAX_RANGE_WIDTH,
  MIN_FREE_GAP,
  NEAR_DEPTH,
  parseSceneColour,
  project,
  ROW_COUNT,
  rangeBand,
  rangeSpan,
  rise,
  SCENE_TAIL,
  type SceneLayoutInput,
  type ScenePalette,
  sceneIsDisplayed,
  scenePaintKey,
  sceneStage,
  sceneTextIsBare,
  sceneView,
  terrain,
} from './ridgeline-scene';

const palette: ScenePalette = {
  base: [7, 6, 26],
  crest: [212, 203, 255],
  glow: [118, 98, 250],
  line: [141, 123, 255],
  range: [77, 255, 176],
};
const days = (counts: readonly number[]) =>
  counts.map((sessions, index) => ({ date: `2026-11-${index + 1}`, sessions }));
const thirty = days(Array.from({ length: 30 }, (_, index) => (index * 7) % 11));
const layout = (overrides: Partial<SceneLayoutInput> = {}): SceneLayoutInput => ({
  clearings: [{ height: 40, left: 40, top: 60, width: 300 }],
  head: { gap: { left: 600, right: 1200 }, ground: 190, tall: 96 },
  palette,
  ratio: 1,
  shares: activityShares(thirty),
  width: 1440,
  ...overrides,
});

describe('projection', () => {
  const view = sceneView(190, 96);
  test('the horizon sits high in the head band and the range crosses it half-way down', () => {
    expect(view.eye).toBeGreaterThanOrEqual(62);
    expect(view.eye).toBeLessThan(190);
    expect(view.eye + view.foot).toBeLessThan(190);
    expect(view.depth).toBeGreaterThan(0);
    expect(view.crest).toBeGreaterThan(0);
  });
  test('farther points converge on the horizon, from below and towards the vanishing point', () => {
    let previous = project(view, 700, 300, 0, NEAR_DEPTH);
    for (let z = NEAR_DEPTH + 50; z <= FAR_DEPTH; z += 50) {
      const next = project(view, 700, 300, 0, z);
      expect(next.y).toBeLessThan(previous.y);
      expect(next.y).toBeGreaterThan(view.eye);
      expect(Math.abs(next.x - 700)).toBeLessThan(Math.abs(previous.x - 700));
      previous = next;
    }
  });
  test('screen position grows with world position across and falls with height', () => {
    const left = project(view, 700, -100, 0, 400);
    const right = project(view, 700, 100, 0, 400);
    expect(right.x).toBeGreaterThan(left.x);
    expect(project(view, 700, 0, 20, 400).y).toBeLessThan(project(view, 700, 0, 0, 400).y);
  });
});

describe('terrain', () => {
  test('rows run far to near, every point finite and within the swell of its row', () => {
    const flat = sceneStage(layout({ shares: [] }));
    const { rows, view, xs } = terrain(flat);
    expect(rows).toHaveLength(ROW_COUNT);
    expect(rows[0]?.depth).toBeCloseTo(FAR_DEPTH);
    expect(rows.at(-1)?.depth).toBeCloseTo(NEAR_DEPTH);
    for (let index = 1; index < rows.length; index += 1) {
      expect(rows[index]?.depth ?? 0).toBeLessThan(rows[index - 1]?.depth ?? 0);
      expect(rows[index]?.close ?? 0).toBeGreaterThan(rows[index - 1]?.close ?? 0);
    }
    expect(xs[0]).toBeLessThan(0);
    expect(xs.at(-1)).toBeGreaterThanOrEqual(flat.width);
    for (const row of rows) {
      expect(row.ys).toHaveLength(xs.length);
      // Swell (18) plus grain (1.6): the most the ground moves without a range.
      const bound = 19.7 * row.scale;
      for (const y of row.ys) {
        expect(Number.isFinite(y)).toBe(true);
        expect(Math.abs(y - (view.eye + CAMERA * row.scale))).toBeLessThanOrEqual(bound);
      }
      expect(row.strength).toBe(0);
    }
  });
  test('is deterministic', () => {
    expect(terrain(sceneStage(layout()))).toEqual(terrain(sceneStage(layout())));
  });
  test('the activity lifts the rows near its depth inside its span only', () => {
    const stage = sceneStage(layout());
    const { rows, xs, halo } = terrain(stage);
    expect(halo).not.toBeNull();
    const strongest = Math.max(...rows.map((row) => row.strength));
    expect(strongest).toBeGreaterThan(0.5);
    expect(strongest).toBeLessThanOrEqual(1);
    const span = stage.span;
    if (!span) {
      throw new Error('Expected a range');
    }
    // Same span and vanishing point, no activity: only the range's own lift differs.
    const flat = terrain({ ...stage, shares: [] });
    const { view } = terrain(stage);
    for (const [rowIndex, row] of rows.entries()) {
      // The span is set at the range's depth; each row sees it through its own perspective.
      const widen = view.depth / row.depth;
      const left = stage.vpx + (span.left - stage.vpx) * widen;
      const right = stage.vpx + (span.right - stage.vpx) * widen;
      for (const [index, x] of xs.entries()) {
        if (x < left || x > right) {
          expect(row.ys[index]).toBeCloseTo(flat.rows[rowIndex]?.ys[index] ?? 0, 6);
        }
      }
    }
  });
});

describe('activity', () => {
  test('shares are relative to the busiest day', () => {
    expect(activityShares(days([0, 5, 10]))).toEqual([0, 0.5, 1]);
  });
  test('absent, empty, single, all-zero or negative activity raises nothing', () => {
    expect(activityShares(undefined)).toEqual([]);
    expect(activityShares([])).toEqual([]);
    expect(activityShares(days([4]))).toEqual([]);
    expect(activityShares(days([0, 0, 0]))).toEqual([]);
    expect(activityShares(days([-3, 0]))).toEqual([]);
  });
  test('quiet days stay visible below busier ones and both ends meet the ground', () => {
    const flat = Array.from({ length: 30 }, () => 0);
    for (const along of [0, 0.2, 0.5, 0.9, 1]) {
      expect(rise(flat, along)).toBe(0);
    }
    const full = Array.from({ length: 30 }, () => 1);
    expect(rise(full, 0.5)).toBe(1);
    const activity = [0, 0.25, 0.5, 1, 0];
    const quiet = rise(activity, 0.25);
    const middle = rise(activity, 0.5);
    expect(quiet).toBeGreaterThan(0.25);
    expect(quiet).toBeLessThan(middle);
    expect(middle).toBeLessThan(rise(activity, 0.75));
    expect(rise(activity, 0.75)).toBe(1);
    expect(rise(full, 0)).toBe(0);
    expect(rise(full, 1)).toBe(0);
    for (const edge of [0.02, 0.98]) {
      expect(rise(full, edge)).toBeGreaterThan(0);
      expect(rise(full, edge)).toBeLessThan(rise(full, 0.5));
    }
    expect(rise([1], 0.5)).toBe(0);
  });
});

describe('placement', () => {
  const head = { left: 0, right: 1400 };
  const band = { bottom: 200, top: 100 };
  test('no gap narrower than the minimum', () => {
    expect(freeGap({ band, boxes: [{ height: 30, left: 700, top: 120, width: 700 }], head })).toBeNull();
    const obstacle = { height: 30, left: 0, top: 120, width: head.right - MIN_FREE_GAP + 1 };
    expect(freeGap({ band, boxes: [obstacle], head })).toBeNull();
  });
  test('the widest free stretch wins, inset from its neighbours', () => {
    const gap = freeGap({
      band,
      boxes: [
        { height: 30, left: 0, top: 120, width: 600 },
        { height: 30, left: 800, top: 120, width: 40 },
        { height: 30, left: 1300, top: 120, width: 100 },
      ],
      head,
    });
    if (!gap) {
      throw new Error('Expected space between the controls');
    }
    expect(gap.left).toBeGreaterThan(840);
    expect(gap.right).toBeLessThan(1300);
    expect(gap.right - gap.left).toBeGreaterThanOrEqual(MIN_FREE_GAP);
  });
  test('a stretch open to the head edge keeps its right side', () => {
    const gap = freeGap({ band, boxes: [{ height: 30, left: 0, top: 120, width: 600 }], head });
    expect(gap?.left).toBeGreaterThan(600);
    expect(gap?.right).toBe(head.right);
  });
  test('boxes outside the band are ignored', () => {
    const outside = [
      { height: 30, left: 700, top: 20, width: 600 },
      { height: 30, left: 700, top: 240, width: 600 },
    ];
    expect(freeGap({ band, boxes: outside, head })).toEqual(freeGap({ band, boxes: [], head }));
  });
  test('the range is centred in its gap and capped in width', () => {
    expect(rangeSpan({ left: 600, right: 1000 })).toEqual({ left: 600, right: 1000, vpx: 800 });
    const wide = rangeSpan({ left: 100, right: 2100 });
    expect(wide.right - wide.left).toBe(MAX_RANGE_WIDTH);
    expect(wide.vpx).toBe(1100);
    expect(wide.left).toBeGreaterThanOrEqual(100);
    expect(wide.right).toBeLessThanOrEqual(2100);
  });
  test('the stage drops the range without a gap or without activity', () => {
    expect(sceneStage(layout()).span).not.toBeNull();
    expect(sceneStage(layout({ shares: [] })).span).toBeNull();
    const noGap = sceneStage(layout({ head: { gap: null, ground: 190, tall: 96 } }));
    expect(noGap.span).toBeNull();
    expect(noGap.shares).toEqual([]);
    expect(noGap.vpx).toBe(Math.round(1440 * 0.56));
  });
  test('without a head the fallback band holds', () => {
    const stage = sceneStage(layout({ head: null }));
    expect(stage.ground).toBe(FALLBACK_GROUND);
    expect(stage.height).toBe(FALLBACK_GROUND + SCENE_TAIL);
    expect(stage.span).toBeNull();
  });
  test('head geometry stands on the last hugging row, its band bounded', () => {
    expect(headGeometry({ following: 220, foot: 200, top: 100 })).toEqual({ ground: 210, tall: 74 });
    expect(headGeometry({ following: 204, foot: 200, top: 180 })).toEqual({ ground: 202, tall: 64 });
    expect(headGeometry({ following: 400, foot: 400, top: 100 }).tall).toBe(128);
  });
  test('the device pixel ratio is capped at 2', () => {
    expect(sceneStage(layout({ ratio: 3 })).ratio).toBe(2);
  });
});

describe('range band', () => {
  test('covers everything the range draws, from its crest to the ground', () => {
    for (const [ground, tall] of [
      [190, 96],
      [220, 128],
      [150, 64],
    ] as const) {
      const band = rangeBand(ground, tall);
      expect(band.bottom).toBe(ground);
      expect(band.top).toBeLessThanOrEqual(ground - tall);
      const stage = sceneStage(
        layout({
          head: { gap: { left: 600, right: 1200 }, ground, tall },
          shares: Array.from({ length: 30 }, () => 1),
        }),
      );
      const span = stage.span;
      if (!span) {
        throw new Error('Expected a range');
      }
      const land = terrain(stage);
      const flat = terrain({ ...stage, shares: [] });
      let crest = Number.POSITIVE_INFINITY;
      for (const [rowIndex, row] of land.rows.entries()) {
        for (const [index, y] of row.ys.entries()) {
          // Only where the activity actually lifts the row.
          if (y < (flat.rows[rowIndex]?.ys[index] ?? y) - 0.5) {
            crest = Math.min(crest, y);
          }
        }
      }
      expect(crest).toBeLessThan(ground - tall);
      expect(crest).toBeGreaterThanOrEqual(band.top);
    }
  });
  test('a title above the old head band now keeps the range out', () => {
    const ground = 190;
    const tall = 96;
    const band = rangeBand(ground, tall);
    // A long eyebrow or title line sitting above `ground - tall` but inside the range's reach.
    const title = { height: 12, left: 500, top: ground - tall - 20, width: 900 };
    expect(title.top + title.height).toBeLessThan(ground - tall);
    const head = { left: 0, right: 1400 };
    expect(freeGap({ band: { bottom: ground, top: ground - tall }, boxes: [title], head })).not.toBeNull();
    expect(freeGap({ band, boxes: [title], head })).toBeNull();
  });
});

describe('display', () => {
  test('a detached or hidden scene is not displayed', () => {
    expect(sceneIsDisplayed({ connected: true, display: 'block' })).toBe(true);
    expect(sceneIsDisplayed({ connected: true, display: 'none' })).toBe(false);
    expect(sceneIsDisplayed({ connected: true, display: '' })).toBe(false);
    expect(sceneIsDisplayed({ connected: false, display: 'block' })).toBe(false);
  });
});

describe('clearings', () => {
  test('pads text boxes, drops hairlines and anything outside the scene', () => {
    const text = { height: 20, left: 100, top: 50, width: 80 };
    const clearings = clearingBoxes(
      [
        text,
        { height: 1, left: 100, top: 50, width: 1 },
        { height: 20, left: 100, top: 500, width: 80 },
        { height: 20, left: 100, top: -40, width: 80 },
      ],
      300,
    );
    expect(clearings).toHaveLength(1);
    const [box] = clearings;
    if (!box) {
      throw new Error('Expected a clearing around the text');
    }
    expect(box.left).toBeLessThan(text.left);
    expect(box.top).toBeLessThan(text.top);
    expect(box.left + box.width).toBeGreaterThan(text.left + text.width);
    expect(box.top + box.height).toBeGreaterThan(text.top + text.height);
  });
});

describe('bare text', () => {
  const bare = {
    backdropFilter: 'none',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    backgroundImage: 'none',
    clip: 'auto',
    clipPath: 'none',
    display: 'block',
    opacity: '1',
    overflowX: 'visible',
    overflowY: 'visible',
    visibility: 'visible',
  };
  const box = { height: 20, width: 120 };
  test('only an element painting nothing behind its ink lets the scene through', () => {
    expect(sceneTextIsBare(bare, box)).toBe(true);
    expect(sceneTextIsBare({ ...bare, backgroundColor: 'transparent' }, box)).toBe(true);
    expect(sceneTextIsBare({ ...bare, backgroundColor: 'oklch(0 0 0 / 0)' }, box)).toBe(true);
    for (const painted of [
      { backgroundColor: 'rgb(19, 17, 41)' },
      { backgroundColor: 'rgba(22, 20, 50, 0.72)' },
      { backgroundColor: 'color(srgb 0.1 0.1 0.2 / 0.5)' },
      { backgroundImage: 'linear-gradient(red, blue)' },
      { backdropFilter: 'blur(18px)' },
      { display: 'none' },
      { visibility: 'hidden' },
      { opacity: '0' },
    ]) {
      expect(sceneTextIsBare({ ...bare, ...painted }, box)).toBe(false);
    }
  });
  test('visually hidden text (a clipped hairline box) paints nothing', () => {
    const hairline = { height: 1, width: 1 };
    expect(
      sceneTextIsBare(
        { ...bare, clip: 'rect(0px, 0px, 0px, 0px)', overflowX: 'hidden', overflowY: 'hidden' },
        hairline,
      ),
    ).toBe(false);
    expect(sceneTextIsBare({ ...bare, clipPath: 'inset(50%)' }, hairline)).toBe(false);
    // A wrapper without a box of its own (`display: contents`) clips nothing.
    expect(sceneTextIsBare({ ...bare, display: 'contents' }, { height: 0, width: 0 })).toBe(true);
    expect(sceneTextIsBare({ ...bare, overflowX: 'hidden', overflowY: 'hidden' }, box)).toBe(true);
  });
  test('reads alpha from computed colours, unknown forms counting as painted', () => {
    expect(colourAlpha('rgba(0, 0, 0, 0)')).toBe(0);
    expect(colourAlpha('rgb(1 2 3 / 40%)')).toBe(0.4);
    expect(colourAlpha('rgb(1, 2, 3)')).toBe(1);
    expect(colourAlpha('oklch(0 0 0 / 0)')).toBe(0);
    expect(colourAlpha('oklch(0.5 0.1 200)')).toBe(1);
    expect(colourAlpha('currentcolor')).toBe(1);
  });
  test('parses computed sRGB colours', () => {
    expect(parseSceneColour('rgb(141, 123, 255)')).toEqual([141, 123, 255]);
    expect(parseSceneColour('rgba(7, 6, 26, 0.5)')).toEqual([7, 6, 26]);
    expect(parseSceneColour('color(srgb 1 0 0.5)')).toEqual([255, 0, 128]);
    expect(parseSceneColour('oklch(0.5 0.1 200)')).toBeUndefined();
  });
});

describe('grain', () => {
  test('is reproducible, bounded and varied', () => {
    const tile = grainTile(32, 0x9e_37_79_b9);
    expect(tile).toEqual(grainTile(32, 0x9e_37_79_b9));
    expect(tile).toHaveLength(32 * 32 * 4);
    const alphas = new Set<number>();
    for (let index = 0; index < tile.length; index += 4) {
      expect(tile[index]).toBe(255);
      expect(tile[index + 3]).toBeGreaterThanOrEqual(0);
      expect(tile[index + 3]).toBeLessThanOrEqual(255);
      alphas.add(tile[index + 3] ?? 0);
    }
    expect(alphas.size).toBeGreaterThan(100);
    expect(grainTile(32, 1)).not.toEqual(tile);
    expect(grainTile(100_000, 1)).toHaveLength(512 * 512 * 4);
  });
});

describe('paint key', () => {
  const base = scenePaintKey(sceneStage(layout()));
  test('is stable for the same stage', () => {
    expect(scenePaintKey(sceneStage(layout()))).toBe(base);
  });
  test('changes with every painted input', () => {
    const variants: Partial<SceneLayoutInput>[] = [
      { width: 1441 },
      { ratio: 2 },
      { head: { gap: { left: 600, right: 1200 }, ground: 191, tall: 96 } },
      { head: { gap: { left: 600, right: 1200 }, ground: 190, tall: 97 } },
      { head: { gap: { left: 610, right: 1200 }, ground: 190, tall: 96 } },
      { head: { gap: null, ground: 190, tall: 96 } },
      { head: null },
      { shares: [] },
      { shares: activityShares(days([1, 2, 3])) },
      { clearings: [] },
      { clearings: [{ height: 40, left: 41, top: 60, width: 300 }] },
      { palette: { ...palette, range: [77, 255, 177] } },
    ];
    const keys = variants.map((overrides) => scenePaintKey(sceneStage(layout(overrides))));
    for (const key of keys) {
      expect(key).not.toBe(base);
    }
    // Dropping the activity and losing the gap paint the same scene, so they share a key.
    expect(new Set(keys).size).toBe(keys.length - 1);
    expect(scenePaintKey(sceneStage(layout({ shares: [] })))).toBe(
      scenePaintKey(sceneStage(layout({ head: { gap: null, ground: 190, tall: 96 } }))),
    );
  });
  test('does not change with an input the paint rounds away', () => {
    expect(scenePaintKey(sceneStage(layout({ width: 1440.2 })))).toBe(base);
  });
});
