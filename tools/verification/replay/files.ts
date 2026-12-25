import { isUtf8 } from 'node:buffer';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { byCodeUnit, type JsonValue, sha256 } from '../digest';
import { INNER } from '../sandbox/environment';
import { type FileChange, type Manifest, manifestChanges, UNREAD } from '../sandbox/world';
import type { Places } from './adapter';
import { labelPlaces } from './places';
import { readWire } from './wire';

const DATABASE = '<home>/.config/ai-usage/usage-store.sqlite';
/** What was written and is not in the database yet. */
const WRITE_AHEAD_LOG = `${DATABASE}-wal`;
/** The index of that log, which every connection of SQLite makes and changes, one that only reads included. */
const SHARED_MEMORY = `${DATABASE}-shm`;
const STORE_FILES: ReadonlySet<string> = new Set([DATABASE, WRITE_AHEAD_LOG, SHARED_MEMORY]);
const EMPTY = sha256('');
/** The store, and what an implementation keeps in the same way of the histories it read. */
const HISTORY_FILES =
  /^<home>\/\.config\/ai-usage\/(?:usage-store\.sqlite|[a-z-]+-cache\.(?:json|sqlite))(?:-wal|-shm)?$/;

/**
 * Files whose content and layout are the implementation's own affair: its log, the caches of its runtime and its
 * own, and the directory a serving engine coordinates in. That one of them was written is observed. Two
 * implementations need not agree on it.
 */
const PRIVATE_FILES =
  /^(?:<logs>|<home>\/\.cache\/(?:ai-usage|bun)|<home>\/\.config\/ai-usage\/(?:engine|[a-z-]+-cache\.(?:json|sqlite(?:-wal|-shm)?)))(?:\/|$)/;
const CACHES = '<home>/.cache';
/** How other programs find a serving engine and what lets them in: gone with it, its owner's alone, never published. */
const RENDEZVOUS = '<home>/.config/ai-usage/engine/rendezvous.json';
/** What keeps a second writer out. It names a process, and an engine that is killed leaves it to the next one. */
const WRITER_LOCK = '<home>/.config/ai-usage/usage-store.sqlite.engine.lock';
const TOLD_WITHOUT_CONTENT: ReadonlySet<string> = new Set([RENDEZVOUS, WRITER_LOCK]);
/**
 * The index of the log of a database of OpenCode, of RTK or of Cursor. SQLite draws a number at random for it and counts
 * its readers there, so that its content says nothing. That it was made, or changed, is told, and how long it is. The database and its
 * log are told in full.
 */
const INDEX_OF_A_HISTORY =
  /^<home>\/\.(?:local\/share\/(?:opencode\/opencode(?:-[a-z]+)?\.db|rtk\/history\.db)|config\/Cursor\/User\/globalStorage\/state\.vscdb)-shm$/;

/** Mode bits that let the group or anybody else in. */
const OTHERS = 0o77;

/** More of a file than this tells nothing more, and is not published. */
const MAX_CONTENT_LENGTH = 8 * 1024;
const SHOWN_LENGTH = 200;

/** A changed file. One that people or other programs read is told with its content. */
export interface FileRecord {
  /** `touched`: a file the scenario wrote has the same content and another modification time. */
  readonly change: FileChange['change'] | 'touched';
  readonly content?: JsonValue;
  /** What it is now. Absent for a file that is gone. */
  readonly kind?: string;
  /** What a symbolic link says, whether or not anything is there. */
  readonly leadsTo?: string;
  readonly mode?: string;
  readonly path: string;
}

/** Where a serving engine says how it is reached. Whoever may write there can name another one in its place. */
const ENGINE_DIRECTORY = '<home>/.config/ai-usage/engine';

const isOpenToOthers = (mode: string): boolean => Number.parseInt(mode, 8) % (OTHERS + 1) !== 0;

export const isPrivateFile = ({ mode, path: place }: Pick<FileRecord, 'mode' | 'path'>): boolean => {
  if (place === ENGINE_DIRECTORY) {
    return mode === undefined || !isOpenToOthers(mode);
  }
  return place === CACHES || (PRIVATE_FILES.test(place) && place !== RENDEZVOUS);
};

/** Whether SQLite keeps a file for whoever has the database of another program open, a reader included. */
export const isIndexOfLog = (place: string): boolean => INDEX_OF_A_HISTORY.test(place);

/** A file as it is told. */
export const contentOf = (text: string): JsonValue =>
  text.length > MAX_CONTENT_LENGTH
    ? { length: text.length, sha256: sha256(text), start: text.slice(0, SHOWN_LENGTH) }
    : readWire(text);

/** Two files of bytes that are no text may read as the same one, so the digest of these is told as well. */
const contentOfBytes = (bytes: Buffer): JsonValue => {
  const text = contentOf(bytes.toString('utf8'));
  return isUtf8(bytes) ? text : { sha256: sha256(bytes), text };
};

/** The application's own log of what it did. Written on every invocation, whatever was asked. */
export const isLog = (file: FileRecord): boolean => file.path === '<logs>' || file.path.startsWith('<logs>/');

