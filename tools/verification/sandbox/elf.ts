import { type FileHandle, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

const HEADER_BYTES = 64;
const PROGRAM_ENTRY_BYTES = 56;
const DYNAMIC_ENTRY_BYTES = 16;
const ELF_64_LITTLE_ENDIAN = '7f454c460201';
const LOADED_SEGMENT = 1;
const DYNAMIC_SEGMENT = 2;
const PROGRAM_INTERPRETER = 3;
const NEEDED_LIBRARY = 1;
const STRING_TABLE = 5;
/** The older and the newer way to say where a program looks first. */
const SEARCH_PATHS: ReadonlySet<number> = new Set([15, 29]);
/** The file may be anybody's: what it declares is read up to these sizes and no further. */
const MOST_DYNAMIC_BYTES = 64 * 1024;
const LONGEST_TEXT_BYTES = 4096;
/** Libraries, and directories to look for them in, that one file may name. */
const MOST_NAMES = 256;

/** What an ELF program says of the files it is loaded with. */
export interface Elf {
  /** The dynamic loader it names. A program that is linked statically names none. */
  readonly interpreter?: string;
  readonly needed: readonly string[];
  /** Directories to look in before the usual ones, as they are written in the file. */
  readonly searchPaths: readonly string[];
}

interface Segment {
  readonly address: number;
  readonly bytes: number;
  readonly offset: number;
  readonly type: number;
}

/** What is there of what a header names: nothing at a place the file does not have, and no more than it holds. */
const readAt = async (file: FileHandle, offset: number, wanted: number): Promise<Buffer> => {
  const { size } = await file.stat();
  if (!(Number.isSafeInteger(offset) && offset >= 0 && offset < size)) {
    return Buffer.alloc(0);
  }
  const bytes = Math.min(wanted, size - offset);
  const buffer = Buffer.alloc(bytes);
  const { bytesRead } = await file.read(buffer, 0, bytes, offset);
  return buffer.subarray(0, bytesRead);
};

const readText = async (file: FileHandle, offset: number, limit = LONGEST_TEXT_BYTES): Promise<string> => {
  const bytes = await readAt(file, offset, Math.min(limit, LONGEST_TEXT_BYTES));
  const end = bytes.indexOf(0);
  return bytes.toString('utf8', 0, end < 0 ? 0 : end);
};

const readSegments = async (file: FileHandle, header: Buffer): Promise<Segment[]> => {
  if (header.readUInt16LE(54) !== PROGRAM_ENTRY_BYTES) {
    return [];
  }
  const tableBytes = PROGRAM_ENTRY_BYTES * header.readUInt16LE(56);
  const table = await readAt(file, Number(header.readBigUInt64LE(32)), tableBytes);
  if (table.length < tableBytes) {
    // No system starts a program whose table is not all there.
    return [];
  }
  return Array.from({ length: Math.floor(table.length / PROGRAM_ENTRY_BYTES) }, (_, index) => {
    const at = index * PROGRAM_ENTRY_BYTES;
    return {
      address: Number(table.readBigUInt64LE(at + 16)),
      bytes: Number(table.readBigUInt64LE(at + 32)),
      offset: Number(table.readBigUInt64LE(at + 8)),
      type: table.readUInt32LE(at),
    };
  });
};

const readDynamic = async (file: FileHandle, segments: readonly Segment[]): Promise<(readonly [number, number])[]> => {
  const dynamic = segments.find(({ type }) => type === DYNAMIC_SEGMENT);
  if (dynamic === undefined) {
    return [];
  }
  const table = await readAt(file, dynamic.offset, Math.min(dynamic.bytes, MOST_DYNAMIC_BYTES));
  return Array.from({ length: Math.floor(table.length / DYNAMIC_ENTRY_BYTES) }, (_, index) => {
    const at = index * DYNAMIC_ENTRY_BYTES;
    return [Number(table.readBigUInt64LE(at)), Number(table.readBigUInt64LE(at + 8))] as const;
  });
};

/** Reads the headers of a 64-bit ELF file and runs nothing. Any other file is none, a script for instance. */
export const readElf = async (binary: string): Promise<Elf | undefined> => {
  const file = await open(binary);
  try {
    const header = await readAt(file, 0, HEADER_BYTES);
    if (header.length < HEADER_BYTES || header.toString('hex', 0, 6) !== ELF_64_LITTLE_ENDIAN) {
      return;
    }
    const segments = await readSegments(file, header);
    const entries = await readDynamic(file, segments);
    const named = segments.find(({ type }) => type === PROGRAM_INTERPRETER);
    const interpreter = named === undefined ? '' : await readText(file, named.offset, named.bytes);
    // The entries hold addresses in memory. The segment that is loaded there says where that is in the file.
    const strings = entries.find(([tag]) => tag === STRING_TABLE)?.[1] ?? 0;
    const holder = segments.find(
      ({ address, bytes, type }) => type === LOADED_SEGMENT && strings >= address && strings < address + bytes,
    );
    const textsOf = async (isWanted: (tag: number) => boolean): Promise<string[]> =>
      holder === undefined
        ? []
        : await Promise.all(
            entries
              .filter(([tag]) => isWanted(tag))
              .slice(0, MOST_NAMES)
              .map(([, at]) => readText(file, strings - holder.address + holder.offset + at)),
          );
    return {
      ...(interpreter === '' ? {} : { interpreter }),
      needed: await textsOf((tag) => tag === NEEDED_LIBRARY),
      searchPaths: (await textsOf((tag) => SEARCH_PATHS.has(tag)))
        .flatMap((list) => list.split(':'))
        .slice(0, MOST_NAMES),
    };
  } finally {
    await file.close();
  }
};

/** Where a system keeps the libraries it installs. A program may ask for one from here and from nowhere else. */
const LIBRARY_ROOTS = ['/nix/store/', '/lib/', '/lib64/', '/usr/lib/', '/usr/lib64/'] as const;
/** In the order in which the loader of a common distribution looks. */
const USUAL_DIRECTORIES = [
  '/lib/x86_64-linux-gnu',
  '/usr/lib/x86_64-linux-gnu',
  '/lib64',
  '/usr/lib64',
  '/lib',
  '/usr/lib',
] as const;
const LIBRARY_NAME = /^[\w.+-]+\.so(?:\.\d+)*$/;
const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * Whether a path is absolute, written the one way that says where it leads, and on one line. A sandbox puts a file of
 * the host at the same path below a directory of its own: any other spelling could lead out of that directory.
 */
export const isCanonicalPath = (file: string): boolean =>
  path.isAbsolute(file) && path.resolve(file) === file && !CONTROL_CHARACTER.test(file);

const isInstalled = (file: string): boolean =>
  isCanonicalPath(file) && LIBRARY_ROOTS.some((root) => file.startsWith(root));

/** Whether a file is a library this system installed: by its own path, and by the one its links lead to. */
export const isSystemLibrary = async (file: string): Promise<boolean> => {
  if (!(isInstalled(file) && LIBRARY_NAME.test(path.basename(file)))) {
    return false;
  }
  const located = await realpath(file).catch(() => undefined);
  return located !== undefined && isInstalled(located) && (await stat(located)).isFile();
};

/**
 * The loader and every library that programs nobody trusts are loaded with, found from their headers alone: a loader
 * asked for its list is one that the program named. A library that is not one of the system is left out. The program
 * then fails to start inside its sandbox, and says which one it misses.
 */
export const systemLibrariesOf = async (programs: readonly string[]): Promise<string[]> => {
  const found = new Set<string>();
  const locate = async (name: string, directories: readonly string[]): Promise<string | undefined> => {
    // One that is named by a path is not looked for. It is then missing, and the program says so.
    for (const directory of LIBRARY_NAME.test(name) ? directories : []) {
      const candidate = path.join(directory, name);
      if (path.isAbsolute(directory) && (await isSystemLibrary(candidate))) {
        return candidate;
      }
    }
  };
  const visit = async (binary: string, loaderDirectory: string | undefined): Promise<void> => {
    const elf = await readElf(binary);
    if (elf === undefined) {
      return;
    }
    const { interpreter, needed, searchPaths } = elf;
    const beside = interpreter === undefined ? loaderDirectory : path.dirname(interpreter);
    if (interpreter !== undefined && (await isSystemLibrary(interpreter))) {
      found.add(interpreter);
    }
    const directories = [...searchPaths, ...(beside === undefined ? [] : [beside]), ...USUAL_DIRECTORIES];
    for (const name of needed) {
      const library = await locate(name, directories);
      if (library !== undefined && !found.has(library)) {
        found.add(library);
        await visit(library, beside);
      }
    }
  };
  for (const program of programs) {
    await visit(program, undefined);
  }
  return [...found].sort();
};
