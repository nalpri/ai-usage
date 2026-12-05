import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The browser server-state boundary (ADR 0076): TanStack Query owns browser server state, so an
 * imperative acquisition (`queryClient.query(…)`, `fetchQuery`, `getQueryData`, …) belongs in a Query
 * module under `lib/query/` or in one of the SSR prefetch helpers, and the `QueryClient` itself is
 * constructed only by the document/request-scoped factory in `lib/query/client.ts`. Biome cannot see
 * either rule, so `apps/web/src` is scanned here. The root `lint` script runs it.
 */

const SOURCE_FILE_PATTERN = /\.(?:svelte|ts)$/;
const TEST_FILE_PATTERN = /(?:\.test|\.fixture|\.ssr\.test)\.(?:svelte|ts)$/;
// TanStack Query 5.102 folds fetch/prefetch/ensure into `query()` and `infiniteQuery()`; the deprecated
// names stay listed so a call written against either API is caught.
const IMPERATIVE_QUERY_METHODS: ReadonlySet<string> = new Set([
  'ensureInfiniteQueryData',
  'ensureQueryData',
  'fetchInfiniteQuery',
  'fetchNextPage',
  'fetchQuery',
  'getQueryData',
  'getQueryState',
  'infiniteQuery',
  'prefetchInfiniteQuery',
  'prefetchQuery',
  'query',
]);
const IMPERATIVE_QUERY_NAMES = [...IMPERATIVE_QUERY_METHODS].join('|');
// A member call, named with a dot (`.query(`) or computed in any quote style (`['query'](`), also
// with type arguments (`.query<Report>(`), optional (`.query?.(`), with whitespace or a line break
// before the call, or through `.call`/`.apply`/`.bind`.
const IMPERATIVE_QUERY_PATTERN = new RegExp(
  `(?:\\.(${IMPERATIVE_QUERY_NAMES})|\\[\\s*(['"\`])(${IMPERATIVE_QUERY_NAMES})\\2\\s*\\])` +
    '\\s*(?:\\?\\.\\s*)?(?:<[^()]*>)?\\s*(?:\\??\\.\\s*(?:apply|bind|call)\\s*)?(?:\\?\\.\\s*)?\\(',
  'g',
);
// A method destructured off a client (`const { fetchQuery } = queryClient`) leaves no member call
// for the pattern above, so the names destructured from a `…Client`/`…client` binding are read.
const CLIENT_DESTRUCTURING_PATTERN = /\{([^{}]*)\}\s*=\s*(?:await\s+)?[\w$.]*[Cc]lient\b/g;
const DESTRUCTURED_NAME_PATTERN = /(?:^|,)\s*(?:\.\.\.)?([\w$]+)/g;
// Line, block and markup comments are blanked before either pattern runs, so prose such as
// `// runtime.query (once)` is not read as a call. String and template literals are matched first
// and kept, so a `//` or `/*` inside one does not start a comment.
const COMMENT_OR_LITERAL_PATTERN =
  /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|\/\/[^\n]*/g;
// Known limits of this text scan, accepted rather than growing it into a parser: a method aliased
// without a call (`const fetch = queryClient.fetchQuery;`), a method destructured from a binding
// not named `…client` (`const { fetchQuery } = runtime;`), a method destructured in a parameter
// (`({ fetchQuery }) => …`), a computed member built from a template with substitutions, and a
// regular-expression literal holding a quote or a comment marker, which can throw the comment
// blanking off for the rest of its line.

const SERVER_PREFETCH_HELPERS: ReadonlySet<string> = new Set([
  'lib/features/campaigns/campaigns-load.ts',
  'lib/features/delegation/delegation-load.ts',
  'lib/features/report/core/report-bootstrap.ts',
  'lib/features/skills/shell/data.ts',
  'lib/features/sync/sync-load.ts',
]);

/** The only module that may construct the TanStack `QueryClient`, relative to the source root. */
export const QUERY_CLIENT_FACTORY = 'lib/query/client.ts';

