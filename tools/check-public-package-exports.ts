import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from '@ai-usage/report-core/datasets';
import ts from 'typescript';
import { moduleSource } from './module-source';

const ignoredDirectories = new Set([
  '.claude',
  '.direnv',
  '.git',
  '.output-build',
  '.stryker-tmp',
  '.svelte-kit',
  '.turbo',
  '.worktrees',
  'dist',
  'node_modules',
  'styled-system',
]);
// The builds of the Rust workspace.
const ignoredAtRoot = new Set(['target']);
const checkedExtensions = new Set(['.cjs', '.js', '.jsx', '.mjs', '.svelte', '.ts', '.tsx']);
const workspacePackageParents = ['apps', 'packages'];

interface PackageInterface {
  /** Each declared export key and the file it names, relative to the package directory (`null` when it names none). */
  exports: Map<string, string | null>;
  packageDirectory: string;
  packageName: string;
}

interface WorkspaceImport {
  exportKey: string;
  file: string;
  /** `import` for an import or export statement, a dynamic import or `import.meta.resolve`; `resolution` for `Bun.resolveSync`. */
  kind: 'import' | 'resolution';
  line: number;
  packageName: string;
  specifier: string;
}

interface Violation {
  location: string;
  message: string;
}

const root = process.cwd();

/** The file an export target names: a string, or the `import`, `default` or `types` condition of an object. */
const exportTargetFile = (target: unknown): string | null => {
  if (typeof target === 'string') {
    return target;
  }
  if (!isRecord(target)) {
    return null;
  }
  for (const condition of ['import', 'default', 'types']) {
    const value = target[condition];
    if (typeof value === 'string') {
      return value;
    }
  }
  return null;
};

const packageExports = (exportsValue: unknown): Map<string, string | null> => {
  if (typeof exportsValue === 'string') {
    return new Map([['.', exportsValue]]);
  }
  if (!isRecord(exportsValue)) {
    return new Map();
  }
  return new Map(
    Object.entries(exportsValue)
      .filter(([key]) => key === '.' || key.startsWith('./'))
      .map(([key, target]) => [key, exportTargetFile(target)]),
  );
};

async function readPackageInterface(packageJsonPath: string): Promise<PackageInterface | null> {
  let text: string;
  try {
    text = await readFile(packageJsonPath, 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  const json = JSON.parse(text) as unknown;
  if (!isRecord(json) || typeof json.name !== 'string' || !json.name.startsWith('@ai-usage/')) {
    return null;
  }
  return {
    exports: packageExports(json.exports),
    packageDirectory: path.dirname(packageJsonPath),
    packageName: json.name,
  };
}

async function discoverWorkspacePackages() {
  const packages = new Map<string, PackageInterface>();
  for (const parent of workspacePackageParents) {
    const parentPath = path.join(root, parent);
    const entries = await readdir(parentPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const packageInterface = await readPackageInterface(path.join(parentPath, entry.name, 'package.json'));
      if (packageInterface) {
        packages.set(packageInterface.packageName, packageInterface);
      }
    }
  }
  return packages;
}

async function collectSourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      const isIgnored = ignoredDirectories.has(entry.name) || (directory === root && ignoredAtRoot.has(entry.name));
      if (!isIgnored) {
        files.push(...(await collectSourceFiles(path.join(directory, entry.name))));
      }
      continue;
    }

    if (entry.isFile() && checkedExtensions.has(path.extname(entry.name))) {
      files.push(path.join(directory, entry.name));
    }
  }

  return files;
}

const parseWorkspaceSpecifier = (specifier: string) => {
  const [, packageSegment, ...subpathParts] = specifier.split('/');
  if (!packageSegment) {
    return null;
  }
  return {
    exportKey: subpathParts.length ? `./${subpathParts.join('/')}` : '.',
    packageName: `@ai-usage/${packageSegment}`,
  };
};

const callKind = (callee: ts.Expression): WorkspaceImport['kind'] | undefined => {
  if (callee.kind === ts.SyntaxKind.ImportKeyword) {
    return 'import';
  }
  if (!ts.isPropertyAccessExpression(callee)) {
    return;
  }
  const owner = callee.expression;
  if (
    ts.isMetaProperty(owner) &&
    owner.keywordToken === ts.SyntaxKind.ImportKeyword &&
    callee.name.text === 'resolve'
  ) {
    return 'import';
  }
  // Tests may intentionally resolve an undeclared key to assert that it fails.
  if (ts.isIdentifier(owner) && owner.text === 'Bun' && callee.name.text === 'resolveSync') {
    return 'resolution';
  }
};

