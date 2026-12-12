/**
 * The ridgeline scene's model: where the relief of the selected period stands behind the page head and
 * how it is seen. The eye stands low at the foot of a wall and looks up it: the relief's rows climb
 * the wall (the front of the working night at its foot, the morning at its summit), each row a
 * ridgeline. Pure and deterministic: no DOM, no canvas. `ridgeline-scene.svelte` measures the page and
 * builds a stage from these functions; `ridgeline-scene-renderer.ts` draws the same projection on the
 * GPU, and `traceRow` here is its twin, used for everything the page places itself.
 */
import { RELIEF_COLUMNS, type ReliefPoint, type SceneRelief, sampleRelief } from './ridgeline-relief';

/** A box in the scene's own coordinates (CSS pixels, origin at the scene's top-left corner). */
export interface SceneBox {
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
}

/** A horizontal stretch, in the scene's coordinates. */
export interface SceneSpan {
  readonly left: number;
  readonly right: number;
}

export type SceneColour = readonly [red: number, green: number, blue: number];

/** The resolved theme colours the scene paints with, read from the scene element's styles. */
export interface ScenePalette {
  /** The night base (`canvas`): the ground under each ridgeline. */
  readonly base: SceneColour;
  readonly crest: SceneColour;
  readonly glow: SceneColour;
  readonly line: SceneColour;
  readonly range: SceneColour;
}

/** Everything the layout gives one paint. Two equal stages and reliefs paint identical pixels. */
export interface SceneStage {
  /** Text and controls that sit straight on the scene, already padded into clearings. */
  readonly clearings: readonly SceneBox[];
  /** The line the page head stands on. */
  readonly ground: number;
  readonly height: number;
  readonly palette: ScenePalette;
  readonly ratio: number;
  /** Where the relief stands, centred on the vanishing point; null when the head leaves it no room. */
  readonly span: SceneSpan | null;
  /** How tall the head band is above the ground. */
  readonly tall: number;
  /** The vanishing point's horizontal position. */
  readonly vpx: number;
  readonly width: number;
}

export const FOCAL = 340;
const CAMERA = 90;
/** Ridgelines drawn, far to near. */
export const SCENE_ROWS = 88;
const NEAR_DEPTH = 100;
const FAR_DEPTH = 1100;
/** How far under the ground the near terrain takes to dissolve. */
export const DISSOLVE_REACH = 120;
/** The scene ends this far under the ground: everything below it has dissolved. */
export const SCENE_TAIL = 132;
export const MIN_FREE_GAP = 220;
export const MAX_RELIEF_WIDTH = 1240;
/** Without a page head the scene keeps a band of its own. */
export const FALLBACK_GROUND = 208;
const FALLBACK_TALL = 104;
/** Screen step between two sampled points of a ridgeline. */
export const SAMPLE_STEP = 4;
/** The rows run this far past both edges, so a rolled scene never shows where they end. */
export const SAMPLE_OVERSCAN = 150;
const RANGE_INSET = 48;
const RANGE_CLOSED_INSET = 36;
const GAP_START_SHARE = 0.36;
const CLEARING_PAD_X = 12;
const CLEARING_PAD_Y = 6;
const CLEARING_CORE_MARGIN = 2;
const PRIME_MODULUS = 2_147_483_647;
/** Anything thinner than this is text kept for assistive technology, not ink. */
const HAIRLINE = 3;

