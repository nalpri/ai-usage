import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Schema } from 'effect';
import ts from 'typescript';
import { decodeRecord, parseJsonText } from '../decode';
import { byCodeUnit, digestJson, walkTree } from '../digest';
import { VerificationRefusal } from '../refusal';
import { hostToolEnvironment, requireCommand } from '../run-command';
import type { ReferenceTree } from './materialize';

/** One thing the product exposes, under an identity that survives a move of its implementation. */
const InventoryItem = Schema.Struct({
  /** Enforced or observable properties of the item. A change here is a contract change, not a new item. */
  attributes: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
  id: Schema.String,
});

const SurfaceInventory = Schema.Struct({
  count: Schema.Int,
  items: Schema.Array(InventoryItem),
  sha256: Schema.String,
});

export const InventoryRecord = Schema.Struct({
  commit: Schema.String,
  sha256: Schema.String,
  surfaces: Schema.Record(Schema.String, SurfaceInventory),
  version: Schema.Literal(1),
});

export type Inventory = typeof InventoryRecord.Type;
export type InventoryItem = typeof InventoryItem.Type;

const PROBE_PATH = path.join(import.meta.dir, 'inventory-probe.ts');
const ROUTES = 'apps/web/src/routes';
const HTTP_METHODS = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT']);
const ROUTE_GROUP = /^\(.*\)$/;

const ProbeOutput = Schema.Struct({
  procedures: Schema.Array(
    Schema.Struct({
      demo: Schema.String,
      errorFamilies: Schema.Array(Schema.String),
      method: Schema.String,
      path: Schema.Array(Schema.String),
      requestSize: Schema.String,
      responseSize: Schema.String,
      transport: Schema.String,
    }),
  ),
  queries: Schema.Array(Schema.String),
  sources: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  store: Schema.Struct({
    gates: Schema.Array(Schema.Struct({ reader: Schema.String, version: Schema.Int, writer: Schema.String })),
    markers: Schema.Array(Schema.String),
    objects: Schema.Array(Schema.Struct({ name: Schema.String, type: Schema.String })),
    schemaVersion: Schema.Int,
  }),
});

type SurfaceItems = Record<string, InventoryItem[]>;

const unreadable = (file: string, problem: string): VerificationRefusal =>
  new VerificationRefusal('inventory.unreadable-declaration', `${file} ${problem}.`);

const parseSource = async (directory: string, file: string): Promise<ts.SourceFile> =>
  ts.createSourceFile(file, await readFile(path.join(directory, file), 'utf8'), ts.ScriptTarget.Latest, true);

const literalText = (node: ts.TypeNode | undefined): string | undefined =>
  node !== undefined && ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal) ? node.literal.text : undefined;

/** The string literals `property` takes across the members of a declared union, intersections included. */
const unionLiterals = (source: ts.SourceFile, typeName: string, property: string): string[] => {
  const alias = source.statements.find(
    (statement): statement is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(statement) && statement.name.text === typeName,
  );
  if (alias === undefined) {
    throw unreadable(source.fileName, `declares no type ${typeName}`);
  }
  const literalIn = (node: ts.TypeNode): string | undefined => {
    if (ts.isParenthesizedTypeNode(node)) {
      return literalIn(node.type);
    }
    if (ts.isIntersectionTypeNode(node)) {
      return node.types.map(literalIn).find((literal) => literal !== undefined);
    }
    if (!ts.isTypeLiteralNode(node)) {
      return;
    }
    const member = node.members.find(
      (candidate): candidate is ts.PropertySignature =>
        ts.isPropertySignature(candidate) && ts.isIdentifier(candidate.name) && candidate.name.text === property,
    );
    return literalText(member?.type);
  };
  const members = ts.isUnionTypeNode(alias.type) ? [...alias.type.types] : [alias.type];
  return members.map((member) => {
    const literal = literalIn(member);
    if (literal === undefined) {
      throw unreadable(source.fileName, `has a member of ${typeName} without a literal ${property}`);
    }
    return literal;
  });
};

const visitNodes = (node: ts.Node, visit: (node: ts.Node) => void): void => {
  visit(node);
  ts.forEachChild(node, (child) => visitNodes(child, visit));
};

