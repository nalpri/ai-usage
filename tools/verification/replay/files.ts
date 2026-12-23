import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { byCodeUnit, type JsonValue, sha256 } from '../digest';
import { INNER } from '../sandbox/environment';
import { type FileChange, type Manifest, manifestChanges } from '../sandbox/world';
import type { Places } from './adapter';
import { labelPlaces } from './places';
import { readWire } from './wire';

const STORE_FILES = /^<home>\/\.config\/ai-usage\/usage-store\.sqlite(?:-wal|-shm)?$/;
/** The store, and what an implementation keeps in the same way of the histories it read. */
const HISTORY_FILES = /^<home>\/\.config\/ai-usage\/(?:usage-store|[a-z-]+-cache)\.sqlite(?:-wal|-shm)?$/;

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
  readonly mode?: string;
  readonly path: string;
}

export const isPrivateFile = ({ path: place }: Pick<FileRecord, 'path'>): boolean =>
  place === CACHES || (PRIVATE_FILES.test(place) && place !== RENDEZVOUS);

const contentOf = (text: string): JsonValue =>
  text.length > MAX_CONTENT_LENGTH
    ? { length: text.length, sha256: sha256(text), start: text.slice(0, SHOWN_LENGTH) }
    : readWire(text);

/** The application's own log of what it did. Written on every invocation, whatever was asked. */
export const isLog = (file: FileRecord): boolean => file.path === '<logs>' || file.path.startsWith('<logs>/');

const placeOf = (relativePath: string, places: Places): string =>
  String(labelPlaces(path.posix.join(INNER.work, relativePath), places));

/** The kind of an entry and its mode. A link has none of its own. */
const entryOf = (tree: Manifest, relativePath: string): readonly (string | undefined)[] => {
  const [kind, mode] = tree.get(relativePath)?.split(' ') ?? [];
  return [kind, kind === 'symlink' ? undefined : mode];
};

/** Mode bits that let the group or anybody else in. */
const OTHERS = 0o77;

/**
 * Whether the store, the caches beside it and what SQLite keeps beside each are plain files that only their owner can
 * open. Which caches there are is the implementation's own affair. Who may read them is not.
 */
export const isStorePrivate = (tree: Manifest, places: Places): boolean =>
  [...tree.keys()]
    .filter((relativePath) => HISTORY_FILES.test(placeOf(relativePath, places)))
    .map((relativePath) => entryOf(tree, relativePath))
    .every(([kind, mode = '777']) => kind === 'file' && Number.parseInt(mode, 8) % (OTHERS + 1) === 0);

const NOTHING = sha256('');
/** The files of the store whose bytes hold what is stored. The third only coordinates those who read it. */
const DATA_FILE = /\.sqlite(?:-wal)?$/;

/** The bytes of the store and of its write-ahead log. An empty log holds as much as none. */
const storedBytes = (tree: Manifest, places: Places): string =>
  [...tree.entries()]
    .filter(([relativePath]) => DATA_FILE.test(relativePath) && STORE_FILES.test(placeOf(relativePath, places)))
    .map(([relativePath, entry]) => [relativePath, entry.split(' ').at(-1)])
    .filter(([, digest]) => digest !== NOTHING)
    .join('\n');

/** Whether an action left other bytes in the store, whatever its rows say: a checkpoint moves them and changes none. */
export const isStoreRewritten = (
  { after, before }: { readonly after: Manifest; readonly before: Manifest },
  places: Places,
): boolean => storedBytes(before, places) !== storedBytes(after, places);

const describe = async (work: string, change: FileChange, placed: string, after: Manifest): Promise<FileRecord> => {
  const [kind, mode] = entryOf(after, change.path);
  if (kind === undefined) {
    return { change: change.change, path: placed };
  }
  const file = { change: change.change, kind, ...(mode === undefined ? {} : { mode }), path: placed };
  // Only what the walk found to be a regular file is opened: a link could lead out of the sandbox.
  return kind !== 'file' || TOLD_WITHOUT_CONTENT.has(placed) || isPrivateFile(file)
    ? file
    : { ...file, content: contentOf(await readFile(path.join(work, change.path), 'utf8')) };
};

/** What changed below the working directory, by place, and whether one of the store's own files did. */
export const fileRecords = async (
  work: string,
  states: { readonly after: Manifest; readonly before: Manifest; readonly touched: readonly string[] },
  places: Places,
): Promise<{ readonly files: FileRecord[]; readonly mayHaveStored: boolean }> => {
  // Directories the harness chose to put the others in say nothing about the application.
  const above = new Set([places.home, places.logs].map((location) => path.posix.dirname(location)));
  const changes = manifestChanges(states.before, states.after)
    .filter((change) => !above.has(path.posix.join(INNER.work, change.path)))
    .map((change) => ({ change, placed: placeOf(change.path, places) }));
  const files = await Promise.all(
    changes
      .filter(({ placed }) => !STORE_FILES.test(placed))
      .map(({ change, placed }) => describe(work, change, placed, states.after)),
  );
  const changed = new Set(changes.map(({ change }) => change.path));
  const touched = states.touched
    .filter((file) => !changed.has(file))
    .map((file): FileRecord => ({ change: 'touched', path: placeOf(file, places) }));
  return {
    files: [...files, ...touched].sort((one, other) => byCodeUnit(one.path, other.path)),
    mayHaveStored: changes.some(({ placed }) => STORE_FILES.test(placed)),
  };
};