// The low view. The wall starts `WALL_NEAR` away and ends `WALL_FAR` away; it is `WALL_HEIGHT` high by
// itself and up to `WALL_STACK` more where activity piles up; the eye is `EYE_HEIGHT` above its foot.
const WALL_NEAR = 150;
const WALL_FAR = 640;
const WALL_HEIGHT = 380;
export const WALL_STACK = 560;
export const EYE_HEIGHT = 14;
const WALL_PROFILE = 1.3;
const WIDTH_CONVERGENCE = 0.09;
const REACH_SHRINK = 0.38;
/** Screen height of the tallest ridge of the nearest row. */
const RIDGE_REACH = 58;
/** How far the rows in front of the wall fall below its foot. */
export const APRON_DROP = 110;
const PITCH_DEGREES = 37;
const ROLL_DEGREES = -0.5;
/** The summit of the tallest wall sits this far under the top of the scene. */
const SUMMIT_TOP = 53;
/** The wall's foot sits this far under the head's ground line. */
const FOOT_DROP = 6;
/** The lowest elevation angle the eye reads, so a point under the eye never folds over. */
const LOWEST_ELEVATION = -1.35;
/** The glow around a lit crest reaches about this far beyond the line. */
const CREST_GLOW = 12;

export const mix = (from: number, to: number, amount: number): number => from + (to - from) * amount;
export const unit = (value: number): number => Math.min(1, Math.max(0, value));
export const smooth = (from: number, to: number, value: number): number => {
  const amount = unit((value - from) / (to - from));
  return amount * amount * (3 - 2 * amount);
};

const RGB_PATTERN = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/u;
const SRGB_PATTERN = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/u;

/** A computed CSS colour as an RGB triple, or undefined when it is not an sRGB colour. */
export const parseSceneColour = (value: string): SceneColour | undefined => {
  const rgb = RGB_PATTERN.exec(value.trim());
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  const srgb = SRGB_PATTERN.exec(value.trim());
  if (srgb) {
    return [Math.round(Number(srgb[1]) * 255), Math.round(Number(srgb[2]) * 255), Math.round(Number(srgb[3]) * 255)];
  }
};

/** Long, slow swell of the ground, in world units; `time` (seconds) makes it breathe. */
const swell = (x: number, z: number, time: number): number =>
  9 * Math.sin(x * 0.0126 + z * 0.021 + time * 0.21) +
  6 * Math.sin(x * 0.027 - z * 0.034 + 1.3 - time * 0.13) +
  3 * Math.sin(x * 0.058 + z * 0.047 + 4.2 + time * 0.09);

/** Each ridgeline's own fine grain, so the eye reads terrain and not a ruled sheet. */
const rowGrain = (x: number, row: number): number =>
  1.1 * Math.sin(x * 0.034 + row * 1.7) + 0.5 * Math.sin(x * 0.081 - row * 2.9);

/**
 * The vertical stretch the relief can occupy on screen, from the summit of the tallest wall (haloed
 * by its glow) down to the ground. Text or a control anywhere in it keeps the relief out of that
 * stretch of the head.
 */
export const rangeBand = (ground: number, tall: number): { readonly top: number; readonly bottom: number } => ({
  bottom: ground,
  top: Math.floor(Math.min(ground - tall, SUMMIT_TOP - CREST_GLOW)),
});

/**
 * Whether the scene is on screen at all: connected to the document with a computed style that shows
 * it. A detached element has no computed style (an empty `display`), so it counts as hidden.
 */
export const sceneIsDisplayed = (input: { readonly connected: boolean; readonly display: string }): boolean =>
  input.connected && input.display !== '' && input.display !== 'none';

/**
 * The line the page head stands on and the height of its band, from the head's top, the bottom of
 * its last hugging row and the top of whatever follows.
 */
export const headGeometry = (head: {
  top: number;
  foot: number;
  following: number;
}): { ground: number; tall: number } => ({
  ground: Math.round(head.foot + Math.min(10, Math.max(0, (head.following - head.foot) / 2))),
  tall: Math.round(Math.min(128, Math.max(64, (head.foot - head.top) * 0.74))),
});

/**
 * The widest stretch of the head band that holds neither text nor a control, from just past the title
 * side to the head's right edge, inset from its neighbours; null when it is narrower than
 * `MIN_FREE_GAP`. Boxes outside the band do not count.
 */
