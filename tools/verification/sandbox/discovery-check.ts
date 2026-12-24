/**
 * Reads the document by which a serving engine is found, as a client of the reference does before it sends the token in
 * it anywhere: `bun discovery-check.ts <document> <installation> <port> <database> <milliseconds>`. Waits for the
 * document, then prints what a client would refuse it for, or `null`. It needs none of the product's own code.
 */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';

const PROTOCOL_VERSION = 5;
const MOST_BYTES = 4 * 1024;
const FIELDS = ['instanceId', 'port', 'protocolVersion', 'targetId', 'token'];
const OPAQUE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const TOKEN = /^[A-Za-z0-9_-]{32,256}$/;
/** What lets the group or anybody else in. */
const OTHERS = 0o100;
const POLL_MS = 10;
/** As long as a client of the reference waits for a document that is being written. One that stays wrong is wrong. */
const SETTLE_MS = 250;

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

const refusalOf = async (): Promise<string | null> => {
  const parent = path.dirname(document);
  const directory = await lstat(parent);
  if (!directory.isDirectory() || (await realpath(parent)) !== parent) {
    return 'directory-elsewhere';
  }
  if (directory.uid !== uid || directory.mode % OTHERS !== 0) {
    return 'directory-open-to-others';
  }
  const file = await open(document, constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK).catch(() => null);
  if (file === null) {
    return 'not-a-file';
  }
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.nlink !== 1) {
      return 'not-a-file';
    }
    if (stats.uid !== uid || stats.mode % OTHERS !== 0) {
      return 'open-to-others';
    }
    return stats.size > MOST_BYTES ? 'too-long' : refusalOfContent(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
};

const startedAt = performance.now();
let seenAt: number | undefined;
let refusal: string | null = 'missing';
while (refusal !== null) {
  const isThere = await lstat(document).then(
    () => true,
    () => false,
  );
  if (isThere) {
    seenAt ??= performance.now();
    refusal = await refusalOf().catch(() => 'missing');
  }
  const now = performance.now();
  if (refusal === null || (seenAt !== undefined && now - seenAt > SETTLE_MS)) {
    break;
  }
  if (now - startedAt > Number(timeoutMs)) {
    process.stderr.write('The engine never said where it is found.\n');
    process.exit(1);
  }
  await Bun.sleep(POLL_MS);
}
process.stdout.write(`${JSON.stringify(refusal)}\n`);
