import { constants, type FileHandle, mkdir, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { concurrently } from '../concurrently';
import { errorCode, VerificationRefusal } from '../refusal';

const MEBIBYTE = 1024 * 1024;

export interface SnapshotLimits {
  readonly bytes: number;
  readonly entries: number;
  readonly fileBytes: number;
}

/** Far more than native programs and static pages need. */
const LIMITS: SnapshotLimits = { bytes: 1024 * MEBIBYTE, entries: 50_000, fileBytes: 256 * MEBIBYTE };
const CHUNK_BYTES = MEBIBYTE;
const FILES_AT_ONCE = 8;
const OWNER_EXECUTES = 0o100;

/** A link is not followed, and nothing that waits for a writer keeps the reader waiting. */
const AS_IT_IS = constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK;

const refused = (code: string, message: string): VerificationRefusal =>
  new VerificationRefusal(`candidate.${code}`, message);

/** What may still be copied. */
interface Room {
  bytes: number;
  entries: number;
}

/** Opens what a directory that is held open has under a name, and not what somebody may put in its way meanwhile. */
const openEntry = async (directory: FileHandle, name: string, place: string): Promise<FileHandle> => {
  try {
    return await open(`/proc/self/fd/${directory.fd}/${name}`, AS_IT_IS);
  } catch (error) {
    if (errorCode(error) === 'EACCES') {
      throw refused('unreadable', `${place} cannot be read.`);
    }
    // A link, a socket, or an entry that is gone since it was listed.
    throw refused('unexpected-entry', `${place} is no plain file and no directory.`);
  }
};

const copyFile = async (
  source: FileHandle,
  target: string,
  place: string,
  { fileBytes }: SnapshotLimits,
  room: Room,
): Promise<void> => {
  const { mode, size } = await source.stat();
  const isProgram = Math.floor(mode / OWNER_EXECUTES) % 2 === 1;
  const copy = await open(target, 'wx', isProgram ? 0o700 : 0o600);
  try {
    // Never empty, so that a file which says it is, and is not, is read as well.
    const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size + 1));
    let copied = 0;
    for (let piece = await source.read(chunk); piece.bytesRead > 0; piece = await source.read(chunk)) {
      const { bytesRead } = piece;
      copied += bytesRead;
      room.bytes -= bytesRead;
      if (copied > fileBytes || room.bytes < 0) {
        throw refused('too-large', `${place} is more than a candidate may hold.`);
      }
      await copy.writeFile(chunk.subarray(0, bytesRead));
    }
  } finally {
    await copy.close();
  }
};

/**
 * Copies a candidate into a new directory that nobody else writes to: what is digested, read and run is then one and
 * the same, whatever happens to the original. Only plain files and directories are copied, up to a limit. Anything
 * else is refused, and no link is followed on the way, so that nothing outside the candidate is ever read.
 */
export const copySnapshot = async (from: string, to: string, limits: SnapshotLimits = LIMITS): Promise<void> => {
  const room: Room = { bytes: limits.bytes, entries: limits.entries };
  const copyDirectory = async (source: FileHandle, target: string, below: string): Promise<void> => {
    await mkdir(target, { mode: 0o700 });
    const names = await readdir(`/proc/self/fd/${source.fd}`);
    room.entries -= names.length;
    if (room.entries < 0) {
      throw refused('too-large', 'The candidate holds too many files.');
    }
    const directories: string[] = [];
    await concurrently(names, FILES_AT_ONCE, async (name) => {
      const place = JSON.stringify(path.join(below, name));
      const entry = await openEntry(source, name, place);
      try {
        const stats = await entry.stat();
        if (stats.isDirectory()) {
          directories.push(name);
        } else if (stats.isFile()) {
          await copyFile(entry, path.join(target, name), place, limits, room);
        } else {
          throw refused('unexpected-entry', `${place} is no plain file and no directory.`);
        }
      } finally {
        await entry.close();
      }
    });
    for (const name of directories) {
      const place = path.join(below, name);
      const entry = await openEntry(source, name, JSON.stringify(place));
      try {
        await copyDirectory(entry, path.join(target, name), place);
      } finally {
        await entry.close();
      }
    }
  };
  const candidate = await open(from, AS_IT_IS + constants.O_DIRECTORY).catch(() => {
    throw refused('not-found', 'There is no candidate at this place.');
  });
  try {
    await copyDirectory(candidate, to, '');
  } finally {
    await candidate.close();
  }
};
