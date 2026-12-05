import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  declaredThemeVariables,
  scanThemeTokenReferences,
  themeTokenPrefixes,
  tokenReferenceFindings,
} from './check-theme-token-references';

const PREFIXES = ['--breakpoints-', '--colors-', '--font-sizes-', '--spacing-'] as const;
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

/** Writes `files` (paths relative to a fresh temporary root) and returns that root. */
const fixtureTree = async (files: Record<string, string>): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'theme-token-references-'));
  temporaryRoots.push(root);
  for (const [relativePath, content] of Object.entries(files)) {
    const file = path.join(root, relativePath);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return root;
};

describe('theme token prefixes from a generated design system', () => {
  test('derives a prefix per token category of inline and referenced presets, and reads the token layer', async () => {
    const designSystem = await fixtureTree({
      'styled-system/panda/preset.mjs': [
        'export default {',
        "  presets: ['./styled-system/panda/base-preset.mjs', {",
        '    theme: { extend: { semanticTokens: { colors: { accent: {} } } }, breakpoints: { md: "768px" } },',
        '  }],',
        '};',
      ].join('\n'),
      'styled-system/panda/base-preset.mjs':
        'export default { theme: { tokens: { fontSizes: { sm: {} }, spacing: { 1: {} } } } };\n',
      'styled-system/styles.css': [
        '@layer reset { :root { --not-a-token: 1px; } }',
        '@layer tokens {',
        '  :where(:root) { --colors-accent: red; --font-sizes-sm: 12px; }',
        '  @media (prefers-color-scheme: dark) { :where(:root) { --colors-accent: blue; } }',
        '}',
      ].join('\n'),
    });

    expect(await themeTokenPrefixes(designSystem)).toEqual([
      '--breakpoints-',
      '--colors-',
      '--font-sizes-',
      '--spacing-',
    ]);
    expect(await declaredThemeVariables(designSystem)).toEqual(['--colors-accent', '--font-sizes-sm']);
  });

  test('fails naming the design-system build when the generated files are missing', async () => {
    const designSystem = await fixtureTree({ 'src/preset.ts': 'export {};\n' });

    await expect(themeTokenPrefixes(designSystem)).rejects.toThrow(
      'Run `bun --filter @ai-usage/design-system build` first.',
    );
    await expect(declaredThemeVariables(designSystem)).rejects.toThrow(
      'Run `bun --filter @ai-usage/design-system build` first.',
    );
  });
});

describe('the theme-token scan on a fixture tree', () => {
  test('reports token names and undeclared variables, skips tests, and lists unused app-local entries', async () => {
    const root = await fixtureTree({
      'app/src/clean.ts': "export const row = css({ h: 'var(--session-surface-height, 100dvh)' });\n",
      'app/src/planted.svelte': [
        '<span style:--colors-accent={value}></span>',
        '<div style="width: var(--made-up-width)"></div>',
      ].join('\n'),
      'app/src/planted.test.ts': "const ring = 'var(--colors-accent)';\n",
      'design-system/src/theme.css': '.chip { --wt-ink: inherit; }\n',
    });

    const scan = await scanThemeTokenReferences(
      [path.join(root, 'app/src'), path.join(root, 'design-system/src')],
      PREFIXES,
      root,
    );

    expect(scan.scanned).toBe(3);
    expect(scan.violations).toEqual(['app/src/planted.svelte:1: --colors-accent']);
    expect(scan.undeclared).toEqual(['app/src/planted.svelte:2: --made-up-width']);
    expect(scan.staleLocal).not.toContain('--session-surface-height');
    expect(scan.staleLocal).not.toContain('--wt-ink');
    expect(scan.staleLocal).toContain('--hero-chars');
  });
});

describe('token references in one source', () => {
  test('flags a planted token reference or undeclared variable', () => {
    const source = [
      "const ring = css({ outline: '1px solid var(--colors-accent)' });",
      '<span style:--colors-accent={value}></span>',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: sample source naming a token variable it builds.
      'element.style.setProperty(`--spacing-${step}`, size);',
      "const fill = 'color-mix(in srgb, var(--colors-chart-c1) 40%, transparent)';",
      "const width = css({ w: 'var(--made-up-width)' });",
      "const height = css({ h: 'var(--session-surface-height, 100dvh)' });",
      "Bun.spawn(['gh', 'pr', 'list', '--repo', repository, '--json']);",
    ].join('\n');

    const findings = tokenReferenceFindings('apps/web/src/planted.svelte', source, PREFIXES);

    expect(findings.violations).toEqual([
      'apps/web/src/planted.svelte:1: --colors-accent',
      'apps/web/src/planted.svelte:2: --colors-accent',
      'apps/web/src/planted.svelte:3: --spacing-',
      'apps/web/src/planted.svelte:4: --colors-chart-c1',
    ]);
    expect(findings.undeclared).toEqual(['apps/web/src/planted.svelte:5: --made-up-width']);
    expect(findings.local).toEqual(['--session-surface-height']);
  });
});
