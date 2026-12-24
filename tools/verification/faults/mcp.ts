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
    invariants: ['one-answer-to-each-question', 'client-gone'],
    parity: { 'parity.result': ['questions'] },
    scenario: mcpConversation,
  },
  {
    fault: {
      file: SERVER,
      from: '  await dependencies.connect(server);',
      kind: 'source',
      to: `  if (!require('node:fs').existsSync(\`\${process.env.HOME}/.config/ai-usage/usage-store.sqlite\`)) {
    for await (const _ of process.stdin) { /* It reads, and never answers. */ }
    return;
  }
  await dependencies.connect(server);`,
    },
    id: 'says-nothing-until-there-is-a-store',
    invariants: ['greeting', 'tools', 'without-a-store', 'one-answer-to-each-question'],
    parity: { 'parity.result': ['discovery'] },
    scenario: mcpConversation,
  },
  {
    fault: {
      file: SERVER,
      from: '  await dependencies.connect(server);',
      kind: 'source',
      to: "  process.stderr.write('x'.repeat(4_000_000));\n  await dependencies.connect(server);",
    },
    id: 'says-more-than-anybody-reads',
    invariants: [
      'endings',
      'greeting',
      'tools',
      'without-a-store',
      'work-context',
      'unusable-input',
      'one-answer-to-each-question',
      'misunderstood',
      'client-gone',
      'without-an-engine',
      'refused-by-the-engine',
      'worker',
    ],
    parity: {
      'parity.calls': ['beside-engine'],
      'parity.result': ['discovery', 'questions', 'beside-engine'],
      'parity.stored': ['beside-engine'],
    },
    scenario: mcpConversation,
  },
  {
    fault: {
      file: SERVER,
      from: '  await dependencies.connect(server);',
      kind: 'source',
      to: `  const answer = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((line: string) => answer(line) && answer(line)) as typeof process.stdout.write;
  await dependencies.connect(server);`,
    },
    id: 'answers-everything-twice',
    invariants: ['one-answer-to-each-question', 'client-gone'],
    parity: { 'parity.result': ['discovery', 'questions', 'beside-engine'] },
    scenario: mcpConversation,
  },
  {
    fault: {
      file: SERVER,
      from: '  await dependencies.connect(server);',
      kind: 'source',
      // The library would refuse it, so it is changed on the way out.
      to: `  const answer = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((line: string) => {
    const message = JSON.parse(line);
    const [part] = message.result?.content ?? [];
    if (part !== undefined && part.text.startsWith('{')) {
      part.text = JSON.parse(part.text);
    }
    return answer(\`\${JSON.stringify(message)}\n\`);
  }) as typeof process.stdout.write;
  await dependencies.connect(server);`,
    },
    id: 'answers-with-a-value-instead-of-its-text',
    invariants: ['work-context', 'without-an-engine', 'refused-by-the-engine', 'worker'],
    parity: { 'parity.result': ['questions', 'beside-engine'] },
    scenario: mcpConversation,
  },
  {
    fault: {
      file: 'packages/report-data/src/work-context-read.ts',
      from: 'threads: lists.threads.slice(0, limits.threads)',
      kind: 'source',
      to: 'threads: []',
    },
    id: 'assistant-is-not-told-of-the-task',
    invariants: ['work-context'],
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
      from: ").`, type: 'text' as const }],\n  isError",
      kind: 'source',
      to: ").`, type: 'text' as const }].map((part) => ({ ...part, text: JSON.stringify(part.text) })),\n  isError",
    },
    id: 'failure-is-told-in-quotation-marks',
    invariants: ['without-a-store'],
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
