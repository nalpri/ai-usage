import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  FOCUSED_REPORT_E2E_CONTROL_KEY,
  FOCUSED_REPORT_E2E_ENABLED_KEY,
} from '../src/lib/features/report/composition/focused-report-e2e-fixture';
import {
  initialClosureAssetPaths,
  readClientManifest,
  readClosureAsset,
  reportRouteClientEntryKeys,
} from './initial-closure';

/**
 * These assertions read the emitted client build; they never produce one. Run `bun run build`
 * first — CI does, in the step directly above this one, so the guard costs no second build.
 */
const APP_DIRECTORY = path.resolve(import.meta.dir, '..');
/**
 * A product decision, not an accounting of history: the report's first load stays under 315 KB
 * gzipped. Raising it is a deliberate choice about what the app costs to open, and the reason
 * belongs in the commit that raises it.
 */
const INITIAL_GZIP_CLOSURE_CEILING_BYTES = 315_000;

/**
 * The last reviewed production measurement, and the tolerance around it. The ceiling alone cannot catch
 * the regression that actually matters — a dynamic import going eager, which lands in kilobytes —
 * because it can happen with headroom to spare. Two percent sits well above the few bytes that
 * differ between two builds of the same tree, and well below any real change of shape.
 *
 * When a change legitimately grows the closure, re-measure and move this number in the same commit.
 */
// Navigation-intent prefetch, independent report-region recovery and view transitions join the
// report closure at 312,862 B gzip; see the ADR 0020 amendment. With the Overview's period-over-period
// comparison the closure measured 315,717 B. The synthetic report destination, its in-memory
// projections and e2e fixtures are now compiled out of production builds (SvelteKit's `dev`; demo and
// e2e run on the development server), and the comparison explanation opens as a popover. The demo
// payload itself (`src/lib/foundation/report-data.ts`, ~1.3 KB gzip) still ships: the layout's bootstrap and the
// Work and Observatory synthetic paths import it, and its module has load-time effects. A fresh
// production build measures 309,001 B gzip.
const RECORDED_GZIP_CLOSURE_BYTES = 309_001;
const GZIP_CLOSURE_DRIFT_TOLERANCE = 0.02;

/** The report page entry, uncompressed. A coarse companion to the closure guard above. */
const REPORT_ENTRY_MAXIMUM_BYTES = 720_000;