export const freeGap = (input: {
  readonly band: { readonly top: number; readonly bottom: number };
  readonly boxes: readonly SceneBox[];
  readonly head: SceneSpan;
}): SceneSpan | null => {
  const occupied = input.boxes
    .filter((box) => box.width > 0 && box.top + box.height > input.band.top && box.top < input.band.bottom)
    .map((box): [number, number] => [box.left, box.left + box.width])
    .sort((first, second) => first[0] - second[0]);
  const end = input.head.right;
  let cursor = input.head.left + (input.head.right - input.head.left) * GAP_START_SHARE;
  let best = { left: cursor, open: false, width: 0 };
  for (const [left, right] of [...occupied, [end, end] as [number, number]]) {
    if (left - cursor > best.width) {
      best = { left: cursor, open: left === end, width: left - cursor };
    }
    cursor = Math.max(cursor, right);
  }
  const width = best.width - RANGE_INSET - (best.open ? 0 : RANGE_CLOSED_INSET);
  return width >= MIN_FREE_GAP ? { left: best.left + RANGE_INSET, right: best.left + RANGE_INSET + width } : null;
};

/**
 * The relief inside a free gap: centred on it, at most `MAX_RELIEF_WIDTH` wide, so on a very wide
 * head the days stay peaks instead of turning to downs. The vanishing point is its centre.
 */
export const reliefSpan = (gap: SceneSpan): SceneSpan & { readonly vpx: number } => {
  const vpx = (gap.left + gap.right) / 2;
  const half = Math.min((gap.right - gap.left) / 2, MAX_RELIEF_WIDTH / 2);
  return { left: vpx - half, right: vpx + half, vpx };
};

/**
 * Text and controls written straight on the scene, as the soft clearings the ridgelines give way
 * around: hairline boxes dropped, boxes outside the scene's height dropped, each padded.
 */
export const clearingBoxes = (boxes: readonly SceneBox[], height: number): readonly SceneBox[] =>
  boxes
    .filter((box) => box.width > HAIRLINE && box.height > HAIRLINE && box.top + box.height > 0 && box.top < height)
    .map((box) => ({
      height: Math.round(box.height + CLEARING_PAD_Y * 2),
      left: Math.round(box.left - CLEARING_PAD_X),
      top: Math.round(box.top - CLEARING_PAD_Y),
      width: Math.round(box.width + CLEARING_PAD_X * 2),
    }));

/**
 * The part of a clearing no line crosses at all: the text's own box, a hair wider. The soft clearing
 * around it only dims a line, and a bright ridge dimmed across one line of text still costs it its
 * contrast.
 */
export const clearingCore = (clearing: SceneBox): SceneBox => ({
  height: clearing.height - 2 * (CLEARING_PAD_Y - CLEARING_CORE_MARGIN),
  left: clearing.left + CLEARING_PAD_X - CLEARING_CORE_MARGIN,
  top: clearing.top + CLEARING_PAD_Y - CLEARING_CORE_MARGIN,
  width: clearing.width - 2 * (CLEARING_PAD_X - CLEARING_CORE_MARGIN),
});

const COLOUR_FUNCTION_PATTERN = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\((.*)\)$/u;

/** The alpha of a computed CSS colour; anything it cannot read counts as painted (1). */
export const colourAlpha = (value: string): number => {
  const text = value.trim();
  if (text === 'transparent') {
    return 0;
  }
  const inside = COLOUR_FUNCTION_PATTERN.exec(text)?.[1];
  if (inside === undefined) {
    return 1;
  }
  // `rgb(r g b / a)` and `color(srgb r g b / a)` carry it after a slash, `rgba(r, g, b, a)` fourth.
  const slash = inside.split('/');
  const commas = inside.split(',');
  let alpha: string | undefined;
  if (slash.length === 2) {
    alpha = slash[1]?.trim();
  } else if (commas.length === 4) {
    alpha = commas[3]?.trim();
  }
  if (alpha === undefined) {
    return 1;
  }
  const amount = alpha.endsWith('%') ? Number.parseFloat(alpha) / 100 : Number(alpha);
  return Number.isFinite(amount) ? amount : 1;
};