const withoutComments = (source: string): string =>
  source.replace(COMMENT_OR_LITERAL_PATTERN, (token) => (token.startsWith('/') || token.startsWith('<') ? ' ' : token));

/** Imperative Query acquisitions in one source file, as `path:method`; Query modules and SSR prefetch own theirs. */
export const imperativeQueryFindings = (relativePath: string, source: string): string[] => {
  if (relativePath.startsWith('lib/query/') || SERVER_PREFETCH_HELPERS.has(relativePath)) {
    return [];
  }
  const code = withoutComments(source);
  const calls = [...code.matchAll(IMPERATIVE_QUERY_PATTERN)].flatMap((match) => {
    const method = match[1] ?? match[3];
    return method ? [method] : [];
  });
  const destructured = [...code.matchAll(CLIENT_DESTRUCTURING_PATTERN)].flatMap((match) =>
    [...(match[1] ?? '').matchAll(DESTRUCTURED_NAME_PATTERN)].flatMap((name) =>
      name[1] && IMPERATIVE_QUERY_METHODS.has(name[1]) ? [name[1]] : [],
    ),
  );
  return [...calls, ...destructured].map((method) => `${relativePath}:${method}`);
};

const constructsQueryClient = (source: string): boolean =>
  source.includes('new TanStackQueryClient(') || source.includes('new QueryClient(');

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

export interface ServerStateOwnershipFindings {
  /** Imperative Query acquisitions outside their owners, as sorted `path:method` entries. */
  readonly imperativeAcquisitions: string[];
  /** Every runtime source that constructs a `QueryClient`, sorted; only {@link QUERY_CLIENT_FACTORY} may. */
  readonly queryClientConstructors: string[];
}

/** Scans every runtime `.svelte` and `.ts` file under `sourceRoot` (an `apps/web/src` tree). */
export const collectServerStateOwnership = async (sourceRoot: string): Promise<ServerStateOwnershipFindings> => {
  const imperativeAcquisitions: string[] = [];
  const queryClientConstructors: string[] = [];
  for (const file of await sourceFilesUnder(sourceRoot)) {
    const relativePath = path.relative(sourceRoot, file).replaceAll('\\', '/');
    const source = await readFile(file, 'utf8');
    imperativeAcquisitions.push(...imperativeQueryFindings(relativePath, source));
    if (constructsQueryClient(source)) {
      queryClientConstructors.push(relativePath);
    }
  }
  return {
    imperativeAcquisitions: imperativeAcquisitions.sort(),
    queryClientConstructors: queryClientConstructors.sort(),
  };
};

/** The violations in `findings`, one line each; empty when the boundary holds. */
export const serverStateOwnershipViolations = (findings: ServerStateOwnershipFindings): string[] => {
  const strayConstructors = findings.queryClientConstructors
    .filter((file) => file !== QUERY_CLIENT_FACTORY)
    .map((file) => `${file}:new QueryClient`);
  const missingFactory = findings.queryClientConstructors.includes(QUERY_CLIENT_FACTORY)
    ? []
    : [`${QUERY_CLIENT_FACTORY}:no QueryClient construction (the factory moved or was removed)`];
  return [...findings.imperativeAcquisitions, ...strayConstructors, ...missingFactory];
};

if (import.meta.main) {
  // The root `lint` script runs it from the repository root; another source root may be named.
  const sourceRoot = path.resolve(process.argv[2] ?? path.join('apps', 'web', 'src'));
  const violations = serverStateOwnershipViolations(await collectServerStateOwnership(sourceRoot));
  if (violations.length > 0) {
    console.error(
      `Browser server state crosses its ownership boundary (ADR 0076) under ${sourceRoot}. Move imperative Query acquisition into a lib/query module or an SSR prefetch helper, and construct the QueryClient only in ${QUERY_CLIENT_FACTORY}.`,
    );
    for (const violation of violations) {
      console.error(violation);
    }
    process.exitCode = 1;
  }
}
