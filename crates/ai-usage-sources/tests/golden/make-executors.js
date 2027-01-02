/**
 * What the TypeScript application observes of clients that behave in every way, for `../executors.rs`, and what it finds
 * out when it only asks who is signed in to Claude Code, how somebody is signed in to Codex, or which account that is. The
 * clients are the stand-in of `../clients`, which does what a case says. `docs/development.md` has the command.
 *
 * Each case runs in processes of its own, whose variables lead to nothing else: no installed client can be started.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');

if (process.argv[2] === 'account') {
  const { probeClaudeAccount } = await import(
    path.join(root, 'packages/local-collectors/src/executor-observations.ts')
  );
  console.log(JSON.stringify(await probeClaudeAccount({})));
  process.exit(0);
}
if (process.argv[2] === 'codex-sign-in') {
  const { probeCodexAuth } = await import(path.join(root, 'packages/local-collectors/src/executor-observations.ts'));
  const { authMethod, authState, evidence } = await probeCodexAuth({});
  console.log(JSON.stringify({ authMethod, authState, evidence }));
  process.exit(0);
}
if (process.argv[2] === 'codex-account') {
  const { probeCodexAccount } = await import(
    path.join(root, 'packages/local-collectors/src/codex-app-server-client.ts')
  );
  try {
    const { accountFingerprint, authMethod, authState, evidence } = await probeCodexAccount({});
    console.log(JSON.stringify({ accountFingerprint, authMethod, authState, evidence }));
  } catch {
    // A start only learns that the account is not known.
    console.log('null');
  }
  process.exit(0);
}
if (process.argv[2] === 'observe') {
  const { observeExecutors } = await import(path.join(root, 'packages/local-collectors/src/executor-observations.ts'));
  try {
    const observations = await observeExecutors({ machineId: 'machine-one' });
    console.log(JSON.stringify(observations.map(({ observedAt, ...observation }) => observation)));
  } catch {
    // It says no more: one of them is not to be stored.
    console.log('null');
  }
  process.exit(0);
}

const say = (value) => `say '${JSON.stringify(value)}'`;
const account = (value) =>
  `ask; ${say({ id: 1, result: {} })}; ask\nask; ${say({ id: 2, result: { account: value } })}`;
const PERSON = { type: 'chatgpt', email: ' Person@Example.test', planType: 'pro' };
const LIMITS = { accountId: 'account-secret', rateLimits: { primary: { usedPercent: 20 } } };
const answered = (person, limits) => `${account(person)}\nask; ${say({ id: 3, result: limits })}; ask`;
const HANGS = 'arrive; stay';
/** More than anybody reads of an answer. */
const TOO_MUCH = 'head -c 70000 /dev/zero | tr "\\0" "x"';
const FOR_EVER = 'while :; do printf "%1000s" x; done';
const signedIn = (more) =>
  say({ loggedIn: true, authMethod: 'claude.ai', email: 'person@example.test', orgId: 'org-secret', ...more });

/** What the clients do that answer as they should. */
const GOOD = {
  'claude --version': `say '2.1.300 (Claude Code)'`,
  'claude auth status': signedIn({}),
  'codex --version': `say 'codex-cli 0.164.0'`,
  'codex login status': `say 'Logged in using ChatGPT' >&2`,
  'codex app-server --stdio': answered(PERSON, LIMITS),
};
const BOTH = ['claude', 'codex'];

