import { describe, expect, test } from 'bun:test';
import { FLAT_RELIEF, RELIEF_COLUMNS, RELIEF_ROWS, type SceneRelief } from './ridgeline-relief';
import {
  clearingBoxes,
  clearingCore,
  colourAlpha,
  FALLBACK_GROUND,
  freeGap,
  glintRow,
  grainTile,
  headGeometry,
  MAX_RELIEF_WIDTH,
  MIN_FREE_GAP,
  parseSceneColour,
  projectReliefPoint,
  type ReliefSampler,
  type RowLight,
  rangeBand,
  reliefSampler,
  reliefSpan,
  rolled,
  rowLight,
  SCENE_ROWS,
  SCENE_TAIL,
  type SceneLayoutInput,
  type ScenePalette,
  type SceneRow,
  sceneIsDisplayed,
  scenePaintKey,
  sceneProjection,
  sceneStage,
  sceneTextIsBare,
  traceRow,
} from './ridgeline-scene';

const palette: ScenePalette = {
  base: [7, 6, 26],
  crest: [212, 203, 255],
  glow: [118, 98, 250],
  line: [141, 123, 255],
  range: [77, 255, 176],
};
const layout = (overrides: Partial<SceneLayoutInput> = {}): SceneLayoutInput => ({
  clearings: [{ height: 40, left: 40, top: 60, width: 300 }],
  head: { gap: { left: 600, right: 1200 }, ground: 190, tall: 96 },
  palette,
  ratio: 1,
  width: 1440,
  ...overrides,
});
const CELLS = RELIEF_ROWS * RELIEF_COLUMNS;
const level = (height: number, wall: number): Pick<SceneRelief, 'heights' | 'wall'> => ({
  heights: new Float32Array(CELLS).fill(height),
  wall: new Float32Array(CELLS).fill(wall),
});
const holding =
  (height: number, wall: number): ReliefSampler =>
  () => ({ height, wall });
const flat = holding(0, 0);
/** A wall as activity builds it: piled up from the front row to the back. */
const piled =
  (height: number): ReliefSampler =>
  (_u, v) => ({ height, wall: v });
const stage = sceneStage(layout());
const projection = sceneProjection(stage);
const gapless = sceneStage(layout({ head: { gap: null, ground: 190, tall: 96 } }));
const gaplessProjection = sceneProjection(gapless);
/** The row whose depth in the relief is nearest to `v`. */
const rowNear = (v: number): SceneRow => {
  const inside = projection.rows.filter((row) => row.position >= 0 && row.position <= 1);
  return inside.reduce((best, row) => (Math.abs(row.position - v) < Math.abs(best.position - v) ? row : best));
};