/** The computed style fields that decide whether an element lets the scene show through it. */
export interface SceneElementStyle {
  readonly backdropFilter: string;
  readonly backgroundColor: string;
  readonly backgroundImage: string;
  readonly clip: string;
  readonly clipPath: string;
  readonly display: string;
  readonly opacity: string;
  readonly overflowX: string;
  readonly overflowY: string;
  readonly visibility: string;
}

/**
 * Whether an element clips its content away: a hairline box that hides its overflow or clips it, the
 * visually-hidden pattern of text kept for assistive technology. Its text paints nothing.
 */
const clipsAway = (style: SceneElementStyle, box: { readonly width: number; readonly height: number }): boolean =>
  (box.width <= HAIRLINE || box.height <= HAIRLINE) &&
  (style.overflowX !== 'visible' ||
    style.overflowY !== 'visible' ||
    (style.clip !== '' && style.clip !== 'auto') ||
    (style.clipPath !== '' && style.clipPath !== 'none'));

/**
 * Whether an element's own ink would sit straight on the scene: it is rendered, visible, not clipped
 * away, and paints no background of its own, neither opaque nor frosted. A subtree that fails this owns its backdrop.
 */
export const sceneTextIsBare = (
  style: SceneElementStyle,
  box: { readonly width: number; readonly height: number },
): boolean =>
  style.display !== 'none' &&
  !clipsAway(style, box) &&
  style.visibility !== 'hidden' &&
  Number(style.opacity) > 0 &&
  style.backgroundImage === 'none' &&
  (style.backdropFilter === '' || style.backdropFilter === 'none') &&
  colourAlpha(style.backgroundColor) === 0;

/** What the measured page gives the scene. A missing head keeps the fallback band. */
export interface SceneLayoutInput {
  readonly clearings: readonly SceneBox[];
  readonly head: {
    readonly ground: number;
    readonly tall: number;
    /** The free stretch of the head band, if any. */
    readonly gap: SceneSpan | null;
  } | null;
  readonly palette: ScenePalette;
  readonly ratio: number;
  readonly width: number;
}

/** The scene's height for a ground line: the head band plus the dissolving tail. */
export const sceneHeight = (ground: number): number => Math.round(Math.max(ground, FALLBACK_GROUND) + SCENE_TAIL);

export const sceneStage = (input: SceneLayoutInput): SceneStage => {
  const ground = Math.round(input.head?.ground ?? FALLBACK_GROUND);
  const tall = Math.round(input.head?.tall ?? FALLBACK_TALL);
  const width = Math.max(0, Math.round(input.width));
  const gap = input.head?.gap ?? null;
  const relief = gap ? reliefSpan(gap) : null;
  return {
    clearings: input.clearings,
    ground,
    height: sceneHeight(ground),
    palette: input.palette,
    ratio: Math.round(Math.min(2, Math.max(0.5, input.ratio)) * 100) / 100,
    span: relief ? { left: Math.round(relief.left), right: Math.round(relief.right) } : null,
    tall,
    vpx: relief ? Math.round(relief.vpx) : Math.round(width * 0.56),
    width,
  };
};

/** How the wall is seen: everything the projection needs besides the row. */
export interface SceneCamera {
  /** Screen pixels per unit of elevation (negative: screen y runs down). */
  readonly fit: number;
  /** The rows' fills end here, under the dissolve. */
  readonly floor: number;
  /** The elevation of the wall's foot, the origin of every screen height. */
  readonly footElevation: number;
  /** Where the wall's foot sits on screen. */
  readonly footY: number;
  /** Radians the eye looks up by. */
  readonly pitch: number;
  /** Radians the whole view is rolled by, around the wall's foot at the vanishing point. */
  readonly roll: number;
  /** How much of the wall stands: 1 for a relief with room, 0 for the bare ground, between while it rises. */
  readonly wall: number;
}

