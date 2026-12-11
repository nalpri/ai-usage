import { describe, expect, test } from 'bun:test';
import { RANKED_SERIES_HEX } from './components/chart';
import { PUNCHCARD_INTERACTIVE_TARGET_SIZE_PX } from './components/overview';
import { aiUsagePreset } from './preset';

const NORMAL_TEXT_CONTRAST = 4.5;
const UI_COMPONENT_CONTRAST = 3;
const WCAG_MINIMUM_TARGET_SIZE_PX = 24;
const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const RGBA_COLOR_PATTERN = /^rgba\(\d{1,3}, \d{1,3}, \d{1,3}, 0?\.\d+\)$/;
const RGBA_COLOR_PARTS = /^rgba\((\d{1,3}), (\d{1,3}), (\d{1,3}), (0?\.\d+)\)$/;
const RGB_CHANNEL_MAX = 255;
const SRGB_LINEAR_THRESHOLD = 0.040_45;
const SRGB_LINEAR_DIVISOR = 12.92;
const SRGB_OFFSET = 0.055;
const SRGB_SCALE = 1.055;
const SRGB_EXPONENT = 2.4;
const RED_LUMINANCE_WEIGHT = 0.2126;
const GREEN_LUMINANCE_WEIGHT = 0.7152;
const BLUE_LUMINANCE_WEIGHT = 0.0722;
const CONTRAST_LUMINANCE_OFFSET = 0.05;
const MINIMUM_ADJACENT_CVD_OKLAB_DISTANCE = 0.11;
// Lower than the ranked-series floor: AA text on light surfaces pins all four harness hues to one
// lightness band, and the provider mark carries identity where hue alone falls short. The previous,
// unbranded palette sat at 0.02, so this still rules out the pairs that read as one colour.
const MINIMUM_HARNESS_CVD_OKLAB_DISTANCE = 0.07;
const MINIMUM_ACCENT_OKLAB_DISTANCE = 0.11;

type LinearRgb = readonly [number, number, number];

const colorVisionMatrices = {
  normal: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  protan: [
    [0.152_286, 1.052_583, -0.204_868],
    [0.114_503, 0.786_281, 0.099_216],
    [-0.003_882, -0.048_116, 1.051_998],
  ],
  deutan: [
    [0.367_322, 0.860_646, -0.227_968],
    [0.280_085, 0.672_501, 0.047_413],
    [-0.011_82, 0.042_94, 0.968_881],
  ],
} as const;

type ColorScheme = '_dark' | '_light';

const semanticColors = aiUsagePreset.theme?.extend?.semanticTokens?.colors as unknown;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const colorFor = (path: string, scheme: ColorScheme): string => {
  let node = semanticColors;
  for (const segment of path.split('.')) {
    if (!isRecord(node)) {
      throw new Error(`Semantic color ${path} does not exist.`);
    }
    node = node[segment];
  }
  if (!(isRecord(node) && isRecord(node.value) && typeof node.value[scheme] === 'string')) {
    throw new Error(`Semantic color ${path} has no ${scheme} value.`);
  }
  return node.value[scheme];
};

const relativeLuminance = (hexColor: string): number => {
  if (!HEX_COLOR_PATTERN.test(hexColor)) {
    throw new Error(`Expected a six-digit hex color, received ${hexColor}.`);
  }
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hexColor.slice(offset, offset + 2), 16) / RGB_CHANNEL_MAX);
  const linear = channels.map((channel) =>
    channel <= SRGB_LINEAR_THRESHOLD
      ? channel / SRGB_LINEAR_DIVISOR
      : ((channel + SRGB_OFFSET) / SRGB_SCALE) ** SRGB_EXPONENT,
  );
  return (
    RED_LUMINANCE_WEIGHT * (linear[0] ?? 0) +
    GREEN_LUMINANCE_WEIGHT * (linear[1] ?? 0) +
    BLUE_LUMINANCE_WEIGHT * (linear[2] ?? 0)
  );
};

const linearRgb = (hexColor: string): LinearRgb => {
  if (!HEX_COLOR_PATTERN.test(hexColor)) {
    throw new Error(`Expected a six-digit hex color, received ${hexColor}.`);
  }
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hexColor.slice(offset, offset + 2), 16) / RGB_CHANNEL_MAX);
  return channels.map((channel) =>
    channel <= SRGB_LINEAR_THRESHOLD
      ? channel / SRGB_LINEAR_DIVISOR
      : ((channel + SRGB_OFFSET) / SRGB_SCALE) ** SRGB_EXPONENT,
  ) as unknown as LinearRgb;
};

const simulateColorVision = (rgb: LinearRgb, matrix: readonly (readonly number[])[]): LinearRgb =>
  matrix.map((row) =>
    Math.max(
      0,
      Math.min(
        1,
        row.reduce((sum, coefficient, index) => sum + coefficient * (rgb[index] ?? 0), 0),
      ),
    ),
  ) as unknown as LinearRgb;