describe('rows', () => {
  test('run far to near, each nearer and lower on the wall than the one before', () => {
    const { rows } = projection;
    expect(rows).toHaveLength(SCENE_ROWS);
    expect(rows.map((row) => row.index)).toEqual(rows.map((_, index) => index));
    for (let index = 1; index < rows.length; index += 1) {
      const row = rows[index];
      const before = rows[index - 1];
      if (!(row && before)) {
        throw new Error('Expected a row');
      }
      expect(row.depth).toBeLessThan(before.depth);
      expect(row.position).toBeLessThan(before.position);
      expect(row.close).toBeGreaterThanOrEqual(before.close);
      expect(row.z).toBeLessThanOrEqual(before.z);
      expect(row.ramp).toBeLessThanOrEqual(before.ramp);
      expect(row.lineWidth).toBeGreaterThanOrEqual(before.lineWidth);
    }
  });

  test('cover the wall from in front of its foot to past its summit', () => {
    const { rows } = projection;
    expect(rows[0]?.position).toBeGreaterThan(1);
    expect(rows.at(-1)?.position).toBeLessThan(0);
    expect(rows.filter((row) => row.position >= 0 && row.position <= 1).length).toBeGreaterThan(40);
    for (const row of rows) {
      expect(row.v).toBeGreaterThanOrEqual(0);
      expect(row.v).toBeLessThanOrEqual(1);
      // Only the rows in front of the wall's foot fall onto the apron.
      expect(row.apron > 0).toBe(row.position < 0);
      expect(row.halfWidth).toBeGreaterThan(0);
    }
  });

  test('only the rows of the relief can raise a ridge, nearer rows higher ones', () => {
    const inside = projection.rows.filter((row) => row.position >= 0 && row.position <= 1);
    for (const row of inside) {
      expect(row.reach).toBeCloseTo(row.ridge, 6);
    }
    for (let index = 1; index < inside.length; index += 1) {
      expect(inside[index]?.ridge ?? 0).toBeGreaterThan(inside[index - 1]?.ridge ?? 0);
    }
    expect(inside.at(-1)?.ridge).toBeLessThanOrEqual(58);
    for (const row of projection.rows.filter((candidate) => candidate.position < -0.1 || candidate.position > 1.08)) {
      expect(row.reach).toBe(0);
    }
  });

  test('a row past the summit carries no light', () => {
    for (const row of projection.rows) {
      expect(row.fog === 0).toBe(row.position > 1.002);
      expect(row.fog).toBeLessThanOrEqual(1);
    }
  });

  test('without room for a relief no wall stands and no row can raise a ridge', () => {
    expect(projection.camera.wall).toBe(1);
    expect(gaplessProjection.camera.wall).toBe(0);
    expect(gaplessProjection.rows.every((row) => row.reach === 0)).toBe(true);
  });

  test('is deterministic', () => {
    expect(sceneProjection(sceneStage(layout()))).toEqual(projection);
  });
});

