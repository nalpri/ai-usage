import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * apps/web/panda.config.ts sets `optimize.removeUnusedTokens`: the served stylesheet declares a theme
 * token's variable only when an extracted style reaches it. That holds only while no runtime code
 * reads a token variable by name (`var(--colors-…)` in an inline style, `style:--colors-…`,
 * `setProperty`) or through the generated `token()` helper of `styled-system/tokens`: Panda never
 * sees such a reference, so the variable it needs can be pruned and the style silently resolves to
 * nothing. Importing the token helper is refused by a `noRestrictedImports` rule in biome.json; a
 * variable named in source text has no import to restrict, so this checker holds the runtime sources
 * of the app and of the design system to that half of the rule.
 *
 * It reads the design system's generated `styled-system` (its preset manifest and stylesheet), so it
 * runs at the end of the `apps/web` `check` script, after that script builds the design system, and
 * not in the root `lint` (CI lints before any build). A missing build fails it, naming the command.
 */

const SOURCE_FILE_PATTERN = /\.(?:css|html|svelte|ts)$/;
const TEST_FILE_PATTERN = /\.test\.ts$/;
const DESIGN_SYSTEM_BUILD_COMMAND = 'bun --filter @ai-usage/design-system build';
/** A floor on the scan, so a moved source root fails instead of passing on an empty tree. */
const MINIMUM_SCANNED_FILES = 300;
/** A floor on the declared theme, so a stylesheet whose token layer moved fails instead of passing. */
const MINIMUM_THEME_VARIABLES = 100;
const EXPECTED_TOKEN_PREFIXES = ['--breakpoints-', '--colors-', '--font-sizes-', '--spacing-'] as const;

/**
 * Custom properties the app and the design system declare and set themselves; none is a theme token.
 * A new one is listed here, so a reference to a variable nobody declares cannot pass as local.
 */
export const APP_LOCAL_CUSTOM_PROPERTIES: ReadonlySet<string> = new Set([
  // The selection toolbar and group list share the palette extracted in breakdown/styles.ts.
  '--analysis-ink',
  '--analysis-surface',
  '--analysis-line',
  '--analysis-line-strong',
  '--analysis-muted',
  '--analysis-accent',
  '--analysis-accent-soft',
  // Shell and table geometry.
  '--ai-usage-shell-header-height',
  '--analysis-slot-height',
  '--breadcrumb-height',
  '--ai-usage-table-max-height',
  '--ai-usage-table-min-height',
  '--session-members-height',
  '--session-surface-height',
  '--table-scrollbar-gutter',
  // Per-element chart and figure values.
  '--hero-chars',
  '--mark-strength',
  '--punch-size',
  '--quota-color',
  '--slider-range-end',
  '--slider-range-start',
  // Work thread aliases, each set from a theme token by the extracted `threadSurface` style
  // (work-thread-styles.ts), so the route-only stylesheet can use the pruned semantic palette.
  '--wt-accent',
  '--wt-claude',
  '--wt-claude-bg',
  '--wt-codex',
  '--wt-codex-bg',
  '--wt-contrast',
  '--wt-danger',
  '--wt-danger-soft',
  '--wt-ink',
  '--wt-line',
  '--wt-line-strong',
  '--wt-muted',
  '--wt-ok',
  '--wt-ok-soft',
  '--wt-paper',
  '--wt-soft',
  '--wt-tint',
  '--wt-warn',
  '--wt-warn-soft',
  // Work timeline geometry: the day count and week offset the list sets on the board, and the
  // column widths and row background the stylesheet derives from them.
  '--wt-day-w',
  '--wt-days',
  '--wt-lane-pad',
  '--wt-next-w',
  '--wt-row-bg',
  '--wt-task-w',
  '--wt-week-offset',
  // Work lane rows: the session and pull request track heights the list sets per task.
  '--wt-rows',
  '--wt-session-row',
  '--wt-track-row',
  // Work Pilot lens: the colour a band sets on the count of its counter.
  '--wt-chip-count',
  // Work session cascade: the label column, the row height, the bar colour, a row's depth and
  // the strips a folded group stacks in its lane.
  '--wc-bar',
  '--wc-depth',
  '--wc-label',
  '--wc-row',
  '--wc-strip',
  '--wc-strip-height',
  '--wc-strips',
  // Work Timeline lens geometry: the day columns, the name column and its padding, and the rows a
  // track stacks for sessions and pull requests.
  '--wtl-cols',
  '--wtl-name',
  '--wtl-pad',
  '--wtl-pr-row',
  '--wtl-pr-rows',
  '--wtl-row',
  '--wtl-session-row',
  '--wtl-session-rows',
]);

