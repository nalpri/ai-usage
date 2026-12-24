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
const UNREADABLE = 'unreadable';
/**
 * What is also seen of a right document, before it is there: absent, half written, still with a second name, or in a
 * directory that its owner has yet to open to itself.
 */
const ON_THE_WAY: ReadonlySet<string | null> = new Set([MISSING, NEVER_PUBLISHED, NOT_JSON, UNREADABLE]);

export interface Discovery {
  readonly databasePath: string;
  readonly document: string;
  readonly installation: string;
  readonly port: number;
}

/** One reading: why a client would refuse the document, and what it was then. */
export interface Look {
  readonly refusal: string | null;
  /**
   * Nothing unless the document was there before and after, and the same: the reading then tells neither what it was nor
   * what it is. That there is none twice does not say that none was read in between.
   */
  readonly state: string | null;
}

/** What came of the wait for a document. */
export interface Settled {
  readonly refusal: string | null;
  /** How long there was a document to look at. The time before it appeared is not that of its publication. */
  readonly thereMs: number;
}

/** What the harness goes on with. */
export interface Found extends Settled {
  /** Whether requests can be sent. Without a token in the document, nobody could tell an answer from a refusal. */
  readonly canBeAsked: boolean;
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

/** Whether a token can be read there, whatever else a client would refuse the document for. */
export const holdsToken = async (document: string): Promise<boolean> => {
  const file = await open(document, constants.O_RDONLY + constants.O_NONBLOCK).catch(() => null);
  if (file === null) {
    return false;
  }
  try {
    const { token } = JSON.parse(await file.readFile('utf8')) as { readonly token?: unknown };
    return isText(token, TOKEN);
  } catch {
    return false;
  } finally {
    await file.close();
  }
};

/** What tells one document from another. Of its directory, only what a client looks at: others may write beside it. */
const stateOf = async (document: string): Promise<string | null> => {
  const [directory, file] = await Promise.all(
    [path.dirname(document), document].map((place) => lstat(place).catch(() => null)),
  );
  if (!(directory && file)) {
    return null;
  }
  return JSON.stringify([
    [directory.dev, directory.ino, directory.mode, directory.uid],
    [file.dev, file.ino, file.mode, file.uid, file.nlink, file.size, file.ctimeMs],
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
    isAbsent(error) ? MISSING : UNREADABLE,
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

/** Told of each look whether there was a document, answers since when this one is there and how long any was. */
const presence = () => {
  let thereBefore = 0;
  let thereSince: number | undefined;
  return (isThere: boolean, at: number) => {
    if (isThere) {
      thereSince ??= at;
      return { thereMs: thereBefore + at - thereSince, thereSince };
    }
    // What an earlier engine left was taken away. The next document has the time of any other.
    thereBefore += thereSince === undefined ? 0 : at - thereSince;
    thereSince = undefined;
    return { thereMs: thereBefore, thereSince };
  };
};

/**
 * Looks until a client would take the document, and refuses nothing, or until it is certain that none would, and says
 * why. An engine publishes while it does other work, and each step may take as long as the machine is slow: what a
 * document goes through on the way is waited for to the end. Anything else must stay true of one that does not change.
 */
export const settledRefusal = async (
  look: () => Promise<Look>,
  { appearMs, now, pause, publishMs }: Waiting,
): Promise<Settled> => {
  const startedAt = now();
  const seen = presence();
  let wrong: { readonly since: number; readonly state: string } | undefined;
  while (true) {
    const { refusal, state } = await look();
    const at = now();
    const { thereMs, thereSince } = seen(refusal !== MISSING, at);
    if (state !== null && refusal === null) {
      return { refusal, thereMs };
    }
    if (state === null || ON_THE_WAY.has(refusal)) {
      wrong = undefined;
    } else if (wrong?.state !== state) {
      wrong = { since: at, state };
    } else if (at - wrong.since > SETTLE_MS) {
      return { refusal, thereMs };
    }
    const giveUpAt = thereSince === undefined ? startedAt + appearMs : thereSince + Math.max(SETTLE_MS, publishMs);
    if (at > giveUpAt) {
      return { refusal: refusal ?? NEVER_PUBLISHED, thereMs };
    }
    await pause(POLL_MS);
  }
};