export const placeOf = (relativePath: string, places: Places): string =>
  String(labelPlaces(path.posix.join(INNER.work, relativePath), places));

/** The kind of an entry, its mode and, of a file too large to be read, its size. A link has none of its own. */
const entryOf = (tree: Manifest, relativePath: string): readonly (string | undefined)[] => {
  const [kind, mode, content, size] = tree.get(relativePath)?.split(' ') ?? [];
  if (kind === 'symlink') {
    return [kind];
  }
  return [kind, mode, content === UNREAD ? size : undefined];
};

/**
 * Whether the store, the caches beside it and what SQLite keeps beside each are plain files that only their owner can
 * open. Which caches there are is the implementation's own affair. Who may read them is not.
 */
export const isStorePrivate = (tree: Manifest, places: Places): boolean =>
  [...tree.keys()]
    .filter((relativePath) => HISTORY_FILES.test(placeOf(relativePath, places)))
    .map((relativePath) => entryOf(tree, relativePath))
    .every(([kind, mode = '777']) => kind === 'file' && !isOpenToOthers(mode));

export const sortedByPlace = (files: readonly FileRecord[]): FileRecord[] =>
  [...files].sort((one, other) => byCodeUnit(one.path, other.path));

const describe = async (work: string, change: FileChange, placed: string, after: Manifest): Promise<FileRecord> => {
  const [kind, mode, unread] = entryOf(after, change.path);
  if (kind === undefined) {
    return { change: change.change, path: placed };
  }
  if (kind === 'symlink') {
    const leadsTo = after.get(change.path)?.slice('symlink '.length) ?? '';
    return { change: change.change, kind, leadsTo, path: placed };
  }
  const file = { change: change.change, kind, ...(mode === undefined ? {} : { mode }), path: placed };
  if (unread !== undefined) {
    return { ...file, content: { unread: Number(unread) } };
  }
  // Only what the walk found to be a regular file is opened: a link could lead out of the sandbox.
  if (kind !== 'file' || TOLD_WITHOUT_CONTENT.has(placed) || isPrivateFile(file)) {
    return file;
  }
  const location = path.join(work, change.path);
  return isIndexOfLog(placed)
    ? { ...file, content: { length: (await stat(location)).size } }
    : { ...file, content: contentOfBytes(await readFile(location)) };
};

interface States {
  readonly after: Manifest;
  readonly before: Manifest;
  readonly touched: readonly string[];
}

/** What changed below the working directory, by place. */
export interface ChangedFiles {
  /** All but the files of the store. */
  readonly files: readonly FileRecord[];
  /**
   * What a reader did to the files of the store. A reader opens the database and may leave the index of its log and an
   * empty log beside it. The database and what the log holds stay as they are, to the byte: folding the log into the
   * database is the work of the one writer.
   */
  readonly ofReader: readonly FileRecord[];
  /** What is left beside a database that is not there. Neither a reader nor a writer leaves that. */
  readonly orphans: readonly FileRecord[];
  /** Whether a file of the store changed, so that its content has to be read again. */
  readonly touchesStore: boolean;
}

export const fileRecords = async (work: string, states: States, places: Places): Promise<ChangedFiles> => {
  // Directories the harness chose to put the others in say nothing about the application.
  const above = new Set([places.home, places.logs].map((location) => path.posix.dirname(location)));
  const changes = manifestChanges(states.before, states.after)
    .filter((change) => !above.has(path.posix.join(INNER.work, change.path)))
    .map((change) => ({ change, placed: placeOf(change.path, places) }));
  const files = await Promise.all(
    changes
      .filter(({ placed }) => !STORE_FILES.has(placed))
      .map(({ change, placed }) => describe(work, change, placed, states.after)),
  );
  const changed = new Set(changes.map(({ change }) => change.path));
  const touched = states.touched
    .filter((file) => !changed.has(file))
    .map((file): FileRecord => ({ change: 'touched', path: placeOf(file, places) }));
  const ofStore = changes.filter(({ placed }) => STORE_FILES.has(placed));
  const inAfter = new Set([...states.after.keys()].map((relativePath) => placeOf(relativePath, places)));
  const holdsWrites = (tree: Manifest, relativePath: string): boolean =>
    tree.has(relativePath) && tree.get(relativePath)?.split(' ')[2] !== EMPTY;
  const isOfWriter = ({ change, placed }: (typeof ofStore)[number]): boolean =>
    placed === DATABASE ||
    (placed === WRITE_AHEAD_LOG && [states.before, states.after].some((tree) => holdsWrites(tree, change.path)));
  const told = ({ change, placed }: (typeof ofStore)[number]): FileRecord => {
    const [kind, mode] = entryOf(states.after, change.path);
    return {
      change: change.change,
      ...(kind === undefined ? {} : { kind }),
      ...(mode === undefined ? {} : { mode }),
      path: placed,
    };
  };
  return {
    files: sortedByPlace([...files, ...touched]),
    ofReader: ofStore.filter(isOfWriter).map(told),
    orphans: inAfter.has(DATABASE) ? [] : ofStore.filter(({ placed }) => inAfter.has(placed)).map(told),
    touchesStore: ofStore.length > 0,
  };
};