/** One ridgeline: where its row of the relief stands on the wall and how it reads from the eye. */
export interface SceneRow {
  /** How far the row falls in front of the wall's foot, 0 on the wall. */
  readonly apron: number;
  /** 1 in front, 0 at the summit. */
  readonly close: number;
  /** The row's depth in the ground swell's own space. */
  readonly depth: number;
  /** How much of its light the distance leaves the row. */
  readonly fog: number;
  /** Half the width of the relief at the row. */
  readonly halfWidth: number;
  /** The row's place in painter's order, 0 the farthest. */
  readonly index: number;
  readonly lineWidth: number;
  /** The row's unclamped depth: negative in front of the relief, above 1 behind it. */
  readonly position: number;
  /** The wall's own height at the row, before any activity piles up. */
  readonly ramp: number;
  /** Screen height of a full ridge at the row; 0 outside the relief. */
  readonly reach: number;
  /** Screen height of a full ridge at the row's distance, in or out of the relief. */
  readonly ridge: number;
  /** The row's depth in the relief, 0 in front and 1 at the back (clamped). */
  readonly v: number;
  /** The row's distance from the eye. */
  readonly z: number;
}

export interface SceneProjection {
  readonly camera: SceneCamera;
  /** Screen height a ridge must reach to count as a full crest. */
  readonly crest: number;
  /** Far to near: painter's order. */
  readonly rows: readonly SceneRow[];
}

const elevation = (camera: Pick<SceneCamera, 'pitch'>, height: number, z: number): number =>
  Math.tan(Math.max(LOWEST_ELEVATION, Math.atan2(height - EYE_HEIGHT, z) - camera.pitch));

const sceneRow = (
  index: number,
  position: number,
  depth: number,
  frame: { readonly footNearness: number; readonly halfFoot: number; readonly pitch: number; readonly wall: number },
): SceneRow => {
  const v = unit(position);
  const z = WALL_NEAR + v * (WALL_FAR - WALL_NEAR);
  const ramp = WALL_HEIGHT * v ** WALL_PROFILE;
  const nearness = frame.footNearness / ((ramp - EYE_HEIGHT) * Math.sin(frame.pitch) + z * Math.cos(frame.pitch));
  const apron = position < 0 ? Math.min(1.4, (-position / 0.36) ** 1.15) : 0;
  const close = position < 0 ? 1 : 1 - v;
  const ridge = RIDGE_REACH * nearness ** REACH_SHRINK;
  const inRelief = smooth(-0.1, 0, position) * smooth(1.08, 1, position);
  return {
    apron,
    close,
    depth,
    fog: mix(0.26, 1, close ** 0.7) * (position > 1.002 ? 0 : 1),
    // Across the relief time is an orthographic axis. Depth changes the
    // height and spacing of the contours, never the date under the cursor.
    halfWidth: frame.wall ? frame.halfFoot : frame.halfFoot * nearness ** WIDTH_CONVERGENCE * (1 + 0.45 * apron),
    index,
    lineWidth: 0.72 + 0.36 * close,
    position,
    ramp,
    reach: ridge * inRelief * frame.wall,
    ridge,
    v,
    z,
  };
};

/**
 * The camera and the rows of a stage. The rows keep the spacing of a ground seen in perspective
 * (each a constant factor farther than the one before), laid along the wall from in front of its foot
 * to just past its summit.
 */