const registeredTools = (source: ts.SourceFile): string[] => {
  const names: string[] = [];
  visitNodes(source, (node) => {
    if (
      !(ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) ||
      node.expression.name.text !== 'registerTool'
    ) {
      return;
    }
    const [name] = node.arguments;
    if (name === undefined || !ts.isStringLiteral(name)) {
      throw unreadable(source.fileName, 'registers an MCP tool without a literal name');
    }
    names.push(name.text);
  });
  return names;
};

/** The control listener dispatches by comparing `pathname` with string literals. */
const comparedPathnames = (source: ts.SourceFile): string[] => {
  const names = new Set<string>();
  visitNodes(source, (node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
      ts.isIdentifier(node.left) &&
      node.left.text === 'pathname' &&
      ts.isStringLiteral(node.right)
    ) {
      names.add(node.right.text);
    }
  });
  return [...names];
};

const exportedNames = (source: ts.SourceFile): string[] =>
  source.statements.flatMap((statement) => {
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
    if (!modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) {
      return [];
    }
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.flatMap(({ name }) => (ts.isIdentifier(name) ? [name.text] : []));
    }
    return ts.isFunctionDeclaration(statement) && statement.name !== undefined ? [statement.name.text] : [];
  });

const routeOf = (directory: string): string => {
  const segments = directory.split('/').filter((segment) => segment !== '' && !ROUTE_GROUP.test(segment));
  return `/${segments.join('/')}`;
};

const item = (id: string, attributes: InventoryItem['attributes'] = {}): InventoryItem => ({ attributes, id });

const push = (surfaces: SurfaceItems, surface: string, ...items: InventoryItem[]): void => {
  const existing = surfaces[surface] ?? [];
  surfaces[surface] = [...existing, ...items];
};

const httpItems = async (directory: string, file: string, route: string): Promise<InventoryItem[]> => {
  const methods = exportedNames(await parseSource(directory, `${ROUTES}/${file}`)).filter((name) =>
    HTTP_METHODS.has(name),
  );
  if (methods.length === 0) {
    throw unreadable(file, 'exports no HTTP method');
  }
  return methods.map((method) => item(`${method} ${route}`));
};

/** Every SvelteKit `+` file lands in one surface. `web.unmatched` names what no rule below understands. */
const collectRoutes = async (directory: string, surfaces: SurfaceItems): Promise<void> => {
  const files = (await walkTree(path.join(directory, ROUTES)))
    .filter(({ kind, path: file }) => kind === 'file' && path.basename(file).startsWith('+'))
    .map(({ path: file }) => file);
  const known = new Set(files);
  push(surfaces, 'web.unmatched');
  for (const file of files) {
    const parent = path.dirname(file) === '.' ? '' : path.dirname(file);
    const route = routeOf(parent);
    const sibling = (name: string): boolean => known.has(parent === '' ? name : `${parent}/${name}`);
    switch (path.basename(file)) {
      case '+page.svelte':
        push(surfaces, 'web.page', item(route));
        break;
      case '+server.ts':
        push(surfaces, 'web.http', ...(await httpItems(directory, file, route)));
        break;
      case '+page.server.ts':
        push(surfaces, 'web.server-load', item(`page ${parent === '' ? '/' : parent}`));
        break;
      case '+layout.server.ts':
        push(surfaces, 'web.server-load', item(`layout ${parent === '' ? '/' : parent}`));
        break;
      case '+page.ts':
        push(surfaces, sibling('+page.svelte') ? 'web.universal-load' : 'web.redirect', item(route));
        break;
      case '+layout.ts':
        push(surfaces, 'web.universal-load', item(`layout ${parent === '' ? '/' : parent}`));
        break;
      case '+layout.svelte':
      case '+error.svelte':
        push(surfaces, 'web.shell', item(file));
        break;
      default:
        push(surfaces, 'web.unmatched', item(file));
    }
  }
};