describe('the wall as the eye sees it', () => {
  const { camera } = projection;
  // The ground swell moves a row by under 6 world units (18 × 0.3), a few pixels at any distance.
  const SWELL = 9;
  // The horizon rises up to 30px. The low swell adds 25 + 21 * sin + folds (±18px).
  const GROUND_RISE = 30 + 25 + 21 + 18;
  const GROUND_DROP = SWELL + 21 + 18 - 25;

  test('the foot of the wall sits just under the ground line of the head', () => {
    expect(camera.footY).toBe(stage.ground + 6);
    const foot = traceRow(stage, camera, rowNear(0), flat, stage.vpx, 0);
    expect(Math.abs(foot.y - camera.footY)).toBeLessThan(SWELL);
    expect(foot.lift).toBe(0);
  });

  test('the summit of the tallest wall sits 53 px under the top of the scene', () => {
    const summit = traceRow(stage, camera, rowNear(1), holding(0, 1), stage.vpx, 0);
    expect(Math.abs(summit.y - 53)).toBeLessThan(SWELL);
  });

  test('a row stands higher where activity has piled up', () => {
    const row = rowNear(0.6);
    const low = traceRow(stage, camera, row, holding(0, 0.1), stage.vpx, 0);
    const high = traceRow(stage, camera, row, holding(0, 0.9), stage.vpx, 0);
    expect(high.y).toBeLessThan(low.y - 20);
  });

  test('the rows climb the wall: a farther row is higher on screen', () => {
    const ys = [0.1, 0.3, 0.5, 0.7, 0.9].map((v) => traceRow(stage, camera, rowNear(v), piled(0), stage.vpx, 0).y);
    for (let index = 1; index < ys.length; index += 1) {
      expect(ys[index] ?? 0).toBeLessThan(ys[index - 1] ?? 0);
    }
    // From near the foot to near the summit: half the head band and more.
    expect((ys[0] ?? 0) - (ys.at(-1) ?? 0)).toBeGreaterThan(70);
  });

  test('a ridge rises off the wall by its height, inside the relief only', () => {
    const row = rowNear(0.3);
    const left = stage.vpx - row.halfWidth;
    const right = stage.vpx + row.halfWidth;
    const full = holding(1, 0.5);
    const middle = traceRow(stage, camera, row, full, stage.vpx, 0);
    const half = traceRow(stage, camera, row, holding(0.5, 0.5), stage.vpx, 0);
    const off = traceRow(stage, camera, row, holding(0, 0.5), stage.vpx, 0);
    expect(middle.lift).toBeCloseTo(row.reach, 6);
    expect(half.lift).toBeCloseTo(row.reach / 2, 6);
    expect(off.lift).toBe(0);
    expect(middle.y).toBeCloseTo(off.y - row.reach, 6);
    for (const x of [left - 1, left - 80, right + 1, right + 80]) {
      expect(traceRow(stage, camera, row, full, x, 0).lift).toBe(0);
    }
    // The ridges ease to nothing at both edges of the relief.
    const edge = traceRow(stage, camera, row, full, left + row.halfWidth * 0.02, 0);
    expect(edge.lift).toBeGreaterThan(0);
    expect(edge.lift).toBeLessThan(row.reach * 0.2);
  });

  test('the wall eases to the ground at both shoulders of the relief', () => {
    const row = rowNear(0.6);
    const tall = holding(0, 1);
    const centre = traceRow(stage, camera, row, tall, stage.vpx, 0).y;
    const shoulder = traceRow(stage, camera, row, tall, stage.vpx - row.halfWidth * 1.3, 0).y;
    const ground = traceRow(stage, camera, row, tall, stage.vpx - row.halfWidth * 1.6, 0).y;
    expect(centre).toBeLessThan(shoulder - 20);
    expect(shoulder).toBeLessThan(ground);
    expect(Math.abs(ground - traceRow(stage, camera, row, flat, stage.vpx - row.halfWidth * 1.6, 0).y)).toBeLessThan(
      1e-6,
    );
  });

  test('a wall that has not risen yet leaves the ground bare', () => {
    const row = rowNear(0.6);
    const lying = { ...camera, wall: 0 };
    const half = { ...camera, wall: 0.5 };
    const ground = traceRow(stage, lying, row, holding(0, 1), stage.vpx, 0).y;
    const rising = traceRow(stage, half, row, holding(0, 1), stage.vpx, 0).y;
    const standing = traceRow(stage, camera, row, holding(0, 1), stage.vpx, 0).y;
    expect(ground).toBeLessThanOrEqual(camera.footY + SWELL);
    expect(ground).toBeGreaterThan(camera.footY - GROUND_RISE);
    expect(rising).toBeLessThan(ground);
    expect(standing).toBeLessThan(rising);
  });

  test('every point of the bare ground is finite, between the far ground and the apron of its row', () => {
    for (const row of gaplessProjection.rows) {
      for (let x = -150; x <= gapless.width + 150; x += 90) {
        const point = traceRow(gapless, gaplessProjection.camera, row, flat, x, 0);
        expect(Number.isFinite(point.y)).toBe(true);
        expect(point.lift).toBe(0);
        expect(point.y).toBeLessThan(gaplessProjection.camera.footY + row.apron * 110 + GROUND_DROP);
        expect(point.y).toBeGreaterThan(gaplessProjection.camera.footY + row.apron * 110 - GROUND_RISE);
      }
    }
  });

  test('a narrow head keeps a rolling foreground without lighting a session peak', () => {
    const mobile = sceneStage(layout({ head: { gap: null, ground: 190, tall: 96 }, width: 390 }));
    const view = sceneProjection(mobile);
    const row = view.rows.find((candidate) => candidate.v === 0);
    if (!row) {
      throw new Error('Expected the foreground to reach the foot of the scene');
    }
    const points = Array.from({ length: 39 }, (_, x) => traceRow(mobile, view.camera, row, holding(1, 1), x * 10, 0));
    const heights = points.map((point) => point.y);
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(20);
    expect(points.every((point) => point.lift === 0)).toBe(true);
  });

  test('the breath moves the ground, never the relief itself', () => {
    const row = rowNear(0.3);
    const still = traceRow(stage, camera, row, holding(1, 0.5), stage.vpx + 37, 0);
    const later = traceRow(stage, camera, row, holding(1, 0.5), stage.vpx + 37, 4);
    expect(later.y).not.toBe(still.y);
    expect(Math.abs(later.y - still.y)).toBeLessThan(SWELL);
    expect(later.lift).toBe(still.lift);
  });

  test('every depth has the same horizontal time scale as the inspector', () => {
    if (!stage.span) {
      throw new Error('Expected a visible timeline');
    }
    for (const row of sceneProjection(stage).rows) {
      expect(stage.vpx - row.halfWidth).toBe(stage.span.left);
      expect(stage.vpx + row.halfWidth).toBe(stage.span.right);
    }
    expect(camera.roll).toBe(0);
  });
  test('the decorative foreground rolls around the vanishing point', () => {
    const background = sceneProjection(sceneStage(layout({ head: null }))).camera;
    const pivot = { x: stage.vpx, y: background.footY };
    expect(rolled(stage, background, pivot)).toEqual(pivot);
    const right = rolled(stage, background, { x: stage.vpx + 400, y: background.footY });
    const left = rolled(stage, background, { x: stage.vpx - 400, y: background.footY });
    expect(right.y).toBeLessThan(background.footY);
    expect(left.y).toBeGreaterThan(background.footY);
    expect(Math.hypot(right.x - pivot.x, right.y - pivot.y)).toBeCloseTo(400, 6);
    expect(background.footY - right.y).toBeCloseTo(400 * Math.sin((0.5 * Math.PI) / 180), 6);
  });
});

