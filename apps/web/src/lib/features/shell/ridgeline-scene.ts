/**
 * The ridgeline scene's model: a decorative terrain behind the page head, drawn as ridgelines in a
 * pinhole projection, with the period's daily activity rising as a range in the widest free stretch
 * of the head band. Pure and deterministic: no DOM, no canvas. `ridgeline-scene.svelte` measures the
 * page, builds a stage from these functions and paints the rows they return.
 */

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

export interface SceneActivityDay {
  readonly date: string;
  readonly sessions: number;
}

/** Everything one paint depends on. Two equal stages paint identical pixels. */
export interface SceneStage {
  /** Text and controls that sit straight on the scene, already padded into clearings. */
  readonly clearings: readonly SceneBox[];
  /** The line the page head stands on. */
  readonly ground: number;
  readonly height: number;
  readonly palette: ScenePalette;
  readonly ratio: number;
  /** Each drawn day as a share of the busiest one, oldest first; empty when no range is drawn. */
  readonly shares: readonly number[];
  /** Where the activity range stands, centred on the vanishing point; null when it is absent. */
  readonly span: SceneSpan | null;
  /** How tall the head band is above the ground. */
  readonly tall: number;
  /** The vanishing point's horizontal position. */
  readonly vpx: number;
  readonly width: number;
}

export const FOCAL = 340;
export const CAMERA = 90;
export const ROW_COUNT = 46;
export const NEAR_DEPTH = 100;
export const FAR_DEPTH = 1100;
/** How far under the ground the near terrain takes to dissolve. */
export const DISSOLVE_REACH = 120;
/** The scene ends this far under the ground: everything below it has dissolved. */
export const SCENE_TAIL = 132;
export const MIN_FREE_GAP = 220;
export const MAX_RANGE_WIDTH = 800;
/** Without a page head the scene keeps a band of its own. */
export const FALLBACK_GROUND = 208;
export const FALLBACK_TALL = 104;
/** Screen step between two sampled points of a ridgeline. */
export const SAMPLE_STEP = 4;
const SAMPLE_OVERSCAN = 24;
const RANGE_SPREAD = 30;
const RANGE_INSET = 48;
const RANGE_CLOSED_INSET = 36;
const GAP_START_SHARE = 0.36;
const CLEARING_PAD_X = 12;
const CLEARING_PAD_Y = 6;
const PRIME_MODULUS = 2_147_483_647;
/** Anything thinner than this is text kept for assistive technology, not ink. */
const HAIRLINE = 3;

export const mix = (from: number, to: number, amount: number): number => from + (to - from) * amount;
export const unit = (value: number): number => Math.min(1, Math.max(0, value));
export const smooth = (from: number, to: number, value: number): number => {
  const amount = unit((value - from) / (to - from));
  return amount * amount * (3 - 2 * amount);
};
export const tint = (from: SceneColour, to: SceneColour, amount: number): SceneColour => [
  Math.round(mix(from[0], to[0], amount)),
  Math.round(mix(from[1], to[1], amount)),
  Math.round(mix(from[2], to[2], amount)),
];
/** The same hue lifted towards full light: a highlight, not a theme colour of its own. */
export const lighten = (colour: SceneColour, amount: number): SceneColour => [
  Math.round(mix(colour[0], 255, amount)),
  Math.round(mix(colour[1], 255, amount)),
  Math.round(mix(colour[2], 255, amount)),
];
export const rgba = (colour: SceneColour, alpha: number): string =>
  `rgba(${colour[0]},${colour[1]},${colour[2]},${unit(alpha).toFixed(3)})`;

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

/**
 * Each day as a share of the busiest day, or an empty list when there is nothing to raise: no days,
 * a single day, or no session at all.
 */
export const activityShares = (days: readonly SceneActivityDay[] | undefined): readonly number[] => {
  if (!days || days.length < 2) {
    return [];
  }
  const counts = days.map((day) => (Number.isFinite(day.sessions) ? Math.max(0, day.sessions) : 0));
  const busiest = Math.max(...counts);
  return busiest > 0 ? counts.map((count) => count / busiest) : [];
};

/**
 * Height of the activity along its span (0..1 across the span), 0..1. Square root, or one heavy day
 * flattens every other one; both ends ease into the ground.
 */
export const rise = (shares: readonly number[], along: number): number => {
  if (shares.length < 2 || along <= 0 || along >= 1) {
    return 0;
  }
  const at = along * (shares.length - 1);
  const index = Math.floor(at);
  const value = mix(shares[index] ?? 0, shares[Math.min(shares.length - 1, index + 1)] ?? 0, at - index);
  return Math.sqrt(value) * Math.min(1, along * 14, (1 - along) * 14);
};

