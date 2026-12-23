import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson, type JsonValue } from '../digest';
import { hostToolEnvironment, requireCommand } from '../run-command';
import type { ToolCall } from '../sandbox/call-log';
import { captureManifest } from '../sandbox/world';
import { type Places, referenceAdapter, relocatedAdapter } from './adapter';
import { comparedFiles } from './comparison';
import { conversationsOf } from './conversations';
import { withCorrespondingIdentifiers } from './correspondence';
import { differences } from './difference';
import { type FileIdentities, nameFileIdentities } from './file-identity';
import { fileRecords } from './files';
import { comparedHeaders } from './headers';
import { createLabeller } from './opaque';
import { labelPlaces } from './places';
import { nameStartedTools, startedTools } from './process-numbers';
import { readContent, type StoreDump } from './store-content';
import { withoutTelemetry } from './telemetry';
import { readWire } from './wire';

/** Pairs of inputs that show what one rule sets aside, and that it stops there. */
interface Demonstration<Raw extends JsonValue> {
  readonly from: Raw;
  /** Close to a permitted variation, and a real difference all the same. */
  readonly near: Readonly<Record<string, Raw>>;
  readonly normalize: (raw: Raw) => JsonValue | Promise<JsonValue>;
  readonly permitted: Readonly<Record<string, Raw>>;
}

export interface Normalization {
  /** What is wrong with the rule, as its demonstration shows it. Nothing when it is right. */
  readonly faults: (scratch: string) => Promise<string[]>;
  readonly id: string;
  /** The module that answers for it. */
  readonly owner: string;
}

export const normalization = <Raw extends JsonValue>(
  id: string,
  owner: string,
  demonstrate: (scratch: string) => Demonstration<Raw>,
): Normalization => ({
  faults: async (scratch) => {
    const { from, near, normalize, permitted } = demonstrate(scratch);
    const original = await normalize(from);
    const judge = async (cases: Readonly<Record<string, Raw>>, isPermitted: boolean): Promise<string[]> => {
      const found = await Promise.all(
        Object.entries(cases).map(async ([name, raw]) => {
          if (canonicalJson(raw) === canonicalJson(from)) {
            return [`${name}: no variation at all`];
          }
          const isSame = differences(original, await normalize(raw)).length === 0;
          return isSame === isPermitted ? [] : [`${name}: ${isPermitted ? 'reported' : 'hidden'}`];
        }),
      );
      return found.flat();
    };
    if (Object.keys(permitted).length === 0 || Object.keys(near).length === 0) {
      return ['nothing demonstrated'];
    }
    return [...(await judge(permitted, true)), ...(await judge(near, false))];
  },
  id,
  owner,
});

const [A, B, C] = [1, 2, 3].map((digit) => `${String(digit).repeat(8)}-0000-4000-8000-00000000000${digit}`) as [
  string,
  string,
  string,
];

/** Written in the scenario itself: data, and not a random identifier. */
const CHOSEN = '40000000-0000-4000-8000-000000000004';

const [HERE, THERE] = [referenceAdapter.places, relocatedAdapter.places];

/** A text as one implementation wrote it at its own places. */
const writtenAt = (places: Places, wrong: Partial<Places> = {}): JsonValue => {
  const { enginePort, home, logs, product, webPort } = { ...places, ...wrong };
  return [
    `${home}/.claude/projects`,
    `${logs}/today`,
    `${product}/apps`,
    `http://127.0.0.1:${webPort}/quotas`,
    `127.0.0.1:${enginePort}`,
  ];
};

const toolCall = (process: number, method: string | null, parameters: JsonValue = null) =>
  ({ arguments: ['app-server'], method, parameters, process, tool: 'codex' }) satisfies ToolCall;

const STORE = [
  'CREATE TABLE facts (id INTEGER PRIMARY KEY, name TEXT, value_json TEXT)',
  `INSERT INTO facts VALUES (1, 'a', NULL), (2, 'b', '{"a":1,"b":2}')`,
];

