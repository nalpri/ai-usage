import { mcpConversation } from '../scenarios/mcp-conversation';
import type { Mutation } from './mutation';

const ADAPTER = 'packages/mcp-adapter/src/index.ts';
const TOOL_INPUT = 'packages/mcp-adapter/src/tool-input.ts';
const SERVER = 'apps/mcp/src/main.ts';

/** What a port of the tool server could do wrong and still answer every question. */
export const MCP_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: TOOL_INPUT,
      from: "Schema.toJsonSchemaDocument(schema, { onExcessProperty: 'error' })",
      kind: 'source',
      to: "Schema.toJsonSchemaDocument(schema, { onExcessProperty: 'ignore' })",
    },
    id: 'undeclared-field-is-not-announced',
    invariants: ['tools'],
    parity: { 'parity.result': ['discovery'] },
    scenario: mcpConversation,
  },
  {
    fault: {
      file: SERVER,
      from: 'recursionGuard: DELEGATION_DEPTH_ENVIRONMENT_KEY in dependencies.environment,',
      kind: 'source',
      to: 'recursionGuard: DELEGATION_DEPTH_ENVIRONMENT_KEY === undefined,',
    },
    id: 'worker-may-delegate',
    invariants: ['worker'],
    parity: {
      'parity.calls': ['beside-engine'],
      'parity.result': ['beside-engine'],
      'parity.stored': ['beside-engine'],
    },
    scenario: mcpConversation,
  },
  {
    fault: {
      file: SERVER,
      from: '  await dependencies.connect(server);',
      kind: 'source',
      to: "  process.stdout.write('ready\\n');\n  await dependencies.connect(server);",
    },
    id: 'greets-on-the-answer-stream',
    invariants: ['nothing-but-messages', 'client-gone'],
    parity: { 'parity.result': ['discovery', 'questions', 'beside-engine'] },
    scenario: mcpConversation,
  },
  {
    fault: {
      file: SERVER,
      from: '  await dependencies.connect(server);',
      kind: 'source',
      // Slow enough for its client to be gone first.
      to: `  const answer = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((line: string) => {
    setTimeout(answer, 50, line);
    return true;
  }) as typeof process.stdout.write;
  process.stdin.on('end', () => process.exit(0));
  await dependencies.connect(server);`,
    },
    id: 'leaves-with-its-client',
    invariants: ['client-gone'],
    parity: { 'parity.result': ['questions'] },
    scenario: mcpConversation,
  },
  {
    fault: { file: ADAPTER, from: 'maxToolInputElements: 64,', kind: 'source', to: 'maxToolInputElements: 1024,' },
    id: 'reads-an-input-of-any-size',
    invariants: ['unusable-input'],
    parity: { 'parity.result': ['questions'] },
    scenario: mcpConversation,
  },
  {
    fault: {
      file: ADAPTER,
      from: 'isError: true,',
      kind: 'source',
      to: 'isError: false,',
    },
    id: 'failure-reads-as-an-answer',
    invariants: ['unusable-input'],
    parity: { 'parity.result': ['discovery', 'questions'] },
    scenario: mcpConversation,
  },
  {
    fault: {
      file: ADAPTER,
      from: 'Pass exactly one of checkoutPath',
      kind: 'source',
      to: 'Pass at least one of checkoutPath',
    },
    id: 'tool-is-described-otherwise',
    invariants: [],
    parity: { 'parity.result': ['discovery'] },
    scenario: mcpConversation,
  },
];
