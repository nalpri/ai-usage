import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  collectServerStateOwnership,
  imperativeQueryFindings,
  serverStateOwnershipViolations,
} from './check-server-state-ownership';

const checkerPath = path.join(import.meta.dir, 'check-server-state-ownership.ts');
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

/** Writes `files` (paths relative to the source root) into a fresh temporary `src` tree. */
const sourceTree = async (files: Record<string, string>): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'server-state-ownership-'));
  temporaryRoots.push(root);
  const sourceRoot = path.join(root, 'src');
  for (const [relativePath, content] of Object.entries(files)) {
    const file = path.join(sourceRoot, relativePath);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return sourceRoot;
};

const runChecker = (sourceRoot: string) => {
  const result = Bun.spawnSync(['bun', checkerPath, sourceRoot], { stderr: 'pipe', stdout: 'pipe' });
  return { exitCode: result.exitCode, stderr: result.stderr.toString() };
};

const QUERY_CLIENT_FACTORY_SOURCE = 'export const createWebQueryClient = () => new TanStackQueryClient({});\n';

// One allowed module, one violation, one destructured method and one comment mention.
const FIXTURE_TREE = {
  'lib/features/report/report-page.svelte': [
    '<script lang="ts">',
    '  // The report is read through runtime.query (once) per navigation.',
    '  const { ensureQueryData } = queryClient;',
    '</script>',
  ].join('\n'),
  'lib/features/sessions/sessions-list.ts': 'export const load = async () => await queryClient.fetchQuery(options);\n',
  'lib/features/sessions/sessions-list.test.ts': 'await queryClient.fetchQuery(options);\n',
  'lib/query/client.ts': QUERY_CLIENT_FACTORY_SOURCE,
  'lib/query/options/report.ts': 'export const read = async () => await queryClient.query(reportOptions);\n',
};

describe('the server-state ownership checker on a fixture tree', () => {
  test('lists the violation and the destructured method, not the Query module, the comment or the test', async () => {
    const sourceRoot = await sourceTree(FIXTURE_TREE);

    const findings = await collectServerStateOwnership(sourceRoot);

    expect(findings).toEqual({
      imperativeAcquisitions: [
        'lib/features/report/report-page.svelte:ensureQueryData',
        'lib/features/sessions/sessions-list.ts:fetchQuery',
      ],
      queryClientConstructors: ['lib/query/client.ts'],
    });
    expect(runChecker(sourceRoot)).toEqual({
      exitCode: 1,
      stderr: expect.stringContaining(
        'lib/features/report/report-page.svelte:ensureQueryData\nlib/features/sessions/sessions-list.ts:fetchQuery\n',
      ),
    });
  });

  test('exits 0 on a tree that keeps acquisition and construction in their owners', async () => {
    const sourceRoot = await sourceTree({
      'lib/features/campaigns/campaigns-load.ts': 'await queryClient.prefetchQuery(campaignOptions);\n',
      'lib/query/client.ts': QUERY_CLIENT_FACTORY_SOURCE,
      'lib/query/options/report.ts': 'export const read = async () => await queryClient.query(reportOptions);\n',
    });

    expect(runChecker(sourceRoot)).toEqual({ exitCode: 0, stderr: '' });
  });

  test('flags a QueryClient constructed outside the factory, and a factory that no longer constructs it', async () => {
    const sourceRoot = await sourceTree({
      'lib/features/report/report-client.ts': 'export const client = new QueryClient();\n',
      'lib/query/client.ts': 'export const createWebQueryClient = () => undefined;\n',
    });

    expect(serverStateOwnershipViolations(await collectServerStateOwnership(sourceRoot))).toEqual([
      'lib/features/report/report-client.ts:new QueryClient',
      'lib/query/client.ts:no QueryClient construction (the factory moved or was removed)',
    ]);
    expect(runChecker(sourceRoot).exitCode).toBe(1);
  });
});

