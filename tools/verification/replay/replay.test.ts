import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { JsonValue } from '../digest';
import { captureManifest } from '../sandbox/world';
import { type ActionRecord, effectsOf, isWithoutEngine, type Observation, recordOf, valueAt } from './action';
import type { Places } from './adapter';
import { withInterruption } from './alterations';
import { conversationsOf } from './conversations';
import { differences } from './difference';
import { fileRecords, isPrivateFile, isStorePrivate, isStoreRewritten } from './files';
import { missedCases, rejectDisagreement } from './judge';
import { createLabeller } from './opaque';
import { labelPlaces } from './places';
import { framed, unframed } from './procedures';
import { assertInterruptible, inputOf } from './replay';
import { decidedOf, EARLIER_REVISIONS, labelContent, readContent, type StoreDump } from './store-content';
import { readWire } from './wire';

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
  });

  test('stays a text when it is not JSON', () => {
    expect(readWire('Not found')).toBe('Not found');
    expect(readWire('')).toBe('');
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

  test('of the store are left to its logical reading', async () => {
    const wal = path.join(work, CONFIGURATION, 'usage-store.sqlite-wal');
    expect(await observe(() => writeFile(wal, ''))).toEqual({ files: [], mayHaveStored: true });
  });

  test('of the store are written again by whoever moves its bytes, and not by whoever opens it', async () => {
    const store = path.join(work, CONFIGURATION, 'usage-store.sqlite');
    await writeFile(store, 'pages', { mode: 0o600 });
    const isRewrittenBy = async (change: () => Promise<unknown>) => {
      const before = await captureManifest(work);
      await change();
      return isStoreRewritten({ after: await captureManifest(work), before }, PLACES);
    };
    expect(await isRewrittenBy(() => writeFile(`${store}-wal`, ''))).toBe(false);
    expect(await isRewrittenBy(() => writeFile(`${store}-shm`, 'index'))).toBe(false);
    expect(await isRewrittenBy(() => writeFile(`${store}-wal`, 'frames'))).toBe(true);
    expect(await isRewrittenBy(() => writeFile(`${store}-wal`, ''))).toBe(true);
    expect(await isRewrittenBy(() => rm(`${store}-wal`))).toBe(false);
    expect(await isRewrittenBy(() => writeFile(store, 'pages in another order'))).toBe(true);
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

  test.each(['codex-session-cache.sqlite', 'codex-session-cache.sqlite-wal'])(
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
    const { files } = await observe(() => symlink('/etc/hostname', path.join(work, 'home/link')));
    expect(files).toEqual([{ change: 'added', kind: 'symlink', path: '<home>/link' }]);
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

  test('keeps the revision that is served when the earlier ones are left to chance', () => {
    const rows = [
      { row_count: 1, revision: 'earlier' },
      { row_count: 2, revision: 'served' },
    ];
    const tables = {
      served_report_current: [{ revision: 'served', singleton: 1 }],
      served_report_revisions: rows,
      served_report_support: rows,
      usage_rows: rows,
    };
    expect(decidedOf(tables, [EARLIER_REVISIONS])).toEqual({
      served_report_current: [{ revision: 'served', singleton: 1 }],
      served_report_revisions: [{ row_count: 2, revision: 'served' }],
      served_report_support: [{ row_count: 2, revision: 'served' }],
      usage_rows: rows,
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

const actionRecord = (change: Partial<Omit<ActionRecord, 'written'>>): ActionRecord => ({
  calls: [],
  clock: { at: '2026-07-15T10:00:00.000Z', mode: 'frozen' },
  files: [],
  leftRunning: 0,
  name: 'read',
  result: null,
  rewrittenByReader: false,
  store: { exists: false, integrity: null, isPrivate: true, userVersion: null },
  stored: 'unchanged',
  ...change,
});

describe('effects', () => {
  test('leave out the log of the application and nothing that resembles it', () => {
    const files = [
      { change: 'modified', path: '<logs>/today.ndjson' },
      { change: 'added', path: '<home>/.config/ai-usage/logs/data' },
    ] as const;
    expect(effectsOf(actionRecord({ files })).files).toEqual([
      { change: 'added', path: '<home>/.config/ai-usage/logs/data' },
    ]);
  });
});

describe('an action', () => {
  const procedures = { calls: [], kind: 'procedures' } as const;

  test('is without an engine unless one takes part in it', () => {
    expect(isWithoutEngine(procedures)).toBe(true);
    expect(isWithoutEngine({ arguments: ['report'], kind: 'cli' })).toBe(true);
    expect(isWithoutEngine({ besideEngine: true, kind: 'web', requests: [] })).toBe(false);
    expect(isWithoutEngine({ kind: 'engine-once', request: '{}' })).toBe(false);
    expect(isWithoutEngine({ kind: 'steps', steps: { one: procedures } })).toBe(true);
    expect(isWithoutEngine({ besideEngine: true, kind: 'steps', steps: { one: procedures } })).toBe(false);
  });
});

describe('a judged observation', () => {
  const observation = (result: JsonValue): Observation => ({
    actions: [actionRecord({ result }), actionRecord({ name: 'other' })],
    exercised: [],
    fixtureSha256: '0',
    inputsSha256: '0',
    scenario: 'test',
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

  test('misses a case that cannot read the answer, and does not hide an action that never ran', () => {
    const reading = (action: string) => ({
      cases: [
        {
          expected: 1,
          id: 'test/value',
          project: (seen: Observation) =>
            (recordOf(seen, action).result as { rows: { value: number }[] }).rows[0]?.value ?? 0,
        },
      ],
      fixture: { files: {}, id: 'test', tools: {}, version: 1 as const },
      id: 'test',
      perform: () => Promise.resolve(),
    });
    expect(missedCases(reading('read'), observation({ rows: [{ value: 1 }] }))).toEqual([]);
    expect(
      [null, [null], { rows: null }, { rows: [null] }].map((answer) =>
        missedCases(reading('read'), observation(answer)).map(({ id }) => id),
      ),
    ).toEqual([['test/value'], ['test/value'], ['test/value'], ['test/value']]);
    expect(() => missedCases(reading('never'), observation(null))).toThrow('Scenario test has no action never.');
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
