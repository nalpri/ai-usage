import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type JsonValue, sha256 } from '../digest';
import { captureManifest } from '../sandbox/world';
import { type ActionRecord, effectsOf, type Observation, recordOf, valueAt } from './action';
import { type Places, referenceAdapter } from './adapter';
import { withInterruption } from './alterations';
import { conversationsOf } from './conversations';
import { differences } from './difference';
import { fileRecords, isPrivateFile, isStorePrivate } from './files';
import { missedCases, rejectDisagreement } from './judge';
import { createLabeller } from './opaque';
import { labelPlaces } from './places';
import { framed, unframed } from './procedures';
import { assertInterruptible, filesToTell, inputOf, replay } from './replay';
import { decidedOf, EARLIER_REVISIONS, labelContent, readContent, type StoreDump } from './store-content';
import { firstKeyTwice, readWire, wireFaultsOf } from './wire';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';

const label = (value: JsonValue, declared: readonly string[] = []): JsonValue =>
  createLabeller(new Set(declared)).label(value);

describe('opaque identifiers', () => {
  test('keep every reference between their uses', () => {
    const run = (first: string, second: string) =>
      label({ current: first, history: [second, first], note: `revision ${second}` });
    expect(run(A, B)).toEqual({ current: '<id 1>', history: ['<id 2>', '<id 1>'], note: 'revision <id 2>' });
    expect(run(A, B)).toEqual(run(B, A));
    expect(run(A, A)).not.toEqual(run(A, B));
  });

  test('are labelled in one order whatever the order of the keys', () => {
    expect(label({ one: A, two: B })).toEqual(label({ two: B, one: A }));
  });

  test('that the scenario chose stay as they are', () => {
    expect(label([A, B], [A])).toEqual([A, '<id 1>']);
  });

  test('are not mistaken for a text that resembles their labels', () => {
    expect(label('<id 1>')).not.toEqual(label(A));
  });

  test('inside a page cursor leave its position readable', () => {
    expect(label('sq1.0123456789abcdef.7')).toBe('sq1.<id 1>.7');
  });

  test('do not decide the order of stored rows', () => {
    const rows = (first: string, second: string): JsonValue[] => [
      { id: first, value: 2 },
      { id: second, value: 1 },
    ];
    const values = (first: string, second: string) =>
      createLabeller(new Set())
        .labelRows(rows(first, second))
        .map((row) => valueAt(row, ['value']));
    expect(values(A, B)).toEqual(values(B, A));
  });

  test('that were named before put otherwise equal rows in one order', () => {
    const rowsAfterNaming = (first: string, second: string, order: readonly number[]) => {
      const labeller = createLabeller(new Set());
      labeller.label([first, second]);
      const rows = [{ revision: first }, { revision: second }];
      return labeller.labelRows(order.map((index) => rows[index] as JsonValue));
    };
    expect(rowsAfterNaming(A, B, [0, 1])).toEqual([{ revision: '<id 1>' }, { revision: '<id 2>' }]);
    expect(rowsAfterNaming(B, A, [1, 0])).toEqual([{ revision: '<id 1>' }, { revision: '<id 2>' }]);
  });

  test('that were named before put rows in the order of their numbers, and new ones last', () => {
    const drawn = Array.from(
      { length: 12 },
      (_, index) => `aaaaaaaa-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );
    const labeller = createLabeller(new Set());
    labeller.label(drawn.slice(0, 11));
    expect(labeller.labelRows(drawn.toReversed())).toEqual(drawn.map((_, index) => `<id ${index + 1}>`));
  });
});

const PLACES: Places = {
  enginePort: 4180,
  home: '/work/home',
  logs: '/work/logs',
  product: '/product',
  webPort: 4181,
};

describe('assigned places', () => {
  test('are named where a path or an address holds them', () => {
    expect(labelPlaces('/work/home/.claude and /product/apps', PLACES)).toBe('<home>/.claude and <product>/apps');
    expect(labelPlaces('http://127.0.0.1:4181/ localhost:4180', PLACES)).toBe(
      'http://127.0.0.1:<web-port>/ localhost:<engine-port>',
    );
  });

  test('are not mistaken for what only resembles them', () => {
    for (const text of [
      '/work/homes',
      '/old/work/home',
      '/products',
      '4180 rows',
      '10.0.0.1:4180',
      '127.0.0.1:41800',
    ]) {
      expect(labelPlaces(text, PLACES)).toBe(text);
    }
  });
});

describe('text read from the wire', () => {
  test('is the same value whatever its spacing, key order and spelling of a number', () => {
    expect(readWire('{"b": 1.0, "a": 3e1}')).toEqual(readWire('{"a":30,"b":1}'));
  });

  test('keeps what a parser would drop', () => {
    expect(readWire('{"a":1,"a":2}')).toEqual({
      faults: [{ fault: 'duplicate-key', path: '/a' }],
      value: { a: 2 },
    });
    expect(readWire(String.raw`{"a":1,"\u0061":1}`)).not.toEqual({ a: 1 });
    expect(readWire('[9007199254740993]')).not.toEqual(readWire('[9007199254740992]'));
  });

  test('says where, whatever the order of the keys', () => {
    const sent = '{"b":[{"c/d":9007199254740993}],"a":-9007199254740995}';
    expect(readWire(sent)).toMatchObject({
      faults: [
        { fault: 'inexact-integer', path: '/a', text: '-9007199254740995' },
        { fault: 'inexact-integer', path: '/b/0/c~1d', text: '9007199254740993' },
      ],
    });
    expect(readWire('{"a":-9007199254740995,"b":[{"c/d":9007199254740993}]}')).toEqual(readWire(sent));
    expect(readWire('{"b":[{"c/d":9007199254740995}],"a":-9007199254740993}')).not.toEqual(readWire(sent));
  });

  test('lets one key stand in several objects', () => {
    expect(readWire('[{"a":1},{"a":{"a":":"}}]')).toEqual([{ a: 1 }, { a: { a: ':' } }]);
    expect(readWire(String.raw`{"a":"\\","b":"\"a\":","c":"\\\""}`)).toEqual({ a: '\\', b: '"a":', c: '\\"' });
  });

  test('is looked through up to a number of faults, and a record up to its first key held twice', () => {
    const depth = 200;
    const nested = `${'{"a":1,"a":'.repeat(depth)}1${'}'.repeat(depth)}`;
    expect(wireFaultsOf(nested)).toHaveLength(100);
    expect(firstKeyTwice(`{"n":9007199254740993,"b":1,"b":2,"c":${nested}}`)).toEqual({
      fault: 'duplicate-key',
      path: '/b',
    });
    expect(firstKeyTwice('{"n":9007199254740993}')).toBeUndefined();
  });

  test('stays a text when it is not JSON', () => {
    expect(readWire('Not found')).toBe('Not found');
    expect(readWire('')).toBe('');
    // An answer that is a text, an empty one included, is another one than the text alone and than none at all.
    expect(readWire('""\n')).toBe('""');
    expect(readWire('"Not found"')).toBe(readWire(String.raw`"\u004eot found"`));
  });
});

describe('a procedure call', () => {
  test('loses its envelope and nothing else', () => {
    const response = { headers: { 'content-type': 'application/json' }, status: 200 };
    expect(unframed({ ...response, body: { json: { at: 'x' }, meta: [[0, 'at']] } })).toEqual({
      ...response,
      types: [[0, 'at']],
      value: { at: 'x' },
    });
    expect(unframed({ ...response, body: { json: 1, more: 2 } })).toMatchObject({ envelope: { more: 2 }, value: 1 });
    expect(unframed({ ...response, body: 'Bad gateway', status: 502 })).toEqual({
      ...response,
      body: 'Bad gateway',
      status: 502,
    });
    expect(unframed({ failure: 'ECONNRESET' })).toEqual({ body: null, failure: 'ECONNRESET' });
  });

  test('travels as the browser client sends it', () => {
    expect(framed({ input: {}, procedure: 'report.revisionManifest' }).method).toBe('GET');
    expect(framed({ input: { a: 1 }, procedure: 'session.page' })).toMatchObject({
      body: '{"json":{"a":1}}',
      method: 'POST',
      path: '/rpc/session/page',
    });
  });
});

describe('differences', () => {
  test('tell an absent value from a null one and from an empty one', () => {
    expect(differences({ a: null, b: '', c: [] }, { b: '', c: [] })).toEqual([
      { expected: null, observed: undefined, path: '/a' },
    ]);
    expect(differences({ a: [] }, { a: null })).toHaveLength(1);
    expect(differences({ a: 0 }, { a: null })).toHaveLength(1);
  });

  test('ignore the order of keys and keep the order of a sequence', () => {
    expect(differences({ a: 1, b: 2 }, { b: 2, a: 1 })).toEqual([]);
    expect(differences([1, 2], [2, 1]).map(({ path: place }) => place)).toEqual(['/0', '/1']);
  });

  test('name the place of each one, whatever the key', () => {
    const [left, right] = [{ 'a/b~c': [1, { d: 2 }] }, { 'a/b~c': [1, { d: 3 }, 4] }];
    expect(differences(left, right).map(({ path: place }) => place)).toEqual(['/a~1b~0c/1/d', '/a~1b~0c/2']);
  });
});

describe('conversations', () => {
  const call = (process: number, method: string | null, parameters: JsonValue = null) => ({
    arguments: ['app-server'],
    method,
    parameters,
    process,
    tool: 'codex',
  });

  test('are the same however two started tools are interleaved', () => {
    const one = [call(1, null), call(1, 'initialize'), call(1, 'read'), call(2, null), call(2, 'initialize')];
    const other = [call(8, null), call(9, null), call(9, 'initialize'), call(8, 'initialize'), call(9, 'read')];
    expect(conversationsOf(one)).toEqual(conversationsOf(other));
  });

  test('differ by the order and by the parameters of what one tool was asked', () => {
    const inOrder = [call(1, null), call(1, 'initialize'), call(1, 'read', { refreshToken: false })];
    const reversed = [call(1, null), call(1, 'read', { refreshToken: false }), call(1, 'initialize')];
    const other = [call(1, null), call(1, 'initialize'), call(1, 'read', { refreshToken: true })];
    expect(conversationsOf(inOrder)).not.toEqual(conversationsOf(reversed));
    expect(conversationsOf(inOrder)).not.toEqual(conversationsOf(other));
  });

  test('are in the order of what they say, whichever identifiers were drawn for them', () => {
    const asked = (process: number, first: string, model: string) => ({
      ...call(process, null),
      arguments: ['--session-id', `${first}0000000-0000-4000-8000-000000000001`, '--model', model],
    });
    const models = (calls: readonly ReturnType<typeof asked>[]) =>
      conversationsOf(calls).map(({ arguments: given }) => given.at(-1));
    expect(models([asked(1, 'a', 'one'), asked(2, 'b', 'other')])).toEqual(['one', 'other']);
    expect(models([asked(1, 'b', 'one'), asked(2, 'a', 'other')])).toEqual(['one', 'other']);
  });
});

describe('changed files', () => {
  const CONFIGURATION = 'home/.config/ai-usage';
  let work = '';

  beforeEach(async () => {
    work = await mkdtemp(path.join(tmpdir(), 'verification-files-'));
    await mkdir(path.join(work, CONFIGURATION), { recursive: true });
    await writeFile(path.join(work, 'home/source.jsonl'), 'x');
  });

  afterEach(() => rm(work, { force: true, recursive: true }));

  const observe = async (change: () => Promise<unknown>, touched: readonly string[] = []) => {
    const before = await captureManifest(work);
    await change();
    return fileRecords(work, { after: await captureManifest(work), before, touched }, PLACES);
  };

  test('that others read are told with their content, and private ones are not', async () => {
    const { files } = await observe(async () => {
      await writeFile(path.join(work, CONFIGURATION, 'machine.json'), '{"label": "x"}', { mode: 0o600 });
      await writeFile(path.join(work, CONFIGURATION, 'claude-cache.json'), 'secret');
    });
    expect(files).toEqual([
      { change: 'added', kind: 'file', mode: '644', path: '<home>/.config/ai-usage/claude-cache.json' },
      {
        change: 'added',
        content: { label: 'x' },
        kind: 'file',
        mode: '600',
        path: '<home>/.config/ai-usage/machine.json',
      },
    ]);
    expect(files.map(isPrivateFile)).toEqual([true, false]);
  });

  test('that let another program in are told without their content', async () => {
    const rendezvous = path.join(work, CONFIGURATION, 'engine/rendezvous.json');
    await mkdir(path.dirname(rendezvous));
    const { files } = await observe(() => writeFile(rendezvous, '{"token":"x"}', { mode: 0o600 }));
    expect(files).toEqual([
      { change: 'added', kind: 'file', mode: '600', path: '<home>/.config/ai-usage/engine/rendezvous.json' },
    ]);
    expect(files.some(isPrivateFile)).toBe(false);
  });

  test('that are long are told by their digest', async () => {
    const { files } = await observe(() => writeFile(path.join(work, 'home/long'), 'x'.repeat(100_000)));
    expect(files[0]?.content).toMatchObject({ length: 100_000, start: 'x'.repeat(200) });
  });

  test('are private in the caches the application owns, and nowhere else below them', () => {
    const isPrivate = (place: string) => isPrivateFile({ path: `<home>/${place}` });
    expect(['.cache', '.cache/bun/x', '.cache/ai-usage/x', '.config/ai-usage/engine/inbox'].every(isPrivate)).toBe(
      true,
    );
    expect(['.cache/other/x', '.config/ai-usage/machine.json', '.config/other'].some(isPrivate)).toBe(false);
  });

  const STORE = '<home>/.config/ai-usage/usage-store.sqlite';
  const FEED = { arguments: ['quota', '--stored'], kind: 'cli' } as const;

  test('of the store are left to its logical reading when an engine may have written them', async () => {
    const store = path.join(work, CONFIGURATION, 'usage-store.sqlite');
    const changed = await observe(async () => {
      await writeFile(store, 'x', { mode: 0o600 });
      await writeFile(`${store}-wal`, 'x', { mode: 0o600 });
    });
    expect(changed).toMatchObject({ files: [], orphans: [], touchesStore: true });
    expect(filesToTell({ kind: 'engine-once', request: '' }, false, changed)).toEqual([]);
    expect(filesToTell({ arguments: ['quota'], kind: 'cli' }, false, changed)).toEqual([]);
    expect(filesToTell(FEED, true, changed)).toEqual([]);
    expect(filesToTell(FEED, false, changed).map((file) => file.path)).toEqual([STORE, `${STORE}-wal`]);
    expect(filesToTell({ kind: 'web', requests: [] }, false, changed)).toHaveLength(2);
    for (const words of [['quota', '--history'], ['work', 'context'], ['delegation', 'list'], ['machine']]) {
      expect(filesToTell({ arguments: words, kind: 'cli' }, false, changed)).toHaveLength(2);
    }
    const [read, collect] = [FEED, { arguments: ['report'], kind: 'cli' } as const];
    expect(filesToTell({ kind: 'steps', steps: { read } }, false, changed)).toHaveLength(2);
    expect(filesToTell({ kind: 'steps', steps: { collect, read } }, false, changed)).toEqual([]);
    expect(filesToTell({ besideEngine: true, kind: 'steps', steps: { read } }, false, changed)).toEqual([]);
  });

  test('of the store are left as they are by a reader, save an empty log and its index', async () => {
    const file = path.join(work, CONFIGURATION, 'usage-store.sqlite');
    const writer = new Database(file);
    writer.run('PRAGMA journal_mode = WAL');
    writer.run('CREATE TABLE one (value)');
    writer.run('PRAGMA wal_checkpoint(TRUNCATE)');
    const told = async (change: () => unknown) =>
      filesToTell(FEED, false, await observe(async () => change())).map((found) => `${found.change} ${found.path}`);
    const reading = () => {
      const reader = new Database(file, { readonly: true });
      reader.query('SELECT * FROM one').all();
      reader.close();
    };
    expect(await told(reading)).toEqual([]);
    writer.run('INSERT INTO one VALUES (1)');
    expect(await told(reading)).toEqual([]);
    // What the log holds is folded into the database: it holds the same rows, and other bytes.
    expect(await told(() => writer.run('PRAGMA wal_checkpoint(TRUNCATE)'))).toEqual([
      `modified ${STORE}`,
      `modified ${STORE}-wal`,
    ]);
    writer.run('INSERT INTO one VALUES (2)');
    expect(await told(() => writer.run('PRAGMA wal_checkpoint(PASSIVE)'))).toEqual([`modified ${STORE}`]);
    writer.close();
    expect(await told(() => writeFile(`${file}-shm`, 'x'))).toEqual([]);
    expect(await told(() => writeFile(`${file}-wal`, ''))).toEqual([]);
    expect(await told(() => writeFile(`${file}-wal`, 'x'))).toEqual([`modified ${STORE}-wal`]);
    expect(await told(() => rm(`${file}-wal`))).toEqual([`removed ${STORE}-wal`]);
  });

  test('beside a store that is not there are told, whoever left them', async () => {
    const file = path.join(work, CONFIGURATION, 'usage-store.sqlite');
    const changed = await observe(async () => {
      await writeFile(`${file}-wal`, '', { mode: 0o600 });
      await writeFile(`${file}-shm`, '', { mode: 0o600 });
    });
    for (const action of [FEED, { kind: 'engine-once', request: '' } as const]) {
      expect(filesToTell(action, false, changed)).toEqual([
        { change: 'added', kind: 'file', mode: '600', path: `${STORE}-shm` },
        { change: 'added', kind: 'file', mode: '600', path: `${STORE}-wal` },
      ]);
    }
  });

  test('of an engine are private as long as its directory is', async () => {
    const directory = path.join(work, CONFIGURATION, 'engine');
    const isPrivate = async (change: () => Promise<unknown>) => (await observe(change)).files.every(isPrivateFile);
    expect(await isPrivate(() => mkdir(directory, { mode: 0o700 }))).toBeTrue();
    expect(await isPrivate(() => chmod(directory, 0o777))).toBeFalse();
    expect(await isPrivate(() => rm(directory, { recursive: true }))).toBeTrue();
  });

  test('of the store may be seen by their owner alone', async () => {
    const store = path.join(work, CONFIGURATION, 'usage-store.sqlite');
    const isPrivate = async () => isStorePrivate(await captureManifest(work), PLACES);
    await writeFile(store, '', { mode: 0o600 });
    expect(await isPrivate()).toBe(true);
    await chmod(store, 0o640);
    expect(await isPrivate()).toBe(false);
    await rename(store, path.join(work, 'elsewhere'));
    await symlink('/etc/hostname', store);
    expect(await isPrivate()).toBe(false);
  });

  test.each(['codex-session-cache.sqlite', 'codex-session-cache.sqlite-wal', 'claude-cache.json'])(
    'of %s may too, though what it holds is not compared',
    async (name) => {
      const cache = path.join(work, CONFIGURATION, name);
      const isPrivate = async () => isStorePrivate(await captureManifest(work), PLACES);
      expect(await observe(() => writeFile(cache, '', { mode: 0o600 }))).toMatchObject({
        files: [{ change: 'added', kind: 'file', mode: '600' }],
      });
      expect(await isPrivate()).toBe(true);
      await chmod(cache, 0o644);
      expect(await isPrivate()).toBe(false);
    },
  );

  test('that lead elsewhere are never opened', async () => {
    const { files } = await observe(() => symlink('/etc/a host', path.join(work, 'home/link')));
    expect(files).toEqual([{ change: 'added', kind: 'symlink', leadsTo: '/etc/a host', path: '<home>/link' }]);
  });

  test('whose bytes are no text are told apart', async () => {
    const told = async (bytes: Uint8Array) =>
      (await observe(() => writeFile(path.join(work, 'home/file'), bytes))).files.map(({ content }) => content);
    const noText = new Uint8Array([0x61, 0xff]);
    expect(await told(noText)).toEqual([{ sha256: sha256(noText), text: 'a\ufffd' }]);
    expect(await told(new TextEncoder().encode('a\ufffd'))).toEqual(['a\ufffd']);
  });

  test('include a source that was only written again', async () => {
    const { files } = await observe(() => Promise.resolve(), ['home/source.jsonl']);
    expect(files).toEqual([{ change: 'touched', path: '<home>/source.jsonl' }]);
  });
});

describe('the content of the store', () => {
  const contentOf = (rows: readonly Record<string, JsonValue>[], sql = 'CREATE TABLE t (a TEXT)') =>
    readContent({ exists: true, integrity: 'ok', objects: [{ name: 't', sql, type: 'table' }], tables: { t: rows } });

  test('is the same however its JSON is spelled and in whatever order its rows come', () => {
    const one = contentOf([{ a_json: '{"x":1,"y":[2]}' }, { a_json: 'text' }]);
    expect(contentOf([{ a_json: 'text' }, { a_json: '{ "y": [2.0], "x": 1 }' }])).toEqual(one);
    expect(contentOf([{ a_json: 'text' }, { a_json: '{"x":1,"y":[3]}' }])).not.toEqual(one);
  });

  test('keeps a text apart from the value it resembles', () => {
    expect(contentOf([{ a_json: '1' }])).not.toEqual(contentOf([{ a_json: 1 }]));
    expect(contentOf([{ a_json: '[1' }]).tables).toEqual({ t: [{ a_json: '[1' }] });
    expect(contentOf([{ a_json: '{"a":1,"a":2}' }])).not.toEqual(contentOf([{ a_json: '{"a":2}' }]));
  });

  test('reads JSON in no column but those that are named after it', () => {
    expect(contentOf([{ label: '[1.0]' }])).not.toEqual(contentOf([{ label: '[1]' }]));
  });

  test('names what an action introduces by all that is said of it, in whatever table', () => {
    const stored = (first: string, second: string) => ({
      exists: true,
      objects: [],
      tables: {
        events: [first, second]
          .map((thread) => ({ thread }))
          .sort((one, other) => (one.thread < other.thread ? -1 : 1)),
        threads: [
          { id: first, title: 'one' },
          { id: second, title: 'other' },
        ],
      },
    });
    const labelledContent = (first: string, second: string) =>
      labelContent(stored(first, second) as unknown as StoreDump, createLabeller(new Set()));
    expect(labelledContent(A, B)).toEqual(labelledContent(B, A));
  });

  test('leaves out what a scenario leaves to chance, a table or one column of it', () => {
    const tables = { jobs: [{ digest: 'drawn', id: 'one' }], other: [{ digest: 'held' }], revisions: [{ id: 'two' }] };
    expect(decidedOf(tables, ['jobs.digest', 'revisions'])).toEqual({
      jobs: [{ id: 'one' }],
      other: [{ digest: 'held' }],
    });
  });

  describe('leaves to chance which revision of one instant is kept', () => {
    const revision = (name: string, publishedAt: number, rowCount = 1) => ({
      complete: 1,
      expires_at: publishedAt + 100,
      filter_key_count: 0,
      published_at: publishedAt,
      revision: name,
      row_count: rowCount,
      segment_count: 0,
    });
    const stored = (...revisions: readonly ReturnType<typeof revision>[]) => ({
      served_report_current: [{ revision: 'served', singleton: 1 }],
      served_report_revisions: revisions,
      served_report_rows: revisions.map((row) => ({ project_key: row.revision, revision: row.revision })),
      usage_rows: [{ project_key: 'one' }],
    });
    const decided = (tables: ReturnType<typeof stored>) => decidedOf(tables, [EARLIER_REVISIONS]);
    const [served, second, first] = [revision('served', 3), revision('second', 2), revision('first', 1)];
    const whole = stored(served, second, first);

    test('and nothing else of those that are kept', () => {
      expect(decided(whole)).toEqual({
        ...whole,
        served_report_revisions: [served, second, { expires_at: 101, isWhole: true, published_at: 1 }],
        served_report_rows: whole.served_report_rows.slice(0, 2),
      });
      expect(decided(stored(served, second, revision('other', 1)))).toEqual(decided(whole));
    });

    test('but neither how many there are nor when they were published', () => {
      expect(decided(stored(served, second))).not.toEqual(decided(whole));
      expect(decided(stored(served, first))).not.toEqual(decided(whole));
      expect(decided(stored(served, second, first, revision('older', 0)))).not.toEqual(decided(whole));
      expect(decided(stored(served, revision('second', 2, 0), first))).not.toEqual(decided(whole));
    });

    test('nor whether the one that is kept has all its rows', () => {
      const emptied = { ...whole, served_report_rows: whole.served_report_rows.slice(0, 2) };
      expect(decided(emptied)).not.toEqual(decided(whole));
    });
  });

  test('describes a table whatever the layout of its statement', () => {
    const laidOut = "CREATE TABLE t(\n  a TEXT, -- a note\n  CHECK (a <> 'x  --y')\n)";
    expect(contentOf([], laidOut)).toEqual(contentOf([], "CREATE TABLE t (a TEXT, CHECK(a<>'x  --y'))"));
    expect(contentOf([], laidOut)).not.toEqual(contentOf([], "CREATE TABLE t (a TEXT, CHECK(a<>'x --y'))"));
    for (const [open, close] of ['[]', '``', '""']) {
      const named = (name: string) => contentOf([], `CREATE TABLE t (${open}${name}${close} TEXT)`);
      expect(named('x--a')).not.toEqual(named('x--b'));
      expect(named('x  a')).not.toEqual(named('x a'));
    }
  });
});

describe('the input of an action', () => {
  const history = (input: Readonly<Record<string, JsonValue>>, answered: readonly string[] = []) =>
    inputOf({ calls: [{ answered, input, procedure: 'quota.history' }], kind: 'procedures' });
  const plot = (partial: boolean, to: string) =>
    inputOf({ kind: 'plot', partial, points: [], window: { from: '2026-07-15T08:00:00.000Z', to } });

  test('is all that the scenario decides', () => {
    expect(history({ range: 1 })).not.toEqual(history({ range: 2 }));
    expect(plot(false, '2026-07-15T10:00:00.000Z')).not.toEqual(plot(false, '2026-07-15T11:00:00.000Z'));
  });

  test('leaves out what it repeats of an answer, even one that was missing', () => {
    expect(history({ cursor: 'a', range: 1 }, ['cursor'])).toEqual(history({ cursor: null, range: 1 }, ['cursor']));
    expect(plot(false, '2026-07-15T10:00:00.000Z')).toEqual(plot(true, '2026-07-15T10:00:00.000Z'));
  });

  test('keeps what stands beside a nested field that it repeats', () => {
    const asked = (cursor: string | null, size: number) => history({ query: { cursor, size } }, ['query.cursor']);
    expect(asked('a', 1)).toEqual(asked(null, 1));
    expect(asked('a', 1)).not.toEqual(asked('a', 2));
    expect(history({ query: null }, ['query.cursor'])).not.toEqual(history({ query: {} }, ['query.cursor']));
  });
});

test('a replay gives this process its own file mode mask back, even when it is refused', async () => {
  const masks: number[] = [];
  const own = process.umask(0o077);
  try {
    const scenario = {
      cases: [],
      fixture: { files: { '../outside': { content: '' } }, id: 'mask', tools: {}, version: 1 as const },
      id: 'mask',
      perform: () => Promise.resolve(),
    };
    const options = {
      adapter: referenceAdapter,
      root: '/nowhere',
      tree: { bun: '/nowhere/bun', directory: '/nowhere' },
    };
    const replays = [replay(scenario, options), replay(scenario, options)];
    masks.push(process.umask());
    const ended = await Promise.allSettled(replays);
    expect(ended.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    masks.push(process.umask());
  } finally {
    process.umask(own);
  }
  expect(masks).toEqual([0o022, 0o077]);
});

const actionRecord = (change: Partial<Omit<ActionRecord, 'written'>>): ActionRecord => ({
  calls: [],
  clock: { at: '2026-07-15T10:00:00.000Z', mode: 'frozen' },
  files: [],
  leftRunning: 0,
  name: 'read',
  result: null,
  store: { exists: false, integrity: null, isPrivate: true, userVersion: null },
  stored: 'unchanged',
  ...change,
});

test('the bytes of a store are compared when the application has to refuse it, and only then', () => {
  const bytesOf = (dump: Partial<StoreDump>) => readContent({ bytes: 'digest', exists: true, ...dump }).bytes;
  const tables = { objects: [], tables: {} };
  expect(bytesOf({ integrity: 'ok', userVersion: 5, ...tables })).toBeUndefined();
  expect(bytesOf({ integrity: 'ok', userVersion: 6, ...tables })).toBe('digest');
  expect(bytesOf({ integrity: 'SQLITE_NOTADB' })).toBe('digest');
});

describe('effects', () => {
  test('leave out the log and the caches of the application and nothing that resembles them', () => {
    const files = [
      { change: 'modified', path: '<logs>/today.ndjson' },
      { change: 'added', path: '<home>/.cache/ai-usage/runtime' },
      { change: 'added', path: '<home>/.config/ai-usage/logs/data' },
    ] as const;
    expect(effectsOf(actionRecord({ files })).files).toEqual([
      { change: 'added', path: '<home>/.config/ai-usage/logs/data' },
    ]);
  });
});

describe('a judged observation', () => {
  const observation = (result: JsonValue): Observation => ({
    actions: [actionRecord({ result }), actionRecord({ name: 'other' })],
    exercised: [],
    fixtureSha256: '0',
    inputsSha256: '0',
    scenario: 'test',
    slowLogs: [],
  });

  test('names the case it misses', () => {
    const scenario = {
      cases: [
        { expected: 1, id: 'test/value', project: (seen: Observation) => recordOf(seen, 'read').result },
        { expected: 'read', id: 'test/name', project: (seen: Observation) => recordOf(seen, 'read').name },
      ],
      fixture: { files: {}, id: 'test', tools: {}, version: 1 as const },
      id: 'test',
      perform: () => Promise.resolve(),
    };
    expect(missedCases(scenario, observation(1))).toEqual([]);
    expect(missedCases(scenario, observation(2)).map(({ id }) => id)).toEqual(['test/value']);
  });

  test('disagrees with another by the action that differs', () => {
    expect(rejectDisagreement(observation({ exitCode: 1 }), observation({ exitCode: 1 }))).toEqual([]);
    expect(rejectDisagreement(observation({ exitCode: 1 }), observation({ exitCode: 2 }))).toEqual([
      { code: 'replay.runs-disagree', identity: 'test/read' },
    ]);
  });

  test('disagrees with another that did the same in another order, or on another fixture', () => {
    const { actions, ...rest } = observation(1);
    const identities = (other: Observation) =>
      rejectDisagreement({ actions, ...rest }, other).map(({ identity }) => identity);
    expect(identities({ ...rest, actions: actions.toReversed() })).toEqual(['test/read', 'test/other']);
    expect(identities({ ...rest, actions, fixtureSha256: '1' })).toEqual(['test/fixtureSha256']);
  });

  test('disagrees with another that did less', () => {
    const { actions, ...rest } = observation(1);
    expect(rejectDisagreement({ actions, ...rest }, { actions: actions.slice(0, 1), ...rest })).toEqual([
      { code: 'replay.runs-disagree', identity: 'test/other' },
    ]);
  });

  test('cannot be asked for an action that never ran', () => {
    expect(() => recordOf(observation(null), 'write')).toThrow('Scenario test has no action write.');
  });
});

describe('a point to be killed at', () => {
  const tree = { bun: '/bun', directory: import.meta.dir };

  test('that is built in leaves the implementation as it is', async () => {
    expect(await withInterruption(tree, 'built-in')).toBe(tree);
  });

  test('is a line of the source of one that has none', async () => {
    const line = { file: 'alterations.ts', from: "export type Interruption = Alteration | 'built-in';", to: 'stop();' };
    const { replacements = {} } = await withInterruption(tree, line);
    expect(Object.keys(replacements)).toEqual(['alterations.ts']);
    expect(replacements['alterations.ts']).toContain('stop();');
  });

  test('is refused to a scenario that does not declare it', () => {
    const killed = { interruptedAt: 'publication', kind: 'engine-once', request: '' } as const;
    const refusal = expect.objectContaining({ code: 'replay.undeclared-interruption' });
    const scenario = { id: 'one', interruptions: ['quota-import'] } as const;
    expect(() => assertInterruptible(scenario, killed)).toThrow(refusal);
    expect(() => assertInterruptible({ ...scenario, interruptions: ['publication'] }, killed)).not.toThrow();
  });
});
