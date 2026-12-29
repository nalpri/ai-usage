/**
 * Writes `reviews.json`: what the TypeScript launchers of a review ask of Git and of a stand-in for both clients, and how
 * they say that it ended: `bun crates/ai-usage-sources/tests/golden/make-reviews.js`.
 *
 * Nothing but Git and the stand-in is started, each time in a temporary home.
 */
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const reference = (name) =>
  import(join(resolve(import.meta.dir, '../../../..'), 'packages/local-collectors/src', name));
const { ClaudeReviewLaunchError, launchClaudeReview } = await reference('claude-review-launcher');
const { prepareReviewScope } = await reference('claude-review-scope');
const { codexAccountFingerprint } = await reference('codex-app-server-client');
const { CodexReviewLaunchError, launchCodexReview } = await reference('codex-review-launcher');
const { freezeDelegationScope, readDelegationCheckoutFacts, resolveDelegationCheckout } =
  await reference('delegation-checkout');

// Supply loose objects and a v2 index directly. No Git command creates or changes a repository.
const files = {};
const file = (name, data) => {
  files[name] = Buffer.from(data).toString('hex');
};
const hash = (data) => createHash('sha1').update(data).digest();
const object = (type, content) => {
  const data = Buffer.concat([Buffer.from(`${type} ${content.length}\0`), content]);
  const id = hash(data).toString('hex');
  if (type !== 'blob' || content.toString() !== 'missing') {
    file(`.git/objects/${id.slice(0, 2)}/${id.slice(2)}`, deflateSync(data));
  }
  return id;
};
const who = 'Fixture <fixture@example.invalid> 1700000000 +0000';
const workingTree = { 'a.txt': 'one\ntwo\n', 'odd\nname': 'data\n' };
const commit = (entries, ...parents) => {
  const tree = [];
  const index = [Buffer.from('DIRC\0\0\0\u0002\0\0\0', 'binary'), Buffer.from([Object.keys(entries).length])];
  for (const [path, text] of Object.entries(entries)) {
    if (entries === workingTree) {
      file(path, text);
    }
    const blob = Buffer.from(object('blob', Buffer.from(text)), 'hex');
    tree.push(Buffer.from(`100644 ${path}\0`), blob);
    const header = Buffer.alloc(62);
    header.writeUInt32BE(0o10_0644, 24);
    header.writeUInt32BE(Buffer.byteLength(text), 36);
    blob.copy(header, 40);
    header.writeUInt16BE(Buffer.byteLength(path), 60);
    index.push(header, Buffer.from(path), Buffer.alloc(8 - ((62 + Buffer.byteLength(path)) % 8)));
  }
  const data = Buffer.concat(index);
  if (entries === workingTree) {
    file('.git/index', Buffer.concat([data, hash(data)]));
  }
  const treeId = object('tree', Buffer.concat(tree));
  return object(
    'commit',
    Buffer.from(
      `tree ${treeId}\n${parents.map((parent) => `parent ${parent}\n`).join('')}author ${who}\ncommitter ${who}\n\nFixture\n`,
    ),
  );
};
const base = commit({ 'a.txt': 'one\n' });
const head = commit(workingTree, base);
file('.git/HEAD', 'ref: refs/heads/main\n');
file('.git/refs/heads/main', `${head}\n`);
file(
  '.git/config',
  '[core]\nrepositoryformatversion = 0\nbare = false\n[user]\nemail = author@example.invalid\n[remote "origin"]\nurl = git@github.com:Example/Fixture.git\n',
);
const revisions = {
  merge: commit({ 'moved.txt': 'one\ntwo\n', 'z.bin': Buffer.from([0, 1]) }, head, base),
  deleted: commit({ 'z.txt': 'added\n' }, head),
  binary: commit({ 'z.bin': Buffer.from([0, 1]) }),
  missing: commit({ 'z.txt': 'missing' }),
  nul: commit({ 'z.txt': `${'x'.repeat(8200)}\0` }),
  utf8: commit({ 'z.txt': Buffer.from([255, 10]) }),
  subdirectory: head,
};
const pin =
  codexAccountFingerprint({ type: 'chatgpt', email: 'client@example.invalid' }, { accountId: 'synthetic' }) ?? '';

/** The tools of the stand-ins are where the own path of this machine leads. The answers name another one. */
const tools = process.env.PATH.split(':').filter(isAbsolute).join(':');

