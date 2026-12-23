import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { byCodeUnit, type JsonValue } from '../digest';
import { INNER } from '../sandbox/environment';
import { type FileChange, type Manifest, manifestChanges } from '../sandbox/world';
import type { Places } from './adapter';
import { labelPlaces } from './places';
import { readWire } from './wire';

const STORE_FILES = /^<home>\/\.config\/ai-usage\/usage-store\.sqlite(?:-wal|-shm)?$/;

/**
 * Files whose content and layout are the implementation's own affair: its log, its caches, and the directory a
 * serving engine coordinates in. That one of them was written is observed. Two implementations need not agree on it.
 */
const PRIVATE_FILES = /^(?:<logs>|<home>\/\.cache|<home>\/\.config\/ai-usage\/(?:engine|[a-z-]+-cache\.json))(?:\/|$)/;

/** A changed file. One that people or other programs read is told with its mode and content. */
export interface FileRecord {
  /** `touched`: a file the scenario wrote has the same content and another modification time. */
  readonly change: FileChange['change'] | 'touched';
  readonly content?: JsonValue;
  readonly mode?: string;
  readonly path: string;
}

export const isPrivateFile = (file: FileRecord): boolean => PRIVATE_FILES.test(file.path);

/** The application's own log of what it did. Written on every invocation, whatever was asked. */
export const isLog = (file: FileRecord): boolean => file.path === '<logs>' || file.path.startsWith('<logs>/');

const describe = async (work: string, change: FileChange, placed: string, after: Manifest): Promise<FileRecord> => {
  const file = { change: change.change, path: placed };
  const [kind, mode = ''] = after.get(change.path)?.split(' ') ?? [];
  // Only what the walk found to be a regular file is opened: a link could lead out of the sandbox.
  return kind !== 'file' || isPrivateFile(file)
    ? file
    : { ...file, content: readWire(await readFile(path.join(work, change.path), 'utf8')), mode };
};

const placeOf = (relativePath: string, places: Places): string =>
  String(labelPlaces(path.posix.join(INNER.work, relativePath), places));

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