const UPPERCASE_PATTERN = /[A-Z]/g;
const REGEXP_SPECIAL_CHARACTER_PATTERN = /[.*+?^${}()|[\]\\]/g;
const LINE_BREAK_PATTERN = /\n/g;
// A custom property in a CSS position: `var(--x`, `style:--x`, a quoted style-object key `'--x':`,
// a CSSOM accessor, or a declaration `--x:` in CSS text.
const CSS_CUSTOM_PROPERTY_PATTERNS = [
  /var\(\s*(--[\w-]+)/g,
  /style:(--[\w-]+)/g,
  /['"`](--[\w-]+)['"`]\s*:/g,
  /(?:getPropertyValue|removeProperty|setProperty)\(\s*['"`](--[\w-]+)/g,
  /(?<![\w-])(--[a-zA-Z][\w-]*)\s*:(?!:)/g,
] as const;
const TOKEN_LAYER_PATTERN = /@layer tokens\s*\{/g;
const CUSTOM_PROPERTY_DECLARATION_PATTERN = /(--[\w-]+)\s*:/g;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const dashCase = (name: string): string => name.replace(UPPERCASE_PATTERN, (letter) => `-${letter.toLowerCase()}`);

const keysOf = (value: unknown): string[] => (isRecord(value) ? Object.keys(value) : []);

/** The generated design-system files the checker reads, or a failure naming the build that writes them. */
export const designSystemBuildOutputs = (designSystemDirectory: string): { manifest: string; stylesheet: string } => {
  const outputs = {
    manifest: path.join(designSystemDirectory, 'styled-system', 'panda', 'preset.mjs'),
    stylesheet: path.join(designSystemDirectory, 'styled-system', 'styles.css'),
  };
  const missing = Object.values(outputs).filter((file) => !existsSync(file));
  if (missing.length > 0) {
    throw new Error(
      `The theme-token checker reads the generated design system, and ${missing.join(' and ')} is missing. Run \`${DESIGN_SYSTEM_BUILD_COMMAND}\` first.`,
    );
  }
  return outputs;
};

/**
 * The token categories of every preset the design system publishes to the app (`panda lib`'s
 * preset manifest, the list apps/web's Panda loads through `designSystem`), as the variable prefix
 * Panda gives them: `fontSizes` → `--font-sizes-`. Breakpoints become `--breakpoints-` variables too.
 */
/** The token categories one preset's theme and its `extend` layer define. */
const presetTokenCategories = (preset: unknown): string[] => {
  const theme = isRecord(preset) ? preset.theme : undefined;
  const extended = isRecord(theme) ? theme.extend : undefined;
  return [theme, extended].flatMap((layer) =>
    isRecord(layer)
      ? [
          ...keysOf(layer.tokens),
          ...keysOf(layer.semanticTokens),
          ...(isRecord(layer.breakpoints) ? ['breakpoints'] : []),
        ]
      : [],
  );
};

export const themeTokenPrefixes = async (designSystemDirectory: string): Promise<string[]> => {
  const manifest: unknown = (await import(designSystemBuildOutputs(designSystemDirectory).manifest)).default;
  if (!(isRecord(manifest) && Array.isArray(manifest.presets))) {
    throw new Error('Expected the design system preset manifest to list its presets');
  }
  const categories = new Set<string>();
  for (const entry of manifest.presets) {
    const preset: unknown =
      typeof entry === 'string' ? (await import(Bun.resolveSync(entry, designSystemDirectory))).default : entry;
    for (const category of presetTokenCategories(preset)) {
      categories.add(category);
    }
  }
  if (categories.size === 0) {
    throw new Error('Expected the design system presets to define token categories');
  }
  return [...categories].map((category) => `--${dashCase(category)}-`).sort();
};

/** The variables Panda declares in the design system stylesheet's `@layer tokens`: every theme token. */
export const declaredThemeVariables = async (designSystemDirectory: string): Promise<string[]> => {
  const css = await readFile(designSystemBuildOutputs(designSystemDirectory).stylesheet, 'utf8');
  const names = new Set<string>();
  for (const match of css.matchAll(TOKEN_LAYER_PATTERN)) {
    let depth = 1;
    let end = match.index + match[0].length;
    while (depth > 0 && end < css.length) {
      depth += css[end] === '{' ? 1 : 0;
      depth -= css[end] === '}' ? 1 : 0;
      end += 1;
    }
    for (const declaration of css.slice(match.index, end).matchAll(CUSTOM_PROPERTY_DECLARATION_PATTERN)) {
      names.add(declaration[1] ?? '');
    }
  }
  return [...names].sort();
};

const escapeRegExp = (text: string): string => text.replace(REGEXP_SPECIAL_CHARACTER_PATTERN, '\\$&');

const lineOf = (source: string, index: number): number =>
  (source.slice(0, index).match(LINE_BREAK_PATTERN)?.length ?? 0) + 1;

export interface TokenReferenceFindings {
  /** Every app-local custom property the source uses. */
  readonly local: string[];
  /** Custom properties in a CSS position that are neither theme tokens nor declared app-local. */
  readonly undeclared: string[];
  /** Theme token variables named in source. */
  readonly violations: string[];
}

/** What one runtime source reads by variable name, as `path:line: name` findings. */
export const tokenReferenceFindings = (
  relativePath: string,
  source: string,
  tokenPrefixes: readonly string[],
): TokenReferenceFindings => {
  const at = (index: number, name: string): string => `${relativePath}:${lineOf(source, index)}: ${name}`;
  const tokenVariablePattern = new RegExp(`(?<![\\w-])(?:${tokenPrefixes.map(escapeRegExp).join('|')})[\\w-]*`, 'g');
  const violations = [...source.matchAll(tokenVariablePattern)].map((match) => at(match.index, match[0]));
  const undeclared: string[] = [];
  const local: string[] = [];
  for (const pattern of CSS_CUSTOM_PROPERTY_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      const name = match[1] ?? '';
      if (APP_LOCAL_CUSTOM_PROPERTIES.has(name)) {
        local.push(name);
      } else if (!tokenPrefixes.some((prefix) => name.startsWith(prefix))) {
        undeclared.push(at(match.index, name));
      }
    }
  }
  return { local, undeclared: [...new Set(undeclared)], violations };
};

const sourceFilesUnder = async (directory: string): Promise<string[]> => {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await sourceFilesUnder(entryPath)));
    } else if (entry.isFile() && SOURCE_FILE_PATTERN.test(entry.name) && !TEST_FILE_PATTERN.test(entry.name)) {
      files.push(entryPath);
    }
  }
  return files;
};