/** The store that some statements make, as SQL reads it. */
const readStoreMadeBy = async (scratch: string, statements: readonly string[]): Promise<JsonValue> => {
  const file = path.join(await mkdtemp(path.join(scratch, 'store-')), 'store.sqlite');
  const store = new Database(file);
  for (const statement of statements) {
    store.run(statement);
  }
  store.close();
  const program = path.resolve(import.meta.dir, '..', 'sandbox', 'store-dump.ts');
  const options = { cwd: scratch, env: hostToolEnvironment({ TMPDIR: scratch }) };
  const dump = await requireCommand([process.execPath, program, file], options, 'replay.store-unreadable');
  return readContent(JSON.parse(dump) as StoreDump) as unknown as JsonValue;
};

type Texts = Readonly<Record<string, string>>;

interface WrittenFile {
  readonly content: string;
  readonly mode?: number;
  readonly [key: string]: JsonValue;
}
type WrittenFiles = Readonly<Record<string, WrittenFile>>;

const CONFIGURATION = 'home/.config/ai-usage';
const MACHINE = { [`${CONFIGURATION}/machine.json`]: { content: '{"label":"a"}' } };
const RENDEZVOUS = `${CONFIGURATION}/engine/rendezvous.json`;

/** What is compared of the files that one action wrote below the working directory. */
const compareWritten = async (scratch: string, written: WrittenFiles): Promise<JsonValue> => {
  const work = await mkdtemp(path.join(scratch, 'files-'));
  await Promise.all(
    [`${CONFIGURATION}/engine`, 'home/.cache/bun', 'home/.cache/other', 'logs'].map((directory) =>
      mkdir(path.join(work, directory), { recursive: true }),
    ),
  );
  const before = await captureManifest(work);
  await Promise.all(
    Object.entries(written).map(([file, { content, mode = 0o600 }]) =>
      writeFile(path.join(work, file), content, { mode }),
    ),
  );
  const { files } = await fileRecords(work, { after: await captureManifest(work), before, touched: [] }, HERE);
  return comparedFiles(files) as unknown as JsonValue;
};

const SENT = { 'cache-control': 'no-store', 'content-length': '10', date: 'Wed, 15 Jul 2026 10:00:00 GMT' };
const TELEMETRY = '{"event":"wide-event","outcome":"success"}';

/**
 * Everything two observations may differ in without a difference being reported. Each rule is shown on real inputs:
 * a variation it permits, and one just beside that it must not. Nothing else is set aside anywhere.
 */