export const sceneProjection = (stage: SceneStage): SceneProjection => {
  const pitch = (PITCH_DEGREES * Math.PI) / 180;
  const eye = Math.max(62, stage.ground - stage.tall * 1.6);
  const band = Math.max(1, stage.ground - eye);
  const nearest = (CAMERA * FOCAL) / band;
  const span = Math.log((FAR_DEPTH * 0.9) / nearest);
  const growth = (FAR_DEPTH / NEAR_DEPTH) ** (1 / (SCENE_ROWS - 1));
  const footY = stage.ground + FOOT_DROP;
  const footElevation = elevation({ pitch }, 0, WALL_NEAR);
  const summit = Math.min(SUMMIT_TOP, footY - 40);
  const halfSpan = stage.span ? (stage.span.right - stage.span.left) / 2 : MIN_FREE_GAP;
  const frame = {
    footNearness: WALL_NEAR * Math.cos(pitch) - EYE_HEIGHT * Math.sin(pitch),
    halfFoot: stage.span ? halfSpan : Math.min(halfSpan * 1.12, stage.width * 0.56),
    pitch,
    wall: stage.span ? 1 : 0,
  };
  const rows = Array.from({ length: SCENE_ROWS }, (_, index) => {
    const depth = NEAR_DEPTH * growth ** (SCENE_ROWS - 1 - index);
    return sceneRow(index, Math.log(depth / nearest) / span, depth, frame);
  });
  return {
    camera: {
      fit: (summit - footY) / (elevation({ pitch }, WALL_HEIGHT + WALL_STACK, WALL_FAR) - footElevation),
      floor: Math.min(stage.height + 40, footY + DISSOLVE_REACH + 102),
      footElevation,
      footY,
      pitch,
      roll: stage.span ? 0 : (ROLL_DEGREES * Math.PI) / 180,
      wall: frame.wall,
    },
    crest: Math.max(24, Math.min(stage.tall * 0.96, eye + band * 0.55 - 60)),
    rows,
  };
};

/** A point of a ridgeline before the roll: where it is on screen and how high it rises off the wall. */
export interface RidgePoint {
  /** Screen height of the ridge above the wall at this point. */
  readonly lift: number;
  readonly x: number;
  readonly y: number;
}

/** What a point of the relief holds, at the progress of a change from one relief to the next. */
export type ReliefSampler = (u: number, v: number) => { readonly height: number; readonly wall: number };

/** The relief on screen while it moves from one to the next: `share(v)` of the way, row by row. */
export const reliefSampler =
  (
    from: Pick<SceneRelief, 'heights' | 'wall'>,
    to: Pick<SceneRelief, 'heights' | 'wall'>,
    share: (v: number) => number,
  ): ReliefSampler =>
  (u, v) => {
    const amount = share(v);
    const next = sampleRelief(to, u, v);
    if (amount >= 1) {
      return next;
    }
    const before = sampleRelief(from, u, v);
    return { height: mix(before.height, next.height, amount), wall: mix(before.wall, next.wall, amount) };
  };

/**
 * One ridgeline at screen position `x`, before the roll: the twin of the renderer's vertex shader.
 * The row follows the wall (taller where the relief piles up, easing to the ground at both
 * shoulders), a breath of the ground swell moves it, and inside the relief its own heights lift it.
 */
export const traceRow = (
  stage: Pick<SceneStage, 'vpx'>,
  camera: SceneCamera,
  row: SceneRow,
  sample: ReliefSampler,
  x: number,
  time: number,
): RidgePoint => {
  const across = ((x - stage.vpx) * row.depth) / FOCAL;
  const wobble = swell(across, row.depth, time) + rowGrain(across, row.index);
  const u = (x - (stage.vpx - row.halfWidth)) / (2 * row.halfWidth);
  const shoulder = smooth(-0.24, 0.06, u) * smooth(1.24, 0.94, u) * camera.wall;
  const data = shoulder > 0 || row.reach > 0 ? sample(u, row.v) : { height: 0, wall: 0 };
  // Fold the ground underneath the data. Short waves break up the far skyline, longer
  // waves roll across the foreground. The height of the actual activity stays independent.
  const depth = row.v - row.apron * 0.4;
  const ridge = Math.cos((u - 0.5) * 17 + (1 - depth) * 5);
  const height = shoulder * (row.ramp * (0.63 + 0.37 * ridge) + WALL_STACK * data.wall) + wobble * 0.3;
  // A low, unlit swell continues through the margins and across a narrow head with no
  // room for data. It can never turn into a highlighted peak (only `lift` can do that).
  const offset = x - stage.vpx;
  const wave = Math.sin(0.017 * offset + 8 * depth);
  const folds = swell(offset * 0.48, depth * 260, time);
  const ripple = (1 - row.v) * (folds + 11 * wave + (1 - shoulder) * (25 + 10 * wave));
  const base =
    camera.footY + (elevation(camera, height, row.z) - camera.footElevation) * camera.fit + row.apron * APRON_DROP;
  const lift = row.reach > 0 && u > 0 && u < 1 ? data.height * Math.min(1, u * 14, (1 - u) * 14) * row.reach : 0;
  return { lift, x, y: base - lift - ripple };
};

