import { createRequire } from 'node:module';
import ts from 'typescript';

// The design system owns the installed Svelte compiler. Resolve from its entry point
// so these tools also work when invoked in a temporary workspace.
const requireDesign = createRequire(Bun.resolveSync('@ai-usage/design-system/svelte', import.meta.dir));
const { parse, compile }: typeof import('svelte/compiler') = requireDesign('svelte/compiler');

/** Keep both scripts and executable template calls in source order, preserving diagnostic lines. */
const scriptText = (file: string, text: string): string => {
  const { instance, module, fragment } = parse(text, { filename: file, modern: true });
  const spans: { start: number; end: number }[] = [];
  // Svelte attaches source offsets to ESTree nodes, including their script programs.
  const collect = (node: unknown): void => {
    if (!node || typeof node !== 'object') {
      return;
    }
    if (
      'type' in node &&
      (node.type === 'Program' || node.type === 'ImportExpression' || node.type === 'CallExpression')
    ) {
      if (!('start' in node && typeof node.start === 'number' && 'end' in node && typeof node.end === 'number')) {
        throw new Error(`Missing Svelte expression offsets in ${file}`);
      }
      spans.push({ start: node.start, end: node.end });
      return; // TypeScript visits nested calls in the same span.
    }
    for (const child of Object.values(node)) {
      collect(child);
    }
  };
  collect(instance?.content);
  collect(module?.content);
  collect(fragment);
  let code = '';
  let offset = 0;
  for (const { start, end } of spans.sort((a, b) => a.start - b.start)) {
    const separator = text.slice(offset, start).replace(/[^\n]/g, '');
    code += `${separator}${text.slice(start, end)};`;
    offset = end;
  }
  return code;
};

export const moduleSource = (file: string, text: string): ts.SourceFile => {
  if (file.endsWith('.svelte')) {
    return ts.createSourceFile(`${file}.__script.ts`, scriptText(file, text), ts.ScriptTarget.Latest, true);
  }
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
};

// Compile templates for symbol resolution so markup and script references use the same scope.
export const designConsumerSource = (file: string, text: string): ts.SourceFile => {
  if (!file.endsWith('.svelte')) {
    return moduleSource(file, text);
  }
  const { js } = compile(text, { filename: file, generate: 'client' });
  return ts.createSourceFile(`${file}.__script.ts`, js.code, ts.ScriptTarget.Latest, true);
};