/** Gives `use` a home with the checkout, the stand-in for both clients and what it is to do. */
const withHome = async (mode, use) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'review-')));
  try {
    const checkoutPath = join(home, 'repo');
    for (const [name, data] of Object.entries(files)) {
      const target = join(checkoutPath, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, Buffer.from(data, 'hex'));
    }
    const executable = join(home, 'client');
    symlinkSync(join(import.meta.dir, '../clients/reviewer'), executable);
    writeFileSync(join(home, 'mode'), mode);
    const env = {
      HOME: home,
      LANG: 'C',
      LC_ALL: 'C',
      PATH: tools,
      TZ: 'UTC',
      XDG_CONFIG_HOME: join(home, 'xdg'),
      CLAUDE_CONFIG_DIR: join(home, 'claude'),
      CODEX_HOME: join(home, 'codex'),
      OPENAI_API_KEY: 'synthetic',
      ANTHROPIC_API_KEY: 'synthetic',
      LEAKED_SECRET: 'synthetic',
    };
    // The TypeScript qualification probes also inherit allow-listed names from Bun itself.
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('XDG_')) {
        Reflect.deleteProperty(process.env, key);
      }
    }
    Object.assign(process.env, { HOME: home, PATH: env.PATH, LANG: 'C', LC_ALL: 'C', TZ: 'UTC' });
    return await use({ checkoutPath, env, executable, home });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};

const start = (client, { checkoutPath, env, executable }, { events = {}, maxOutputBytes, requestMs } = {}) => {
  const timeoutMs = 60_000;
  const spec = {
    accountFingerprint: pin,
    checkoutPath,
    effort: 'high',
    launchSessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    maxOutputBytes,
    model: 'fixture-model',
    sessionTitle: 'Fixture title',
    timeoutMs,
  };
  return client === 'codex'
    ? launchCodexReview(spec, events, { env, executable, timeoutMs: requestMs ?? timeoutMs })
    : launchClaudeReview(spec, events, { env, executable, managedSettingsPaths: [] });
};

/** Copy of launchFailureReason in review-attempts.ts. Keep the two in sync. */
const reasonOf = (error) => {
  if (error instanceof CodexReviewLaunchError) {
    return `${error.kind}: ${error.message}`;
  }
  if (error instanceof ClaudeReviewLaunchError) {
    return `${error.kind === 'scope-unavailable' ? error.kind : 'executor-unavailable'}: ${error.message}`;
  }
  if (!['BoundedProcessError', 'CodexAppServerError'].includes(error.name)) {
    throw error;
  }
  return `executor-unavailable: ${error.name}`;
};

const REFUSED = {
  claude: ['flags', 'killed', 'version'],
  codex: [
    'alias',
    'api',
    'approval',
    'config',
    'config-race',
    'credits',
    'docs',
    'effort',
    'exhausted',
    'hooks',
    'identity',
    'included',
    'killed',
    'many-mcp',
    'mcp',
    'mcp-name',
    'model',
    'network',
    'provider',
    'sandbox',
    'search',
    'thread',
    'thread-provider',
    'version',
  ],
};
const refusalOf = (client, mode) =>
  withHome(mode, async (place) => {
    try {
      await start(client, place);
    } catch (error) {
      return reasonOf(error);
    }
    throw new Error(`${client} started in the mode ${mode}`);
  });

const within = async (ready) => {
  const end = performance.now() + 60_000;
  while (!ready()) {
    if (performance.now() >= end) {
      throw new Error('The synthetic client did not reach the expected state');
    }
    await Bun.sleep(5);
  }
};

/** Returns once the client of this home is gone. */
const ended = (home) => {
  const client = Number(readFileSync(join(home, 'leader'), 'utf8'));
  return within(() => {
    try {
      process.kill(client, 0);
      return false;
    } catch {
      return true;
    }
  });
};

const ENDED = {
  claude: ['dead', 'error', 'line', 'overflow'],
  codex: [
    'closed',
    'dead',
    'fail',
    'init-bad',
    'init-long',
    'init-quota',
    'gone',
    'invalid',
    'line',
    'lost',
    'overflow',
    'quota',
    'refused',
    'reroute',
    'stale',
    'stop-lost',
    'tool',
  ],
};
const outcomeOf = (client, mode) =>
  withHome(mode, async (place) => {
    const onInit = async () => {
      if (mode.startsWith('init-')) {
        writeFileSync(join(place.home, 'go'), '');
        if (mode === 'init-quota') {
          await within(() => existsSync(join(place.home, 'refused')));
          return;
        }
      }
      if (['gone', 'init-bad', 'init-long'].includes(mode)) {
        await ended(place.home);
      }
    };
    const launch = await start(client, place, {
      events: { onInit },
      requestMs: mode === 'closed' ? 2000 : undefined,
      maxOutputBytes: ['line', 'overflow', 'init-long'].includes(mode) ? 32 * 1024 : undefined,
    });
    if (mode === 'stop-lost') {
      launch.terminate();
    }
    const { exitCode, failureReason, kind, resultKind } = await launch.outcome;
    return { exitCode, failureReason, kind, resultKind };
  });