/** A point as the rolled view shows it: turned around the wall's foot at the vanishing point. */
export const rolled = (
  stage: Pick<SceneStage, 'vpx'>,
  camera: Pick<SceneCamera, 'footY' | 'roll'>,
  point: { readonly x: number; readonly y: number },
): { readonly x: number; readonly y: number } => {
  const dx = point.x - stage.vpx;
  const dy = point.y - camera.footY;
  return {
    x: stage.vpx + dx * Math.cos(camera.roll) - dy * Math.sin(camera.roll),
    y: camera.footY + dx * Math.sin(camera.roll) + dy * Math.cos(camera.roll),
  };
};

/** How one ridgeline is lit: what the renderer needs besides the row's own geometry. */
export interface RowLight {
  /** The row's highest and lowest screen points: its line is brighter towards the top. */
  readonly highest: number;
  readonly lowest: number;
  /** Screen height of the row's tallest ridge, and where its summit is. */
  readonly peak: number;
  readonly peakY: number;
  /** Where the row crosses the vanishing point's column. */
  readonly seenAt: number;
  /** The summits rule: 0 under 30 % of a full ridge, 1 above 85 %. */
  readonly summit: number;
  /** The line's own opacity. */
  readonly weight: number;
}

const LIGHT_SAMPLES = 64;

/** The tallest ridge of a row, read at the centre of every column so no summit falls between two samples. */
const rowPeak = (
  stage: Pick<SceneStage, 'vpx'>,
  camera: SceneCamera,
  row: SceneRow,
  sample: ReliefSampler,
  time: number,
): RidgePoint => {
  let peak: RidgePoint = { lift: 0, x: stage.vpx, y: camera.footY };
  if (row.reach <= 0) {
    return peak;
  }
  for (let column = 0; column < RELIEF_COLUMNS; column += 1) {
    const u = column / (RELIEF_COLUMNS - 1);
    const point = traceRow(stage, camera, row, sample, stage.vpx - row.halfWidth + u * 2 * row.halfWidth, time);
    if (point.lift > peak.lift) {
      peak = point;
    }
  }
  return peak;
};

/** The light of one row for the relief on screen. */
export const rowLight = (
  stage: Pick<SceneStage, 'vpx' | 'width'>,
  projection: SceneProjection,
  row: SceneRow,
  sample: ReliefSampler,
  time: number,
): RowLight => {
  const { camera } = projection;
  const peak = rowPeak(stage, camera, row, sample, time);
  let highest = peak.y;
  let lowest = peak.y;
  for (let index = 0; index < LIGHT_SAMPLES; index += 1) {
    const x = -SAMPLE_OVERSCAN + ((stage.width + 2 * SAMPLE_OVERSCAN) * index) / (LIGHT_SAMPLES - 1);
    const { y } = traceRow(stage, camera, row, sample, x, time);
    highest = Math.min(highest, y);
    lowest = Math.max(lowest, y);
  }
  return {
    highest,
    lowest,
    peak: peak.lift,
    peakY: peak.y,
    seenAt: traceRow(stage, camera, row, sample, stage.vpx, time).y,
    summit: smooth(0.3, 0.85, unit(peak.lift / row.ridge)),
    weight: row.fog * (0.16 + 0.42 * row.close) * (1 + 0.8 * unit(peak.lift / projection.crest)),
  };
};