const linearRgbToOklab = ([red, green, blue]: LinearRgb): LinearRgb => {
  const long = Math.cbrt(0.412_221_470_8 * red + 0.536_332_536_3 * green + 0.051_445_992_9 * blue);
  const medium = Math.cbrt(0.211_903_498_2 * red + 0.680_699_545_1 * green + 0.107_396_956_6 * blue);
  const short = Math.cbrt(0.088_302_461_9 * red + 0.281_718_837_6 * green + 0.629_978_700_5 * blue);
  return [
    0.210_454_255_3 * long + 0.793_617_785 * medium - 0.004_072_046_8 * short,
    1.977_998_495_1 * long - 2.428_592_205 * medium + 0.450_593_709_9 * short,
    0.025_904_037_1 * long + 0.782_771_766_2 * medium - 0.808_675_766 * short,
  ];
};

const oklabDistance = (left: LinearRgb, right: LinearRgb): number =>
  Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);

// What the eye sees where a translucent rgba token lies over an opaque hex one, composited in sRGB as
// the browser does. An opaque hex foreground is returned unchanged. The opaque-token checks keep the
// hex-only helpers, so a translucent value can never slip into a pair that assumes opacity.
const compositeOver = (color: string, opaqueBackground: string): string => {
  if (HEX_COLOR_PATTERN.test(color)) {
    return color;
  }
  const parts = RGBA_COLOR_PARTS.exec(color);
  if (!(parts && HEX_COLOR_PATTERN.test(opaqueBackground))) {
    throw new Error(`Cannot composite ${color} over ${opaqueBackground}.`);
  }
  const alpha = Number(parts[4]);
  return `#${[1, 2, 3]
    .map((index) => {
      const under = Number.parseInt(opaqueBackground.slice(index * 2 - 1, index * 2 + 1), 16);
      const blended = Math.round(alpha * Number(parts[index]) + (1 - alpha) * under);
      return blended.toString(16).padStart(2, '0');
    })
    .join('')}`;
};

const contrastRatio = (foreground: string, background: string): number => {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + CONTRAST_LUMINANCE_OFFSET) / (darker + CONTRAST_LUMINANCE_OFFSET);
};

const PROJECT_SLOTS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'] as const;

const normalTextPairs = [
  ...['muted', 'faint'].flatMap((foreground) =>
    ['canvas', 'surface', 'surfaceMuted'].map((background) => ({ background, foreground })),
  ),
  { background: 'accentTint', foreground: 'faint' },
  ...['canvas', 'surface', 'surfaceMuted', 'accentSoft', 'accentTint'].map((background) => ({
    background,
    foreground: 'accent',
  })),
  { background: 'accent', foreground: 'accentContrast' },
  ...(['ok', 'warn', 'danger'] as const).flatMap((tone) => [
    { background: 'canvas', foreground: `status.${tone}` },
    { background: 'surface', foreground: `status.${tone}` },
    { background: `status.${tone}Soft`, foreground: `status.${tone}` },
  ]),
  ...(['claude', 'codex', 'cursor', 'opencode', 'gemini'] as const).map((harness) => ({
    background: `harness.${harness}.bg`,
    foreground: `harness.${harness}.fg`,
  })),
  { background: 'canvas', foreground: 'harness.claude.fg' },
  { background: 'surfaceMuted', foreground: 'harness.claude.fg' },
  // A project badge's monogram reads on its own fill (ADR 0120).
  ...PROJECT_SLOTS.map((slot) => ({ background: `project.${slot}.fill`, foreground: `project.${slot}.ink` })),
];

describe('semantic color contrast', () => {
  for (const scheme of ['_light', '_dark'] as const) {
    test(`${scheme.slice(1)} normal-text pairs meet WCAG AA`, () => {
      for (const pair of normalTextPairs) {
        const ratio = contrastRatio(colorFor(pair.foreground, scheme), colorFor(pair.background, scheme));
        expect(ratio, `${pair.foreground} on ${pair.background}`).toBeGreaterThanOrEqual(NORMAL_TEXT_CONTRAST);
      }
    });

    test(`${scheme.slice(1)} control boundaries meet non-text contrast`, () => {
      for (const background of ['canvas', 'surface', 'surfaceMuted']) {
        const ratio = contrastRatio(colorFor('lineStrong', scheme), colorFor(background, scheme));
        expect(ratio, `lineStrong on ${background}`).toBeGreaterThanOrEqual(UI_COMPONENT_CONTRAST);
      }
    });
  }
});