const TRAILING_MEDIA_QUERY_PATTERN = /@media screen and \(width>=[\d.]+rem\)(?![\s\S]*@media)/;
const TOKEN_LAYER_PATTERN = /@layer tokens\s*\{/g;
const CUSTOM_PROPERTY_DECLARATION_PATTERN = /(--[\w\\.-]+)\s*:/g;
const CUSTOM_PROPERTY_REFERENCE_PATTERN = /var\(\s*(--[\w\\.-]+)/g;
const KEYFRAMES_PATTERN = /@keyframes\s+([\w-]+)/g;
const ANIMATION_VALUE_PATTERN = /animation(?:-name)?\s*:([^;}]+)/g;
const ANIMATION_VALUE_SEPARATOR_PATTERN = /[\s,]+/;

const initialAssetPaths = (): string[] => initialClosureAssetPaths(APP_DIRECTORY);

const readInitialAsset = (assetPath: string): Buffer => readClosureAsset(APP_DIRECTORY, assetPath);

const readInitialStylesheet = (): string => {
  const cssAssetPaths = initialAssetPaths().filter((assetPath) => assetPath.endsWith('.css'));
  if (cssAssetPaths.length === 0) {
    throw new Error('Expected the initial client manifest closure to include a CSS asset');
  }
  return cssAssetPaths.map((assetPath) => readInitialAsset(assetPath).toString('utf8')).join('\n');
};

/** The bodies of the `@layer tokens` blocks, where Panda declares the theme's variables and keyframes. */
const tokenLayers = (css: string): string => {
  const bodies: string[] = [];
  for (const match of css.matchAll(TOKEN_LAYER_PATTERN)) {
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    while (depth > 0 && end < css.length) {
      if (css[end] === '{') {
        depth += 1;
      } else if (css[end] === '}') {
        depth -= 1;
      }
      end += 1;
    }
    bodies.push(css.slice(start, end - 1));
  }
  if (bodies.length === 0) {
    throw new Error('Expected a Panda `@layer tokens` block in the stylesheet');
  }
  return bodies.join('\n');
};

const matchedNames = (text: string, pattern: RegExp): Set<string> =>
  new Set([...text.matchAll(pattern)].flatMap((match) => (match[1] ? [match[1]] : [])));

/**
 * The design system's own stylesheet is generated without `optimize`, so it declares every token
 * and keyframe of the theme the app shares: the universe the app's pruned stylesheet is checked
 * against.
 */
const readThemeStylesheet = (): string =>
  readFileSync(Bun.resolveSync('@ai-usage/design-system/styles.css', APP_DIRECTORY), 'utf8');

/**
 * Gzipped per asset and summed, not over the concatenation: that is what the browser actually
 * fetches, and it keeps the cost of chunk splitting visible. Identical bytes carved into separate
 * chunks compress worse than merged, so the closure can grow without a line of new code shipping.
 */
const gzipClosureBytes = (assetPaths: readonly string[]): number =>
  assetPaths.reduce((total, assetPath) => total + gzipSync(readInitialAsset(assetPath), { level: 9 }).byteLength, 0);

const budgetFailures = (totalBytes: number): string[] => {
  const failures: string[] = [];
  const driftCeiling = Math.round(RECORDED_GZIP_CLOSURE_BYTES * (1 + GZIP_CLOSURE_DRIFT_TOLERANCE));
  if (totalBytes > INITIAL_GZIP_CLOSURE_CEILING_BYTES) {
    failures.push(
      `initial gzip closure is ${totalBytes} B, over the ${INITIAL_GZIP_CLOSURE_CEILING_BYTES} B ceiling — ` +
        'the report first load has outgrown what the app is meant to cost to open',
    );
  }
  if (totalBytes > driftCeiling) {
    failures.push(
      `initial gzip closure jumped to ${totalBytes} B, over ${driftCeiling} B ` +
        `(recorded ${RECORDED_GZIP_CLOSURE_BYTES} B + ${GZIP_CLOSURE_DRIFT_TOLERANCE * 100}%) — ` +
        'a jump this size usually means a dynamic import became eager; if it is intended, ' +
        'update RECORDED_GZIP_CLOSURE_BYTES in this file',
    );
  }
  return failures;
};

describe('report app client bundle', () => {
  test('serves generated Panda CSS with resolved tokens', () => {
    const assetPaths = initialAssetPaths();
    const cssAssetPaths = assetPaths.filter((assetPath) => assetPath.endsWith('.css'));
    if (cssAssetPaths.length === 0) {
      throw new Error('Expected the initial client manifest closure to include a CSS asset');
    }
    const css = cssAssetPaths.map((assetPath) => readInitialAsset(assetPath).toString('utf8')).join('\n');

    expect(css).toContain('--colors-canvas');
    expect(css).toContain('--colors-accent');
    expect(css).toContain('--colors-interaction-brush');
    expect(css).toContain('--colors-interaction-brush-hover');
    expect(css).toContain('[data-theme=dark]');
    expect(css).toContain('prefers-color-scheme:dark');
    expect(css).not.toContain('@layer reset,base,tokens,recipes,utilities;');
    expect(css).not.toContain('--colors-border');
    expect(css).not.toContain('token(colors.');
  });

  test('leaves no unresolved token() reference in any emitted or theme stylesheet', () => {
    // Panda does not fail on an undeclared token: it emits the literal `token(colors.x)` and the
    // colour silently never applies. Every stylesheet of the build, initial or lazy, and the design
    // system's theme stylesheet must therefore come out with every token resolved.
    const cssAssetPaths = [
      ...new Set([...readClientManifest(APP_DIRECTORY).values()].flatMap((entry) => [...(entry.css ?? [])])),
    ].sort();
    expect(cssAssetPaths.length).toBeGreaterThan(1);
    const unresolved = [
      ...cssAssetPaths.map((assetPath) => ({ css: readInitialAsset(assetPath).toString('utf8'), name: assetPath })),
      { css: readThemeStylesheet(), name: '@ai-usage/design-system/styles.css' },
    ].filter(({ css }) => css.includes('token('));

    expect(unresolved.map(({ name }) => name)).toEqual([]);
  });

  test('emits the responsive breakpoints the quota rail is designed against', () => {
    const assetPaths = initialAssetPaths();
    const css = assetPaths
      .filter((assetPath) => assetPath.endsWith('.css'))
      .map((assetPath) => readInitialAsset(assetPath).toString('utf8'))
      .join('\n');

    // The rail's compact percentage is an `md`/`xl` display pair, and provider-quota-rail.ssr.test.ts
    // pins those atoms onto the element. What that cannot see is where the atoms actually switch:
    // a preset change moving `md` would shift the band silently while every atom assertion still
    // passed. Panda emits the breakpoints in rem, so 48rem/80rem are the 768px/1280px contract.
    const mediaQueryFor = (atom: string): string | undefined => {
      const upToAtom = css.slice(0, css.indexOf(`.${atom.replace(':', '\\:')}`));
      return upToAtom.match(TRAILING_MEDIA_QUERY_PATTERN)?.[0];
    };

    expect(mediaQueryFor('md:d_block')).toBe('@media screen and (width>=48rem)');
    expect(mediaQueryFor('xl:d_none')).toBe('@media screen and (width>=80rem)');
    expect(mediaQueryFor('md:d_none')).toBe('@media screen and (width>=48rem)');
    expect(mediaQueryFor('xl:d_block')).toBe('@media screen and (width>=80rem)');
  });

  test('ships exactly the theme tokens and keyframes its styles use', () => {
    // apps/web/panda.config.ts sets optimize.removeUnusedTokens and removeUnusedKeyframes: Panda
    // drops the preset palettes, scales and keyframes no extracted style reaches. The stylesheet is
    // the only consumer of a token variable (no runtime code builds `var(--…)` names or calls the
    // generated `token()`: theme-token-references.test.ts scans the sources for the first, a biome.json
    // import restriction refuses the second), so a variable it references but does not declare is a
    // lost token.
    const css = readInitialStylesheet();
    const tokens = tokenLayers(css);
    const themeTokens = tokenLayers(readThemeStylesheet());
    const themeVariables = matchedNames(themeTokens, CUSTOM_PROPERTY_DECLARATION_PATTERN);
    const themeKeyframes = matchedNames(themeTokens, KEYFRAMES_PATTERN);
    const declaredVariables = matchedNames(tokens, CUSTOM_PROPERTY_DECLARATION_PATTERN);
    const referencedVariables = matchedNames(css, CUSTOM_PROPERTY_REFERENCE_PATTERN);
    const animatedKeyframes = new Set(
      [...css.matchAll(ANIMATION_VALUE_PATTERN)]
        .flatMap((match) => (match[1] ?? '').split(ANIMATION_VALUE_SEPARATOR_PATTERN))
        .filter((name) => themeKeyframes.has(name)),
    );

    expect(themeVariables.has('--colors-amber-500')).toBe(true);
    expect(themeKeyframes.has('spin')).toBe(true);
    expect(
      [...referencedVariables].filter((name) => themeVariables.has(name) && !declaredVariables.has(name)).sort(),
    ).toEqual([]);
    expect(
      [...declaredVariables].filter((name) => themeVariables.has(name) && !referencedVariables.has(name)).sort(),
    ).toEqual([]);
    expect([...matchedNames(tokens, KEYFRAMES_PATTERN)].sort()).toEqual([...animatedKeyframes].sort());
  });

  test('splits server-only route UI out of the report entry', () => {
    const manifest = readClientManifest(APP_DIRECTORY);
    for (const entryKey of reportRouteClientEntryKeys(APP_DIRECTORY)) {
      const entry = manifest.get(entryKey);
      if (!entry) {
        throw new Error(`Expected the report build to emit ${entryKey}`);
      }
      expect(readInitialAsset(entry.file).byteLength).toBeLessThan(REPORT_ENTRY_MAXIMUM_BYTES);
    }
  });

  test('compiles the synthetic report destination out of the production first load', () => {
    // Demo and e2e run on the Vite development server; the destination owner selects the synthetic
    // destination behind SvelteKit's compile-time `dev`, so its in-memory report fixtures must not
    // reach the bytes a production report downloads.
    const scripts = initialAssetPaths()
      .filter((assetPath) => assetPath.endsWith('.js'))
      .map((assetPath) => readInitialAsset(assetPath).toString('utf8'));
    const fixtureKeys = [FOCUSED_REPORT_E2E_CONTROL_KEY, FOCUSED_REPORT_E2E_ENABLED_KEY];

    expect(fixtureKeys.filter((key) => scripts.some((script) => script.includes(key)))).toEqual([]);
  });

  test('keeps the report first load within its gzip budget', () => {
    const totalBytes = gzipClosureBytes(initialAssetPaths());

    expect(budgetFailures(totalBytes)).toEqual([]);
  });
});
