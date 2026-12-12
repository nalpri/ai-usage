import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Distribution guard for raw design values (ADR 0115).
 *
 * The design system owns closed scales for spacing, type, radii and stacking,
 * but call sites historically wrote raw px strings, so the scales drifted into
 * dozens of one-off values. This checker measures the real graph: every raw
 * value authored for a scaled property in apps/web and in the design system
 * itself, by category. It is report-only by default — the migration is in
 * flight — and `--strict` turns every off-scale value into a failure.
 * Raw hex colors in the web app fail in both modes: color tokens own color.
 *
 * The allowed sets below mirror the preset tokens; check-design-token-usage.test.ts
 * asserts that mirroring against the preset itself, so a scale change cannot drift
 * past this gate silently (preset.test.ts also pins the preset by hash).
 */

export type TokenCategory =
  | 'spacing'
  | 'fontSize'
  | 'fontWeight'
  | 'borderRadius'
  | 'zIndex'
  | 'boxShadow'
  | 'hexColor';

export interface TokenFinding {
  category: TokenCategory;
  file: string;
  line: number;
  value: string;
}

export interface CategoryDistribution {
  category: TokenCategory;
  total: number;
  values: Array<{ count: number; value: string }>;
}

const SCANNED_EXTENSIONS = new Set(['.svelte', '.ts']);
const IGNORED_DIRECTORIES = new Set(['node_modules', 'styled-system', '.svelte-kit']);
const SKIPPED_BASENAMES = /\.test\.ts$|\.fixture\./;

