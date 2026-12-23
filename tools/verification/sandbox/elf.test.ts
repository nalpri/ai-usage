import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isCanonicalPath, readElf, systemLibrariesOf } from './elf';
import { loadedObjects, programInterpreter, resolveHostTools, runtimeFiles, withLibraries } from './host-tools';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'elf-'));
});
afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const HEADER = 64;
const ENTRY = 56;

/** The headers of a program that names these files, and nothing that could run. */
const programNaming = async (
  interpreter: string,
  needed: readonly string[],
  searchPath = '/nowhere',
): Promise<string> => {
  const strings = Buffer.from(`\0${[interpreter, searchPath, ...needed].join('\0')}\0`);
  const at = (text: string): number => strings.indexOf(`\0${text}\0`) + 1;
  const dynamic = [...needed.map((name) => [1, at(name)]), [29, at(searchPath)], [5, 0x10_00], [0, 0]];
  const texts = HEADER + 3 * ENTRY;
  const table = texts + strings.length;
  const bytes = Buffer.alloc(table + 16 * dynamic.length);
  bytes.write('7f454c460201', 'hex');
  bytes.writeBigUInt64LE(BigInt(HEADER), 32);
  bytes.writeUInt16LE(ENTRY, 54);
  bytes.writeUInt16LE(3, 56);
  const segments = [
    { address: 0x10_00, offset: texts, size: strings.length, type: 1 },
    { address: 0, offset: table, size: 16 * dynamic.length, type: 2 },
    { address: 0, offset: texts + at(interpreter), size: interpreter.length + 1, type: 3 },
  ];
  for (const [index, { address, offset, size, type }] of segments.entries()) {
    const entry = HEADER + index * ENTRY;
    bytes.writeUInt32LE(type, entry);
    bytes.writeBigUInt64LE(BigInt(offset), entry + 8);
    bytes.writeBigUInt64LE(BigInt(address), entry + 16);
    bytes.writeBigUInt64LE(BigInt(size), entry + 32);
  }
  strings.copy(bytes, texts);
  for (const [index, [tag = 0, value = 0]] of dynamic.entries()) {
    bytes.writeBigUInt64LE(BigInt(tag), table + 16 * index);
    bytes.writeBigUInt64LE(BigInt(value), table + 16 * index + 8);
  }
  const file = path.join(directory, 'program');
  await writeFile(file, bytes);
  return file;
};

/** Where `/lib` is a link to `/usr/lib`, one library has two names, and either one loads it. */
const filesBehind = async (libraries: readonly string[]): Promise<string[]> => [
  ...new Set((await Promise.all(libraries.map((library) => realpath(library)))).sort()),
];

describe('the headers of a program', () => {
  test('name the files that its own loader says it loads', async () => {
    const tools = await resolveHostTools();
    for (const program of [process.execPath, ...Object.values(tools)]) {
      const named = await filesBehind(await systemLibrariesOf([program]));
      expect(named).toEqual(await filesBehind(await loadedObjects(program)));
    }
  });

  test('are read as they are written', async () => {
    const program = await programNaming('/lib64/ld-linux-x86-64.so.2', ['libone.so.1', 'libtwo.so'], '/one:$ORIGIN');
    expect(await readElf(program)).toEqual({
      interpreter: '/lib64/ld-linux-x86-64.so.2',
      needed: ['libone.so.1', 'libtwo.so'],
      searchPaths: ['/one', '$ORIGIN'],
    });
  });

  test('of a script, an empty file or a damaged one name nothing', async () => {
    const file = path.join(directory, 'other');
    for (const content of ['#!/bin/sh\n', '', Buffer.from('7f454c460201', 'hex')]) {
      await writeFile(file, content);
      expect(await readElf(file)).toBeUndefined();
      expect(await systemLibrariesOf([file])).toEqual([]);
    }
  });
});

const INSTALLED_LIBRARY = /^\/(?:nix\/store|lib|lib64|usr\/lib|usr\/lib64)\/.+\.so[.\d]*$/;