/**
 * The row a light may run along: one the eye can see (a line with some weight, crossing the vanishing
 * point's column inside the frame and above the dissolving ground), near rows more often than far
 * ones. `draw` is a number in 0..1; null when no row qualifies.
 */
export const glintRow = (
  lights: readonly RowLight[],
  camera: Pick<SceneCamera, 'footY'>,
  draw: number,
): { readonly row: number; readonly weight: number } | null => {
  const seen = lights
    .map((light, row) => ({ light, row, weight: Math.min(1, light.weight * 1.6) }))
    .filter(({ light }) => light.weight > 0.07 && light.seenAt > 6 && light.seenAt < camera.footY + 6);
  let left = draw * seen.reduce((total, { weight }) => total + weight ** 2, 0);
  for (const { row, weight } of seen) {
    left -= weight ** 2;
    if (left <= 0) {
      return { row, weight };
    }
  }
  const last = seen.at(-1);
  return last ? { row: last.row, weight: last.weight } : null;
};

/** Where a point of the relief is on screen: on the nearest row at or in front of its depth. */
export const projectReliefPoint = (
  stage: Pick<SceneStage, 'vpx'>,
  projection: SceneProjection,
  sample: ReliefSampler,
  point: ReliefPoint,
  time: number,
): { readonly x: number; readonly y: number } | null => {
  const rows = projection.rows;
  const first = rows[0];
  const second = rows[1];
  if (!(first && second && projection.camera.wall > 0)) {
    return null;
  }
  const halfStep = (first.position - second.position) / 2;
  const row = rows.find((candidate) => candidate.position <= point.v + halfStep);
  if (!row) {
    return null;
  }
  const x = stage.vpx - row.halfWidth + point.u * 2 * row.halfWidth;
  return rolled(stage, projection.camera, traceRow(stage, projection.camera, row, sample, x, time));
};

/**
 * A deterministic grain tile: white pixels whose alpha comes from a seeded generator, so the night
 * gradients do not band. Always the same tile for the same seed and size.
 */
export const grainTile = (size: number, seed: number): Uint8ClampedArray<ArrayBuffer> => {
  const side = Math.max(1, Math.min(512, Math.floor(size)));
  const pixels = new Uint8ClampedArray(side * side * 4);
  // Park and Miller's minimal standard generator: exact in double arithmetic, no bit operations.
  let state = (Math.abs(Math.floor(seed)) % (PRIME_MODULUS - 1)) + 1;
  for (let index = 0; index < pixels.length; index += 4) {
    state = (state * 48_271) % PRIME_MODULUS;
    pixels[index] = 255;
    pixels[index + 1] = 255;
    pixels[index + 2] = 255;
    pixels[index + 3] = Math.floor((state / PRIME_MODULUS) * 256);
  }
  return pixels;
};

/** Two independent polynomial hashes modulo a prime: about 62 bits, so a collision is negligible. */
const hashText = (text: string): string => {
  let first = 7;
  let second = 11;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = (first * 31 + code) % PRIME_MODULUS;
    second = (second * 131 + code) % PRIME_MODULUS;
  }
  return `${first.toString(36)}${second.toString(36)}`;
};

/**
 * The layout's paint key: it changes exactly when something a paint reads from the page changes.
 * Readable for the layout (size, ratio, head geometry, span), hashed for the rest (clearings, palette).
 */
export const scenePaintKey = (stage: SceneStage): string => {
  const span = stage.span ? `${stage.span.left}-${stage.span.right}` : 'none';
  const detail = hashText(
    JSON.stringify([
      stage.clearings.map((box) => [box.left, box.top, box.width, box.height]),
      stage.palette,
      stage.vpx,
    ]),
  );
  return `${stage.width}x${stage.height}@${stage.ratio}-g${stage.ground}t${stage.tall}-r${span}-${detail}`;
};
