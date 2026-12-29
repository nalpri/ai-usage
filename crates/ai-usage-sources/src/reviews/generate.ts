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
import { codexAccountFingerprint } from '../../../../packages/local-collectors/src/codex-app-server-client';
import { launchCodexReview } from '../../../../packages/local-collectors/src/codex-review-launcher';

// Supply loose objects and a v2 index directly. No Git command creates or changes a repository.
const files: Record<string, string> = {};
const file = (name: string, data: string | Buffer) => {
  files[name] = Buffer.from(data).toString('hex');
};
const hash = (data: Buffer) => createHash('sha1').update(data).digest();
const object = (type: string, content: Buffer) => {
  const data = Buffer.concat([Buffer.from(`${type} ${content.length}\0`), content]);
  const id = hash(data).toString('hex');
  file(`.git/objects/${id.slice(0, 2)}/${id.slice(2)}`, deflateSync(data));
  return id;
};
const who = 'Fixture <fixture@example.invalid> 1700000000 +0000';
const commit = (entries: Record<string, string>, parent?: string) => {
  const tree: Buffer[] = [];
  const index = [Buffer.from('DIRC\0\0\0\u0002\0\0\0', 'binary'), Buffer.from([Object.keys(entries).length])];
  for (const [path, text] of Object.entries(entries)) {
    file(path, text);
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
  file('.git/index', Buffer.concat([data, hash(data)]));
  const treeId = object('tree', Buffer.concat(tree));
  return object(
    'commit',
    Buffer.from(`tree ${treeId}\n${parent ? `parent ${parent}\n` : ''}author ${who}\ncommitter ${who}\n\nFixture\n`),
  );
};
const base = commit({ 'a.txt': 'one\n' });
const head = commit({ 'a.txt': 'one\ntwo\n', 'odd\nname': 'data\n' }, base);
file('.git/HEAD', 'ref: refs/heads/main\n');
file('.git/refs/heads/main', `${head}\n`);
file(
  '.git/config',
  '[core]\nrepositoryformatversion = 0\nbare = false\n[user]\nemail = author@example.invalid\n[remote "origin"]\nurl = git@github.com:Example/Fixture.git\n',
);
const pin =
  codexAccountFingerprint({ type: 'chatgpt', email: 'client@example.invalid' }, { accountId: 'synthetic' }) ?? '';

async function capture(codex: boolean) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'review-')));
  try {
    const checkoutPath = join(home, 'repo');
    for (const [name, data] of Object.entries(files)) {
      const target = join(checkoutPath, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, Buffer.from(data, 'hex'));
    }
    const executable = join(home, 'client');
    copyFileSync(join(import.meta.dir, 'fake.pl'), executable);
    chmodSync(executable, 0o700);
    writeFileSync(join(home, 'mode'), 'success');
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
    const launch = codex
      ? await launchCodexReview(spec, {}, { env, executable, timeoutMs: 1000 })
      : await launchClaudeReview(spec, {}, { env, executable, managedSettingsPaths: [] });
    const outcome = await launch.outcome;
    if (outcome.kind !== 'finished') {
      throw new Error('Synthetic review failed');
    }
    const trace = readFileSync(join(home, 'trace'), 'utf8')
      .replaceAll(home, '$HOME')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    return {
      trace,
      scope: launch.scope,
      guarantee: launch.guarantee,
      outcome: { ...outcome, durationMs: codex ? null : outcome.durationMs },
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const result = { files, head, base, pin, claude: await capture(false), codex: await capture(true) };
writeFileSync(join(import.meta.dir, 'golden.json'), `${JSON.stringify(result, null, 2)}\n`);