describe('a program nobody trusts', () => {
  test('that names more of itself than it holds is read no further', async () => {
    const header = Buffer.alloc(64);
    header.write('7f454c460201', 'hex');
    header.writeBigUInt64LE(64n, 32);
    header.writeUInt16LE(56, 54);
    header.writeUInt16LE(65_535, 56);
    const file = path.join(directory, 'claims-a-table');
    await writeFile(file, header);
    expect(await readElf(file)).toEqual({ needed: [], searchPaths: [] });
  });

  test('gets no file outside the libraries of the system', async () => {
    await writeFile(path.join(directory, 'libown.so'), '');
    const own = path.join(directory, 'libown.so');
    expect(await systemLibrariesOf([await programNaming(own, ['libown.so', '../../etc/passwd'], directory)])).toEqual(
      [],
    );
    expect(await systemLibrariesOf([await programNaming('/lib/../etc/passwd', ['/etc/passwd'], '/etc')])).toEqual([]);
    expect(await systemLibrariesOf([await programNaming('/etc/passwd', ['passwd', 'shadow'], '/etc')])).toEqual([]);
  });

  test('gets its loader and its libraries by their one true spelling and by no other', async () => {
    const loader = (await programInterpreter((await resolveHostTools()).cat)) ?? '';
    const [directoryOf, name] = [path.dirname(loader), path.basename(loader)];
    expect(await systemLibrariesOf([await programNaming(loader, [])])).toEqual([loader]);
    const spellings = [
      `/..${loader}`,
      `/../../../..${loader}`,
      `/${loader}`,
      `${directoryOf}/./${name}`,
      `${directoryOf}//${name}`,
      `${directoryOf}/../${path.basename(directoryOf)}/${name}`,
      `${loader}/`,
      `${loader}\n`,
      `${loader}\trw`,
      `${loader}\nrw\t/\t/mnt.so`,
      `/lib/\u0085/../${name}`,
      loader.slice(1),
    ];
    for (const spelling of spellings) {
      expect(await systemLibrariesOf([await programNaming(spelling, [])])).toEqual([]);
      // As a library, one that is looked for has a name and no path.
      expect(await systemLibrariesOf([await programNaming('/nowhere', [spelling], directoryOf)])).toEqual([]);
    }
    // A directory may be spelled as it likes: what is mounted is not.
    const libraries = await systemLibrariesOf([await programNaming('/nowhere', [name], `${directoryOf}/../lib/.`)]);
    expect(libraries.every((library) => isCanonicalPath(library))).toBeTrue();
  });

  test('gets no directory that is named like a library', async () => {
    const tools = await resolveHostTools();
    const store = path.dirname(path.dirname((await programInterpreter(tools.cat)) ?? ''));
    expect(await systemLibrariesOf([await programNaming(store, [path.basename(store)], path.dirname(store))])).toEqual(
      [],
    );
  });

  test('is read to the end whatever its headers say, and gains nothing by it', async () => {
    const loader = (await programInterpreter((await resolveHostTools()).cat)) ?? '';
    const whole = await readFile(await programNaming(loader, ['libc.so.6', 'libm.so.6'], path.dirname(loader)));
    const file = path.join(directory, 'damaged');
    // The same faults in every run.
    let seed = 1;
    const next = (below: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    const extremes = [0, 1, 0x7f, 0x80, 0xff];
    for (let round = 0; round < 1500; round += 1) {
      const bytes = Buffer.from(whole);
      for (let fault = 0; fault <= next(6); fault += 1) {
        // Behind the six bytes that say what kind of file it is.
        bytes[6 + next(bytes.length - 6)] = extremes[next(extremes.length)] ?? 0;
      }
      await writeFile(file, bytes.subarray(0, next(4) === 0 ? next(bytes.length) : bytes.length));
      for (const library of await systemLibrariesOf([file])) {
        expect(isCanonicalPath(library)).toBeTrue();
        expect(library).toMatch(INSTALLED_LIBRARY);
      }
    }
  });

  test('that names more than any program does is read as far as one would', async () => {
    const many = Array.from({ length: 2000 }, (_, index) => `lib${index}.so`);
    const paths = Array.from({ length: 500 }, () => '/lib').join(':');
    const elf = await readElf(await programNaming('/nowhere', many, paths));
    expect(elf?.needed.length).toBeLessThan(many.length);
    expect(elf?.searchPaths.length).toBeLessThan(500);
  });
});

describe('the files a sandbox is given', () => {
  test('are refused when one of them is no library of the system or is spelled otherwise', async () => {
    const tools = await resolveHostTools();
    const loader = (await programInterpreter(tools.cat)) ?? '';
    const given = (library: string) => runtimeFiles(withLibraries(tools, [library]), process.execPath);
    expect(await given(loader)).toContain(loader);
    for (const library of ['/etc/passwd', `/..${loader}`, `${loader}\nrw\t/\t/x.so`, path.join(directory, 'own.so')]) {
      await expect(given(library)).rejects.toThrow('not a library of this system');
    }
  });
});