// The frosted panel fill as it reads over the bare canvas. Over the night canvas this is the darkest
// it gets; the decorative scene behind it only lightens the backdrop, and its line tokens are dimmed
// on the scene itself, so text pairs are checked against this composite.
const glassFill = (scheme: ColorScheme): string =>
  compositeOver(colorFor('surfaceGlass', scheme), colorFor('canvas', scheme));

const glassTextForegrounds = [
  'ink',
  'muted',
  'faint',
  'accent',
  'status.ok',
  'status.warn',
  'status.danger',
  'harness.claude.fg',
];

describe('frosted panel fill', () => {
  test('the composite helper blends an rgba over an opaque colour and leaves hex untouched', () => {
    expect(compositeOver('rgba(255, 255, 255, 0.5)', '#000000')).toBe('#808080');
    expect(compositeOver('#123456', '#000000')).toBe('#123456');
    expect(() => compositeOver('rgba(255, 255, 255, 0.5)', 'rgba(0, 0, 0, 0.5)')).toThrow();
  });

  test('dark glass is translucent and light glass is the opaque light surface', () => {
    expect(colorFor('surfaceGlass', '_dark')).toMatch(RGBA_COLOR_PATTERN);
    expect(colorFor('surfaceGlass', '_light')).toBe(colorFor('surface', '_light'));
  });

  for (const scheme of ['_light', '_dark'] as const) {
    test(`${scheme.slice(1)} text over the glass fill on the canvas meets WCAG AA`, () => {
      const background = glassFill(scheme);
      for (const foreground of glassTextForegrounds) {
        const ratio = contrastRatio(colorFor(foreground, scheme), background);
        expect(ratio, `${foreground} on glass`).toBeGreaterThanOrEqual(NORMAL_TEXT_CONTRAST);
      }
    });

    test(`${scheme.slice(1)} control boundaries over the glass fill meet non-text contrast`, () => {
      const ratio = contrastRatio(colorFor('lineStrong', scheme), glassFill(scheme));
      expect(ratio, 'lineStrong on glass').toBeGreaterThanOrEqual(UI_COMPONENT_CONTRAST);
    });
  }
});

describe('light theme pins', () => {
  // The dark night material must never move the light theme: every token the night touched or
  // added has its light value pinned here, so a later edit cannot drift light by accident.
  const lightColors: Record<string, string> = {
    canvas: '#F2F0F6',
    surface: '#FFFFFF',
    surfaceGlass: '#FFFFFF',
    surfaceMuted: '#EEECF2',
    controlDefault: '#EEECF2',
    track: '#E5E1ED',
    line: '#D5CFE0',
    lineStrong: '#8A8195',
    accentSoft: '#EDE3F7',
    accentTint: '#F2ECF8',
    'scene.line': '#735095',
    'scene.crest': '#EDE3F7',
    'scene.range': '#2C7858',
    'scene.glow': '#6A47C8',
  };

  test('keeps the light value of every night-material colour token', () => {
    for (const [path, value] of Object.entries(lightColors)) {
      expect(colorFor(path, '_light'), path).toBe(value);
    }
  });

  test('keeps the light card shadow', () => {
    const card = aiUsagePreset.theme?.extend?.semanticTokens?.shadows?.card as { value: Record<string, string> };
    expect(card.value._light).toBe('0 1px 2px rgba(39, 35, 47, 0.02)');
    expect(card.value.base).toBe('0 1px 2px rgba(39, 35, 47, 0.02)');
  });
});

describe('project palette', () => {
  for (const scheme of ['_light', '_dark'] as const) {
    test(`${scheme.slice(1)} gives eight distinct fills, none of them a status colour`, () => {
      const fills = PROJECT_SLOTS.map((slot) => colorFor(`project.${slot}.fill`, scheme));
      expect(new Set(fills).size).toBe(PROJECT_SLOTS.length);
      for (const tone of ['ok', 'warn', 'danger'] as const) {
        expect(fills).not.toContain(colorFor(`status.${tone}`, scheme));
      }
    });
  }

  test('each slot has its own light and dark fill', () => {
    for (const slot of PROJECT_SLOTS) {
      expect(colorFor(`project.${slot}.fill`, '_light'), slot).not.toBe(colorFor(`project.${slot}.fill`, '_dark'));
    }
  });
});