export const NORMALIZATIONS: readonly Normalization[] = [
  normalization('opaque-identifiers', 'replay/opaque.ts', () => {
    const observed = (current: string, history: readonly string[], chosen = CHOSEN, cursor = '0123456789abcdef') => ({
      chosen,
      current,
      history,
      next: `sq1.${cursor}.2`,
    });
    const reference = observed(A, [A, B]);
    const labelled = (value: JsonValue) => [createLabeller(new Set([CHOSEN])).label(value)];
    return {
      from: reference,
      near: {
        'a reference to another object': observed(B, [A, B]),
        'another identifier than the scenario chose': observed(A, [A, B], C),
        'another position of a page': { ...reference, next: 'sq1.0123456789abcdef.3' },
        'one object where there were two': observed(A, [A, A]),
      },
      normalize: (raw) => withCorrespondingIdentifiers(labelled(reference), labelled(raw)),
      permitted: {
        'another digest in the position of a page': observed(A, [A, B], CHOSEN, 'fedcba9876543210'),
        'other identifiers drawn': observed(C, [C, A]),
      },
    };
  }),
  normalization('assigned-places', 'replay/places.ts', () => ({
    from: { places: HERE, text: writtenAt(HERE) } as unknown as JsonValue,
    near: {
      'a page on the port of the engine': { places: THERE, text: writtenAt(THERE, { webPort: THERE.enginePort }) },
      'a source below the logs': { places: THERE, text: writtenAt(THERE, { home: THERE.logs }) },
    } as unknown as Record<string, JsonValue>,
    normalize: (raw) => {
      const { places, text } = raw as unknown as { readonly places: Places; readonly text: JsonValue };
      return labelPlaces(text, places);
    },
    permitted: { 'other places': { places: THERE, text: writtenAt(THERE) } } as unknown as Record<string, JsonValue>,
  })),
  normalization('row-order', 'replay/opaque.ts', () => ({
    from: [{ value: 1 }, { value: 2 }],
    near: {
      'a row twice': [{ value: 1 }, { value: 2 }, { value: 2 }],
      'another value': [{ value: 1 }, { value: 3 }],
    },
    normalize: (rows) => createLabeller(new Set()).labelRows(rows),
    permitted: { 'other order': [{ value: 2 }, { value: 1 }] },
  })),
  normalization('tool-start-order', 'replay/conversations.ts', () => {
    const from = [toolCall(1, null), toolCall(1, 'initialize'), toolCall(1, 'read'), toolCall(2, null)];
    return {
      from: from as unknown as JsonValue,
      near: {
        'one more start': [...from, toolCall(3, null)],
        'other parameters': [...from.slice(0, 2), toolCall(1, 'read', { refreshToken: true }), toolCall(2, null)],
        'requests the other way round': [
          toolCall(1, null),
          toolCall(1, 'read'),
          toolCall(1, 'initialize'),
          toolCall(2, null),
        ],
      } as unknown as Record<string, JsonValue>,
      normalize: (calls) => conversationsOf(calls as unknown as readonly ToolCall[]) as unknown as JsonValue,
      permitted: {
        'the other tool first': [toolCall(7, null), toolCall(8, null), toolCall(8, 'initialize'), toolCall(8, 'read')],
      } as unknown as Record<string, JsonValue>,
    };
  }),
  normalization<readonly string[]>('store-layout', 'sandbox/store-dump.ts', (scratch) => ({
    from: STORE,
    near: {
      'another row': [...STORE, "UPDATE facts SET name = 'c' WHERE id = 2"],
      'another schema version': [...STORE, 'PRAGMA user_version = 6'],
      'one more index': [...STORE, 'CREATE INDEX facts_by_name ON facts (name)'],
      'the same columns without a constraint': [STORE[0]?.replace(' PRIMARY KEY', '') ?? '', ...STORE.slice(1)],
    },
    normalize: (statements) => readStoreMadeBy(scratch, statements),
    permitted: {
      'freed pages': [
        ...STORE,
        'INSERT INTO facts VALUES (3, hex(zeroblob(20000)), NULL)',
        'DELETE FROM facts WHERE id = 3',
      ],
      'larger pages': ['PRAGMA page_size = 8192', ...STORE, 'VACUUM'],
      'the table laid out otherwise': [
        'CREATE TABLE facts(\n  id INTEGER PRIMARY KEY, -- of the fact\n  name TEXT,\n  value_json TEXT\n)',
        ...STORE.slice(1),
      ],
    },
  })),
  normalization<WrittenFiles>('private-files', 'replay/files.ts', (scratch) => ({
    from: MACHINE,
    near: {
      'a cache of another application': { ...MACHINE, 'home/.cache/other/x': { content: '' } },
      'another content of a public file': { [`${CONFIGURATION}/machine.json`]: { content: '{"label":"b"}' } },
      'another mode of a public file': {
        [`${CONFIGURATION}/machine.json`]: { content: '{"label":"a"}', mode: 0o644 },
      },
      'one more public file': { ...MACHINE, [`${CONFIGURATION}/notes.json`]: { content: '{}' } },
      'the address of an engine left behind': { ...MACHINE, [RENDEZVOUS]: { content: '{}' } },
      'the lock of a writer left behind': {
        ...MACHINE,
        [`${CONFIGURATION}/usage-store.sqlite.engine.lock`]: { content: '{}' },
      },
    },
    normalize: (written) => compareWritten(scratch, written),
    permitted: {
      'one more cache': { ...MACHINE, [`${CONFIGURATION}/claude-cache.json`]: { content: '{}' } },
      'one more cache of the runtime': { ...MACHINE, 'home/.cache/bun/x': { content: '' } },
      'one more file of the engine': { ...MACHINE, [`${CONFIGURATION}/engine/lock.json`]: { content: '{}' } },
      'one more log': { ...MACHINE, 'logs/today.ndjson': { content: '{}' } },
    },
  })),
  normalization('telemetry', 'replay/telemetry.ts', () => ({
    from: 'Refused.\n',
    near: { 'another line for a person': `Refused.\nTry again.\n${TELEMETRY}\n`, 'nothing told': `${TELEMETRY}\n` },
    normalize: withoutTelemetry,
    permitted: { 'one line of telemetry': `${TELEMETRY}\nRefused.\n` },
  })),
  normalization<Texts>('transfer-headers', 'replay/headers.ts', () => ({
    from: SENT,
    near: {
      'no longer private': { ...SENT, 'cache-control': 'public' },
      'one more header': { ...SENT, 'x-content-type-options': 'nosniff' },
    },
    normalize: comparedHeaders,
    permitted: {
      'compressed otherwise': { ...SENT, 'content-encoding': 'br' },
      'marked by the web framework': { ...SENT, 'x-ai-usage-sveltekit': '1' },
      'sent later and longer': { ...SENT, 'content-length': '12', date: 'Wed, 15 Jul 2026 10:00:01 GMT' },
    },
  })),
  normalization<readonly string[]>('stored-json', 'replay/store-content.ts', (scratch) => ({
    from: STORE,
    near: {
      'a stored key twice': [...STORE, `UPDATE facts SET value_json = '{"a":1,"b":1,"b":2}' WHERE id = 2`],
      'another stored value': [...STORE, `UPDATE facts SET value_json = '{"a":1,"b":3}' WHERE id = 2`],
      'a text that is no JSON': [...STORE, "UPDATE facts SET value_json = 'a:1' WHERE id = 2"],
    },
    normalize: (statements) => readStoreMadeBy(scratch, statements),
    permitted: {
      'other order and spelling': [...STORE, `UPDATE facts SET value_json = '{ "b": 2.0, "a": 1 }' WHERE id = 2`],
    },
  })),
  normalization('file-identities', 'replay/file-identity.ts', () => {
    const stored = (inode: number, read: number, device = 65_024) => ({ dev: device, ino: inode, offset: read });
    const names: FileIdentities = new Map([
      ['65024:10', 'home/.codex/one.jsonl'],
      ['65024:20', 'home/.codex/other.jsonl'],
      // Where the same file has another number, and another device.
      ['65025:11', 'home/.codex/one.jsonl'],
    ]);
    return {
      from: stored(10, 894),
      near: {
        'another file': stored(20, 894),
        'no file there is': stored(11, 894),
        'the same file read less far': stored(10, 893),
        'the same file under two texts': { dev: '65024', ino: '10', offset: 894 },
      },
      normalize: (value: JsonValue) => nameFileIdentities(value, names, HERE),
      permitted: { 'the same file under another number': stored(11, 894, 65_025) },
    };
  }),
  normalization('process-numbers', 'replay/process-numbers.ts', () => {
    const recorded = (number: number, others: Readonly<Record<string, JsonValue>> = {}): JsonValue => ({
      line: `started pid=${number}`,
      pid: number,
      ...others,
    });
    const calls = [toolCall(7, null), { ...toolCall(8, null), arguments: ['exec'] }, toolCall(9, null)];
    return {
      from: recorded(7),
      near: {
        'a number of something else': recorded(7, { count: 7 }),
        'a number that no tool had': recorded(10),
        'the number of another start': recorded(8),
        'the number as a text': recorded(7, { pid: '7' }),
      },
      normalize: (value: JsonValue) => nameStartedTools(value, startedTools(calls)),
      permitted: { 'the same start under another number': recorded(9) },
    };
  }),
  normalization('json-spelling', 'replay/wire.ts', () => ({
    from: '{"id":9007199254740992,"used":30,"window":null}',
    near: {
      'a key twice': '{"id":9007199254740992,"used":30,"used":30,"window":null}',
      'a missing key': '{"id":9007199254740992,"used":30}',
      'a number as a text': '{"id":9007199254740992,"used":"30","window":null}',
      'the next integer, which a parser rounds to the first': '{"id":9007199254740993,"used":30,"window":null}',
      'zero for nothing': '{"id":9007199254740992,"used":30,"window":0}',
    },
    normalize: readWire,
    permitted: {
      'other order and spelling': '{ "window": null,\n  "used": 3e1, "id": 9007199254740992 }',
      'with a fraction': '{"id":9007199254740992,"used":30.0,"window":null}',
    },
  })),
];