const collectDeclarations = async (directory: string, surfaces: SurfaceItems): Promise<void> => {
  const adapterDirectory = 'packages/mcp-adapter/src';
  const adapterFiles = (await readdir(path.join(directory, adapterDirectory)))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .sort(byCodeUnit);
  for (const name of adapterFiles) {
    const tools = registeredTools(await parseSource(directory, `${adapterDirectory}/${name}`));
    push(surfaces, 'mcp.tool', ...tools.map((tool) => item(tool)));
  }
  const cli = await parseSource(directory, 'apps/cli/src/cli.ts');
  push(surfaces, 'cli.command', ...unionLiterals(cli, 'CliCommand', '_tag').map((tag) => item(tag)));
  const control = await parseSource(directory, 'packages/usage-engine-control/src/contracts.ts');
  const commands = unionLiterals(control, 'UsageEngineCommand', 'command');
  push(surfaces, 'engine.command', ...commands.map((command) => item(command)));
  const modes = await parseSource(directory, 'apps/usage-engine/src/process-arguments.ts');
  push(surfaces, 'engine.mode', ...unionLiterals(modes, 'UsageEngineProcessMode', 'mode').map((mode) => item(mode)));
  const listener = await parseSource(directory, 'apps/usage-engine/src/control-server.ts');
  push(surfaces, 'engine.endpoint', ...comparedPathnames(listener).map((pathname) => item(pathname)));
};

const scalarAttributes = (record: Readonly<Record<string, unknown>>): InventoryItem['attributes'] =>
  Object.fromEntries(
    Object.entries(record).filter(
      (entry): entry is [string, boolean | number | string] =>
        ['boolean', 'number', 'string'].includes(typeof entry[1]) && !['id', 'label'].includes(entry[0]),
    ),
  );

const collectRuntimeDeclarations = async (
  directory: string,
  bun: string,
  temporaryDirectory: string,
  surfaces: SurfaceItems,
): Promise<void> => {
  const stdout = await requireCommand(
    [bun, '--no-env-file', PROBE_PATH, directory],
    { cwd: directory, env: hostToolEnvironment({ HOME: temporaryDirectory, TMPDIR: temporaryDirectory }) },
    'inventory.probe-failed',
  );
  const probe = decodeRecord(
    ProbeOutput,
    parseJsonText(stdout, 'inventory.probe-failed', 'The inventory probe output'),
    'inventory.probe-failed',
    'The inventory probe output',
  );
  for (const { errorFamilies, path: segments, ...attributes } of probe.procedures) {
    const families = [...errorFamilies].sort(byCodeUnit).join(' ');
    push(surfaces, 'web.rpc', item(segments.join('.'), { ...attributes, errorFamilies: families }));
  }
  push(surfaces, 'store.query', ...probe.queries.map((query) => item(query)));
  for (const source of probe.sources) {
    if (typeof source.id !== 'string') {
      throw unreadable('source-control.ts', 'defines a source without an identity');
    }
    push(surfaces, 'collection.source', item(source.id, scalarAttributes(source)));
  }
  push(surfaces, 'store.object', ...probe.store.objects.map(({ name, type }) => item(`${type} ${name}`)));
  push(surfaces, 'store.migration-marker', ...probe.store.markers.map((marker) => item(marker)));
  push(
    surfaces,
    'store.version-gate',
    ...probe.store.gates.map(({ reader, version, writer }) => item(`user_version ${version}`, { reader, writer })),
  );
};

const seal = (commit: string, surfaces: SurfaceItems): Inventory => {
  const sealed = Object.fromEntries(
    Object.entries(surfaces)
      .sort(([left], [right]) => byCodeUnit(left, right))
      .map(([surface, items]) => {
        const sorted = [...items].sort((left, right) => byCodeUnit(left.id, right.id));
        const duplicate = sorted.find(({ id }, index) => sorted[index + 1]?.id === id);
        if (duplicate !== undefined) {
          throw new VerificationRefusal(
            'inventory.duplicate-identity',
            `${surface} declares ${JSON.stringify(duplicate.id)} twice.`,
          );
        }
        return [surface, { count: sorted.length, items: sorted, sha256: digestJson(sorted) }];
      }),
  );
  return { commit, sha256: digestJson(sealed), surfaces: sealed, version: 1 };
};

/** What a materialized tree exposes. It reads declarations and one disposable store, never this checkout. */
export const collectInventory = async (
  tree: Pick<ReferenceTree, 'bun' | 'directory'>,
  commit: string,
  temporaryDirectory: string,
): Promise<Inventory> => {
  const surfaces: SurfaceItems = {};
  await collectRoutes(tree.directory, surfaces);
  await collectDeclarations(tree.directory, surfaces);
  await collectRuntimeDeclarations(tree.directory, tree.bun, temporaryDirectory, surfaces);
  return seal(commit, surfaces);
};
