// Run with Bun. Only local Git reads and the two synthetic clients in the temporary home.
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { launchClaudeReview } from '../../../../packages/local-collectors/src/claude-review-launcher';
import { prepareReviewScope } from '../../../../packages/local-collectors/src/claude-review-scope';
import { codexAccountFingerprint } from '../../../../packages/local-collectors/src/codex-app-server-client';
import { launchCodexReview } from '../../../../packages/local-collectors/src/codex-review-launcher';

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
const scopes = {};
const failures = {};
const pin =
  codexAccountFingerprint({ type: 'chatgpt', email: 'client@example.invalid' }, { accountId: 'synthetic' }) ?? '';

async function captureScopes(checkoutPath, env) {
  mkdirSync(join(checkoutPath, 'pkg'));
  for (const [name, sha] of Object.entries(revisions)) {
    writeFileSync(join(checkoutPath, '.git/refs/heads/main'), `${sha}\n`);
    const directory = name === 'subdirectory' ? join(checkoutPath, 'pkg') : checkoutPath;
    try {
      const { scope } = await prepareReviewScope(directory, { env });
      scopes[name] = { sha, scope };
    } catch (error) {
      if (!error.kind) {
        throw error;
      }
      scopes[name] = { sha, kind: error.kind, error: error.message };
    }
  }
}

const outcomes = {};
const runModes = ['error', 'fail', 'invalid', 'refused', 'lost', 'dead', 'stop-lost', 'tool', 'reroute', 'quota'];

async function capture(codex, mode = 'success') {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'review-')));
  try {
    const checkoutPath = join(home, 'repo');
    for (const [name, data] of Object.entries(files)) {
      const target = join(checkoutPath, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, Buffer.from(data, 'hex'));
    }
    const executable = join(home, 'client');
    copyFileSync(join(import.meta.dir, 'review-client.sh'), executable);
    chmodSync(executable, 0o700);
    writeFileSync(join(home, 'mode'), mode);
    const env = {
      HOME: home,
      LANG: 'C',
      LC_ALL: 'C',
      PATH: '/usr/bin:/bin',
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
    const spec = {
      accountFingerprint: pin,
      checkoutPath,
      effort: 'high',
      launchSessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      model: 'fixture-model',
      sessionTitle: 'Fixture title',
      timeoutMs: 2000,
    };
    let launch;
    try {
      launch = codex
        ? await launchCodexReview(spec, {}, { env, executable, timeoutMs: 1000 })
        : await launchClaudeReview(spec, {}, { env, executable, managedSettingsPaths: [] });
    } catch (error) {
      if (mode === 'success' || !error.kind) {
        throw error;
      }
      const kind = codex ? error.kind : 'executor-unavailable';
      failures[mode] = `${kind}: ${error.message}`;
      return;
    }
    if (mode === 'stop-lost') {
      launch.terminate();
    }
    const outcome = await launch.outcome;
    if (runModes.includes(mode)) {
      outcomes[mode] = { kind: outcome.kind, failureReason: outcome.failureReason, resultKind: outcome.resultKind };
      return;
    }
    if (outcome.kind !== 'finished') {
      throw new Error('Synthetic review failed');
    }
    if (mode !== 'success') {
      throw new Error('Expected qualification to fail');
    }
    const read = (name) => readFileSync(join(home, name), 'utf8').replaceAll(home, '$HOME');
    const lines = (name) => read(name).trimEnd().split('\n');
    if (!codex) {
      await captureScopes(checkoutPath, env);
    }
    return {
      args: lines('args'),
      environment: lines('environment'),
      directory: read('directory').trim(),
      ...(codex ? { trace: lines('trace').map((line) => JSON.parse(line)) } : { input: read('input') }),
      scope: launch.scope,
      guarantee: launch.guarantee,
      outcome: { ...outcome, durationMs: codex ? null : outcome.durationMs },
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

for (const mode of [
  'identity',
  'api',
  'model',
  'thread-provider',
  'approval',
  'sandbox',
  'network',
  'effort',
  'provider',
  'mcp',
  'credits',
  'exhausted',
  'hooks',
  'docs',
  'search',
  'included',
  'alias',
  'flags',
  'config-race',
]) {
  await capture(mode !== 'flags', mode);
}
for (const mode of runModes) {
  await capture(mode !== 'error', mode);
}
const result = {
  files,
  scopes,
  failures,
  outcomes,
  head,
  base,
  pin,
  claude: await capture(false),
  codex: await capture(true),
};
writeFileSync(join(import.meta.dir, 'reviews.json'), `${JSON.stringify(result, null, 2)}\n`);