describe('imperative Query acquisition patterns', () => {
  test('flags the query() and infiniteQuery() acquisitions outside their owners', () => {
    const source = [
      'const report = await queryClient.query(reportOptions);',
      'const sessions = await queryClient.infiniteQuery(sessionOptions);',
      'await queryClient.fetchQuery(legacyOptions);',
      'const options = queryOptions({ queryKey, queryFn });',
    ].join('\n');

    expect(imperativeQueryFindings('lib/features/report/report-page.svelte', source)).toEqual([
      'lib/features/report/report-page.svelte:query',
      'lib/features/report/report-page.svelte:infiniteQuery',
      'lib/features/report/report-page.svelte:fetchQuery',
    ]);
    expect(imperativeQueryFindings('lib/query/options/report.ts', source)).toEqual([]);
    expect(imperativeQueryFindings('lib/features/campaigns/campaigns-load.ts', source)).toEqual([]);
  });

  test('flags acquisitions written with type arguments, across lines, bound or destructured', () => {
    const source = [
      'const report = await queryClient.query<Report>(reportOptions);',
      'const pages = await queryClient.infiniteQuery<Page, Error, Data, Key, Cursor>(pageOptions);',
      'const cached = queryClient.getQueryData<Map<string, Report>>(reportKey);',
      'await queryClient',
      '  .fetchQuery <Report> (legacyOptions);',
      'await queryClient.prefetchQuery.call(queryClient, prefetchOptions);',
      'const { ensureQueryData, setQueryData: write } = queryClient;',
      'const typed = queryOptions<Report>({ queryKey, queryFn });',
      'const { query, text } = $props();',
    ].join('\n');

    expect(imperativeQueryFindings('lib/features/report/report-page.svelte', source)).toEqual([
      'lib/features/report/report-page.svelte:query',
      'lib/features/report/report-page.svelte:infiniteQuery',
      'lib/features/report/report-page.svelte:getQueryData',
      'lib/features/report/report-page.svelte:fetchQuery',
      'lib/features/report/report-page.svelte:prefetchQuery',
      'lib/features/report/report-page.svelte:ensureQueryData',
    ]);
  });

  test('flags optional calls and computed members in any quote style', () => {
    const source = [
      'await queryClient.fetchQuery?.(legacyOptions);',
      "const report = await queryClient['query'](reportOptions);",
      'const pages = await queryClient?.["infiniteQuery"]<Page>(pageOptions);',
      'const cached = queryClient[`getQueryData`]?.(reportKey);',
      "await queryClient[ 'prefetchQuery' ]?.call(queryClient, prefetchOptions);",
      "const key = queryClient['queryKey'](reportKey);",
    ].join('\n');

    expect(imperativeQueryFindings('lib/features/report/report-page.svelte', source)).toEqual([
      'lib/features/report/report-page.svelte:fetchQuery',
      'lib/features/report/report-page.svelte:query',
      'lib/features/report/report-page.svelte:infiniteQuery',
      'lib/features/report/report-page.svelte:getQueryData',
      'lib/features/report/report-page.svelte:prefetchQuery',
    ]);
  });

  test('ignores calls named in comments but not calls next to a string holding a comment marker', () => {
    const source = [
      '// The report is read through runtime.query (once) per navigation.',
      '/* queryClient.fetchQuery(legacyOptions) moved to the Query module. */',
      '/**',
      ' * Prefetch with queryClient.prefetchQuery(options) in the load, never here;',
      ' * const { ensureQueryData } = queryClient;',
      ' */',
      '<!-- queryClient.infiniteQuery(sessionOptions) -->',
      "const endpoint = 'http://127.0.0.1/rpc'; const cached = queryClient.getQueryData(reportKey);",
      'const marker = "/* not a comment */"; await queryClient.ensureQueryData(reportOptions);',
    ].join('\n');

    expect(imperativeQueryFindings('lib/features/report/report-page.svelte', source)).toEqual([
      'lib/features/report/report-page.svelte:getQueryData',
      'lib/features/report/report-page.svelte:ensureQueryData',
    ]);
  });
});
