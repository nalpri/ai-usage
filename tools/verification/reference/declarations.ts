import { readFile } from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { byCodeUnit } from '../digest';
import { VerificationRefusal } from '../refusal';

/**
 * What the product declares, read from its source without running it. Each reader understands one way of
 * declaring and refuses any other: a declaration the inventory cannot read must not look like an absent one.
 */
export const unreadable = (file: string, problem: string): VerificationRefusal =>
  new VerificationRefusal('inventory.unreadable-declaration', `${file} ${problem}.`);

export const parseSource = async (directory: string, file: string): Promise<ts.SourceFile> =>
  ts.createSourceFile(file, await readFile(path.join(directory, file), 'utf8'), ts.ScriptTarget.Latest, true);

const literalText = (node: ts.TypeNode | undefined): string | undefined =>
  node !== undefined && ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal) ? node.literal.text : undefined;

/** The string literals `property` takes across the members of a declared union, intersections included. */
export const unionLiterals = (source: ts.SourceFile, typeName: string, property: string): string[] => {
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

export const registeredTools = (source: ts.SourceFile): string[] => {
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

const EQUALITY = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken]);

const INEQUALITY = new Set([ts.SyntaxKind.ExclamationEqualsEqualsToken]);

const topLevelInitializer = (source: ts.SourceFile, name: string): ts.Expression | undefined =>
  source.statements
    .filter(ts.isVariableStatement)
    .flatMap(({ declarationList }) => [...declarationList.declarations])
    .find((declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === name)?.initializer;

/** The HTTP methods `scope` compares `request.method` with, under one of `operators`. */
const comparedMethods = (scope: ts.Node, operators: ReadonlySet<ts.SyntaxKind> = EQUALITY): string[] => {
  const methods = new Set<string>();
  visitNodes(scope, (node) => {
    if (ts.isBinaryExpression(node) && node.left.getText() === 'request.method' && ts.isStringLiteral(node.right)) {
      if (!operators.has(node.operatorToken.kind)) {
        throw unreadable(node.getSourceFile().fileName, `tells methods apart with ${node.getText()}`);
      }
      methods.add(node.right.text);
    }
  });
  return [...methods].sort(byCodeUnit);
};

const PATTERN_SEGMENT = '([^/]+)';
const PLAIN_PATH = /^(?:\/(?:[\w.-]+|\{\}))+$/;

/** `/^\/v1\/commands\/([^/]+)$/` as `/v1/commands/{}`. Any other construct is refused rather than approximated. */
const pathOfPattern = (source: ts.SourceFile, pattern: string): string => {
  const body = pattern.slice(1, pattern.lastIndexOf('/')).replaceAll('\\/', '/').replaceAll(PATTERN_SEGMENT, '{}');
  const candidate = body.startsWith('^') && body.endsWith('$') ? body.slice(1, -1) : '';
  if (!PLAIN_PATH.test(candidate)) {
    throw unreadable(source.fileName, `dispatches on the pattern ${pattern}, which the inventory cannot read`);
  }
  return candidate;
};

interface DispatchBranch {
  readonly path: string;
  readonly statement: ts.IfStatement;
}

const enclosingIf = (condition: ts.Node): ts.IfStatement | undefined =>
  ts.isIfStatement(condition.parent) && condition.parent.expression === condition ? condition.parent : undefined;

/** `const match = PATTERN.exec(pathname); if (match) {…}` */
const patternBranch = (source: ts.SourceFile, call: ts.CallExpression): DispatchBranch | undefined => {
  const { expression, parent } = call;
  if (
    !(
      ts.isPropertyAccessExpression(expression) &&
      expression.name.text === 'exec' &&
      ts.isIdentifier(expression.expression) &&
      ts.isVariableDeclaration(parent) &&
      ts.isIdentifier(parent.name)
    )
  ) {
    return;
  }
  const pattern = topLevelInitializer(source, expression.expression.text);
  const { text: matchName } = parent.name;
  let statement: ts.IfStatement | undefined;
  visitNodes(source, (node) => {
    if (ts.isIdentifier(node) && node.text === matchName) {
      statement ??= enclosingIf(node);
    }
  });
  return pattern !== undefined && ts.isRegularExpressionLiteral(pattern) && statement !== undefined
    ? { path: pathOfPattern(source, pattern.text), statement }
    : undefined;
};

const dispatchBranch = (source: ts.SourceFile, use: ts.Identifier): DispatchBranch | undefined => {
  const { parent } = use;
  if (ts.isCallExpression(parent)) {
    return patternBranch(source, parent);
  }
  if (
    !(
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
      ts.isStringLiteral(parent.right)
    )
  ) {
    return;
  }
  const statement = enclosingIf(parent);
  return statement === undefined ? undefined : { path: parent.right.text, statement };
};

/**
 * The control listener dispatches by hand on `pathname`. Every use of that name must be a branch this function
 * can read, so a new way of routing stops the inventory instead of hiding an endpoint from it.
 */
export const listenerEndpoints = (source: ts.SourceFile): string[] => {
  const endpoints: string[] = [];
  visitNodes(source, (node) => {
    if (!(ts.isIdentifier(node) && node.text === 'pathname') || ts.isBindingElement(node.parent)) {
      return;
    }
    const branch = dispatchBranch(source, node);
    // Every branch refuses all methods but one: `!== 'GET'` names an accepted method, `===` could name a refused one.
    const methods = branch === undefined ? [] : comparedMethods(branch.statement.thenStatement, INEQUALITY);
    if (branch === undefined || methods.length === 0) {
      throw unreadable(source.fileName, 'dispatches on `pathname` in a way the inventory cannot read');
    }
    endpoints.push(...methods.map((method) => `${method} ${branch.path}`));
  });
  return endpoints;
};

/** The handlers SvelteKit runs around every request, outermost first. Any of them can answer in place of a route. */
export const requestHandlers = (source: ts.SourceFile): string[] => {
  const handle = topLevelInitializer(source, 'handle');
  if (handle === undefined || !ts.isCallExpression(handle) || handle.expression.getText() !== 'sequence') {
    throw unreadable(source.fileName, 'does not declare `handle` as a sequence');
  }
  return handle.arguments.map((argument) => {
    if (!ts.isIdentifier(argument)) {
      throw unreadable(source.fileName, 'composes `handle` from an anonymous handler');
    }
    return argument.text;
  });
};

const constantText = (source: ts.SourceFile, node: ts.Expression): string | undefined => {
  const value = ts.isIdentifier(node) ? topLevelInitializer(source, node.text) : node;
  return value !== undefined && ts.isStringLiteral(value) ? value.text : undefined;
};

/** Reads the path of the request being served, as opposed to a link or a parsed host. */
const readsRequestPath = (scope: ts.Node): boolean => {
  let found = false;
  visitNodes(scope, (node) => {
    found ||= ts.isNewExpression(node) && node.getText() === 'new URL(request.url)';
  });
  return found;
};

interface InterceptedPath {
  readonly methods: readonly string[];
  readonly path: string;
}

/** Paths a server module compares the request with outside the route tree, with the methods it tells apart. */
export const interceptedPaths = (source: ts.SourceFile): InterceptedPath[] =>
  source.statements.filter(readsRequestPath).flatMap((statement) => {
    const paths = new Set<string>();
    visitNodes(statement, (node) => {
      if (
        ts.isBinaryExpression(node) &&
        EQUALITY.has(node.operatorToken.kind) &&
        ts.isIdentifier(node.left) &&
        node.left.text === 'pathname'
      ) {
        const compared = constantText(source, node.right);
        if (compared === undefined) {
          throw unreadable(source.fileName, 'compares the request path with something other than a constant');
        }
        paths.add(compared);
      }
    });
    return [...paths].map((intercepted) => ({ methods: comparedMethods(statement), path: intercepted }));
  });

export const exportedNames = (source: ts.SourceFile): string[] =>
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

/** The name of the top-level declaration `node` sits in. */
const declarationAround = (node: ts.Node): string => {
  let statement = node;
  while (!ts.isSourceFile(statement.parent)) {
    statement = statement.parent;
  }
  const [declaration] = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [];
  const name = ts.isFunctionDeclaration(statement) ? statement.name : declaration?.name;
  return name !== undefined && ts.isIdentifier(name) ? name.text : 'module';
};

const BLANKS = /\s+/g;

/**
 * Every place a server module takes the path out of a URL, by the top-level declaration it sits in, with how often it
 * does. The readers above understand some of them; this one misses none, so code that starts looking at paths shows up
 * as drift even when no other rule can tell what it does with them.
 */
export const pathReadings = (source: ts.SourceFile): ReadonlyMap<string, number> => {
  const readings = new Map<string, number>();
  visitNodes(source, (node) => {
    const isAccess = ts.isPropertyAccessExpression(node) && node.name.text === 'pathname';
    const isBinding = ts.isBindingElement(node) && (node.propertyName ?? node.name).getText() === 'pathname';
    if (isAccess || isBinding) {
      const text = (isBinding ? node.parent.parent : node).getText().replaceAll(BLANKS, ' ');
      const reading = `${declarationAround(node)}: ${text}`;
      readings.set(reading, (readings.get(reading) ?? 0) + 1);
    }
  });
  return readings;
};