const WHITESPACE_PATTERN = /\s+/;
const LEADING_MINUS_PATTERN = /^-/;
const DYNAMIC_VALUE_PATTERN = /var\(|calc\(|env\(|%/;

const SPACING_PATTERN =
  /\b(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|rowGap|columnGap|padding|paddingInline|paddingBlock|paddingTop|paddingBottom|paddingLeft|paddingRight|margin|marginInline|marginBlock|marginTop|marginBottom|marginLeft|marginRight)\s*:\s*(['"])([^'"]+)\1/g;
const FONT_SIZE_PATTERN = /\bfontSize\s*:\s*(['"])([^'"]+)\1/g;
const FONT_WEIGHT_PATTERN = /\bfontWeight\s*:\s*(?:(\d+)|'([^']+)'|"([^"]+)")/g;
const BORDER_RADIUS_PATTERN = /\bborderRadius\s*:\s*(['"])([^'"]+)\1/g;
const Z_INDEX_PATTERN = /\bzIndex\s*:\s*(?:(\d+)|'([^']+)'|"([^"]+)")/g;
const BOX_SHADOW_PATTERN = /\bboxShadow\s*:\s*(['"])([^'"]+)\1/g;
const HEX_COLOR_PATTERN = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;

export const SPACING_VALUES = new Set([
  '0',
  '0px',
  '1px',
  '2px',
  '4px',
  '6px',
  '8px',
  '10px',
  '12px',
  '14px',
  '16px',
  '20px',
  '24px',
  '28px',
  '32px',
  '36px',
  '40px',
  '44px',
  '48px',
  '56px',
  '64px',
  '80px',
  '96px',
  // Numeric spacing keys (the preset scale, referenced by key).
  '0.5',
  '1',
  '1.5',
  '2',
  '2.5',
  '3',
  '3.5',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  '11',
  '12',
  '14',
  '16',
  '20',
  '24',
  'px',
  'auto',
  'full',
]);
export const FONT_SIZE_VALUES = new Set([
  '10px',
  '11px',
  '12px',
  '13px',
  '14px',
  '15px',
  '16px',
  '20px',
  '24px',
  '30px',
  '42px',
  'micro',
  'caption',
  'label',
  'bodySm',
  'body',
  'title',
  'section',
  'displaySm',
  'display',
]);
export const FONT_WEIGHT_VALUES = new Set([
  '400',
  '450',
  '500',
  '550',
  '600',
  '700',
  'regular',
  'medium',
  'strong',
  'semibold',
  'bold',
]);
export const BORDER_RADIUS_VALUES = new Set([
  '0',
  '0px',
  '4px',
  '8px',
  '12px',
  '16px',
  '24px',
  '999px',
  'xs',
  'sm',
  'md',
  'lg',
  'xl',
  'full',
  'none',
]);
export const Z_INDEX_VALUES = new Set([
  '0',
  '20',
  '40',
  '50',
  '60',
  '70',
  '80',
  '90',
  'content',
  'sticky',
  'nav',
  'menu',
  'drawer',
  'tooltip',
  'modal',
  'toast',
]);
export const BOX_SHADOW_VALUES = new Set(['card', 'overlay', 'popover', 'modal', 'none']);

const isDynamic = (value: string): boolean =>
  DYNAMIC_VALUE_PATTERN.test(value) ||
  ['auto', 'full', 'inherit', 'none', 'max-content', 'fit-content'].includes(value);

const everyPartAllowed = (value: string, allowed: ReadonlySet<string>): boolean =>
  value
    .split(WHITESPACE_PATTERN)
    .filter((part) => part.length > 0)
    .every((part) => allowed.has(part) || allowed.has(part.replace(LEADING_MINUS_PATTERN, '')));

export const isOffScale = (category: TokenCategory, value: string): boolean => {
  if (isDynamic(value)) {
    return false;
  }
  switch (category) {
    case 'spacing':
      return !everyPartAllowed(value, SPACING_VALUES);
    case 'fontSize':
      return !FONT_SIZE_VALUES.has(value);
    case 'fontWeight':
      return !FONT_WEIGHT_VALUES.has(value);
    case 'borderRadius':
      return !everyPartAllowed(value, BORDER_RADIUS_VALUES);
    case 'zIndex':
      return !Z_INDEX_VALUES.has(value);
    case 'boxShadow':
      return !BOX_SHADOW_VALUES.has(value);
    case 'hexColor':
      return true;
    default:
      return true;
  }
};

const lineOf = (text: string, index: number): number => text.slice(0, index).split('\n').length;

const collect = (
  findings: TokenFinding[],
  category: TokenCategory,
  file: string,
  text: string,
  pattern: RegExp,
  extract: (match: RegExpMatchArray) => string | undefined,
): void => {
  for (const match of text.matchAll(pattern)) {
    const value = extract(match);
    if (value !== undefined) {
      findings.push({ category, file, line: lineOf(text, match.index), value });
    }
  }
};

/** Every raw scaled value authored in one source text. Pure, for tests. */
export const analyseText = (file: string, text: string): TokenFinding[] => {
  const findings: TokenFinding[] = [];
  collect(findings, 'spacing', file, text, SPACING_PATTERN, (match) => match[2]);
  collect(findings, 'fontSize', file, text, FONT_SIZE_PATTERN, (match) => match[2]);
  collect(findings, 'fontWeight', file, text, FONT_WEIGHT_PATTERN, (match) => match[1] ?? match[2] ?? match[3]);
  collect(findings, 'borderRadius', file, text, BORDER_RADIUS_PATTERN, (match) => match[2]);
  collect(findings, 'zIndex', file, text, Z_INDEX_PATTERN, (match) => match[1] ?? match[2] ?? match[3]);
  collect(findings, 'boxShadow', file, text, BOX_SHADOW_PATTERN, (match) => match[2]);
  collect(findings, 'hexColor', file, text, HEX_COLOR_PATTERN, (match) => match[0]);
  return findings;
};

const collectSources = async (directory: string, into: string[]): Promise<void> => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRECTORIES.has(entry.name)) {
        await collectSources(entryPath, into);
      }
    } else if (
      entry.isFile() &&
      SCANNED_EXTENSIONS.has(path.extname(entry.name)) &&
      !SKIPPED_BASENAMES.test(entry.name)
    ) {
      into.push(entryPath);
    }
  }
};

export interface TokenUsageReport {
  distributions: CategoryDistribution[];
  hexViolations: TokenFinding[];
  offScaleViolations: TokenFinding[];
}

const distributionOf = (findings: TokenFinding[], category: TokenCategory): CategoryDistribution => {
  const counts = new Map<string, number>();
  for (const finding of findings) {
    if (finding.category === category) {
      counts.set(finding.value, (counts.get(finding.value) ?? 0) + 1);
    }
  }
  return {
    category,
    total: [...counts.values()].reduce((sum, count) => sum + count, 0),
    values: [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
  };
};

/** Scan the web app and the design system under `root`. Hex counts as a violation only inside apps/web. */
export const analyseTokenUsage = async (root: string): Promise<TokenUsageReport> => {
  const webDirectory = path.join(root, 'apps/web/src');
  const designSystemDirectory = path.join(root, 'packages/design-system/src');
  const webSources: string[] = [];
  const designSources: string[] = [];
  await collectSources(webDirectory, webSources);
  await collectSources(designSystemDirectory, designSources);

  const findings: TokenFinding[] = [];
  for (const file of [...webSources, ...designSources]) {
    findings.push(...analyseText(file, await readFile(file, 'utf8')));
  }
  const webPrefix = `${webDirectory}${path.sep}`;
  const hexViolations = findings.filter(
    (finding) => finding.category === 'hexColor' && finding.file.startsWith(webPrefix),
  );
  return {
    distributions: (
      ['spacing', 'fontSize', 'fontWeight', 'borderRadius', 'zIndex', 'boxShadow', 'hexColor'] as TokenCategory[]
    ).map((category) => distributionOf(findings, category)),
    hexViolations,
    offScaleViolations: findings.filter(
      (finding) => finding.category !== 'hexColor' && isOffScale(finding.category, finding.value),
    ),
  };
};

const formatFinding = (finding: TokenFinding): string =>
  `${finding.file}:${finding.line} ${finding.category}=${finding.value}`;

if (import.meta.main) {
  const strict = process.argv.includes('--strict');
  const root = path.resolve(import.meta.dir, '..');
  const report = await analyseTokenUsage(root);
  for (const distribution of report.distributions) {
    const top = distribution.values
      .slice(0, 12)
      .map((entry) => `${entry.value}x${entry.count}`)
      .join(' ');
    console.log(
      `${distribution.category}: ${distribution.total} occurrences, ${distribution.values.length} distinct (${top})`,
    );
  }
  if (report.hexViolations.length > 0) {
    console.error(`raw hex colors in apps/web: ${report.hexViolations.length}`);
    for (const finding of report.hexViolations.slice(0, 20)) {
      console.error(`  ${formatFinding(finding)}`);
    }
  }
  if (strict && report.offScaleViolations.length > 0) {
    console.error(`off-scale values (--strict): ${report.offScaleViolations.length}`);
    for (const finding of report.offScaleViolations.slice(0, 40)) {
      console.error(`  ${formatFinding(finding)}`);
    }
  }
  if (report.hexViolations.length > 0 || (strict && report.offScaleViolations.length > 0)) {
    process.exit(1);
  }
}
