import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { moduleSource } from './module-source';

/**
 * The browser server-state boundary: TanStack Query owns browser server state, so an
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
const SERVER_PREFETCH_HELPERS: ReadonlySet<string> = new Set([
  'lib/features/campaigns/campaigns-load.ts',
  'lib/features/delegation/delegation-load.ts',
  'lib/features/report/core/report-bootstrap.ts',
  'lib/features/skills/shell/data.ts',
  'lib/features/sync/sync-load.ts',
]);

/** The only module that may construct the TanStack `QueryClient`, relative to the source root. */
export const QUERY_CLIENT_FACTORY = 'lib/query/client.ts';

const CLIENT_NAME = /[Cc]lient$/;
const QUERY_PACKAGES = new Set(['@tanstack/svelte-query', '@tanstack/query-core']);

const unwrap = (expr: ts.Expression): ts.Expression => {
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr)) {
    return unwrap(expr.expression);
  }
  return expr;
};

const member = (expression: ts.Expression) => {
  const expr = unwrap(expression);
  if (ts.isPropertyAccessExpression(expr)) {
    return { target: expr.expression, key: expr.name.text };
  }
  if (ts.isElementAccessExpression(expr) && ts.isStringLiteralLike(expr.argumentExpression)) {
    return { target: expr.expression, key: expr.argumentExpression.text };
  }
};

// Resolve only the local binding: a parameter can shadow an imported constructor.
const clientConstructor = (file: ts.SourceFile) => {
  const options: ts.CompilerOptions = { noLib: true, noResolve: true, types: [] };
  let checker: ts.TypeChecker | undefined;
  return (expression: ts.Expression): boolean => {
    const expr = unwrap(expression);
    const access = member(expr);
    const name = access ? unwrap(access.target) : expr;
    if (!ts.isIdentifier(name) || (access && access.key !== 'QueryClient')) {
      return false;
    }
    checker ??= ts
      .createProgram([file.fileName], options, {
        ...ts.createCompilerHost(options),
        getSourceFile: () => file,
      })
      .getTypeChecker();
    const binding = checker.getSymbolAtLocation(name)?.declarations?.[0];
    if (!binding) {
      return !access && (name.text === 'QueryClient' || name.text === 'TanStackQueryClient');
    }
    if (access && ts.isNamespaceImport(binding)) {
      return isQueryImport(binding.parent);
    }
    return (
      !access &&
      ts.isImportSpecifier(binding) &&
      !binding.isTypeOnly &&
      (binding.propertyName ?? binding.name).text === 'QueryClient' &&
      isQueryImport(binding.parent.parent)
    );
  };
};

const isQueryImport = (clause: ts.ImportClause): boolean => {
  const source = clause.parent.moduleSpecifier;
  return !clause.isTypeOnly && ts.isStringLiteral(source) && QUERY_PACKAGES.has(source.text);
};

const isClientSource = (expression: ts.Expression): boolean => {
  const expr = unwrap(expression);
  if (ts.isAwaitExpression(expr) || ts.isCallExpression(expr)) {
    return isClientSource(expr.expression);
  }
  if (
    ts.isBinaryExpression(expr) &&
    [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(expr.operatorToken.kind)
  ) {
    return isClientSource(expr.left) || isClientSource(expr.right);
  }
  if (ts.isIdentifier(expr)) {
    return CLIENT_NAME.test(expr.text);
  }
  return CLIENT_NAME.test(member(expr)?.key ?? '');
};

// A declaration and an assignment to existing variables have different syntax trees.
const clientKeys = (node: ts.VariableDeclaration | ts.BinaryExpression) => {
  if (ts.isVariableDeclaration(node)) {
    if (ts.isObjectBindingPattern(node.name) && node.initializer && isClientSource(node.initializer)) {
      return node.name.elements.map((entry) => entry.propertyName ?? entry.name);
    }
  } else if (
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isObjectLiteralExpression(node.left) &&
    isClientSource(node.right)
  ) {
    return node.left.properties.map((entry) => entry.name);
  }
  return [];
};

const queryMethod = (expr: ts.Expression) => {
  const access = member(expr);
  if (access && ['apply', 'bind', 'call'].includes(access.key)) {
    return member(access.target)?.key;
  }
  return access?.key;
};

// Inspect executable syntax in both scripts and templates. Acquisitions use the method
// vocabulary across clients. The constructor check also follows direct TanStack imports.
export const inspectServerState = (relativePath: string, source: string) => {
  const file = moduleSource(relativePath, source);
  const isClientConstructor = clientConstructor(file);
  const checkCalls = !(relativePath.startsWith('lib/query/') || SERVER_PREFETCH_HELPERS.has(relativePath));
  const acquisitions: string[] = [];
  let constructsClient = false;
  const record = (method: string | undefined) => {
    if (method && IMPERATIVE_QUERY_METHODS.has(method)) {
      acquisitions.push(`${relativePath}:${method}`);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node)) {
      constructsClient ||= isClientConstructor(node.expression);
    }
    if (checkCalls && ts.isCallExpression(node)) {
      record(queryMethod(node.expression));
    }
    if (checkCalls && (ts.isVariableDeclaration(node) || ts.isBinaryExpression(node))) {
      for (const key of clientKeys(node)) {
        if (key && (ts.isIdentifier(key) || ts.isStringLiteralLike(key))) {
          record(key.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { acquisitions, constructsClient };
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
    const scan = inspectServerState(relativePath, source);
    imperativeAcquisitions.push(...scan.acquisitions);
    if (scan.constructsClient) {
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
      `Browser server state crosses its ownership boundary under ${sourceRoot}. Move imperative Query acquisition into a lib/query module or an SSR prefetch helper, and construct the QueryClient only in ${QUERY_CLIENT_FACTORY}.`,
    );
    for (const violation of violations) {
      console.error(violation);
    }
    process.exitCode = 1;
  }
}