const each = async (modes, answer) => {
  const answers = {};
  for (const client of ['claude', 'codex']) {
    answers[client] = {};
    for (const mode of modes[client]) {
      answers[client][mode] = await answer(client, mode);
    }
  }
  return answers;
};

const reviewOf = (client) =>
  withHome('success', async (place) => {
    const launch = await start(client, place);
    const outcome = await launch.outcome;
    if (outcome.kind !== 'finished') {
      throw new Error('Synthetic review failed');
    }
    const read = (name) =>
      readFileSync(join(place.home, name), 'utf8')
        .replaceAll(place.home, '$HOME')
        .replaceAll(`PATH=${tools}`, 'PATH=/usr/bin:/bin');
    const lines = (name) => read(name).trimEnd().split('\n');
    const isCodex = client === 'codex';
    return {
      args: lines('args'),
      environment: lines('environment'),
      directory: read('directory').trim(),
      ...(isCodex ? { trace: lines('trace').map((line) => JSON.parse(line)) } : { input: read('input') }),
      scope: launch.scope,
      guarantee: launch.guarantee,
      outcome: { ...outcome, durationMs: isCodex ? null : outcome.durationMs },
    };
  });

const scopes = await withHome('success', async ({ checkoutPath, env }) => {
  const answers = {};
  mkdirSync(join(checkoutPath, 'pkg'));
  for (const [name, sha] of Object.entries(revisions)) {
    writeFileSync(join(checkoutPath, '.git/refs/heads/main'), `${sha}\n`);
    const directory = name === 'subdirectory' ? join(checkoutPath, 'pkg') : checkoutPath;
    try {
      const { scope } = await prepareReviewScope(directory, { env });
      answers[name] = { sha, scope };
    } catch (error) {
      if (!error.kind) {
        throw error;
      }
      answers[name] = { sha, kind: error.kind, error: error.message };
    }
  }
  return answers;
});

/** The revisions that a delegation may name, frozen or refused. */
const frozen = await withHome('success', async ({ checkoutPath, env }) => {
  const answers = [];
  for (const scope of [
    { kind: 'commit', commit: 'main' },
    { kind: 'commit', commit: 'HEAD~1' },
    { kind: 'commit', commit: '--help' },
    { kind: 'commit', commit: 'a b' },
    { kind: 'commit', commit: 'unknown' },
    { kind: 'range', base: 'HEAD~1', head: 'main' },
    { kind: 'range', base: 'main', head: 'HEAD~1' },
    { kind: 'range', base: 'main', head: 'HEAD' },
    { kind: 'range', base: 'unknown', head: 'other' },
    { kind: 'range', base: 'main', head: 'other' },
  ]) {
    answers.push({ scope, answer: await freezeDelegationScope(checkoutPath, scope, { env }) });
  }
  return answers;
});

const checkouts = await withHome('success', async ({ checkoutPath, env, home }) => {
  const relative = await resolveDelegationCheckout('repo', [], { env });
  const bare = join(home, 'bare');
  renameSync(join(checkoutPath, '.git'), bare);
  writeFileSync(join(bare, 'config'), '[core]\nbare = true\n');
  return { relative, bare: await resolveDelegationCheckout(bare, [], { env }) };
});

/** What the remotes of a checkout say, each time with more of them. */
const remotes = await withHome('success', async ({ checkoutPath, env }) => {
  const answers = [];
  const accounts = [{ ghUser: 'user', host: 'github.com', owner: 'example' }];
  for (const config of [
    '',
    '[remote "spaced"]\nurl = " https://github.com/example/Spaced.git "\n',
    '[remote "elsewhere"]\nurl = https://example.invalid/Example/Other.git\n',
    '[remote "web"]\nurl = https://github.com:443/example/Fixture.git\n[remote "alias"]\nurl = git@github-work:example/other.git\n',
  ]) {
    appendFileSync(join(checkoutPath, '.git/config'), config);
    answers.push({ config, facts: await readDelegationCheckoutFacts(checkoutPath, accounts, { env }) });
  }
  return answers;
});

const result = {
  files,
  scopes,
  frozen,
  checkouts,
  remotes,
  failures: await each(REFUSED, refusalOf),
  outcomes: await each(ENDED, outcomeOf),
  head,
  base,
  pin,
  claude: await reviewOf('claude'),
  codex: await reviewOf('codex'),
};
const text = `${JSON.stringify(result, null, 2)}\n`;
if (text.includes(tools)) {
  throw new Error('The answers name the path of this machine.');
}
writeFileSync(join(import.meta.dir, 'reviews.json'), text);
