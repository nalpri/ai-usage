import { CLAUDE_FINDINGS, CLAUDE_REVIEW_MS, PRIVATE_DIAGNOSTIC } from './said';

/**
 * A Claude Code that is signed in and makes one review. It ends with a code of its own when it was not told to only read,
 * to leave every setting of the operator aside, or under which id.
 */

const args = process.argv.slice(3);
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** What an engine has to find in the help before it asks for a review. */
const OPTIONS = [
  '  --allowedTools, --allowed-tools <tools...>',
  '  --disallowedTools, --disallowed-tools <tools...>',
  '  --effort <level>',
  '  --model <model>',
  '  --output-format <format>',
  '  --permission-mode <mode>',
  '  -p, --print',
  '  --safe-mode',
  '  --session-id <uuid>',
  '  --setting-sources <sources>',
  '  --strict-mcp-config',
  '  --tools <tools...>',
  '  --verbose',
];

const say = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};
const valueAfter = (option: string): string | undefined =>
  args.includes(option) ? args[args.indexOf(option) + 1] : undefined;

const review = async (): Promise<number> => {
  if (valueAfter('--permission-mode') !== 'plan' || args.includes('--dangerously-skip-permissions')) {
    return 7;
  }
  if (valueAfter('--setting-sources') !== '' || !args.includes('--safe-mode')) {
    return 6;
  }
  if (args.slice(args.indexOf('--tools') + 1, args.indexOf('--strict-mcp-config')).join(',') !== 'Read,Grep,Glob') {
    return 5;
  }
  const sessionId = valueAfter('--session-id') ?? '';
  if (!SESSION_ID.test(sessionId)) {
    return 4;
  }
  say({ session_id: sessionId, subtype: 'init', tools: ['Read', 'Grep', 'Glob'], type: 'system' });
  await new Promise((resolve) => setTimeout(resolve, CLAUDE_REVIEW_MS));
  say({
    duration_ms: CLAUDE_REVIEW_MS,
    is_error: false,
    num_turns: 2,
    result: CLAUDE_FINDINGS,
    session_id: sessionId,
    subtype: 'success',
    type: 'result',
  });
  return 0;
};

process.stderr.write(PRIVATE_DIAGNOSTIC);
switch (args.join(' ')) {
  case '--version':
  case '-v':
    process.stdout.write('2.1.306 (Claude Code)\n');
    break;
  case '--help':
    process.stdout.write(`${OPTIONS.join('\n')}\n`);
    break;
  default:
    if (args[0] === 'auth' && args[1] === 'status') {
      say({ authMethod: 'claude.ai', loggedIn: true });
    } else {
      process.exitCode = args[0] === '-p' ? await review() : 1;
    }
}
