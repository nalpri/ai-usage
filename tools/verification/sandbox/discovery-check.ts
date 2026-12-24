/**
 * Reads the document by which a serving engine is found, as a client of the reference does before it sends the token in
 * it anywhere: `bun discovery-check.ts <document> <installation> <port> <database> <milliseconds>`. Waits for the
 * document, then prints what a client would refuse it for, or `null`. It needs none of the product's own code.
 *
 * An engine publishes while it does other work, and each step may take as long as the machine is slow. What it goes
 * through on the way is waited for like a document that is not there. Anything else must be true of a document that no
 * longer changes.
 */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, lstat, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

const PROTOCOL_VERSION = 5;
const MOST_BYTES = 4 * 1024;
const FIELDS = ['instanceId', 'port', 'protocolVersion', 'targetId', 'token'];
const OPAQUE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const TOKEN = /^[A-Za-z0-9_-]{32,256}$/;
/** What lets the group or anybody else in. */
const OTHERS = 0o100;
const POLL_MS = 10;
/** How long a document stays as it is before it is called wrong. */
const SETTLE_MS = 250;
/** What is also seen of a right document, before it is there: absent, half written, or still with a second name. */
const ON_THE_WAY: ReadonlySet<string> = new Set(['missing', 'never-published', 'not-json']);

const [document = '', installation = '', port = '', databasePath = '', timeoutMs = ''] = process.argv.slice(2);
const targetId = createHash('sha256')
  .update(JSON.stringify([path.resolve(databasePath), path.resolve(installation)]))
  .digest('hex');
const uid = process.getuid?.();

const refusalOfContent = (text: string): string | null => {
  let value: Readonly<Record<string, unknown>>;
  try {
    value = JSON.parse(text) as typeof value;
  } catch {
    return 'not-json';
  }
  if (typeof value !== 'object' || value === null || Object.keys(value).sort().join() !== FIELDS.join()) {
    return 'other-fields';
  }
  const isRight: Readonly<Record<string, boolean>> = {
    instanceId: OPAQUE.test(String(value.instanceId)) && typeof value.instanceId === 'string',
    port: value.port === Number(port),
    protocolVersion: value.protocolVersion === PROTOCOL_VERSION,
    targetId: value.targetId === targetId,
    token: TOKEN.test(String(value.token)) && typeof value.token === 'string',
  };
  const wrong = FIELDS.find((field) => !isRight[field]);
  return wrong === undefined ? null : `wrong-${wrong}`;
};

/** The reference writes a document under another name, links it to its own and then takes the other name away. */
const hasNameBeside = async (file: FileHandle): Promise<boolean> => {
  const { dev, ino } = await file.stat();
  const parent = path.dirname(document);
  const others = (await readdir(parent)).filter((name) => name !== path.basename(document));
  const found = await Promise.all(others.map((name) => lstat(path.join(parent, name)).catch(() => null)));
  return found.some((entry) => entry?.dev === dev && entry.ino === ino);
};

const refusalOf = async (): Promise<string | null> => {
  const parent = path.dirname(document);
  const directory = await lstat(parent);
  if (!directory.isDirectory() || (await realpath(parent)) !== parent) {
    return 'directory-elsewhere';
  }
  if (directory.uid !== uid || directory.mode % OTHERS !== 0) {
    return 'directory-open-to-others';
  }
  // One that is absent throws here, and is not taken for something else than a file below.
  await lstat(document);
  const file = await open(document, constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK).catch(() => null);
  if (file === null) {
    return 'not-a-file';
  }
  try {
    const stats = await file.stat();
    if (!stats.isFile()) {
      return 'not-a-file';
    }
    if (stats.nlink !== 1) {
      return (await hasNameBeside(file)) ? 'never-published' : 'not-a-file';
    }
    if (stats.uid !== uid || stats.mode % OTHERS !== 0) {
      return 'open-to-others';
    }
    return stats.size > MOST_BYTES ? 'too-long' : refusalOfContent(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
};

/** What tells one state of the document and its directory from another, or nothing while there is none. */
const stateOf = async (): Promise<string> => {
  const entries = await Promise.all([path.dirname(document), document].map((place) => lstat(place).catch(() => null)));
  return JSON.stringify(
    entries.map((entry) => entry && [entry.ino, entry.ctimeMs, entry.mode, entry.nlink, entry.size]),
  );
};

const deadline = performance.now() + Number(timeoutMs);
let state = '';
let since = performance.now();
let refusal: string | null = 'missing';
while (refusal !== null) {
  const before = await stateOf();
  refusal = await refusalOf().catch(() => 'missing');
  const now = performance.now();
  // Read while it was replaced or changed, it says nothing: neither what it was nor what it is.
  const isAsBefore = before === state && before === (await stateOf());
  if (refusal === null || (isAsBefore && !ON_THE_WAY.has(refusal) && now - since > SETTLE_MS)) {
    break;
  }
  if (!isAsBefore || ON_THE_WAY.has(refusal)) {
    state = before;
    since = now;
  }
  if (now > deadline) {
    break;
  }
  await Bun.sleep(POLL_MS);
}
if (refusal === 'missing') {
  process.stderr.write('The engine never said where it is found.\n');
  process.exit(1);
}
process.stdout.write(`${JSON.stringify(refusal)}\n`);
