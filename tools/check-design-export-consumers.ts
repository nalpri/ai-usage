import { readFile } from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { designConsumerSource } from './module-source';

export interface DesignExport {
  module: string;
  name: string;
}

/** Resolve symbols in the two source trees only. A re-export alone is not a consumer. */
const designProgram = async (root: string, design: string) => {
  const sources = new Map<string, ts.SourceFile>();
  for (const tree of [design, path.join(root, 'apps/web/src')]) {
    const files = ts.sys.readDirectory(
      tree,
      ['.ts', '.svelte'],
      ['**/node_modules', '**/styled-system', '**/dist', '**/*.test.ts', '**/*.spec.ts'],
    );
    for (const file of files) {
      const source = designConsumerSource(file, await readFile(file, 'utf8'));
      sources.set(source.fileName, source);
    }
  }
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true,
    types: [],
    paths: {
      '@ai-usage/design-system': [path.join(design, 'index.ts')],
      '@ai-usage/design-system/svelte': [path.join(design, 'svelte.ts')],
    },
  };
  return ts.createProgram([...sources.keys()], options, {
    ...ts.createCompilerHost(options),
    fileExists: (file) => sources.has(file),
    getSourceFile: (file) => sources.get(file),
  });
};

const hasFlag = (flags: number, flag: number) => {
  // biome-ignore lint/suspicious/noBitwiseOperators: TypeScript combines node and symbol flags in bit masks.
  return (flags & flag) !== 0;
};

const styleDeclarations = (program: ts.Program, components: string) => {
  const checker = program.getTypeChecker();
  const declarations = new Map<ts.Symbol, DesignExport>();
  for (const source of program.getSourceFiles()) {
    if (path.dirname(source.fileName) !== components) {
      continue;
    }
    const module = path.basename(source.fileName, '.ts');
    for (const statement of source.statements) {
      if (
        !(
          ts.isVariableStatement(statement) &&
          hasFlag(statement.declarationList.flags, ts.NodeFlags.Const) &&
          statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
        )
      ) {
        continue;
      }
      for (const declaration of statement.declarationList.declarations) {
        const symbol = checker.getSymbolAtLocation(declaration.name);
        if (symbol) {
          declarations.set(symbol, { module, name: symbol.name });
        }
      }
    }
  }
  return declarations;
};

// Include references within a component, but never the declaration itself.
const styleReference = (node: ts.Node): ts.Node | undefined => {
  if (ts.isPropertyAccessExpression(node)) {
    return node.name;
  }
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression;
  }
  if (ts.isIdentifier(node) && !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)) {
    return node;
  }
};

const referencedStyleSymbol = (node: ts.Node, checker: ts.TypeChecker) => {
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && !node.dotDotDotToken) {
    const key = node.propertyName ?? node.name;
    if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) {
      return checker.getTypeAtLocation(node.parent).getProperty(key.text);
    }
  }
  const reference = styleReference(node);
  if (!reference) {
    return;
  }
  if (ts.isShorthandPropertyAssignment(reference.parent)) {
    return checker.getShorthandAssignmentValueSymbol(reference.parent);
  }
  return checker.getSymbolAtLocation(reference);
};

export const unconsumedDesignExports = async (root: string): Promise<DesignExport[]> => {
  const design = path.resolve(root, 'packages/design-system/src');
  const components = path.join(design, 'components');
  const program = await designProgram(root, design);
  const checker = program.getTypeChecker();
  const unused = styleDeclarations(program, components);
  const consume = (symbol: ts.Symbol | undefined) => {
    if (!symbol) {
      return;
    }
    if (hasFlag(symbol.flags, ts.SymbolFlags.Alias)) {
      unused.delete(checker.getAliasedSymbol(symbol));
    } else {
      unused.delete(symbol);
    }
  };
  for (const source of program.getSourceFiles()) {
    // Entry points sometimes import a symbol and then export it in a separate statement.
    if (
      path.dirname(source.fileName) === design &&
      ['svelte.ts', 'index.ts', 'solid.ts'].includes(path.basename(source.fileName))
    ) {
      continue;
    }
    const visit = (node: ts.Node): void => {
      if (ts.isExportDeclaration(node) || ts.isImportDeclaration(node) || ts.isTypeNode(node)) {
        return;
      }
      consume(referencedStyleSymbol(node, checker));
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...unused.values()].sort(
    (left, right) => left.module.localeCompare(right.module) || left.name.localeCompare(right.name),
  );
};

if (import.meta.main) {
  const current = await unconsumedDesignExports(process.cwd());
  if (current.length > 0) {
    console.error('These design-system exports have no consumer. Consume them, make them internal, or delete them.');
    for (const entry of current) {
      console.error(`${entry.module}::${entry.name}`);
    }
    process.exitCode = 1;
  } else {
    console.log('Unconsumed design exports: 0.');
  }
}
