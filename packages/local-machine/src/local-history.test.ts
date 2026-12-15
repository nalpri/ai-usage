import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';
import fs, { type BigIntStats, type PathLike, type StatOptions, type Stats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { constants as zlibConstants, zstdCompressSync } from 'node:zlib';
import { isMissingHistoryFileError, LocalHistoryError } from '@ai-usage/local-machine/errors';
import {
  HISTORY_ARCHIVE_MAX_DECOMPRESSED_BYTES,
  HISTORY_JSONL_MAX_BYTES,
  HISTORY_LINE_MAX_BYTES,
} from '@ai-usage/local-machine/history-budgets';
import {
  createBoundedLineEmitter,
  createLocalHistoryStorage,
  historyPath,
  type LocalHistoryStorage as LocalHistoryStorageService,
  readConfigFileText,
  readRegularFileText,
  walkFiles,
  walkNewestFiles,
} from '@ai-usage/local-machine/local-history';
import { aiUsageConfigPath, machineConfigPath } from '@ai-usage/local-machine/machine-config';
import { firstExisting, resolvePathCandidates, resolvePaths } from '@ai-usage/local-machine/platform-paths';
import { TestMemoryStorage } from '@ai-usage/local-machine/testing/memory-storage';
import { Effect, Fiber } from 'effect';

const PREVIOUS_AGGREGATE_HISTORY_LIMIT_BYTES = 2 * 1024 * 1024 * 1024;
const SIMULATED_LARGE_SESSION_BYTES = 600 * 1024 * 1024;

const originalLstatSync = fs.lstatSync;
let beforeLstatRead: ((filePath: PathLike) => void) | undefined;

function instrumentedLstatSync(
  filePath: PathLike,
  options?: StatOptions & { bigint?: false | undefined; throwIfNoEntry?: true | undefined },
): Stats;
function instrumentedLstatSync(
  filePath: PathLike,
  options: StatOptions & { bigint: true; throwIfNoEntry?: true | undefined },
): BigIntStats;
function instrumentedLstatSync(
  filePath: PathLike,
  options: StatOptions & { bigint?: false | undefined; throwIfNoEntry: false },
): Stats | undefined;
function instrumentedLstatSync(
  filePath: PathLike,
  options: StatOptions & { bigint: true; throwIfNoEntry: false },
): BigIntStats | undefined;
function instrumentedLstatSync(
  filePath: PathLike,
  options: StatOptions & { throwIfNoEntry?: true | undefined },
): BigIntStats | Stats;
function instrumentedLstatSync(filePath: PathLike, options?: StatOptions): BigIntStats | Stats | undefined;
function instrumentedLstatSync(filePath: PathLike, options?: StatOptions): BigIntStats | Stats | undefined {
  beforeLstatRead?.(filePath);
  return originalLstatSync(filePath, options);
}

test('reads exact-limit regular UTF-8 files and rejects limit+1 and symlinks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-read-'));
  try {
    const exactPath = path.join(root, 'exact.txt');
    fs.writeFileSync(exactPath, '1234');
    expect(readRegularFileText(exactPath, 4)).toBe('1234');
    expect(() => readRegularFileText(exactPath, 3)).toThrow('3-byte limit');
    const linkPath = path.join(root, 'link.txt');
    fs.symlinkSync(exactPath, linkPath);
    expect(() => readRegularFileText(linkPath, 4)).toThrow('not a regular file');
    const invalidPath = path.join(root, 'invalid.txt');
    fs.writeFileSync(invalidPath, Uint8Array.from([0xff]));
    expect(() => readRegularFileText(invalidPath, 1)).toThrow();
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('readConfigText follows config symlinks while keeping the hardened target read', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-config-'));
  try {
    const storage = createLocalHistoryStorage(root);
    const targetPath = path.join(root, 'settings.json');
    fs.writeFileSync(targetPath, '{"cleanupPeriodDays":9999}');
    const linkPath = path.join(root, 'settings-link.json');
    fs.symlinkSync(targetPath, linkPath);

    // Dotfiles managers install configs as symlinks; the config read resolves
    // them where the history read (below) must keep rejecting them.
    expect(Effect.runSync(storage.readConfigText(linkPath))).toBe('{"cleanupPeriodDays":9999}');
    expect(() => Effect.runSync(storage.readConfigText(linkPath, 4))).toThrow();
    expect(() => Effect.runSync(storage.readText(linkPath))).toThrow();

    const secondLinkPath = path.join(root, 'settings-link-2.json');
    fs.symlinkSync(linkPath, secondLinkPath);
    expect(readConfigFileText(secondLinkPath)).toBe('{"cleanupPeriodDays":9999}');

    const cyclePath = path.join(root, 'cycle.json');
    fs.symlinkSync(cyclePath, cyclePath);
    expect(() => readConfigFileText(cyclePath)).toThrow('cyclic');
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('visits UTF-8 lines incrementally and rejects invalid ones', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-lines-'));
  try {
    const filePath = path.join(root, 'history.jsonl');
    fs.writeFileSync(filePath, 'first\r\nsecond\nlast');
    const storage = createLocalHistoryStorage(root);
    const visited: string[] = [];
    const result = await Effect.runPromise(
      storage.readLines(filePath, (line) => visited.push(line), { maxBytes: 18, maxLineBytes: 6 }),
    );
    expect(visited).toEqual(['first', 'second', 'last']);
    expect(result).toEqual({ bytes: 18, carriageReturns: 1, lines: 3, oversizedLines: 0 });

    fs.writeFileSync(filePath, Uint8Array.from([0xff, 0x0a]));
    await expect(Effect.runPromise(storage.readLines(filePath, () => undefined))).rejects.toThrow();
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

/**
 * The reader strips a record's trailing carriage return, so a caller that needs each record's byte
 * offset (the Codex quota backfill reading an archive) has to know how many it removed.
 */
test('reports the carriage returns it stripped, for a plain file, its archive and the test double', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-carriage-returns-'));
  try {
    const content = 'first\r\nsecond\nthird\r\n\r\nlast\r';
    const visitedLines = ['first', 'second', 'third', '', 'last'];
    const plainPath = path.join(root, 'history.jsonl');
    const archivePath = path.join(root, 'history.jsonl.zst');
    fs.writeFileSync(plainPath, content);
    fs.writeFileSync(archivePath, Bun.zstdCompressSync(content));
    const storage = createLocalHistoryStorage(root);
    const memory = new TestMemoryStorage();
    memory.writeText('history.jsonl', content);
    memory.writeBytes('history.jsonl.zst', Bun.zstdCompressSync(content));
    for (const [reader, filePath] of [
      [storage, plainPath],
      [storage, archivePath],
      [memory, path.join(memory.home, 'history.jsonl')],
      [memory, path.join(memory.home, 'history.jsonl.zst')],
    ] as const) {
      const visited: string[] = [];
      const result = await Effect.runPromise(reader.readLines(filePath, (line) => visited.push(line)));
      expect(visited).toEqual(visitedLines);
      expect(result).toMatchObject({ carriageReturns: 4, lines: 5 });
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

/**
 * A pasted image lands as one base64 record far larger than the read chunk, so
 * the drop has to survive being spread across many reads. Losing that record
 * must not cost the surrounding session, which is what previously took the
 * whole collection source down.
 */
test('drops a record over the line bound and keeps reading the rest of the file', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-oversized-'));
  try {
    const filePath = path.join(root, 'history.jsonl');
    const oversized = 'x'.repeat(200_000);
    const content = `first\n${oversized}\nlast\n`;
    fs.writeFileSync(filePath, content);
    const storage = createLocalHistoryStorage(root);
    const visited: string[] = [];
    const result = await Effect.runPromise(
      storage.readLines(filePath, (line) => visited.push(line), { maxLineBytes: 1024 }),
    );
    expect(visited).toEqual(['first', 'last']);
    expect(result).toEqual({
      bytes: Buffer.byteLength(content, 'utf8'),
      carriageReturns: 0,
      lines: 2,
      oversizedLines: 1,
    });
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('counts an oversized trailing record that the file ends without terminating', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-oversized-tail-'));
  try {
    const filePath = path.join(root, 'history.jsonl');
    const content = `first\n${'x'.repeat(200_000)}`;
    fs.writeFileSync(filePath, content);
    const storage = createLocalHistoryStorage(root);
    const visited: string[] = [];
    const result = await Effect.runPromise(
      storage.readLines(filePath, (line) => visited.push(line), { maxLineBytes: 1024 }),
    );
    expect(visited).toEqual(['first']);
    expect(result).toEqual({
      bytes: Buffer.byteLength(content, 'utf8'),
      carriageReturns: 0,
      lines: 1,
      oversizedLines: 1,
    });
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('counts each oversized record separately when they are adjacent', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-oversized-run-'));
  try {
    const filePath = path.join(root, 'history.jsonl');
    const oversized = 'x'.repeat(200_000);
    const content = `${oversized}\n${oversized}\nlast\n`;
    fs.writeFileSync(filePath, content);
    const storage = createLocalHistoryStorage(root);
    const visited: string[] = [];
    const result = await Effect.runPromise(
      storage.readLines(filePath, (line) => visited.push(line), { maxLineBytes: 1024 }),
    );
    expect(visited).toEqual(['last']);
    expect(result).toEqual({
      bytes: Buffer.byteLength(content, 'utf8'),
      carriageReturns: 0,
      lines: 1,
      oversizedLines: 2,
    });
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

const emitPieces = (pieces: readonly string[], maxLineBytes: number) => {
  const visited: string[] = [];
  const emitter = createBoundedLineEmitter((line) => visited.push(line), maxLineBytes);
  for (const piece of pieces) {
    emitter.push(piece);
  }
  emitter.finish();
  return { lines: emitter.lines, oversizedLines: emitter.oversizedLines, visited };
};

/**
 * Codex rollouts carry single records of several megabytes, each spread over
 * hundreds of read chunks. Re-scanning the whole buffered record on every
 * chunk made a cold pass quadratic in record length and drove its memory peak
 * to several gigabytes of discarded copies.
 */
test('assembles a record spread over thousands of pushes in linear work', () => {
  const piece = 'x'.repeat(4096);
  const pieceCount = 2048;
  const visited: string[] = [];
  const emitter = createBoundedLineEmitter((line) => visited.push(line), 32 * 1024 * 1024);
  const startedAt = performance.now();
  for (let index = 0; index < pieceCount; index++) {
    emitter.push(piece);
  }
  emitter.push('\n');
  emitter.finish();
  const elapsedMs = performance.now() - startedAt;
  expect(visited.map((line) => line.length)).toEqual([piece.length * pieceCount]);
  expect(elapsedMs).toBeLessThan(1000);
}, 30_000);

test('joins records across pushes, including a carriage return split from its newline', () => {
  expect(emitPieces(['ab', 'cd\r', '\nef\n', '', '\n', 'gh'], 1024)).toEqual({
    lines: 4,
    oversizedLines: 0,
    visited: ['abcd', 'ef', '', 'gh'],
  });
});

test('bounds a record by its UTF-8 bytes whether it arrives whole or split', () => {
  // 'é' is 2 bytes, '—' 3 and '😀' 4: nine bytes in all.
  const atBound = 'é—😀';
  const overBound = `a${atBound}`;
  expect(emitPieces([`${atBound}\n`], 9)).toEqual({ lines: 1, oversizedLines: 0, visited: [atBound] });
  expect(emitPieces(['é', '—😀', '\n'], 9)).toEqual({ lines: 1, oversizedLines: 0, visited: [atBound] });
  expect(emitPieces([`${overBound}\nnext\n`], 9)).toEqual({ lines: 1, oversizedLines: 1, visited: ['next'] });
  expect(emitPieces(['aé', '—😀', '\nnext\n'], 9)).toEqual({ lines: 1, oversizedLines: 1, visited: ['next'] });
});

test('discards a record once its unterminated bytes pass the bound and resumes after its newline', () => {
  expect(emitPieces(['ok\nlong', 'erthan8', 'bytes', '\nnext\n'], 8)).toEqual({
    lines: 2,
    oversizedLines: 1,
    visited: ['ok', 'next'],
  });
  // One push closes a discarded record and starts another over the bound.
  expect(emitPieces(['x'.repeat(10), `x\n${'y'.repeat(10)}`], 8)).toEqual({
    lines: 0,
    oversizedLines: 2,
    visited: [],
  });
});

test('closes the trailing record at finish', () => {
  expect(emitPieces(['a\nb'], 8)).toEqual({ lines: 2, oversizedLines: 0, visited: ['a', 'b'] });
  expect(emitPieces(['a\n\r'], 8)).toEqual({ lines: 2, oversizedLines: 0, visited: ['a', ''] });
  expect(emitPieces(['a\n', 'x'.repeat(20)], 8)).toEqual({ lines: 1, oversizedLines: 1, visited: ['a'] });
  expect(emitPieces([], 8)).toEqual({ lines: 0, oversizedLines: 0, visited: [] });
});

test('counts the payload before a single trailing CR at every UTF-8 cut', () => {
  for (const [text, expected, carriageReturns, oversizedLines] of [
    ['{}\r\n', ['{}'], 1, 0],
    ['{}\r', ['{}'], 1, 0],
    ['é\r\n\n', ['é', ''], 1, 0],
    ['a\r\r\n', ['a\r'], 1, 0],
    ['{}\r\r\nx', ['x'], 0, 1],
    ['{}\rx\n\r\n', [''], 1, 1],
    ['é!\r\nok\n', ['ok'], 0, 1],
    ['{}\rX', [], 0, 1],
  ] as const) {
    const bytes = Buffer.from(text);
    for (let start = 0; start <= bytes.length; start++) {
      for (let end = start; end <= bytes.length; end++) {
        const decoder = new TextDecoder('utf-8', { fatal: true });
        const visited: string[] = [];
        const emitter = createBoundedLineEmitter((line) => visited.push(line), 2);
        for (const piece of [bytes.subarray(0, start), bytes.subarray(start, end), bytes.subarray(end)]) {
          emitter.push(decoder.decode(piece, { stream: true }));
          emitter.push('');
        }
        emitter.push(decoder.decode());
        emitter.finish();
        expect({
          visited,
          lines: emitter.lines,
          carriageReturns: emitter.carriageReturns,
          oversizedLines: emitter.oversizedLines,
        }).toEqual({ visited: [...expected], lines: expected.length, carriageReturns, oversizedLines });
      }
    }
  }
});

test('accepts a full payload with CR on either side of the 64 KiB read boundary', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-crlf-'));
  try {
    const reader = createLocalHistoryStorage(root);
    for (const first of [65_533, 65_534]) {
      const payload = 'x'.repeat(65_536);
      const content = `${'a'.repeat(first)}\n${payload}\r\n${payload}!\r\n{}\n`;
      for (const name of ['history.jsonl', 'history.jsonl.zst']) {
        const filePath = path.join(root, name);
        fs.writeFileSync(filePath, name.endsWith('.zst') ? Bun.zstdCompressSync(content) : content);
        const visited: number[] = [];
        const read = await Effect.runPromise(
          reader.readLines(filePath, (line) => visited.push(line.length), { maxLineBytes: 65_536 }),
        );
        expect(visited).toEqual([first, 65_536, 2]);
        expect(read).toEqual({ bytes: content.length, carriageReturns: 1, lines: 3, oversizedLines: 1 });
      }
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('bounds iterative history traversal and ignores symlink entries', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-walk-'));
  try {
    fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(root, 'a', 'one.jsonl'), '1');
    fs.writeFileSync(path.join(root, 'a', 'b', 'two.jsonl'), '22');
    fs.symlinkSync(path.join(root, 'a'), path.join(root, 'linked-directory'));
    const storage = createLocalHistoryStorage(root);
    const files = await Effect.runPromise(walkFiles(storage, root, (name) => name.endsWith('.jsonl')));
    expect(files.map((file) => path.relative(root, file))).toEqual(['a/one.jsonl', 'a/b/two.jsonl']);
    await expect(Effect.runPromise(walkFiles(storage, root, () => true, { maxDepth: 0 }))).rejects.toThrow();
    await expect(Effect.runPromise(walkFiles(storage, root, () => true, { maxFiles: 1 }))).rejects.toThrow();
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

/** A history tree whose directory `failing` is listed by its parent and then fails to read with `code`. */
class FailingDirectoryStorage extends TestMemoryStorage {
  readonly #code: string;
  readonly #failing: string;

  constructor(failing: string, code: string) {
    super('/virtual/home');
    this.#failing = failing;
    this.#code = code;
    this.writeText('history/kept/one.jsonl', '1');
    this.writeText('history/vanished/two.jsonl', '2');
    this.writeText('history/three.jsonl', '3');
  }

  override readDir(dirPath: string) {
    return dirPath === this.#failing
      ? Effect.fail(
          new LocalHistoryError({
            operation: 'readDir',
            path: dirPath,
            cause: Object.assign(new Error(`${this.#code}: ${dirPath}`), { code: this.#code }),
          }),
        )
      : super.readDir(dirPath);
  }
}

const historyRoot = '/virtual/home/history';

test('skips a subdirectory that vanished between its listing and its read', async () => {
  const storage = new FailingDirectoryStorage(path.join(historyRoot, 'vanished'), 'ENOENT');
  const files = await Effect.runPromise(walkFiles(storage, historyRoot, (name) => name.endsWith('.jsonl')));
  expect(files.map((file) => path.relative(historyRoot, file)).sort()).toEqual(['kept/one.jsonl', 'three.jsonl']);
});

test('fails the walk when its root directory cannot be read, even when it vanished', async () => {
  const storage = new FailingDirectoryStorage(historyRoot, 'ENOENT');
  const result = await Effect.runPromise(Effect.result(walkFiles(storage, historyRoot, () => true)));
  expect(result._tag).toBe('Failure');
  if (result._tag === 'Failure') {
    expect(result.failure).toMatchObject({ operation: 'readDir', path: historyRoot });
  }
});

test('fails the walk when a subdirectory cannot be read for a reason other than its absence', async () => {
  const vanished = path.join(historyRoot, 'vanished');
  const storage = new FailingDirectoryStorage(vanished, 'EACCES');
  const result = await Effect.runPromise(Effect.result(walkFiles(storage, historyRoot, () => true)));
  expect(result._tag).toBe('Failure');
  if (result._tag === 'Failure') {
    expect(result.failure).toMatchObject({ operation: 'readDir', path: vanished });
  }
});

test('omits a directory entry removed between the listing and its lstat, and fails on any other lstat error', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-vanished-entry-'));
  const kept = path.join(root, 'kept.jsonl');
  const vanishing = path.join(root, 'vanishing.jsonl');
  fs.writeFileSync(kept, '1');
  fs.writeFileSync(vanishing, '2');
  let failure: 'remove' | 'deny' = 'remove';
  beforeLstatRead = (filePath) => {
    if (filePath !== vanishing) {
      return;
    }
    if (failure === 'remove') {
      fs.rmSync(vanishing);
      return;
    }
    throw Object.assign(new Error(`EACCES: ${vanishing}`), { code: 'EACCES' });
  };
  const lstatSpy = spyOn(fs, 'lstatSync').mockImplementation(instrumentedLstatSync);
  try {
    const storage = createLocalHistoryStorage(root);
    const entries = await Effect.runPromise(storage.readDir(root));
    expect(entries.map((entry) => entry.name)).toEqual(['kept.jsonl']);
    fs.writeFileSync(vanishing, '2');
    failure = 'deny';
    const denied = await Effect.runPromise(Effect.result(storage.readDir(root)));
    expect(denied._tag).toBe('Failure');
    if (denied._tag === 'Failure') {
      expect(denied.failure).toMatchObject({ operation: 'readDir', path: root });
    }
  } finally {
    beforeLstatRead = undefined;
    lstatSpy.mockRestore();
    fs.rmSync(root, { force: true, recursive: true });
  }
});

/** Five history files in two folders, `session-0` the oldest and `session-4` the newest. */
const datedHistory = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-newest-'));
  fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
  const relative = [
    'a/session-0.jsonl',
    'session-1.jsonl',
    'a/b/session-2.jsonl',
    'session-3.jsonl',
    'a/session-4.jsonl',
  ];
  for (const [index, file] of relative.entries()) {
    const filePath = path.join(root, file);
    fs.writeFileSync(filePath, String(index));
    const at = new Date(Date.UTC(2026, 11, 1, 8, index));
    fs.utimesSync(filePath, at, at);
  }
  fs.writeFileSync(path.join(root, 'notes.txt'), 'not history');
  return root;
};

const sessionKey = (fileName: string) => path.basename(fileName, '.jsonl');
const isHistory = (name: string) => name.endsWith('.jsonl');

test('builds paths from a home alone and probes candidates in order through exists', () => {
  const home = { home: '/virtual/home' };
  expect(historyPath(home, '.codex', 'sessions')).toBe('/virtual/home/.codex/sessions');
  expect(machineConfigPath(home)).toBe('/virtual/home/.config/ai-usage/machine.json');
  expect(aiUsageConfigPath(home)).toBe('/virtual/home/.config/ai-usage/config.json');
  const paths = resolvePaths(home);
  const candidates = resolvePathCandidates(home);
  expect(paths.claude.projectsDir).toBe('/virtual/home/.claude/projects');
  expect(candidates.claude.projectsDir).toEqual([paths.claude.projectsDir]);
  expect(candidates.cursor.stateVscdb[0]).toBe(paths.cursor.stateVscdb);
  const probes: string[] = [];
  const exists = (file: string) => {
    probes.push(file);
    if (file === 'unreadable') {
      return Effect.fail(new LocalHistoryError({ operation: 'exists', cause: new Error('fixture') }));
    }
    return Effect.succeed(file !== 'absent');
  };
  expect(Effect.runSync(firstExisting({ exists }, 'unreadable', 'absent', 'found', 'unused'))).toBe('found');
  expect(probes).toEqual(['unreadable', 'absent', 'found']);
});

test('both walks require only directory operations and break recency ties by path', () => {
  const directories = {
    exists: (file: string) => Effect.succeed(file === historyRoot),
    readDir: () =>
      Effect.succeed(
        ['a.jsonl', 'b.jsonl'].map((name) => ({ name, mtimeMs: 5, size: 2, isDirectory: false, isRegularFile: true })),
      ),
  };
  expect(Effect.runSync(walkFiles(directories, historyRoot, isHistory))).toEqual([
    `${historyRoot}/b.jsonl`,
    `${historyRoot}/a.jsonl`,
  ]);
  expect(Effect.runSync(walkNewestFiles(directories, historyRoot, isHistory, sessionKey, { maxFiles: 1 }))).toEqual({
    files: [`${historyRoot}/a.jsonl`],
    omittedFiles: 1,
    omittedKeys: new Set(['b']),
  });
});

test('keeps the newest history files past the file budget and names the keys it omitted', async () => {
  const root = datedHistory();
  try {
    const storage = createLocalHistoryStorage(root);
    const newest = await Effect.runPromise(walkNewestFiles(storage, root, isHistory, sessionKey, { maxFiles: 2 }));
    expect(newest.files.map((file) => path.relative(root, file)).sort()).toEqual([
      'a/session-4.jsonl',
      'session-3.jsonl',
    ]);
    expect(newest.omittedFiles).toBe(3);
    expect([...newest.omittedKeys].sort()).toEqual(['session-0', 'session-1', 'session-2']);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('returns every history file in walk order when they fit the file budget', async () => {
  const root = datedHistory();
  try {
    const storage = createLocalHistoryStorage(root);
    const newest = await Effect.runPromise(walkNewestFiles(storage, root, isHistory, sessionKey));
    expect(newest.files).toEqual(await Effect.runPromise(walkFiles(storage, root, isHistory)));
    expect(newest.files).toHaveLength(5);
    expect(newest.omittedFiles).toBe(0);
    expect(newest.omittedKeys.size).toBe(0);
    const absent = await Effect.runPromise(walkNewestFiles(storage, path.join(root, 'absent'), isHistory, sessionKey));
    expect(absent).toEqual({ files: [], omittedFiles: 0, omittedKeys: new Set() });
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('fails the newest-files walk past the visited-file bound', async () => {
  const root = datedHistory();
  try {
    const storage = createLocalHistoryStorage(root);
    const result = await Effect.runPromise(
      Effect.result(walkNewestFiles(storage, root, isHistory, sessionKey, { maxFiles: 2, maxVisitedFiles: 4 })),
    );
    expect(result._tag).toBe('Failure');
    if (result._tag === 'Failure') {
      expect(result.failure).toMatchObject({ operation: 'walkFiles.completenessLimit', path: root });
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('TestMemoryStorage lists the modification time a fixture was given, 0 otherwise', async () => {
  const storage = new TestMemoryStorage();
  const root = path.join(storage.home, 'history');
  for (const [index, name] of ['old', 'new', 'middle'].entries()) {
    storage.writeText(`history/${name}.jsonl`, name);
    storage.setMtime(`history/${name}.jsonl`, [100, 300, 200][index] ?? 0);
  }
  storage.writeText('history/undated.jsonl', 'undated');
  const entries = await Effect.runPromise(storage.readDir(root));
  expect(Object.fromEntries(entries.map((entry) => [entry.name, entry.mtimeMs]))).toEqual({
    'middle.jsonl': 200,
    'new.jsonl': 300,
    'old.jsonl': 100,
    'undated.jsonl': 0,
  });
  const newest = await Effect.runPromise(walkNewestFiles(storage, root, isHistory, sessionKey, { maxFiles: 2 }));
  expect(newest.files.map((file) => path.basename(file)).sort()).toEqual(['middle.jsonl', 'new.jsonl']);
  expect([...newest.omittedKeys].sort()).toEqual(['old', 'undated']);
});

/** Reads the same fixture through the real adapter and the test double, so a fixture behaves as a file would. */
const withRealAndMemoryFixture = async (
  files: Record<string, string | Uint8Array>,
  run: (reader: LocalHistoryStorageService, at: (name: string) => string, kind: 'memory' | 'real') => Promise<void>,
) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-parity-'));
  try {
    const memory = new TestMemoryStorage();
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(root, name), content);
      if (typeof content === 'string') {
        memory.writeText(name, content);
      } else {
        memory.writeBytes(name, content);
      }
    }
    await run(createLocalHistoryStorage(root), (name) => path.join(root, name), 'real');
    await run(memory, (name) => path.join(memory.home, name), 'memory');
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
};

const failureOf = (effect: Effect.Effect<unknown, LocalHistoryError>): Promise<LocalHistoryError> =>
  Effect.runPromise(Effect.flip(effect));

test('disk and memory visit the same literal records in plain files and archives', async () => {
  for (const [content, expected, bytes, carriageReturns, oversizedLines] of [
    ['', [], 0, 0, 0],
    ['{}\n', ['{}'], 3, 0, 0],
    ['{}\n\n', ['{}', ''], 4, 0, 0],
    ['{}', ['{}'], 2, 0, 0],
    ['{}\r\n\r\n', ['{}', ''], 6, 2, 0],
    ['\uFEFFé\r', ['é'], 6, 1, 0],
    ['abc\r\né\nok!\nok', ['é', 'ok'], 14, 0, 2],
  ] as const) {
    await withRealAndMemoryFixture({ a: content, 'a.zst': Bun.zstdCompressSync(content) }, async (reader, at) => {
      for (const name of ['a', 'a.zst']) {
        const visited: string[] = [];
        const read = reader.readLines(at(name), (line) => visited.push(line), { maxLineBytes: 2 });
        const stats = name === 'a' ? Effect.runSync(read) : await Effect.runPromise(read);
        expect(visited).toEqual([...expected]);
        expect(stats).toEqual({ bytes, carriageReturns, lines: expected.length, oversizedLines });
      }
    });
  }
});

test.each(['plain.jsonl', 'archive.jsonl.zst'])(
  'reads %s only when the Effect runs, including its size check',
  async (name) => {
    const bytes = name.endsWith('.zst') ? Bun.zstdCompressSync('{}\n') : Buffer.from('{}\n');
    await withRealAndMemoryFixture({ [name]: bytes }, async (reader, at) => {
      const visited: string[] = [];
      const read = reader.readLines(at(name), (line) => visited.push(line));
      const bounded = reader.readLines(at(name), (line) => visited.push(line), { maxBytes: bytes.length - 1 });
      if (reader instanceof TestMemoryStorage) {
        reader.remove(name);
      } else {
        fs.unlinkSync(at(name));
      }
      for (const effect of [read, bounded]) {
        const failure = await failureOf(effect);
        expect(failure.operation).toBe('readLines');
        expect(isMissingHistoryFileError(failure)).toBe(true);
      }
      expect(visited).toEqual([]);
    });
  },
);

test('both adapters reject invalid UTF-8 separately from archive failures', async () => {
  const invalid = Buffer.from([0xc3]);
  await withRealAndMemoryFixture({ a: invalid, 'a.zst': Bun.zstdCompressSync(invalid) }, async (reader, at) => {
    for (const name of ['a', 'a.zst']) {
      const visited: string[] = [];
      const failure = await failureOf(reader.readLines(at(name), (line) => visited.push(line)));
      expect(failure.operation).toBe('readLines');
      expect(visited).toEqual([]);
    }
  });
});

test('fixture text, metadata and range reads see the current bytes when run', async () => {
  const storage = new TestMemoryStorage();
  const file = path.join(storage.home, 'config');
  storage.writeText('config', 'old');
  const text = storage.readText(file, 3);
  const config = storage.readConfigText(file, 3);
  const metadata = storage.readFileMetadata(file);
  const range = storage.readTextRange(file, 0, 9);
  const lines = storage.readLines(file, () => undefined, { maxBytes: 3 });
  storage.writeText('config', 'éé');
  for (const [operation, read] of [
    ['readText', text],
    ['readConfigText', config],
    ['readLines', lines],
  ] as const) {
    expect((await failureOf(read)).operation).toBe(operation);
  }
  expect(Effect.runSync(metadata).size).toBe(4);
  expect(Effect.runSync(range)).toEqual({ bytesRead: 4, text: 'éé' });
  storage.remove('config');
  expect(isMissingHistoryFileError(await failureOf(metadata))).toBe(true);
});

test('memory enforces the default line budget and allows an explicit override', async () => {
  const reader = new TestMemoryStorage();
  const content = `${'x'.repeat(HISTORY_LINE_MAX_BYTES + 1)}\nok\n`;
  reader.writeText('a', content);
  reader.writeBytes('a.zst', Bun.zstdCompressSync(content));
  for (const name of ['a', 'a.zst']) {
    const file = path.join(reader.home, name);
    const visited: number[] = [];
    const visit = (line: string) => visited.push(line.length);
    expect(await Effect.runPromise(reader.readLines(file, visit))).toEqual({
      bytes: content.length,
      carriageReturns: 0,
      lines: 1,
      oversizedLines: 1,
    });
    expect(visited.splice(0)).toEqual([2]);
    expect(
      await Effect.runPromise(reader.readLines(file, visit, { maxLineBytes: HISTORY_LINE_MAX_BYTES + 1 })),
    ).toEqual({ bytes: content.length, carriageReturns: 0, lines: 2, oversizedLines: 0 });
    expect(visited).toEqual([HISTORY_LINE_MAX_BYTES + 1, 2]);
  }
});

test('memory distinguishes missing and empty directories and files', async () => {
  const reader = new TestMemoryStorage();
  const at = (name: string) => path.join(reader.home, name);
  const missing = await failureOf(reader.readDir(at('absent')));
  expect(missing).toMatchObject({ operation: 'readDir', path: at('absent') });
  expect(isMissingHistoryFileError(missing)).toBe(true);
  expect(Effect.runSync(reader.exists(at('absent')))).toBe(false);
  expect(Effect.runSync(walkFiles(reader, at('absent'), isHistory))).toEqual([]);
  expect(Effect.runSync(reader.exists(reader.home))).toBe(true);
  expect(Effect.runSync(reader.readDir(reader.home))).toEqual([]);
  reader.createDirectory('empty/');
  reader.writeBytes('binary/file', Buffer.from([1]));
  reader.writeText('text/line', 'line');
  reader.writeDatabaseRows('sql/sub/database', 'SELECT 1', []);
  expect(Effect.runSync(reader.readDir(reader.home)).map((entry) => entry.name)).toEqual([
    'binary',
    'empty',
    'sql',
    'text',
  ]);
  expect(Effect.runSync(reader.exists(at('sql/sub')))).toBe(true);
  expect(Effect.runSync(reader.readDir(at('sql/sub'))).map((entry) => entry.name)).toEqual(['database']);
  const wrongKind = await failureOf(reader.readDir(at('binary/file')));
  expect(wrongKind.operation).toBe('readDir');
  expect(isMissingHistoryFileError(wrongKind)).toBe(false);
  reader.remove('binary/file');
  reader.remove('text/line');
  for (const name of ['binary', 'text', 'empty']) {
    expect(Effect.runSync(reader.exists(at(name)))).toBe(true);
    expect(Effect.runSync(reader.readDir(at(name)))).toEqual([]);
  }
});

test('disk and memory distinguish a directory at a WAL path from a missing file', async () => {
  await withRealAndMemoryFixture({}, async (reader, at) => {
    const name = 'history.sqlite-wal';
    const file = at(name);
    const reads = [
      ['readFileMetadata', reader.readFileMetadata(file)],
      ['readText', reader.readText(file)],
      ['readConfigText', reader.readConfigText(file)],
      ['readTextRange', reader.readTextRange(file, 0, 1)],
      ['readLines', reader.readLines(file, () => undefined)],
    ] as const;
    for (const [, read] of reads) {
      expect(isMissingHistoryFileError(await failureOf(read))).toBe(true);
    }
    if (reader instanceof TestMemoryStorage) {
      reader.createDirectory(name);
    } else {
      fs.mkdirSync(file);
    }
    for (const [operation, read] of reads) {
      const failure = await failureOf(read);
      expect(failure).toMatchObject({ operation, path: file });
      expect(isMissingHistoryFileError(failure)).toBe(false);
      expect(String(failure.cause)).toContain('not a regular file');
    }
  });
});

test('readFileMetadata gives the size and modification time of a file, and fails a missing one as missing', async () => {
  await withRealAndMemoryFixture({ 'rollout.jsonl': 'é\nline\n' }, async (reader, at, kind) => {
    const memoryMtime = 1_700_000_000_000;
    if (reader instanceof TestMemoryStorage) {
      reader.setMtime('rollout.jsonl', memoryMtime);
    }
    const metadata = await Effect.runPromise(reader.readFileMetadata(at('rollout.jsonl')));
    expect(metadata.size).toBe(Buffer.byteLength('é\nline\n'));
    expect(metadata.mtimeMs).toBe(kind === 'memory' ? memoryMtime : fs.statSync(at('rollout.jsonl')).mtimeMs);

    const missing = await failureOf(reader.readFileMetadata(at('gone.jsonl')));
    expect(missing.operation).toBe('readFileMetadata');
    expect(isMissingHistoryFileError(missing)).toBe(true);
  });
});

test('readTextRange reads a bounded byte range without decompressing, holding back a split code point', async () => {
  const archived = Bun.zstdCompressSync('compressed\n');
  await withRealAndMemoryFixture(
    { 'rollout.jsonl': 'abé\ndef\n', 'rollout.jsonl.zst': archived, 'invalid.jsonl': Uint8Array.from([0x61, 0xff]) },
    async (reader, at) => {
      expect(await Effect.runPromise(reader.readTextRange(at('rollout.jsonl'), 1, 3))).toEqual({
        bytesRead: 3,
        text: 'bé',
      });
      // The range ends between the two bytes of `é`: the incomplete code point is not decoded.
      expect(await Effect.runPromise(reader.readTextRange(at('rollout.jsonl'), 0, 3))).toEqual({
        bytesRead: 3,
        text: 'ab',
      });
      expect(await Effect.runPromise(reader.readTextRange(at('rollout.jsonl'), 6, 100))).toEqual({
        bytesRead: 3,
        text: 'ef\n',
      });
      expect(await Effect.runPromise(reader.readTextRange(at('rollout.jsonl'), 50, 10))).toEqual({
        bytesRead: 0,
        text: '',
      });
      // The archive's own bytes are read, and its frame magic (0x28 0xb5 …) is not UTF-8 text.
      expect((await failureOf(reader.readTextRange(at('rollout.jsonl.zst'), 0, 4))).operation).toBe('readTextRange');
      expect((await failureOf(reader.readTextRange(at('invalid.jsonl'), 0, 2))).operation).toBe('readTextRange');
      expect((await failureOf(reader.readTextRange(at('rollout.jsonl'), -1, 2))).operation).toBe('readTextRange');
      const missing = await failureOf(reader.readTextRange(at('gone.jsonl'), 0, 2));
      expect(missing.operation).toBe('readTextRange');
      expect(isMissingHistoryFileError(missing)).toBe(true);
    },
  );
});

test('discovers large streaming histories without treating total bytes as resident memory', async () => {
  const root = '/virtual/large-history';
  const storage = {
    ...createLocalHistoryStorage(root),
    exists: () => Effect.succeed(true),
    readDir: () =>
      Effect.succeed(
        ['one', 'two', 'three', 'four'].map((name) => ({
          isDirectory: false,
          isRegularFile: true,
          mtimeMs: 0,
          name: `${name}.jsonl`,
          size: SIMULATED_LARGE_SESSION_BYTES,
        })),
      ),
  };

  const discovered = await Effect.runPromise(walkFiles(storage, root, () => true));
  expect(discovered.sort()).toEqual(
    ['four', 'one', 'three', 'two'].map((name) => path.join(root, `${name}.jsonl`)).sort(),
  );
  const explicitlyBounded = await Effect.runPromise(
    Effect.result(walkFiles(storage, root, () => true, { maxBytes: PREVIOUS_AGGREGATE_HISTORY_LIMIT_BYTES })),
  );
  expect(explicitlyBounded._tag).toBe('Failure');
});

test('accepts a regular SQLite main without a WAL and rejects unsafe identities', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-sqlite-identity-'));
  try {
    const storage = createLocalHistoryStorage(root);
    const dbPath = path.join(root, 'history.sqlite');
    const writer = new Database(dbPath, { create: true });
    writer.exec('CREATE TABLE events (id TEXT PRIMARY KEY)');
    writer.query('INSERT INTO events (id) VALUES (?)').run('regular-row');
    writer.close();
    expect(fs.existsSync(`${dbPath}-wal`)).toBe(false);

    const regularDatabase = await Effect.runPromise(storage.openDatabase(dbPath));
    try {
      const rows = await Effect.runPromise(regularDatabase.all<{ id: string }>('SELECT id FROM events'));
      expect(rows).toEqual([{ id: 'regular-row' }]);
    } finally {
      await Effect.runPromise(regularDatabase.close);
    }
    expect(fs.existsSync(`${dbPath}-wal`)).toBe(false);

    const redirectedMain = path.join(root, 'redirected-main.sqlite');
    fs.symlinkSync(dbPath, redirectedMain);

    const walSymlinkMain = path.join(root, 'wal-symlink.sqlite');
    const walMainWriter = new Database(walSymlinkMain, { create: true });
    walMainWriter.exec('CREATE TABLE events (id TEXT PRIMARY KEY)');
    walMainWriter.close();
    const walPath = `${walSymlinkMain}-wal`;
    fs.symlinkSync(dbPath, walPath);

    const directoryPath = path.join(root, 'directory.sqlite');
    fs.mkdirSync(directoryPath);
    const absentPath = path.join(root, 'absent.sqlite');

    for (const [candidatePath, rejectedPath] of [
      [redirectedMain, redirectedMain],
      [walSymlinkMain, walPath],
      [directoryPath, directoryPath],
      [absentPath, absentPath],
    ] as const) {
      const result = await Effect.runPromise(Effect.result(storage.openDatabase(candidatePath)));
      expect(result._tag).toBe('Failure');
      if (result._tag === 'Success') {
        await Effect.runPromise(result.success.close);
        throw new Error(`Expected SQLite identity rejection for ${candidatePath}`);
      }
      expect(result.failure).toMatchObject({ operation: 'sqlite.identity', path: rejectedPath });
      expect(String(result.failure.cause)).not.toContain('regular-row');
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('reads a WAL-mode database whose last writer closed cleanly, although the open creates an empty WAL', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-sqlite-clean-wal-'));
  try {
    const storage = createLocalHistoryStorage(root);
    const dbPath = path.join(root, 'history.sqlite');
    const writer = new Database(dbPath, { create: true });
    writer.exec('PRAGMA journal_mode = WAL');
    writer.exec('CREATE TABLE events (id TEXT PRIMARY KEY)');
    writer.query('INSERT INTO events (id) VALUES (?)').run('wal-mode-row');
    writer.close();
    // The last connection's clean close checkpoints and removes the WAL.
    expect(fs.existsSync(`${dbPath}-wal`)).toBe(false);

    const database = await Effect.runPromise(storage.openDatabase(dbPath));
    try {
      const rows = await Effect.runPromise(database.all<{ id: string }>('SELECT id FROM events'));
      expect(rows).toEqual([{ id: 'wal-mode-row' }]);
    } finally {
      await Effect.runPromise(database.close);
    }
    // The read-only open created the WAL, empty: this is the transition the identity check accepts.
    expect(fs.lstatSync(`${dbPath}-wal`).size).toBe(0);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('rejects a main identity replacement after BEGIN and closes the opened database', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-sqlite-replacement-'));
  const dbPath = path.join(root, 'history.sqlite');
  const replacementPath = path.join(root, 'replacement.sqlite');
  const displacedPath = path.join(root, 'opened.sqlite');
  for (const [filePath, id] of [
    [dbPath, 'original-row'],
    [replacementPath, 'redirected-row'],
  ] as const) {
    const database = new Database(filePath, { create: true });
    database.exec('CREATE TABLE events (id TEXT PRIMARY KEY)');
    database.query('INSERT INTO events (id) VALUES (?)').run(id);
    database.close();
  }

  let mainIdentityReads = 0;
  beforeLstatRead = (filePath) => {
    if (filePath === dbPath) {
      mainIdentityReads++;
      if (mainIdentityReads === 2) {
        fs.renameSync(dbPath, displacedPath);
        fs.renameSync(replacementPath, dbPath);
      }
    }
  };
  const lstatSpy = spyOn(fs, 'lstatSync').mockImplementation(instrumentedLstatSync);
  const closeSpy = spyOn(Database.prototype, 'close');
  try {
    const storage = createLocalHistoryStorage(root);
    const result = await Effect.runPromise(Effect.result(storage.openDatabase(dbPath)));
    expect(result._tag).toBe('Failure');
    if (result._tag === 'Success') {
      await Effect.runPromise(result.success.close);
      throw new Error('Expected replacement to reject openDatabase');
    }
    expect(result.failure).toMatchObject({ operation: 'sqlite.identityChanged', path: dbPath });
    expect(String(result.failure.cause)).not.toContain('redirected-row');
    expect(mainIdentityReads).toBe(2);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  } finally {
    beforeLstatRead = undefined;
    lstatSpy.mockRestore();
    closeSpy.mockRestore();
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('rejects an absent-to-present WAL transition for the current collection attempt', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-sqlite-new-wal-'));
  const dbPath = path.join(root, 'history.sqlite');
  const walPath = `${dbPath}-wal`;
  const writer = new Database(dbPath, { create: true });
  writer.exec('CREATE TABLE events (id TEXT PRIMARY KEY)');
  writer.close();

  let walIdentityReads = 0;
  beforeLstatRead = (filePath) => {
    if (filePath === walPath) {
      walIdentityReads++;
      if (walIdentityReads === 2) {
        fs.writeFileSync(walPath, 'new WAL from a concurrent writer');
      }
    }
  };
  const lstatSpy = spyOn(fs, 'lstatSync').mockImplementation(instrumentedLstatSync);
  try {
    const storage = createLocalHistoryStorage(root);
    const result = await Effect.runPromise(Effect.result(storage.openDatabase(dbPath)));
    expect(result._tag).toBe('Failure');
    if (result._tag === 'Success') {
      await Effect.runPromise(result.success.close);
      throw new Error('Expected new WAL identity to reject openDatabase');
    }
    expect(result.failure).toMatchObject({ operation: 'sqlite.identityChanged', path: walPath });
    expect(walIdentityReads).toBe(2);
  } finally {
    beforeLstatRead = undefined;
    lstatSpy.mockRestore();
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('keeps one read-only SQLite snapshot and sees committed WAL rows', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-wal-'));
  const dbPath = path.join(root, 'history.sqlite');
  const writer = new Database(dbPath, { create: true });
  try {
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE events (id INTEGER PRIMARY KEY);');
    writer.exec('INSERT INTO events (id) VALUES (1);');
    expect(fs.existsSync(`${dbPath}-wal`)).toBe(true);
    const storage = createLocalHistoryStorage(root);
    const database = await Effect.runPromise(storage.openDatabase(dbPath));
    try {
      const rows = await Effect.runPromise(database.all<{ id: number }>('SELECT id FROM events ORDER BY id'));
      expect(rows).toEqual([{ id: 1 }]);
      const selected = await Effect.runPromise(database.all<{ id: number }>('SELECT id FROM events WHERE id = ?', [1]));
      expect(selected).toEqual([{ id: 1 }]);
      const injectionShapedParameter = await Effect.runPromise(
        database.all<{ id: number }>('SELECT id FROM events WHERE id = ?', ['1 OR 1=1']),
      );
      expect(injectionShapedParameter).toEqual([]);
      writer.exec('INSERT INTO events (id) VALUES (2);');
      const sameSnapshot = await Effect.runPromise(database.all<{ id: number }>('SELECT id FROM events ORDER BY id'));
      expect(sameSnapshot).toEqual([{ id: 1 }]);
    } finally {
      await Effect.runPromise(database.close);
      await Effect.runPromise(database.close);
    }
  } finally {
    writer.close();
    fs.rmSync(root, { force: true, recursive: true });
  }
});

const rowIdQuery = 'SELECT rowid FROM events';

test.each([
  { kind: 'exact', query: rowIdQuery },
  { kind: 'matcher', query: { includes: ['FROM events'] } },
])('lists the metadata size of a bigint SQLite fixture using the $kind query', ({ query }) => {
  const storage = new TestMemoryStorage();
  const file = path.join(storage.home, 'history.sqlite');
  const rowid = 9_007_199_254_740_993n;
  storage.writeDatabaseRows('history.sqlite', query, [{ rowid }]);

  const [entry] = Effect.runSync(storage.readDir(storage.home));
  const metadata = Effect.runSync(storage.readFileMetadata(file));
  expect(metadata.size).toBeGreaterThan(0);
  expect(entry).toMatchObject({ name: 'history.sqlite', isRegularFile: true, size: metadata.size });
  const database = Effect.runSync(storage.openDatabase(file));
  try {
    expect(Effect.runSync(database.all(rowIdQuery))).toEqual([{ rowid }]);
  } finally {
    Effect.runSync(database.close);
  }
});

test('keys in-memory SQLite fixtures by SQL and positional parameters', async () => {
  const storage = new TestMemoryStorage();
  const sql = 'SELECT id FROM events WHERE session_id = ? LIMIT ?';
  storage.writeDatabaseRows('history.sqlite', sql, [{ id: 1 }], ['session-a', 2]);
  storage.writeDatabaseRows('history.sqlite', sql, [], ['session-b', 2]);
  const database = await Effect.runPromise(storage.openDatabase(path.join(storage.home, 'history.sqlite')));
  try {
    await expect(Effect.runPromise(database.all(sql, ['session-a', 2]))).resolves.toEqual([{ id: 1 }]);
    await expect(Effect.runPromise(database.all(sql, ['session-b', 2]))).resolves.toEqual([]);
  } finally {
    await Effect.runPromise(database.close);
  }
});

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** One Raw block carrying `payload`; `last` flags the frame's last block. */
const rawBlock = (payload: Buffer, last: boolean): Buffer => {
  const header = Buffer.alloc(3);
  // biome-ignore lint/suspicious/noBitwiseOperators: Block_Header packs Block_Size above the type and last-block bits.
  header.writeUIntLE((payload.length << 3) | (last ? 1 : 0), 0, 3);
  return Buffer.concat([header, payload]);
};

/** One Raw block carrying `payload`, flagged as the frame's last block. */
const rawLastBlock = (payload: Buffer): Buffer => rawBlock(payload, true);

/**
 * The reader's own decoder run directly over `bytes`, outside every check the
 * reader adds. `lib.dom`'s `CompressionFormat` predates zstd; Bun's runtime
 * implements it (see `ZSTD_STREAM_FORMAT` in the reader).
 */
const decodeWithReaderDecoder = async (bytes: Uint8Array<ArrayBuffer>): Promise<Buffer> =>
  Buffer.from(
    await new Response(
      new Blob([bytes])
        .stream()
        .pipeThrough(new DecompressionStream('zstd' satisfies Bun.CompressionFormat as CompressionFormat)),
    ).arrayBuffer(),
  );

/** The message the reader's decoder throws for `bytes`, or `undefined` when it accepts them. */
const readerDecoderFailure = async (bytes: Uint8Array<ArrayBuffer>): Promise<string | undefined> => {
  try {
    await decodeWithReaderDecoder(bytes);
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
};

/**
 * Codex compresses finished rollouts in place (`.jsonl` → `.jsonl.zst`). The
 * archive must read exactly like its plain form: same line boundaries, same
 * CRLF handling, same oversized-record accounting, and a byte count that
 * reflects what the parser saw rather than what sat on disk.
 */
test('reads a zstd archive of history lines exactly like its plain form', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-archive-parity-'));
  try {
    const content = `first\r\nsecond\n${'x'.repeat(2048)}\nlast`;
    const plainPath = path.join(root, 'history.jsonl');
    const archivePath = path.join(root, 'history.jsonl.zst');
    fs.writeFileSync(plainPath, content);
    fs.writeFileSync(archivePath, Bun.zstdCompressSync(content));
    const storage = createLocalHistoryStorage(root);
    const plainVisited: string[] = [];
    const archiveVisited: string[] = [];
    const plain = await Effect.runPromise(
      storage.readLines(plainPath, (line) => plainVisited.push(line), { maxLineBytes: 64 }),
    );
    const archive = await Effect.runPromise(
      storage.readLines(archivePath, (line) => archiveVisited.push(line), { maxLineBytes: 64 }),
    );
    expect(archiveVisited).toEqual(plainVisited);
    expect(archiveVisited).toEqual(['first', 'second', 'last']);
    expect(archive).toEqual(plain);
    expect(archive).toEqual({
      bytes: Buffer.byteLength(content, 'utf8'),
      carriageReturns: 1,
      lines: 3,
      oversizedLines: 1,
    });

    // A zero-byte archive is damage, not an empty history: zstd of empty input
    // is a 9-byte frame, and Codex removes the plain source only after the
    // archive is written. An empty plain file stays an empty history.
    const emptyPath = path.join(root, 'empty.jsonl.zst');
    fs.writeFileSync(emptyPath, new Uint8Array(0));
    const emptyVisited: string[] = [];
    const empty = await Effect.runPromise(
      Effect.result(storage.readLines(emptyPath, (line) => emptyVisited.push(line))),
    );
    expect(empty._tag).toBe('Failure');
    if (empty._tag === 'Failure') {
      expect(empty.failure).toMatchObject({ operation: 'readLines.decompress', path: emptyPath });
      expect(String((empty.failure.cause as Error).cause)).toContain('Missing zstd frame magic number');
    }
    expect(emptyVisited).toEqual([]);
    const emptyPlainPath = path.join(root, 'empty.jsonl');
    fs.writeFileSync(emptyPlainPath, '');
    await expect(Effect.runPromise(storage.readLines(emptyPlainPath, () => undefined))).resolves.toEqual({
      bytes: 0,
      carriageReturns: 0,
      lines: 0,
      oversizedLines: 0,
    });
    // A well-formed archive of empty input (the 9-byte frame declaring 0
    // bytes) is an empty history, read through the decompressor's smallest
    // output cap: the option refuses 0, so the declaration is capped at 1.
    const emptyFramePath = path.join(root, 'empty-frame.jsonl.zst');
    const emptyFrame = Bun.zstdCompressSync('');
    expect(emptyFrame.length).toBe(9);
    fs.writeFileSync(emptyFramePath, emptyFrame);
    const emptyFrameVisited: string[] = [];
    await expect(
      Effect.runPromise(storage.readLines(emptyFramePath, (line) => emptyFrameVisited.push(line))),
    ).resolves.toEqual({ bytes: 0, carriageReturns: 0, lines: 0, oversizedLines: 0 });
    expect(emptyFrameVisited).toEqual([]);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('bounds an archive by its declared content size and by its compressed size', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-archive-bound-'));
  try {
    const content = `${'y'.repeat(100_000)}\n`;
    const compressed = Bun.zstdCompressSync(content);
    expect(compressed.length).toBeLessThan(1024);
    const archivePath = path.join(root, 'history.jsonl.zst');
    fs.writeFileSync(archivePath, compressed);
    const storage = createLocalHistoryStorage(root);

    // Between the compressed and the decompressed size: the frame declares its
    // content size, so the bound fires before any decompression.
    const declared = await Effect.runPromise(
      Effect.result(storage.readLines(archivePath, () => undefined, { maxBytes: 1024 })),
    );
    expect(declared._tag).toBe('Failure');
    if (declared._tag === 'Failure') {
      expect(declared.failure).toMatchObject({ operation: 'readLines', path: archivePath });
      expect(String(declared.failure.cause)).toContain('exceeds');
    }

    const compressedBound = await Effect.runPromise(
      Effect.result(storage.readLines(archivePath, () => undefined, { maxBytes: compressed.length - 1 })),
    );
    expect(compressedBound._tag).toBe('Failure');
    if (compressedBound._tag === 'Failure') {
      expect(compressedBound.failure).toMatchObject({ operation: 'readLines', path: archivePath });
      expect(String(compressedBound.failure.cause)).toContain('exceeds');
    }

    await expect(
      Effect.runPromise(storage.readLines(archivePath, () => undefined, { maxBytes: content.length })),
    ).resolves.toEqual({ bytes: content.length, carriageReturns: 0, lines: 1, oversizedLines: 0 });
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('rejects corrupt and truncated archives as decompression failures with the cause preserved', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-archive-corrupt-'));
  try {
    const compressed = Bun.zstdCompressSync('first\nsecond\nthird\n');
    const corruptPath = path.join(root, 'corrupt.jsonl.zst');
    const truncatedPath = path.join(root, 'truncated.jsonl.zst');
    const truncatedByOnePath = path.join(root, 'truncated-by-one.jsonl.zst');
    const corruptBytes = Buffer.alloc(64, 0xff);
    const truncatedBytes = compressed.subarray(0, compressed.length - 8);
    fs.writeFileSync(corruptPath, corruptBytes);
    fs.writeFileSync(truncatedPath, truncatedBytes);
    fs.writeFileSync(truncatedByOnePath, compressed.subarray(0, compressed.length - 1));
    // A frame whose layout is intact (declared size 16, one Compressed block of
    // 8 bytes, last) but whose block is garbage passes every structural check
    // and fails inside the decoder.
    const garbageBlockPath = path.join(root, 'garbage-block.jsonl.zst');
    const garbageBlockHeader = Buffer.alloc(3);
    // biome-ignore lint/suspicious/noBitwiseOperators: Block_Header packs Block_Size, Block_Type and Last_Block.
    garbageBlockHeader.writeUIntLE((8 << 3) | (2 << 1) | 1, 0, 3);
    const garbageBlockBytes = Buffer.concat([
      ZSTD_MAGIC,
      Buffer.from([0x20, 0x10]),
      garbageBlockHeader,
      Buffer.alloc(8, 0xff),
    ]);
    fs.writeFileSync(garbageBlockPath, garbageBlockBytes);
    // A frame carrying a content checksum whose last byte is flipped: the
    // layout and the declared size are intact, so only the decoder's checksum
    // verification can refuse it.
    const checksummed = zstdCompressSync(Buffer.from('first\nsecond\nthird\n'), {
      params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 },
    });
    const badChecksumBytes = Buffer.from(checksummed);
    const checksumByte = badChecksumBytes.length - 1;
    badChecksumBytes.writeUInt8(255 - badChecksumBytes.readUInt8(checksumByte), checksumByte);
    const badChecksumPath = path.join(root, 'bad-checksum.jsonl.zst');
    fs.writeFileSync(badChecksumPath, badChecksumBytes);
    const checksummedPath = path.join(root, 'checksummed.jsonl.zst');
    fs.writeFileSync(checksummedPath, checksummed);
    const storage = createLocalHistoryStorage(root);
    await expect(Effect.runPromise(storage.readLines(checksummedPath, () => undefined))).resolves.toEqual({
      bytes: 19,
      carriageReturns: 0,
      lines: 3,
      oversizedLines: 0,
    });

    // The reader's own decoder over the same bytes.
    const garbageBlockMessage = await readerDecoderFailure(garbageBlockBytes);
    const badChecksumMessage = await readerDecoderFailure(badChecksumBytes);
    expect(garbageBlockMessage).toBeDefined();
    expect(badChecksumMessage).toBeDefined();

    // Bytes without the frame magic and a frame whose last block runs past the
    // end (by eight bytes or by one) are refused by the frame walk before the
    // decoder runs; a frame with an intact layout and a garbage block or a
    // wrong checksum fails inside it. All keep their cause under the same
    // typed operation. The checksum is verified after the content it covers
    // has been decoded, so lines may already have been visited when it fails;
    // a failed read is discarded whole by every caller.
    for (const [archivePath, expectedCause, refusedBeforeAnyLine] of [
      [corruptPath, 'Missing zstd frame magic number', true],
      [truncatedPath, 'Truncated zstd frame', true],
      [truncatedByOnePath, 'Truncated zstd frame', true],
      [garbageBlockPath, garbageBlockMessage, true],
      [badChecksumPath, badChecksumMessage, false],
    ] as const) {
      const visited: string[] = [];
      const result = await Effect.runPromise(
        Effect.result(storage.readLines(archivePath, (line) => visited.push(line))),
      );
      expect(result._tag).toBe('Failure');
      if (result._tag !== 'Failure') {
        throw new Error(`Expected ${archivePath} to fail`);
      }
      expect(result.failure).toMatchObject({ operation: 'readLines.decompress', path: archivePath });
      expect(result.failure.cause).toBeInstanceOf(Error);
      const archiveError = result.failure.cause as Error;
      expect(archiveError.message).toBe(`History archive could not be decompressed: ${archivePath}`);
      expect(archiveError.cause).toBeInstanceOf(Error);
      expect((archiveError.cause as Error).message).toBe(expectedCause as string);
      if (refusedBeforeAnyLine) {
        expect(visited).toEqual([]);
      }
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

/**
 * The archive decodes as a stream, so its content crosses decoded-chunk
 * boundaries: a multi-byte character straddling one, and a compressed archive
 * larger than one fed slice, must read exactly like the plain file.
 */
test('streams an archive larger than one decoded chunk exactly like its plain form', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-archive-stream-'));
  try {
    // 65,535 ASCII bytes put the 2-byte `é` across the first 64 KiB boundary;
    // the random lines keep the compressed archive above one 64 KiB slice.
    const randomLines = Array.from({ length: 2000 }, () =>
      Buffer.from(crypto.getRandomValues(new Uint8Array(96))).toString('base64'),
    );
    const content = `${'a'.repeat(65_535)}é\n${randomLines.join('\n')}\nlast`;
    const plainPath = path.join(root, 'history.jsonl');
    const archivePath = path.join(root, 'history.jsonl.zst');
    fs.writeFileSync(plainPath, content);
    const archive = zstdCompressSync(Buffer.from(content), { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } });
    expect(archive.length).toBeGreaterThan(64 * 1024);
    fs.writeFileSync(archivePath, archive);
    const storage = createLocalHistoryStorage(root);
    const plainVisited: string[] = [];
    const archiveVisited: string[] = [];
    const plain = await Effect.runPromise(storage.readLines(plainPath, (line) => plainVisited.push(line)));
    const streamed = await Effect.runPromise(storage.readLines(archivePath, (line) => archiveVisited.push(line)));
    expect(archiveVisited).toEqual(plainVisited);
    expect(archiveVisited[0]).toBe(`${'a'.repeat(65_535)}é`);
    expect(streamed).toEqual(plain);
    expect(streamed).toEqual({
      bytes: Buffer.byteLength(content, 'utf8'),
      carriageReturns: 0,
      lines: 2002,
      oversizedLines: 0,
    });
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

/**
 * Streaming hands lines out before the end of the frame is decoded, so a
 * block that fails after earlier blocks decoded still fails the whole read
 * with the typed archive failure; the visited lines are the caller's to
 * discard, as for a plain file that fails part-way.
 */
test('fails an archive whose later block is corrupt after its earlier lines were visited', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-archive-late-'));
  try {
    const line = `${'z'.repeat(1023)}\n`;
    const rawPayload = Buffer.from(line.repeat(100));
    const garbageBlockHeader = Buffer.alloc(3);
    // biome-ignore lint/suspicious/noBitwiseOperators: Block_Header packs Block_Size, Block_Type and Last_Block.
    garbageBlockHeader.writeUIntLE((8 << 3) | (2 << 1) | 1, 0, 3);
    // Single segment with a 4-byte content size covering both Raw blocks and
    // the 16 bytes the garbage block claims.
    const contentSize = Buffer.alloc(4);
    contentSize.writeUInt32LE(rawPayload.length * 2 + 16);
    const archive = Buffer.concat([
      ZSTD_MAGIC,
      Buffer.from([0xa0]),
      contentSize,
      rawBlock(rawPayload, false),
      rawBlock(rawPayload, false),
      garbageBlockHeader,
      Buffer.alloc(8, 0xff),
    ]);
    const archivePath = path.join(root, 'late-corruption.jsonl.zst');
    fs.writeFileSync(archivePath, archive);
    const memory = new TestMemoryStorage(root);
    memory.writeBytes('late-corruption.jsonl.zst', archive);
    for (const reader of [createLocalHistoryStorage(root), memory]) {
      const visited: string[] = [];
      const result = await Effect.runPromise(
        Effect.result(reader.readLines(archivePath, (visitedLine) => visited.push(visitedLine))),
      );
      expect(result._tag).toBe('Failure');
      if (result._tag === 'Failure') {
        expect(result.failure).toMatchObject({ operation: 'readLines.decompress', path: archivePath });
        expect(((result.failure.cause as Error).cause as Error).message).toBe(
          (await readerDecoderFailure(archive)) as string,
        );
      }
      expect(visited.length).toBeGreaterThan(0);
      expect(visited.length).toBeLessThanOrEqual(200);
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('stops decoding an archive when its read is interrupted', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-archive-interrupt-'));
  try {
    // 64 MiB of short lines: many decoded chunks, and far more lines than the
    // first chunk holds.
    const totalLines = 4 * 1024 * 1024;
    const archivePath = path.join(root, 'long.jsonl.zst');
    const archive = Bun.zstdCompressSync('{"n":1234567}\n'.repeat(totalLines));
    fs.writeFileSync(archivePath, archive);
    const memory = new TestMemoryStorage(root);
    memory.writeBytes('long.jsonl.zst', archive);
    for (const reader of [createLocalHistoryStorage(root), memory]) {
      let visitedLines = 0;
      let firstLineSeen: () => void = () => undefined;
      const firstLine = new Promise<void>((resolve) => {
        firstLineSeen = resolve;
      });
      const fiber = Effect.runFork(
        reader.readLines(archivePath, () => {
          visitedLines++;
          if (visitedLines === 1) {
            firstLineSeen();
          }
        }),
      );
      await firstLine;
      await Effect.runPromise(Fiber.interrupt(fiber));
      const visitedAtInterrupt = visitedLines;
      await Bun.sleep(100);
      expect(visitedLines).toBe(visitedAtInterrupt);
      expect(visitedLines).toBeLessThan(totalLines);
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('rejects a symlink to an archive and an archive that is not exactly one frame', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-archive-frames-'));
  try {
    const frame = Bun.zstdCompressSync('a\nb\n');
    const multiFramePath = path.join(root, 'multi.jsonl.zst');
    fs.writeFileSync(multiFramePath, Buffer.concat([frame, Bun.zstdCompressSync('c\nd')]));
    const trailingPath = path.join(root, 'trailing.jsonl.zst');
    fs.writeFileSync(trailingPath, Buffer.concat([frame, Buffer.from('xx')]));
    const linkPath = path.join(root, 'link.jsonl.zst');
    fs.symlinkSync(multiFramePath, linkPath);
    const storage = createLocalHistoryStorage(root);

    const linked = await Effect.runPromise(Effect.result(storage.readLines(linkPath, () => undefined)));
    expect(linked._tag).toBe('Failure');
    if (linked._tag === 'Failure') {
      expect(linked.failure).toMatchObject({ operation: 'readLines', path: linkPath });
      expect(String(linked.failure.cause)).toContain('not a regular file');
    }

    // The output bound is proven by the one frame's declared size; a second
    // frame or trailing bytes would decompress outside it, so they are refused.
    for (const archivePath of [multiFramePath, trailingPath]) {
      const visited: string[] = [];
      const result = await Effect.runPromise(
        Effect.result(storage.readLines(archivePath, (line) => visited.push(line))),
      );
      expect(result._tag).toBe('Failure');
      if (result._tag === 'Failure') {
        expect(result.failure).toMatchObject({ operation: 'readLines.decompress', path: archivePath });
        expect(String((result.failure.cause as Error).cause)).toContain('not a single zstd frame');
      }
      expect(visited).toEqual([]);
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('reads a frame that omits its content size, bounded by what it actually emits', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-archive-undeclared-'));
  try {
    const text = 'first\nsecond\n';
    // Frame_Header_Descriptor 0x00 declares no content size and no single
    // segment, so one Window_Descriptor byte follows it.
    const undeclared = Buffer.concat([ZSTD_MAGIC, Buffer.from([0x00, 0x80]), rawLastBlock(Buffer.from(text))]);
    expect((await decodeWithReaderDecoder(undeclared)).toString()).toBe(text);
    const undeclaredPath = path.join(root, 'undeclared.jsonl.zst');
    fs.writeFileSync(undeclaredPath, undeclared);
    // Codex 0.163 wrote some archives this way (three real rollouts of
    // 2026-10-26 start `28 b5 2f fd 00 58`); `node:zlib` with the content size
    // flag cleared produces the same descriptor byte as those files.
    const compressedLines = '{"n":1}\n{"n":2}\n{"n":3}\n'.repeat(2048);
    const compressed = zstdCompressSync(Buffer.from(compressedLines), {
      params: { [zlibConstants.ZSTD_c_contentSizeFlag]: 0 },
    });
    expect(compressed.readUInt8(4)).toBe(0x00);
    const compressedPath = path.join(root, 'compressed-undeclared.jsonl.zst');
    fs.writeFileSync(compressedPath, compressed);
    // Frame_Header_Descriptor 0x20: single segment with a 1-byte content size
    // that overstates the Raw block by one byte.
    const mismatchedPath = path.join(root, 'mismatched.jsonl.zst');
    fs.writeFileSync(
      mismatchedPath,
      Buffer.concat([ZSTD_MAGIC, Buffer.from([0x20, text.length + 1]), rawLastBlock(Buffer.from(text))]),
    );
    const storage = createLocalHistoryStorage(root);

    const visited: string[] = [];
    const result = await Effect.runPromise(storage.readLines(undeclaredPath, (line) => visited.push(line)));
    expect(visited).toEqual(['first', 'second']);
    expect(result.bytes).toBe(text.length);

    const compressedVisited: string[] = [];
    const compressedResult = await Effect.runPromise(
      storage.readLines(compressedPath, (line) => compressedVisited.push(line)),
    );
    expect(compressedVisited).toEqual(compressedLines.split('\n').filter(Boolean));
    expect(compressedResult.bytes).toBe(compressedLines.length);

    // Without a declaration the bound is enforced on the decoded bytes as they
    // stream: decoding stops at the limit and the read fails as a bound
    // violation instead of being handed out truncated.
    const boundedVisited: string[] = [];
    const bounded = await Effect.runPromise(
      Effect.result(storage.readLines(compressedPath, (line) => boundedVisited.push(line), { maxBytes: 4096 })),
    );
    expect(bounded._tag).toBe('Failure');
    if (bounded._tag === 'Failure') {
      expect(bounded.failure).toMatchObject({ operation: 'readLines.decompress', path: compressedPath });
      expect(String((bounded.failure.cause as Error).cause)).toContain('exceeds its 4096-byte limit');
    }
    expect(boundedVisited.length).toBeLessThan(compressedLines.split('\n').length - 1);

    const mismatched = await Effect.runPromise(Effect.result(storage.readLines(mismatchedPath, () => undefined)));
    expect(mismatched._tag).toBe('Failure');
    if (mismatched._tag === 'Failure') {
      expect(mismatched.failure).toMatchObject({ operation: 'readLines.decompress', path: mismatchedPath });
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('refuses a declared content size over the bound before decompressing anything', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-archive-declared-'));
  try {
    const archive = Buffer.from(Bun.zstdCompressSync('{"a":1}\n'.repeat(262_144)));
    // Keep the frame header (at most 18 bytes) and destroy everything after
    // it: only a guard that runs before decompression can still report the
    // bound, and without the bound the same bytes are a decompression failure.
    archive.fill(0xff, 18);
    const archivePath = path.join(root, 'smashed.jsonl.zst');
    fs.writeFileSync(archivePath, archive);
    const storage = createLocalHistoryStorage(root);

    const bounded = await Effect.runPromise(
      Effect.result(storage.readLines(archivePath, () => undefined, { maxBytes: 1024 * 1024 })),
    );
    expect(bounded._tag).toBe('Failure');
    if (bounded._tag === 'Failure') {
      expect(bounded.failure).toMatchObject({ operation: 'readLines', path: archivePath });
      expect(String(bounded.failure.cause)).toContain('exceeds');
    }

    const unbounded = await Effect.runPromise(
      Effect.result(storage.readLines(archivePath, () => undefined, { maxBytes: 64 * 1024 * 1024 })),
    );
    expect(unbounded._tag).toBe('Failure');
    if (unbounded._tag === 'Failure') {
      expect(unbounded.failure).toMatchObject({ operation: 'readLines.decompress', path: archivePath });
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('refuses an archive declaring more than the archive budget even under the plain-file budget', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-archive-budget-'));
  try {
    // A single-segment frame header declaring one byte over the archive
    // budget (Frame_Content_Size_Flag 2, four size bytes), nothing after it:
    // the plain-file budget admits the declaration, so only the archive budget,
    // checked before any block is walked or decoded, can refuse it.
    const header = Buffer.alloc(9);
    ZSTD_MAGIC.copy(header, 0);
    header.writeUInt8(0xa0, 4);
    header.writeUInt32LE(HISTORY_ARCHIVE_MAX_DECOMPRESSED_BYTES + 1, 5);
    const archivePath = path.join(root, 'declares-too-much.jsonl.zst');
    fs.writeFileSync(archivePath, header);
    expect(HISTORY_ARCHIVE_MAX_DECOMPRESSED_BYTES).toBeLessThan(HISTORY_JSONL_MAX_BYTES);

    const real = await Effect.runPromise(
      Effect.result(createLocalHistoryStorage(root).readLines(archivePath, () => undefined)),
    );
    expect(real._tag).toBe('Failure');
    if (real._tag === 'Failure') {
      expect(real.failure).toMatchObject({ operation: 'readLines', path: archivePath });
      expect(String(real.failure.cause)).toContain(`${HISTORY_ARCHIVE_MAX_DECOMPRESSED_BYTES}-byte limit`);
    }

    const memory = new TestMemoryStorage(root);
    memory.writeBytes('declares-too-much.jsonl.zst', header);
    const fixture = await Effect.runPromise(Effect.result(memory.readLines(archivePath, () => undefined)));
    expect(fixture._tag).toBe('Failure');
    if (fixture._tag === 'Failure') {
      expect(fixture.failure).toMatchObject({ operation: 'readLines', path: archivePath });
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('refuses a frame whose blocks would emit more than it declares without decoding them', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-archive-overrun-'));
  try {
    // An intact layout that lies: a small content size followed by 2,000 RLE
    // blocks of 128 KiB each (an 8 KB archive that would expand to 256 MiB).
    // The frame walk accepts it, so only the decoder or the running count of
    // decoded bytes can refuse it, and it must do so before the blocks are
    // decoded. Two headers: a single segment declaring 7 bytes (its window,
    // and so its largest block, is those 7 bytes), and a 128 KiB window
    // declaring 256 bytes, where every block is within the window and only
    // the declaration is exceeded.
    const RLE_BLOCK_BYTES = 128 * 1024;
    const rleBlock = (last: boolean): Buffer => {
      const header = Buffer.alloc(3);
      // biome-ignore lint/suspicious/noBitwiseOperators: Block_Header packs Block_Size above the type and last-block bits.
      header.writeUIntLE((RLE_BLOCK_BYTES << 3) | (1 << 1) | (last ? 1 : 0), 0, 3);
      return Buffer.concat([header, Buffer.from([0x41])]);
    };
    const blocks = Array.from({ length: 2000 }, (_, index) => rleBlock(index === 1999));
    const storage = createLocalHistoryStorage(root);
    for (const [name, frameHeader] of [
      ['single-segment', Buffer.from([0x20, 7])],
      // Frame_Content_Size_Flag 1 (2 bytes, value + 256), Window_Descriptor 0x38 (2^17).
      ['windowed', Buffer.from([0x40, 0x38, 0x00, 0x00])],
    ] as const) {
      const overrun = Buffer.concat([ZSTD_MAGIC, frameHeader, ...blocks]);
      const overrunPath = path.join(root, `${name}-overrun.jsonl.zst`);
      fs.writeFileSync(overrunPath, overrun);
      const visited: string[] = [];
      const startedAt = performance.now();
      const result = await Effect.runPromise(
        Effect.result(storage.readLines(overrunPath, (line) => visited.push(line), { maxBytes: 1024 * 1024 })),
      );
      // Decoding 256 MiB would take far longer than refusing the first block.
      expect(performance.now() - startedAt).toBeLessThan(2000);
      expect(result._tag).toBe('Failure');
      if (result._tag === 'Failure') {
        expect(result.failure).toMatchObject({ operation: 'readLines.decompress', path: overrunPath });
        const archiveError = result.failure.cause as Error;
        expect(archiveError.message).toBe(`History archive could not be decompressed: ${overrunPath}`);
        // The decoder or the running count refused the frame, not the
        // declared-size check that runs once the stream has ended.
        const cause = archiveError.cause as Error;
        expect([
          await readerDecoderFailure(overrun),
          `History archive content exceeds its declared size: ${overrunPath}`,
        ]).toContain(cause.message);
        expect(cause.message).not.toContain('does not match its declared size');
      }
      expect(visited).toEqual([]);
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('TestMemoryStorage reads byte fixtures and zstd archives through readLines', async () => {
  const storage = new TestMemoryStorage();
  const content = 'first\r\nsecond\nlast\n';
  storage.writeText('.codex/sessions/plain.jsonl', content);
  storage.writeBytes('.codex/sessions/archive.jsonl.zst', Bun.zstdCompressSync(content));
  storage.writeBytes('.codex/sessions/corrupt.jsonl.zst', Buffer.alloc(16, 0xff));
  const plainPath = path.join(storage.home, '.codex/sessions/plain.jsonl');
  const archivePath = path.join(storage.home, '.codex/sessions/archive.jsonl.zst');
  const corruptPath = path.join(storage.home, '.codex/sessions/corrupt.jsonl.zst');

  const plainVisited: string[] = [];
  const archiveVisited: string[] = [];
  const plain = Effect.runSync(storage.readLines(plainPath, (line) => plainVisited.push(line), { maxLineBytes: 8 }));
  const archive = await Effect.runPromise(
    storage.readLines(archivePath, (line) => archiveVisited.push(line), { maxLineBytes: 8 }),
  );
  expect(archiveVisited).toEqual(plainVisited);
  expect(archive).toEqual(plain);
  expect(archive.bytes).toBe(Buffer.byteLength(content, 'utf8'));

  const corrupt = await Effect.runPromise(Effect.result(storage.readLines(corruptPath, () => undefined)));
  expect(corrupt._tag).toBe('Failure');
  if (corrupt._tag === 'Failure') {
    expect(corrupt.failure).toMatchObject({ operation: 'readLines.decompress', path: corruptPath });
  }

  // The double reads through the reader's frame walk, so a zero-byte archive
  // and a truncated frame are refused exactly as the real reader refuses
  // them, and the well-formed 9-byte frame of empty input is an empty history.
  storage.writeBytes('.codex/sessions/empty.jsonl.zst', new Uint8Array(0));
  const emptyPath = path.join(storage.home, '.codex/sessions/empty.jsonl.zst');
  const empty = await Effect.runPromise(Effect.result(storage.readLines(emptyPath, () => undefined)));
  expect(empty._tag).toBe('Failure');
  if (empty._tag === 'Failure') {
    expect(empty.failure).toMatchObject({ operation: 'readLines.decompress', path: emptyPath });
    expect(String((empty.failure.cause as Error).cause)).toContain('Missing zstd frame magic number');
  }
  const fullArchive = Bun.zstdCompressSync(content);
  storage.writeBytes('.codex/sessions/truncated.jsonl.zst', fullArchive.subarray(0, fullArchive.length - 8));
  const truncatedPath = path.join(storage.home, '.codex/sessions/truncated.jsonl.zst');
  const truncatedVisited: string[] = [];
  const truncated = await Effect.runPromise(
    Effect.result(storage.readLines(truncatedPath, (line) => truncatedVisited.push(line))),
  );
  expect(truncated._tag).toBe('Failure');
  if (truncated._tag === 'Failure') {
    expect(truncated.failure).toMatchObject({ operation: 'readLines.decompress', path: truncatedPath });
    expect(String((truncated.failure.cause as Error).cause)).toContain('Truncated zstd frame');
  }
  expect(truncatedVisited).toEqual([]);
  storage.writeBytes('.codex/sessions/empty-frame.jsonl.zst', Bun.zstdCompressSync(''));
  const emptyFrameVisited: string[] = [];
  const emptyFrame = await Effect.runPromise(
    storage.readLines(path.join(storage.home, '.codex/sessions/empty-frame.jsonl.zst'), (line) =>
      emptyFrameVisited.push(line),
    ),
  );
  expect(emptyFrame).toEqual({ bytes: 0, carriageReturns: 0, lines: 0, oversizedLines: 0 });
  expect(emptyFrameVisited).toEqual([]);

  // Under the compressed size the archive itself is refused; between the
  // compressed and the declared size (a compressible fixture) the declaration
  // is refused before decompression. Both are plain read errors.
  const compressibleText = `${'y'.repeat(100_000)}\n`;
  const compressible = Bun.zstdCompressSync(compressibleText);
  expect(compressible.length).toBeLessThan(1024);
  storage.writeBytes('.codex/sessions/compressible.jsonl.zst', compressible);
  const compressiblePath = path.join(storage.home, '.codex/sessions/compressible.jsonl.zst');
  for (const [boundedPath, maxBytes] of [
    [archivePath, 4],
    [compressiblePath, 1024],
  ] as const) {
    const bounded = await Effect.runPromise(
      Effect.result(storage.readLines(boundedPath, () => undefined, { maxBytes })),
    );
    expect(bounded._tag).toBe('Failure');
    if (bounded._tag === 'Failure') {
      expect(bounded.failure).toMatchObject({ operation: 'readLines', path: boundedPath });
      expect(String(bounded.failure.cause)).toContain('exceeds');
    }
  }
  expect(
    await Effect.runPromise(
      storage.readLines(compressiblePath, () => undefined, { maxBytes: compressibleText.length }),
    ),
  ).toMatchObject({ bytes: compressibleText.length, oversizedLines: 0 });

  // Byte fixtures are decoded, never decompressed, by the text reader.
  storage.writeBytes('.codex/sessions/raw.jsonl', new TextEncoder().encode('raw text'));
  expect(Effect.runSync(storage.readText(path.join(storage.home, '.codex/sessions/raw.jsonl')))).toBe('raw text');
  const entries = await Effect.runPromise(storage.readDir(path.join(storage.home, '.codex/sessions')));
  expect(entries.find((entry) => entry.name === 'archive.jsonl.zst')?.size).toBe(Bun.zstdCompressSync(content).length);
  expect(entries.find((entry) => entry.name === 'raw.jsonl')?.size).toBe(8);
});