const CASES = [
  { name: 'signed in' },
  {
    name: 'signed in to other accounts',
    does: {
      'claude auth status': signedIn({ email: ' PERSON@example.test ', orgId: 'org-2' }),
      'codex app-server --stdio': answered(PERSON, { accountId: 'account-2' }),
    },
  },
  {
    name: 'signed out',
    does: {
      'claude auth status': `${say({ loggedIn: false, authMethod: 'none', email: 'person@example.test' })}; exit 1`,
      'codex login status': `say 'Not logged in' >&2; exit 1`,
    },
  },
  {
    name: 'signed out as the app server says',
    does: { 'claude auth status': `${signedIn({})}; exit 1`, 'codex app-server --stdio': `${account(null)}; ask` },
  },
  {
    name: 'accounts without a name',
    does: {
      'claude auth status': signedIn({ authMethod: ' api key ', email: ' ', orgId: 7 }),
      'codex app-server --stdio': answered(PERSON, null),
    },
  },
  {
    name: 'an address alone',
    does: {
      'claude auth status': signedIn({ orgId: null }),
      'codex app-server --stdio': answered({ type: 'chatgpt' }, LIMITS),
    },
  },
  {
    name: 'signed in with a key',
    does: {
      'claude auth status': signedIn({ authMethod: 'été' }),
      'codex app-server --stdio': `${account({ type: 'apiKey' })}; ask`,
    },
  },
  {
    name: 'signed in in a way of its own',
    does: {
      'claude auth status': signedIn({ authMethod: `${'long '.repeat(20)}` }),
      'codex app-server --stdio': `${account({ type: 'amazonBedrock' })}; ask`,
    },
  },
  {
    name: 'an older client, and one without a version',
    does: {
      'claude auth status': `say "error: unknown command 'auth' for person@example.test"; exit 1`,
      'codex --version': `say 'codex-cli secret'`,
    },
  },
  {
    name: 'no JSON',
    does: {
      'claude auth status': `say '{'`,
      'codex app-server --stdio': `ask; say 'Welcome, person@example.test'; ask`,
    },
  },
  {
    name: 'other JSON',
    does: {
      'claude auth status': say({ loggedIn: 'true', email: 'person@example.test' }),
      'codex app-server --stdio': `${account('person@example.test')}; ask`,
    },
  },
  {
    name: 'JSON of another kind',
    does: {
      'claude auth status': `${say([{ loggedIn: true }])}; exit 2`,
      'codex app-server --stdio': `${account([PERSON])}; ask`,
    },
  },
  {
    name: 'a byte order mark',
    does: {
      'claude --version': `printf '\\357\\273\\2772.1\\n'`,
      'claude auth status': `printf '\\357\\273\\277'; ${signedIn({})}`,
    },
  },
  {
    name: 'an app server that refuses',
    does: {
      'codex app-server --stdio': `${account(PERSON)}\nask; ${say({ id: 3, error: { message: 'secret' } })}; ask`,
    },
  },
  {
    name: 'an app server that asks and tells',
    does: {
      'codex app-server --stdio': `${say({ method: 'told' })}; ${say({ id: 1, method: 'approve' })}\nask; ${answered(PERSON, LIMITS)}`,
    },
  },
  { name: 'an app server that ends', does: { 'codex app-server --stdio': 'ask; exit 1' } },
  {
    name: 'Codex signed in with a key',
    does: { 'codex login status': `say 'Logged in using an API key - sk-secret' >&2` },
  },
  {
    name: 'Codex signed in with tokens, as its output says',
    does: { 'codex login status': `say 'LOGGED IN with a Personal Access Token'; say 'ChatGPT, or an api key' >&2` },
  },
  {
    name: 'Codex signed in with another token',
    does: { 'codex login status': `say 'Using an access token of ChatGPT'` },
  },
  {
    name: 'Codex signed in for a machine',
    does: { 'codex login status': `say 'Logged in'; say 'Workload identity, person@example.test' >&2` },
  },
  { name: 'Codex signed in at a cloud', does: { 'codex login status': `say 'aws ACCESS keys'` } },
  {
    name: 'Codex signed in in words of its own',
    does: { 'codex login status': `say 'Logged in as person@example.test'` },
  },
  { name: 'an app server that hangs', does: { 'codex app-server --stdio': `${account(PERSON)}; ${HANGS}` } },
  { name: 'no client', clients: [] },
  { name: 'Codex alone', clients: ['codex'] },
  { name: 'Claude Code alone', clients: ['claude'] },
  { name: 'versions that hang', does: { 'claude --version': HANGS, 'codex --version': HANGS } },
  { name: 'sign-ins that hang', does: { 'claude auth status': HANGS, 'codex login status': HANGS } },
  { name: 'versions that are too long', does: { 'claude --version': TOO_MUCH, 'codex --version': FOR_EVER } },
  { name: 'sign-ins that are too long', does: { 'claude auth status': FOR_EVER, 'codex login status': TOO_MUCH } },
  {
    name: 'errors without end',
    does: { 'claude --version': `say '2.1'; head -c 300000 /dev/zero >&2`, 'codex login status': `${TOO_MUCH} >&2` },
  },
  { name: 'versions that fail', does: { 'claude --version': `say '2.1'; exit 3`, 'codex --version': 'exit 1' } },
  { name: 'clients that are killed', does: { 'claude --version': 'kill -9 $$', 'codex login status': 'kill -9 $$' } },
  {
    name: 'a child that is left',
    does: { 'claude --version': `say '2.1'; leave_behind`, 'codex login status': 'leave_behind' },
  },
  { name: 'no text', does: { 'claude --version': `printf '2.1 \\377'`, 'claude auth status': `printf '\\377'` } },
  {
    name: 'versions in odd places',
    does: {
      'claude --version': `printf '\\n \\t\\n\\302\\240 v2.1.3-beta \\r\\n9.9\\n'`,
      'codex --version': `say '1.2' >&2`,
    },
  },
  {
    name: 'versions of odd shapes',
    does: { 'claude --version': `say '${'é'.repeat(300)} 1.2'`, 'codex --version': `say '1. 2 .3'; say 1.2` },
  },
  { name: 'a version with a control character', does: { 'claude --version': `printf '2.1\\t(x)'` } },
  { name: 'the same of the other client', does: { 'codex --version': `printf '2.1\\033[0m'` } },
  {
    name: 'clients that are taken away after the version',
    does: { 'claude --version': 'rm "$0"; say 2.1', 'codex --version': 'rm "$0"; say 1.2' },
  },
  { name: 'a client that is taken away after the sign-in', does: { 'codex login status': 'rm "$0"' } },
  {
    name: 'clients that a variable names',
    clients: ['claude', 'codex', 'other-claude', 'other-codex'],
    does: {
      'other-claude --version': 'say 3.0',
      'other-claude auth status': signedIn({}),
      'other-codex --version': 'say 4.0',
    },
    variables: { AI_USAGE_CLAUDE_EXECUTABLE: 'other-claude', AI_USAGE_CODEX_EXECUTABLE: '<root>/bin/other-codex' },
  },
  {
    name: 'clients that a variable names in a directory',
    variables: { AI_USAGE_CLAUDE_EXECUTABLE: 'bin/claude', AI_USAGE_CODEX_EXECUTABLE: './codex' },
  },
  {
    name: 'clients that a variable names and that are no programs',
    variables: { AI_USAGE_CLAUDE_EXECUTABLE: '<root>/home/behaviour', AI_USAGE_CODEX_EXECUTABLE: '<root>/bin/none' },
  },
  {
    name: 'clients that a variable names and that are gone',
    variables: { AI_USAGE_CLAUDE_EXECUTABLE: '<root>/bin/gone', AI_USAGE_CODEX_EXECUTABLE: 'gone' },
  },
  {
    name: 'clients that a variable leaves without a name',
    variables: { AI_USAGE_CLAUDE_EXECUTABLE: '', AI_USAGE_CODEX_EXECUTABLE: 'é'.repeat(300) },
  },
  {
    name: 'homes and secrets',
    does: Object.fromEntries(
      Object.entries(GOOD).map(([call, does]) => [call, `env | grep SEEN | sort >> "$HOME/calls"; ${does}`]),
    ),
    variables: {
      ANTHROPIC_API_KEY: 'SEEN',
      CLAUDE_CONFIG_DIR: '<root>/SEEN/claude',
      CODEX_HOME: '<root>/SEEN/codex',
      LANG: 'SEEN',
      OPENAI_API_KEY: 'SEEN',
      XDG_DATA_HOME: '<root>/SEEN',
    },
  },
  {
    name: 'homes without a name',
    does: Object.fromEntries(
      Object.entries(GOOD).map(([call, does]) => [
        call,
        `echo "\${CLAUDE_CONFIG_DIR-no home} \${CODEX_HOME-no home}" >> "$HOME/calls"; ${does}`,
      ]),
    ),
    variables: { CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' },
  },
  { name: 'clients that are being installed', files: { claude: 'empty', codex: 'cut-off' } },
  { name: 'files that are no programs', files: { claude: 'words', codex: 'lost-interpreter' } },
  { name: 'a path that is spelled oddly', variables: { PATH: '<root>/none:<root>//bin/' } },
];

const files = path.resolve(import.meta.dir, '../clients');
const tools = `PATH='${process.env.PATH}'\n`;

/** What one of the questions above finds out in a place of its own, and what the clients were asked for it. */
const foundOut = async (question, { behaviour, clients, files: broken = {}, variables }) => {
  const place = await realpath(await mkdtemp(path.join(tmpdir(), 'executors-')));
  try {
    await Promise.all(['bin', 'home'].map((directory) => mkdir(path.join(place, directory))));
    await Promise.all(
      clients.map((name) => symlink(path.join(files, broken[name] ?? 'client'), path.join(place, 'bin', name))),
    );
    await writeFile(path.join(place, 'home/behaviour'), behaviour);
    await writeFile(path.join(place, 'home/tools'), tools);
    const placed = Object.entries(variables).map(([name, value]) => [name, value.replaceAll('<root>', place)]);
    const child = Bun.spawn([process.execPath, '--no-env-file', import.meta.path, question], {
      cwd: place,
      env: { HOME: path.join(place, 'home'), PATH: path.join(place, 'bin'), ...Object.fromEntries(placed) },
      stdout: 'pipe',
    });
    const found = JSON.parse((await new Response(child.stdout).text()).replaceAll(place, '<root>'));
    const calls = await readFile(path.join(place, 'home/calls'), 'utf8').catch(() => '');
    return { calls: calls.replaceAll(place, '<root>').split('\n').slice(0, -1), found };
  } finally {
    // What a client left behind ends with its home.
    await rm(place, { force: true, recursive: true });
  }
};

const cases = CASES.map(({ clients = BOTH, does = {}, files: broken, name, variables = {} }) => {
  const arms = Object.entries({ ...GOOD, 'other-codex login status': 'exit 1', ...does });
  const behaviour = [
    'does="$(basename "$0") $*"',
    'printf "%s\\n" "$does" >> "$HOME/calls"',
    'case "$does" in',
    ...arms.map(([call, commands]) => `'${call}') ${commands} ;;`),
    'esac',
    '',
  ].join('\n');
  return { behaviour, clients, files: broken, name, variables };
});
// One question after the other: a machine that is too busy would make a client miss its time.
const observed = await Promise.all(cases.map((given) => foundOut('observe', given)));
const asked = await Promise.all(cases.map((given) => foundOut('account', given)));
const codexSignIns = await Promise.all(cases.map((given) => foundOut('codex-sign-in', given)));
const codexAccounts = await Promise.all(cases.map((given) => foundOut('codex-account', given)));
const lines = cases.map((given, index) =>
  JSON.stringify({
    ...given,
    calls: observed[index].calls,
    observations: observed[index].found,
    account: { ...asked[index].found, calls: asked[index].calls },
    codexSignIn: codexSignIns[index],
    codexAccount: codexAccounts[index],
  }),
);
await Bun.write(path.join(import.meta.dir, 'executors.json'), `[\n${lines.join(',\n')}\n]\n`);
