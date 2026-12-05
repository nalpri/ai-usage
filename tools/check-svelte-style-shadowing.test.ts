import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { collectStyleShadowing, styleShadowingIn } from './check-svelte-style-shadowing';

const repositoryRoot = path.resolve(import.meta.dir, '..');

test('reports an each binding that shadows a style constant', () => {
  const source = `<script lang="ts" module>
  const handle = css({ position: 'absolute' });
</script>

{#each edges as handle (handle)}
  <span class={handle}></span>
{/each}
`;

  expect(styleShadowingIn(source)).toEqual([{ binding: 'handle', file: '', kind: 'each' }]);
});

test('reports an index binding and a snippet parameter that shadow style constants', () => {
  const source = `<script lang="ts" module>
  const row = css({ display: 'flex' });
  const cell = cx(css({ p: '2px' }));
</script>

{#each items as item, row}
  <span class={row}></span>
{/each}
{#snippet body(cell, extra)}
  <span class={cell}></span>
{/snippet}
`;

  expect(styleShadowingIn(source)).toEqual([
    { binding: 'row', file: '', kind: 'each' },
    { binding: 'cell', file: '', kind: 'snippet' },
  ]);
});

test('accepts a binding whose name differs from every style constant', () => {
  const source = `<script lang="ts" module>
  const handleThumb = css({ position: 'absolute' });
</script>

{#each edges as edge (edge)}
  <span class={handleThumb} data-edge={edge}></span>
{/each}
`;

  expect(styleShadowingIn(source)).toEqual([]);
});

test('ignores a file that declares no style constant', () => {
  expect(styleShadowingIn('{#each rows as css}<span>{css}</span>{/each}')).toEqual([]);
});

test('the repository has no Svelte template binding shadowing a style constant', async () => {
  expect(await collectStyleShadowing(repositoryRoot, repositoryRoot)).toEqual([]);
});

test('ignores the Svelte copies in a Stryker mutation sandbox', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-style-shadowing-'));
  try {
    const sandbox = path.join(root, 'apps/web/.stryker-tmp/sandbox-x/src');
    await mkdir(sandbox, { recursive: true });
    await writeFile(
      path.join(sandbox, 'Shadowing.svelte'),
      '<script lang="ts" module>\n  const row = css({ display: \'flex\' });\n</script>\n\n{#each items as row}{row}{/each}\n',
    );

    expect(await collectStyleShadowing(root, root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test('ignores the Svelte files of a worktree nested under .claude', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-style-shadowing-'));
  try {
    const shadowingSource =
      '<script lang="ts" module>\n  const row = css({ display: \'flex\' });\n</script>\n\n{#each items as row}{row}{/each}\n';
    const nested = path.join(root, '.claude/worktrees/w/apps/web/src');
    await mkdir(nested, { recursive: true });
    await writeFile(path.join(nested, 'Shadowing.svelte'), shadowingSource);

    expect(await collectStyleShadowing(root, root)).toEqual([]);

    await writeFile(path.join(root, 'Shadowing.svelte'), shadowingSource);

    expect(await collectStyleShadowing(root, root)).toEqual([
      { binding: 'row', file: 'Shadowing.svelte', kind: 'each' },
    ]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