export interface ThemeTokenScan {
  /** How many runtime sources were read. */
  readonly scanned: number;
  /** Entries of {@link APP_LOCAL_CUSTOM_PROPERTIES} no source uses: a stale entry would let a later reference pass unexamined. */
  readonly staleLocal: string[];
  readonly undeclared: string[];
  readonly violations: string[];
}

/** Scans every runtime source under `sourceRoots`; findings name paths relative to `reportRoot`. */
export const scanThemeTokenReferences = async (
  sourceRoots: readonly string[],
  tokenPrefixes: readonly string[],
  reportRoot: string,
): Promise<ThemeTokenScan> => {
  const violations: string[] = [];
  const undeclared: string[] = [];
  const local = new Set<string>();
  let scanned = 0;
  for (const root of sourceRoots) {
    for (const file of await sourceFilesUnder(root)) {
      scanned += 1;
      const findings = tokenReferenceFindings(
        path.relative(reportRoot, file),
        await readFile(file, 'utf8'),
        tokenPrefixes,
      );
      violations.push(...findings.violations);
      undeclared.push(...findings.undeclared);
      for (const name of findings.local) {
        local.add(name);
      }
    }
  }
  return {
    scanned,
    staleLocal: [...APP_LOCAL_CUSTOM_PROPERTIES].filter((name) => !local.has(name)),
    undeclared,
    violations,
  };
};

/** The checker's failures for one app: theme derivation, then the source scan; empty when the rule holds. */
export const themeTokenReferenceFailures = async (appDirectory: string): Promise<string[]> => {
  const designSystemSourceRoot = path.dirname(Bun.resolveSync('@ai-usage/design-system/preset', appDirectory));
  const designSystemDirectory = path.dirname(designSystemSourceRoot);
  const prefixes = await themeTokenPrefixes(designSystemDirectory);
  const themeVariables = await declaredThemeVariables(designSystemDirectory);
  const failures = [
    ...EXPECTED_TOKEN_PREFIXES.filter((prefix) => !prefixes.includes(prefix)).map(
      (prefix) => `the design system presets no longer derive the ${prefix} prefix`,
    ),
    ...(themeVariables.length > MINIMUM_THEME_VARIABLES
      ? []
      : [
          `the design system stylesheet declares ${themeVariables.length} theme variables, expected more than ${MINIMUM_THEME_VARIABLES}`,
        ]),
    ...themeVariables
      .filter((name) => !prefixes.some((prefix) => name.startsWith(prefix)))
      .map((name) => `theme variable without a derived prefix: ${name}`),
  ];
  const scan = await scanThemeTokenReferences(
    [path.join(appDirectory, 'src'), designSystemSourceRoot],
    prefixes,
    path.resolve(appDirectory, '../..'),
  );
  return [
    ...failures,
    ...(scan.scanned > MINIMUM_SCANNED_FILES
      ? []
      : [`scanned ${scan.scanned} runtime sources, expected more than ${MINIMUM_SCANNED_FILES}`]),
    ...scan.violations.map((finding) => `theme token named in source: ${finding}`),
    ...scan.undeclared.map((finding) => `undeclared custom property: ${finding}`),
    ...scan.staleLocal.map((name) => `app-local custom property no source uses: ${name}`),
  ];
};

if (import.meta.main) {
  // The apps/web `check` script runs it from the app directory; another app directory may be named.
  const appDirectory = path.resolve(process.argv[2] ?? process.cwd());
  const failures = await themeTokenReferenceFailures(appDirectory);
  if (failures.length > 0) {
    console.error(
      'Runtime sources must reach theme tokens through extracted Panda styles (removeUnusedTokens prunes the rest). Declare an app-local custom property in tools/check-theme-token-references.ts, or style through css().',
    );
    for (const failure of failures) {
      console.error(failure);
    }
    process.exitCode = 1;
  } else {
    console.log(`Theme token references: ${appDirectory} keeps theme variables inside extracted styles.`);
  }
}