const specifierMatches = (file: string, text: string): WorkspaceImport[] => {
  const source = moduleSource(file, text);
  const imports: WorkspaceImport[] = [];
  const record = (node: ts.Node | undefined, kind: WorkspaceImport['kind']) => {
    if (!(node && ts.isStringLiteralLike(node) && node.text.startsWith('@ai-usage/'))) {
      return;
    }
    const parsed = parseWorkspaceSpecifier(node.text);
    if (parsed) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      imports.push({ ...parsed, file, kind, line, specifier: node.text });
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      record(node.moduleSpecifier, 'import');
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(node.argument.literal, 'import');
    } else if (ts.isCallExpression(node)) {
      const kind = callKind(node.expression);
      if (kind) {
        record(node.arguments[0], kind);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return imports;
};

/** Every `@ai-usage/*` specifier a source file of the workspace imports or resolves, with where it does. */
async function collectWorkspaceImports(): Promise<WorkspaceImport[]> {
  const imports: WorkspaceImport[] = [];
  for (const file of await collectSourceFiles(root)) {
    const text = await readFile(file, 'utf8');
    if (text.includes('@ai-usage/')) {
      imports.push(...specifierMatches(file, text));
    }
  }
  return imports;
}

/** An import must name a declared export key of a workspace package. */
const undeclaredImportViolations = (
  workspacePackages: Map<string, PackageInterface>,
  imports: readonly WorkspaceImport[],
): Violation[] =>
  imports.flatMap((workspaceImport): Violation[] => {
    if (workspaceImport.kind !== 'import') {
      return [];
    }
    const location = `${path.relative(root, workspaceImport.file)}:${workspaceImport.line} ${workspaceImport.specifier}`;
    const packageInterface = workspacePackages.get(workspaceImport.packageName);
    if (!packageInterface) {
      return [{ location, message: 'Unknown @ai-usage workspace package import.' }];
    }
    if (!packageInterface.exports.has(workspaceImport.exportKey)) {
      return [{ location, message: `Import is not declared in ${workspaceImport.packageName} package exports.` }];
    }
    return [];
  });

const importKey = (packageName: string, exportKey: string) => `${packageName}\u0000${exportKey}`;

/**
 * An export key whose target is a single file under `./src/` must be imported by at least one file other than that
 * target (tests count, and so does a `Bun.resolveSync` of its specifier). Targets outside `./src/` (generated
 * trees) and wildcard keys are not checked.
 */
const unimportedExportViolations = (
  workspacePackages: Map<string, PackageInterface>,
  imports: readonly WorkspaceImport[],
): Violation[] => {
  const importers = new Map<string, Set<string>>();
  for (const workspaceImport of imports) {
    const key = importKey(workspaceImport.packageName, workspaceImport.exportKey);
    importers.set(key, (importers.get(key) ?? new Set()).add(workspaceImport.file));
  }

  const violations: Violation[] = [];
  for (const packageInterface of workspacePackages.values()) {
    for (const [exportKey, target] of packageInterface.exports) {
      if (!target?.startsWith('./src/') || exportKey.includes('*')) {
        continue;
      }
      const targetFile = path.join(packageInterface.packageDirectory, target);
      const keyImporters = importers.get(importKey(packageInterface.packageName, exportKey)) ?? new Set<string>();
      if (![...keyImporters].some((file) => file !== targetFile)) {
        violations.push({
          location: path.relative(root, path.join(packageInterface.packageDirectory, 'package.json')),
          message: `Export ${exportKey} of ${packageInterface.packageName} is imported by no file; remove it or import it.`,
        });
      }
    }
  }
  return violations;
};

const declaredPackages = await discoverWorkspacePackages();
const workspaceImports = await collectWorkspaceImports();
const violations = [
  ...undeclaredImportViolations(declaredPackages, workspaceImports),
  ...unimportedExportViolations(declaredPackages, workspaceImports),
];

if (violations.length > 0) {
  console.error(
    'Workspace package imports must go through declared public package exports, and every declared source export needs an importer.',
  );
  for (const violation of violations) {
    console.error(`${violation.location} - ${violation.message}`);
  }
  process.exitCode = 1;
}