describe('semantic palette roles', () => {
  for (const scheme of ['_light', '_dark'] as const) {
    test(`${scheme.slice(1)} separates interaction, categorical, and default-control colors`, () => {
      const accent = colorFor('accent', scheme);
      const chartPrimary = colorFor('chart.c1', scheme);
      const claude = colorFor('harness.claude.fg', scheme);
      const controlDefault = colorFor('controlDefault', scheme);
      const brush = colorFor('interaction.brush', scheme);
      const brushHover = colorFor('interaction.brushHover', scheme);
      const warning = colorFor('status.warn', scheme);

      expect(chartPrimary).not.toBe(accent);
      expect(claude).not.toBe(accent);
      expect(claude).not.toBe(chartPrimary);
      expect(controlDefault).toBe(colorFor('surfaceMuted', scheme));
      expect(controlDefault).not.toBe(accent);
      expect(warning).not.toBe(accent);
      expect(warning).not.toBe(chartPrimary);
      expect(brush).toMatch(RGBA_COLOR_PATTERN);
      expect(brushHover).toMatch(RGBA_COLOR_PATTERN);
      expect(brushHover).not.toBe(brush);
    });
  }

  test('the activity brush has explicit light and dark interaction colors', () => {
    expect(colorFor('interaction.brush', '_light')).not.toBe(colorFor('interaction.brush', '_dark'));
    expect(colorFor('interaction.brushHover', '_light')).not.toBe(colorFor('interaction.brushHover', '_dark'));
  });

  for (const scheme of ['_light', '_dark'] as const) {
    for (const [vision, matrix] of Object.entries(colorVisionMatrices)) {
      test(`${scheme.slice(1)} keeps adjacent ranked chart colors distinct under ${vision} vision`, () => {
        const schemeIndex = scheme === '_light' ? 0 : 1;
        const palette = RANKED_SERIES_HEX.map((pair) => pair[schemeIndex]);
        const perceived = palette.map((color) => linearRgbToOklab(simulateColorVision(linearRgb(color), matrix)));

        for (const [index, current] of perceived.slice(0, -1).entries()) {
          const next = perceived[index + 1];
          expect(next).toBeDefined();
          expect(
            oklabDistance(current, next as LinearRgb),
            `rank ${index + 1} beside rank ${index + 2}`,
          ).toBeGreaterThanOrEqual(MINIMUM_ADJACENT_CVD_OKLAB_DISTANCE);
        }
      });
    }
  }
});

describe('harness identity hues', () => {
  const harnesses = ['claude', 'codex', 'cursor', 'opencode'] as const;

  for (const scheme of ['_light', '_dark'] as const) {
    test(`${scheme.slice(1)} keeps every harness apart from the others and from the accent`, () => {
      const accent = linearRgbToOklab(linearRgb(colorFor('accent', scheme)));
      for (const harness of harnesses) {
        const hue = linearRgbToOklab(linearRgb(colorFor(`harness.${harness}.fg`, scheme)));
        expect(oklabDistance(hue, accent), `${harness} beside the accent`).toBeGreaterThanOrEqual(
          MINIMUM_ACCENT_OKLAB_DISTANCE,
        );
      }
      for (const [vision, matrix] of Object.entries(colorVisionMatrices)) {
        const perceived = harnesses.map((harness) =>
          linearRgbToOklab(simulateColorVision(linearRgb(colorFor(`harness.${harness}.fg`, scheme)), matrix)),
        );
        for (const [index, current] of perceived.entries()) {
          for (const [offset, other] of perceived.slice(index + 1).entries()) {
            expect(
              oklabDistance(current, other),
              `${harnesses[index]} beside ${harnesses[index + offset + 1]} under ${vision} vision`,
            ).toBeGreaterThanOrEqual(MINIMUM_HARNESS_CVD_OKLAB_DISTANCE);
          }
        }
      }
    });
  }
});

describe('provider brand marks', () => {
  for (const scheme of ['_light', '_dark'] as const) {
    test(`${scheme.slice(1)} carries a brand color only for providers that publish one`, () => {
      // Cursor and OpenCode publish monochrome marks, so they deliberately have no brand entry and
      // fall back to the curated categorical hue. Adding one would be inventing a brand identity.
      const brand = aiUsagePreset.theme?.extend?.semanticTokens?.colors?.brand as Record<string, unknown>;

      expect(Object.keys(brand).toSorted()).toEqual(['claude', 'codex']);
      expect(colorFor('brand.claude', scheme)).not.toBe(colorFor('harness.claude.fg', scheme));
      expect(colorFor('brand.codex', scheme)).not.toBe(colorFor('harness.codex.fg', scheme));
    });
  }
});

test('reserves a stable scrollbar gutter on the document scroll root', () => {
  expect((aiUsagePreset.globalCss as { html: { scrollbarGutter?: string } }).html.scrollbarGutter).toBe('stable');
});

test('preset preserves the exact global CSS, keyframes, tokens, and semantic values', () => {
  const presetHash = new Bun.CryptoHasher('sha256').update(JSON.stringify(aiUsagePreset)).digest('hex');
  expect(presetHash).toBe('b31ccc77fdbdb622cd44738c23203b8b043b5c46ff38c4b1bc4d54ccae6906d5');
});

test('punchcard controls meet the minimum interactive target size', () => {
  expect(PUNCHCARD_INTERACTIVE_TARGET_SIZE_PX).toBeGreaterThanOrEqual(WCAG_MINIMUM_TARGET_SIZE_PX);
});