/** Long, slow swell of the ground, in world units. */
export const swell = (x: number, z: number): number =>
  9 * Math.sin(x * 0.0126 + z * 0.021) +
  6 * Math.sin(x * 0.027 - z * 0.034 + 1.3) +
  3 * Math.sin(x * 0.058 + z * 0.047 + 4.2);

/** Each ridgeline's own fine grain, so the eye reads terrain and not a ruled sheet. */
export const rowGrain = (x: number, row: number): number =>
  1.1 * Math.sin(x * 0.034 + row * 1.7) + 0.5 * Math.sin(x * 0.081 - row * 2.9);

export interface SceneView {
  /** World height of the range's crest at its depth. */
  readonly crest: number;
  /** Depth at which the range stands. */
  readonly depth: number;
  /** The horizon line. */
  readonly eye: number;
  /** Distance from the horizon to the range's foot. */
  readonly foot: number;
  /** Screen height of the range's crest above its foot. */
  readonly reach: number;
}

/**
 * Where the eye stands: the horizon sits high in the head band, so the ground is seen from above, and
 * the activity range crosses the band half-way down.
 */
export const sceneView = (ground: number, tall: number): SceneView => {
  const eye = Math.max(62, ground - tall * 1.6);
  const band = ground - eye;
  const foot = Math.max(1, band * 0.55);
  const depth = (CAMERA * FOCAL) / foot;
  const reach = Math.max(24, Math.min(tall * 0.96, eye + foot - 60));
  return { crest: (reach * depth) / FOCAL, depth, eye, foot, reach };
};

/** The glow around the range's lit crest reaches about this far beyond the line. */
const RANGE_GLOW = 12;

/**
 * The vertical stretch the activity range can occupy on screen, from the top of its tallest crest
 * (lifted by the swell and haloed by its glow) down to the ground. Text or a control anywhere in it
 * keeps the range out of that stretch of the head.
 */
export const rangeBand = (ground: number, tall: number): { readonly top: number; readonly bottom: number } => {
  const view = sceneView(ground, tall);
  // The swell lifts the ground by up to 18 world units: at the range's depth, a fifth of its foot.
  const crestTop = view.eye + view.foot * 0.8 - view.reach - RANGE_GLOW;
  return { bottom: ground, top: Math.floor(Math.min(ground - tall, crestTop)) };
};

/**
 * Whether the scene is on screen at all: connected to the document with a computed style that shows
 * it. A detached element has no computed style (an empty `display`), so it counts as hidden.
 */
export const sceneIsDisplayed = (input: { readonly connected: boolean; readonly display: string }): boolean =>
  input.connected && input.display !== '' && input.display !== 'none';

/** A world point (x across, height above the ground plane, z into the scene) on the screen. */
export const project = (
  view: SceneView,
  vpx: number,
  x: number,
  height: number,
  z: number,
): { x: number; y: number } => {
  const scale = FOCAL / z;
  return { x: vpx + x * scale, y: view.eye + (CAMERA - height) * scale };
};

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
 * The activity range inside a free gap: centred on it, at most `MAX_RANGE_WIDTH` wide, so on a very
 * wide head the days stay peaks instead of turning to downs. The vanishing point is its centre.
 */
export const rangeSpan = (gap: SceneSpan): SceneSpan & { readonly vpx: number } => {
  const vpx = (gap.left + gap.right) / 2;
  const half = Math.min((gap.right - gap.left) / 2, MAX_RANGE_WIDTH / 2);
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
  readonly shares: readonly number[];
  readonly width: number;
}

/** The scene's height for a ground line: the head band plus the dissolving tail. */
export const sceneHeight = (ground: number): number => Math.round(Math.max(ground, FALLBACK_GROUND) + SCENE_TAIL);

export const sceneStage = (input: SceneLayoutInput): SceneStage => {
  const ground = Math.round(input.head?.ground ?? FALLBACK_GROUND);
  const tall = Math.round(input.head?.tall ?? FALLBACK_TALL);
  const width = Math.max(0, Math.round(input.width));
  const gap = input.head?.gap ?? null;
  const range = gap && input.shares.length > 0 ? rangeSpan(gap) : null;
  return {
    clearings: input.clearings,
    ground,
    height: sceneHeight(ground),
    palette: input.palette,
    ratio: Math.round(Math.min(2, Math.max(0.5, input.ratio)) * 100) / 100,
    shares: range ? input.shares : [],
    span: range ? { left: Math.round(range.left), right: Math.round(range.right) } : null,
    tall,
    vpx: range ? Math.round(range.vpx) : Math.round(width * 0.56),
    width,
  };
};

