/**
 * The document by which a serving engine is found, read as a client of the reference reads it before it sends the
 * token in it anywhere. It needs none of the product's own code.
 */
import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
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

export const MISSING = 'missing';
const NEVER_PUBLISHED = 'never-published';
const NOT_JSON = 'not-json';
/** What is also seen of a right document, before it is there: absent, half written, or still with a second name. */
const ON_THE_WAY: ReadonlySet<string | null> = new Set([MISSING, NEVER_PUBLISHED, NOT_JSON]);

export interface Discovery {
  readonly databasePath: string;
  readonly document: string;
  readonly installation: string;
  readonly port: number;
}

/** One reading: why a client would refuse the document, and what it was then. */
export interface Look {
  readonly refusal: string | null;
  /** Nothing if it was replaced or changed meanwhile: the reading then tells neither what it was nor what it is. */
  readonly state: string | null;
}

const isText = (value: unknown, form: RegExp): boolean => typeof value === 'string' && form.test(value);

const refusalOfContent = (text: string, { databasePath, installation, port }: Discovery): string | null => {
  let value: Readonly<Record<string, unknown>>;
  try {
    value = JSON.parse(text) as typeof value;
  } catch {
    return NOT_JSON;
  }
  if (typeof value !== 'object' || value === null || Object.keys(value).sort().join() !== FIELDS.join()) {
    return 'other-fields';
  }
  const targetId = createHash('sha256')
    .update(JSON.stringify([path.resolve(databasePath), path.resolve(installation)]))
    .digest('hex');
  const isRight: Readonly<Record<string, boolean>> = {
    instanceId: isText(value.instanceId, OPAQUE),
    port: value.port === port,
    protocolVersion: value.protocolVersion === PROTOCOL_VERSION,
    targetId: value.targetId === targetId,
    token: isText(value.token, TOKEN),
  };
  const wrong = FIELDS.find((field) => !isRight[field]);
  return wrong === undefined ? null : `wrong-${wrong}`;
};

/**
 * The reference writes a document under another name, links it to its own and then takes the other name away. Whether
 * that name is the second one cannot be told in a directory that nobody may list, which is no reason to refuse it yet.
 */
const isBeingPublished = async (document: string, { dev, ino, nlink }: Stats): Promise<boolean> => {
  if (nlink !== 2) {
    return false;
  }
  const parent = path.dirname(document);
  const names = await readdir(parent).catch(() => null);
  if (names === null) {
    return true;
  }
  const others = names.filter((name) => name !== path.basename(document));
  const found = await Promise.all(others.map((name) => lstat(path.join(parent, name)).catch(() => null)));
  return found.some((entry) => entry?.dev === dev && entry.ino === ino);
};

const isAnotherOwners = ({ mode, uid }: Stats): boolean => uid !== process.getuid?.() || mode % OTHERS !== 0;

type ReadText = (file: FileHandle) => Promise<string>;

const refusalOf = async (discovery: Discovery, readText: ReadText): Promise<string | null> => {
  const { document } = discovery;
  // First of all: an engine may still correct its directory as long as there is nothing in it to find.
  await lstat(document);
  const parent = path.dirname(document);
  const directory = await lstat(parent);
  if (!directory.isDirectory() || (await realpath(parent)) !== parent) {
    return 'directory-elsewhere';
  }
  if (isAnotherOwners(directory)) {
    return 'directory-open-to-others';
  }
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
      return (await isBeingPublished(document, stats)) ? NEVER_PUBLISHED : 'not-a-file';
    }
    if (isAnotherOwners(stats)) {
      return 'open-to-others';
    }
    return stats.size > MOST_BYTES ? 'too-long' : refusalOfContent(await readText(file), discovery);
  } finally {
    await file.close();
  }
};

/** What tells one document from another. Of its directory, only what a client looks at: others may write beside it. */
const stateOf = async (document: string): Promise<string> => {
  const [directory, file] = await Promise.all(
    [path.dirname(document), document].map((place) => lstat(place).catch(() => null)),
  );
  return JSON.stringify([
    directory && [directory.dev, directory.ino, directory.mode, directory.uid],
    file && [file.dev, file.ino, file.mode, file.uid, file.nlink, file.size, file.ctimeMs],
  ]);
};

const isAbsent = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');

/** Reads the document once. */
export const lookAt = async (
  discovery: Discovery,
  readText: ReadText = (file) => file.readFile('utf8'),
): Promise<Look> => {
  const before = await stateOf(discovery.document);
  const refusal = await refusalOf(discovery, readText).catch((error: unknown) =>
    isAbsent(error) ? MISSING : 'unreadable',
  );
  return { refusal, state: before === (await stateOf(discovery.document)) ? before : null };
};

export interface Waiting {
  /** For a document to be there at all. */
  readonly appearMs: number;
  readonly now: () => number;
  readonly pause: (ms: number) => Promise<unknown>;
  /** For one that is there to become right. Short of it, a document is still given the time to settle. */
  readonly publishMs: number;
}

/**
 * Looks until a client would take the document, and answers `null`, or until it is certain that none would, and answers
 * why. An engine publishes while it does other work, and each step may take as long as the machine is slow: what a
 * document goes through on the way is waited for to the end. Anything else must stay true of one that does not change.
 */
export const settledRefusal = async (
  look: () => Promise<Look>,
  { appearMs, now, pause, publishMs }: Waiting,
): Promise<string | null> => {
  const startedAt = now();
  let thereSince: number | undefined;
  let wrong: { readonly since: number; readonly state: string } | undefined;
  while (true) {
    const { refusal, state } = await look();
    const at = now();
    if (state !== null && refusal === null) {
      return null;
    }
    if (state === null || ON_THE_WAY.has(refusal)) {
      wrong = undefined;
    } else if (wrong?.state !== state) {
      wrong = { since: at, state };
    } else if (at - wrong.since > SETTLE_MS) {
      return refusal;
    }
    if (refusal !== MISSING) {
      thereSince ??= at;
    }
    const giveUpAt = thereSince === undefined ? startedAt + appearMs : thereSince + Math.max(SETTLE_MS, publishMs);
    if (at > giveUpAt) {
      return refusal ?? NEVER_PUBLISHED;
    }
    await pause(POLL_MS);
  }
};