describe('moving between two reliefs', () => {
  test('a sampler holds the first relief at 0, the second at 1, each row at its own share between', () => {
    const from = level(0.2, 0.1);
    const to = level(0.8, 0.9);
    expect(reliefSampler(from, to, () => 0)(0.5, 0.5)).toEqual({
      height: expect.closeTo(0.2, 6),
      wall: expect.closeTo(0.1, 6),
    });
    expect(reliefSampler(from, to, () => 1)(0.5, 0.5)).toEqual({
      height: expect.closeTo(0.8, 6),
      wall: expect.closeTo(0.9, 6),
    });
    const byDepth = reliefSampler(from, to, (v) => 1 - v);
    expect(byDepth(0.5, 0.25).height).toBeCloseTo(0.2 + 0.6 * 0.75, 6);
    expect(byDepth(0.5, 1).wall).toBeCloseTo(0.1, 6);
  });
});

describe('light', () => {
  test('flat ground lights no crest', () => {
    const light = rowLight(stage, projection, rowNear(0.3), flat, 0);
    expect(light.peak).toBe(0);
    expect(light.summit).toBe(0);
    expect(light.weight).toBeGreaterThan(0);
    expect(light.lowest).toBeGreaterThanOrEqual(light.highest);
  });

  test('the summits rule: no crest under 30 % of a full ridge, a full one above 85 %', () => {
    const row = rowNear(0.3);
    const summitFor = (height: number): number => rowLight(stage, projection, row, holding(height, 0.5), 0).summit;
    expect(summitFor(0.3)).toBe(0);
    expect(summitFor(0.2)).toBe(0);
    expect(summitFor(0.575)).toBeCloseTo(0.5, 6);
    expect(summitFor(0.85)).toBe(1);
    expect(summitFor(1)).toBe(1);
  });

  test('finds the tallest ridge of a row and where its summit is', () => {
    const row = rowNear(0.3);
    const heights = new Float32Array(CELLS);
    const column = 90;
    for (let rowIndex = 0; rowIndex < RELIEF_ROWS; rowIndex += 1) {
      heights[rowIndex * RELIEF_COLUMNS + column] = 1;
    }
    const spike = { heights, wall: new Float32Array(CELLS).fill(0.5) };
    const sample = reliefSampler(spike, spike, () => 1);
    const light = rowLight(stage, projection, row, sample, 0);
    const u = column / (RELIEF_COLUMNS - 1);
    const expected = traceRow(
      stage,
      projection.camera,
      row,
      sample,
      stage.vpx - row.halfWidth + u * 2 * row.halfWidth,
      0,
    );
    expect(light.peak).toBeGreaterThan(row.reach * 0.9);
    expect(light.peakY).toBeLessThan(expected.y + 2);
    expect(light.highest).toBeLessThanOrEqual(light.peakY);
    expect(light.summit).toBe(1);
  });

  test('a row with a tall ridge has a heavier line, a near row a heavier one than a far row', () => {
    const near = rowNear(0.1);
    const far = rowNear(0.9);
    expect(rowLight(stage, projection, near, holding(1, 0.5), 0).weight).toBeGreaterThan(
      rowLight(stage, projection, near, flat, 0).weight,
    );
    expect(rowLight(stage, projection, near, flat, 0).weight).toBeGreaterThan(
      rowLight(stage, projection, far, flat, 0).weight,
    );
  });

  const lightAt = (seenAt: number, weight: number): RowLight => ({
    highest: seenAt,
    lowest: seenAt,
    peak: 0,
    peakY: seenAt,
    seenAt,
    summit: 0,
    weight,
  });

  test('a light runs along a row the eye can see', () => {
    const camera = { footY: 196 };
    const lights = [lightAt(100, 0.3), lightAt(2, 0.6), lightAt(140, 0.05), lightAt(400, 0.6), lightAt(160, 0.5)];
    const seen = new Set<number>();
    for (let step = 0; step <= 100; step += 1) {
      const chosen = glintRow(lights, camera, step / 100);
      if (!chosen) {
        throw new Error('Expected a row');
      }
      seen.add(chosen.row);
    }
    // Above the frame, too faint, or under the dissolving ground: never chosen.
    expect([...seen].sort()).toEqual([0, 4]);
    expect(glintRow(lights, camera, 0)).toEqual({ row: 0, weight: expect.closeTo(0.48, 6) });
    expect(glintRow(lights, camera, 1)).toEqual({ row: 4, weight: expect.closeTo(0.8, 6) });
  });

  test('a heavier line is chosen more often', () => {
    const lights = [lightAt(100, 0.2), lightAt(120, 0.6)];
    const share = 0.32 ** 2 / (0.32 ** 2 + 0.96 ** 2);
    expect(glintRow(lights, { footY: 196 }, share - 0.01)?.row).toBe(0);
    expect(glintRow(lights, { footY: 196 }, share + 0.01)?.row).toBe(1);
  });

  test('no visible row, no light', () => {
    expect(glintRow([], { footY: 196 }, 0.5)).toBeNull();
    expect(glintRow([lightAt(100, 0.01)], { footY: 196 }, 0.5)).toBeNull();
  });
});

