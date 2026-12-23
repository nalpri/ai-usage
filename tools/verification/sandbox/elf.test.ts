import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readElf, systemLibrariesOf } from './elf';
import { loadedObjects, resolveHostTools } from './host-tools';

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

describe('a program nobody trusts', () => {
  test('gets no file outside the libraries of the system', async () => {
    await writeFile(path.join(directory, 'libown.so'), '');
    const own = path.join(directory, 'libown.so');
    expect(await systemLibrariesOf([await programNaming(own, ['libown.so', '../../etc/passwd'], directory)])).toEqual(
      [],
    );
    expect(await systemLibrariesOf([await programNaming('/lib/../etc/passwd', ['/etc/passwd'], '/etc')])).toEqual([]);
    expect(await systemLibrariesOf([await programNaming('/etc/passwd', ['passwd', 'shadow'], '/etc')])).toEqual([]);
  });
});