/** One ridgeline, ready to paint. */
export interface TerrainRow {
  /** How close the row is, 0 at the far end and 1 at the near end. */
  readonly close: number;
  readonly depth: number;
  /** Opacity of the night that fills under the row. */
  readonly groundAlpha: number;
  /** How completely the row's ground hides the rows behind it. */
  readonly hideAlpha: number;
  readonly highest: number;
  readonly lineWidth: number;
  readonly lowest: number;
  /** Highest point of the activity on this row, in world units, and where it sits on screen. */
  readonly peak: { readonly lift: number; readonly y: number };
  readonly scale: number;
  /** Share of the range's crest this row carries, 0..1. */
  readonly strength: number;
  readonly weight: number;
  readonly ys: readonly number[];
}

export interface Terrain {
  /** The range throws a little light on the ground around it: its centre, or null. */
  readonly halo: { readonly x: number; readonly y: number; readonly radius: number } | null;
  readonly rows: readonly TerrainRow[];
  readonly view: SceneView;
  /** The screen abscissa of every sampled point, shared by every row. */
  readonly xs: readonly number[];
}

const rangeLift = (stage: SceneStage, view: SceneView): ((x: number, z: number) => number) => {
  const span = stage.span;
  if (!span || stage.shares.length === 0) {
    return () => 0;
  }
  const from = ((span.left - stage.vpx) * view.depth) / FOCAL;
  const to = ((span.right - stage.vpx) * view.depth) / FOCAL;
  return (x, z) =>
    view.crest *
    rise(stage.shares, (x - from) / (to - from)) *
    Math.exp(-((z - view.depth) ** 2) / (2 * RANGE_SPREAD ** 2));
};

/** The ridgelines, far to near (painter's order), with every per-row parameter the painter needs. */
export const terrain = (stage: SceneStage): Terrain => {
  const view = sceneView(stage.ground, stage.tall);
  const lift = rangeLift(stage, view);
  const xs: number[] = [];
  for (let sx = -SAMPLE_OVERSCAN; sx <= stage.width + SAMPLE_OVERSCAN; sx += SAMPLE_STEP) {
    xs.push(sx);
  }
  const growth = (FAR_DEPTH / NEAR_DEPTH) ** (1 / (ROW_COUNT - 1));
  const rows: TerrainRow[] = [];
  for (let row = ROW_COUNT - 1; row >= 0; row -= 1) {
    const depth = NEAR_DEPTH * growth ** row;
    const scale = FOCAL / depth;
    const close = 1 - row / (ROW_COUNT - 1);
    const ys: number[] = [];
    let highest = Number.POSITIVE_INFINITY;
    let lowest = Number.NEGATIVE_INFINITY;
    let peak = { lift: 0, y: Number.POSITIVE_INFINITY };
    for (const sx of xs) {
      const x = (sx - stage.vpx) / scale;
      const up = lift(x, depth);
      const y = view.eye + (CAMERA - swell(x, depth) - rowGrain(x, row) - up) * scale;
      ys.push(y);
      highest = Math.min(highest, y);
      lowest = Math.max(lowest, y);
      if (up > peak.lift) {
        peak = { lift: up, y };
      }
    }
    const fog = smooth(FAR_DEPTH, FAR_DEPTH * 0.36, depth);
    rows.push({
      close,
      depth,
      groundAlpha: 0.96 * smooth(FAR_DEPTH, FAR_DEPTH * 0.62, depth),
      hideAlpha: mix(0.7, 1, smooth(FAR_DEPTH, FAR_DEPTH * 0.6, depth)),
      highest,
      lineWidth: 0.7 + 0.4 * close,
      lowest,
      peak,
      scale,
      strength: view.crest > 0 ? unit(peak.lift / view.crest) : 0,
      weight: fog * (0.16 + 0.42 * close),
      ys,
    });
  }
  const span = stage.span;
  const halo =
    span && stage.shares.length > 0
      ? { radius: ((span.right - span.left) / 2) * 1.05, x: stage.vpx, y: view.eye + (CAMERA * FOCAL) / view.depth - 6 }
      : null;
  return { halo, rows, view, xs };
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
 * The paint key: it changes exactly when something the paint depends on changes. Readable for the
 * layout (size, ratio, head geometry, range), hashed for the rest (clearings, activity, palette).
 */
export const scenePaintKey = (stage: SceneStage): string => {
  const range = stage.span ? `${stage.span.left}-${stage.span.right}` : 'none';
  const detail = hashText(
    JSON.stringify([
      stage.clearings.map((box) => [box.left, box.top, box.width, box.height]),
      stage.shares,
      stage.palette,
      stage.vpx,
    ]),
  );
  return `${stage.width}x${stage.height}@${stage.ratio}-g${stage.ground}t${stage.tall}-r${range}-${detail}`;
};