describe('a point of the relief on screen', () => {
  const sample = piled(0.6);

  test('sits on the ridge of its row, across the relief by its place in the period', () => {
    const row = rowNear(0.5);
    const middle = projectReliefPoint(stage, projection, sample, { u: 0.5, v: row.position }, 0);
    const latest = projectReliefPoint(stage, projection, sample, { u: 1, v: row.position }, 0);
    const oldest = projectReliefPoint(stage, projection, sample, { u: 0, v: row.position }, 0);
    if (!(middle && latest && oldest)) {
      throw new Error('Expected a point');
    }
    const ridge = rolled(stage, projection.camera, traceRow(stage, projection.camera, row, sample, stage.vpx, 0));
    expect(middle).toEqual(ridge);
    expect(latest.x - middle.x).toBeCloseTo(row.halfWidth * Math.cos(projection.camera.roll), 0);
    expect(middle.x - oldest.x).toBeCloseTo(row.halfWidth * Math.cos(projection.camera.roll), 0);
  });

  test('a later hour of the working day sits lower: nearer the eye', () => {
    const morning = projectReliefPoint(stage, projection, sample, { u: 0.5, v: 0.9 }, 0);
    const evening = projectReliefPoint(stage, projection, sample, { u: 0.5, v: 0.2 }, 0);
    expect(morning?.y ?? 0).toBeLessThan((evening?.y ?? 0) - 20);
  });

  test('has no place without a wall', () => {
    expect(projectReliefPoint(gapless, gaplessProjection, sample, { u: 0.5, v: 0.5 }, 0)).toBeNull();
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
  test('the relief is centred in its gap and capped in width', () => {
    expect(reliefSpan({ left: 600, right: 1000 })).toEqual({ left: 600, right: 1000, vpx: 800 });
    const wide = reliefSpan({ left: 100, right: 2100 });
    expect(wide.right - wide.left).toBe(MAX_RELIEF_WIDTH);
    expect(wide.vpx).toBe(1100);
    expect(wide.left).toBeGreaterThanOrEqual(100);
    expect(wide.right).toBeLessThanOrEqual(2100);
  });
  test('the stage gives the relief no place without a gap', () => {
    expect(sceneStage(layout()).span).toEqual({ left: 600, right: 1200 });
    expect(sceneStage(layout()).vpx).toBe(900);
    const noGap = sceneStage(layout({ head: { gap: null, ground: 190, tall: 96 } }));
    expect(noGap.span).toBeNull();
    expect(noGap.vpx).toBe(Math.round(1440 * 0.56));
  });
  test('without a head the fallback band holds', () => {
    const headless = sceneStage(layout({ head: null }));
    expect(headless.ground).toBe(FALLBACK_GROUND);
    expect(headless.height).toBe(FALLBACK_GROUND + SCENE_TAIL);
    expect(headless.span).toBeNull();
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
  test('covers the head down to its ground and up to the glow over the summit of the wall', () => {
    expect(rangeBand(190, 96)).toEqual({ bottom: 190, top: 41 });
    expect(rangeBand(220, 128)).toEqual({ bottom: 220, top: 41 });
    // A head taller than the wall's summit is covered whole.
    expect(rangeBand(150, 128)).toEqual({ bottom: 150, top: 22 });
    for (const [ground, tall] of [
      [190, 96],
      [220, 128],
      [150, 64],
    ] as const) {
      const measured = sceneStage(layout({ head: { gap: { left: 600, right: 1200 }, ground, tall } }));
      const view = sceneProjection(measured);
      const back = view.rows.find((row) => row.position <= 1);
      if (!back) {
        throw new Error('Expected a row at the summit');
      }
      const summit = traceRow(measured, view.camera, back, holding(0, 1), measured.vpx, 0);
      expect(rangeBand(ground, tall).top).toBeLessThanOrEqual(summit.y);
      expect(rangeBand(ground, tall).top).toBeLessThanOrEqual(ground - tall);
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
  test('the core of a clearing is the text box itself, two pixels wider on every side', () => {
    const [clearing] = clearingBoxes([{ height: 20, left: 100, top: 50, width: 80 }], 300);
    if (!clearing) {
      throw new Error('Expected one clearing');
    }
    expect(clearingCore(clearing)).toEqual({ height: 24, left: 98, top: 48, width: 84 });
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
      { clearings: [] },
      { clearings: [{ height: 40, left: 41, top: 60, width: 300 }] },
      { palette: { ...palette, range: [77, 255, 177] } },
    ];
    const keys = variants.map((overrides) => scenePaintKey(sceneStage(layout(overrides))));
    for (const key of keys) {
      expect(key).not.toBe(base);
    }
    expect(new Set(keys).size).toBe(keys.length);
  });
  test('names the layout only: the relief on it has its own key', () => {
    expect(base).toBe(scenePaintKey({ ...sceneStage(layout()) }));
    expect(base.startsWith('1440x340@1-g190t96-r600-1200-')).toBe(true);
    expect(FLAT_RELIEF.key).toBe('none');
  });
  test('does not change with an input the paint rounds away', () => {
    expect(scenePaintKey(sceneStage(layout({ width: 1440.2 })))).toBe(base);
  });
});
