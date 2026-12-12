import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unconsumedDesignExports } from './check-design-export-consumers';

const checkFixture = async (sources: Record<string, string>) => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-design-exports-'));
  try {
    for (const [file, text] of Object.entries(sources)) {
      const target = path.join(root, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, text);
    }
    return await unconsumedDesignExports(root);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

test('local homonyms, strings, comments, test-only imports and unused re-exports leave styles unconsumed', async () => {
  const unused = await checkFixture({
    'packages/design-system/src/components/layout.ts': `
      export const header = 'homonym';
      export const detail = 'only re-exported'; // detail
      export const panel = 'only in tests';
      export const badge = 'badge';
    `,
    'packages/design-system/src/svelte.ts': `
      import { badge } from './components/layout';
      export { badge };
      export { detail, header, panel } from './components/layout';
    `,
    'apps/web/src/View.svelte': `
      <script lang="ts">
        import { header } from './styles';
        const example = "import { badge } from '@ai-usage/design-system/svelte'";
      </script>
      <!-- import { detail } from '@ai-usage/design-system/svelte' -->
      <header class={header}>{example}</header>
    `,
    'apps/web/src/styles.ts': "export const header = 'local';",
    'apps/web/src/view.test.ts': "import { panel } from '@ai-usage/design-system/svelte';",
  });

  expect(unused).toEqual([
    { module: 'layout', name: 'badge' },
    { module: 'layout', name: 'detail' },
    { module: 'layout', name: 'header' },
    { module: 'layout', name: 'panel' },
  ]);
});

test('follows local references, relative imports, re-export aliases and Svelte imports', async () => {
  const unused = await checkFixture({
    'packages/design-system/src/components/layout.ts': `
      export const local = 'internal';
      export const heading = local;
      export const button = 'relative';
      export const icon = 'local shorthand';
      const styles = { icon };
    `,
    'packages/design-system/src/svelte.ts': "export { heading as title } from './components/layout';",
    'packages/design-system/src/Button.svelte': `
      <script lang="ts">import { button as style } from './components/layout';</script>
      <button class={style}>Save</button>
    `,
    'apps/web/src/View.svelte': `
      <script lang="ts">import { title as style } from '@ai-usage/design-system/svelte';</script>
      <h1 class={style}>Detail</h1>
    `,
  });

  expect(unused).toEqual([]);
});

test('only counts the namespace members accessed from code or Svelte markup', async () => {
  const unused = await checkFixture({
    'packages/design-system/src/components/layout.ts': `
      export const table = 'table';
      export const row = 'row';
      export const cell = 'cell';
      export const footer = 'footer';
    `,
    'packages/design-system/src/svelte.ts': "export * from './components/layout';",
    'apps/web/src/styles.ts': `
      import * as styles from '@ai-usage/design-system/svelte';
      const table = styles.table;
      const row = styles['row'];
    `,
    'apps/web/src/View.svelte': `
      <script lang="ts">import * as layout from '@ai-usage/design-system/svelte';</script>
      <span class={layout.cell}>Detail</span>
    `,
  });

  expect(unused).toEqual([{ module: 'layout', name: 'footer' }]);
});

test('resolves shorthand and renamed members destructured from a style namespace', async () => {
  const unused = await checkFixture({
    'packages/design-system/src/components/layout.ts': "export const heading = 'h', panel = 'p', unused = 'u';",
    'packages/design-system/src/svelte.ts': "export * from './components/layout';",
    'apps/web/src/styles.ts': `
      import * as styles from '@ai-usage/design-system/svelte';
      const { heading, panel: box } = styles;
      const { unused } = { unused: 'other' };
      console.log(heading, box, unused);
    `,
  });

  expect(unused).toEqual([{ module: 'layout', name: 'unused' }]);
});

test('counts a named import only when its value is used beyond a re-export', async () => {
  const unused = await checkFixture({
    'packages/design-system/src/components/layout.ts':
      "export const direct = 'd', alias = 'a', unused = 'u', entry = 'e';",
    'packages/design-system/src/svelte.ts': "export * from './components/layout';",
    'apps/web/src/styles.ts': `
      import { direct, alias as forwarded, unused, entry } from '@ai-usage/design-system/svelte';
      export { forwarded, entry };
      console.log(direct);
    `,
    'apps/web/src/View.svelte': `
      <script lang="ts">import { entry } from './styles';</script>
      <div class={entry}>View</div>
    `,
  });
  expect(unused).toEqual([
    { module: 'layout', name: 'alias' },
    { module: 'layout', name: 'unused' },
  ]);
});
