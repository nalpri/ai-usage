import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson, digestJson, type JsonValue, sha256 } from '../digest';
import { hostToolEnvironment, requireCommand } from '../run-command';
import type { ToolCall } from '../sandbox/call-log';
import { captureManifest } from '../sandbox/world';
import type { HttpRequest } from './action';
import { type Places, referenceAdapter, relocatedAdapter } from './adapter';
import { begunReviews } from './begun-reviews';
import { comparedFiles } from './comparison';
import { conversationsOf } from './conversations';
import { withCorrespondingIdentifiers } from './correspondence';
import { differences } from './difference';
import { withoutDiskOrder } from './disk-order';
import { type FileIdentities, storedFiles } from './file-identity';
import { fileRecords } from './files';
import { comparedHeaders } from './headers';
import { measuredDurations } from './measured-durations';
import { createLabeller } from './opaque';
import { labelPlaces } from './places';
import { namePreviewProofs } from './preview-proofs';
import { nameStartedTools, startedTools } from './process-numbers';
import { restRequest, rpcResponse, withoutDeclaration } from './rest';
import { nameSelectionDigests } from './selection-digests';
import { type Row, readContent, STORE_VERSION, type StoreDump } from './store-content';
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

/** A store that the application uses. How one that it has to refuse is laid out is compared. */
const STORE = [
  'CREATE TABLE facts (id INTEGER PRIMARY KEY, name TEXT, value_json TEXT)',
  `INSERT INTO facts VALUES (1, 'a', NULL), (2, 'b', '{"a":1,"b":2}')`,
  `PRAGMA user_version = ${STORE_VERSION}`,
];

/** What RTK saved in a Session: the hash is the one of the members in this order. */
const storeOfSavings = (payload: string): readonly string[] => [
  ...STORE,
  'CREATE TABLE usage_row_enrichments (content_hash TEXT, payload_json TEXT)',
  `INSERT INTO usage_row_enrichments VALUES ('${sha256('{"commands":2,"saved":30}')}', '${payload}')`,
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
const HISTORIES = 'home/.local/share/opencode/opencode.db';
const SAVINGS = 'home/.local/share/rtk/history.db';
const CONVERSATIONS = 'home/.config/Cursor/User/globalStorage/state.vscdb';
/** A database of OpenCode, one of RTK and one of Cursor, each with its log and the index of that log. */
const DATABASES = Object.fromEntries(
  [HISTORIES, SAVINGS, CONVERSATIONS].flatMap((database) => [
    [database, { content: 'pages' }],
    [`${database}-shm`, { content: 'drawn: 1' }],
    [`${database}-wal`, { content: 'later pages' }],
  ]),
);

/** What is compared of the files that one action wrote below the working directory. */
const compareWritten = async (scratch: string, written: WrittenFiles): Promise<JsonValue> => {
  const work = await mkdtemp(path.join(scratch, 'files-'));
  await Promise.all(
    [
      ...[`${CONFIGURATION}/engine`, 'home/.cache/bun', 'home/.cache/other', 'logs'],
      ...[HISTORIES, SAVINGS, CONVERSATIONS].map((database) => path.dirname(database)),
      'home/.local/share/other',
    ].map((directory) => mkdir(path.join(work, directory), { recursive: true })),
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
/** What the log says of itself when a write took too long, and when it ends. */
const SLOW_LOG = [
  '[wide-event:file] append-timeout Wide-event file append exceeded its deadline; the circuit is open. dropped=0 failed=0',
  '[wide-event:file] circuit-open Wide-event file delivery is suspended while its circuit is open. dropped=5 failed=1',
];
const LOG_RESUMED =
  '[wide-event:file] circuit-closed Wide-event file delivery resumed; the circuit is closed. dropped=6 failed=1';
const lostByLog = (dropped: number, failed: number, circuit: 'closed' | 'open'): string =>
  `[wide-event] delivery summary file(dropped=${dropped},failed=${failed},circuit=${circuit}) console(dropped=0,failed=0)`;
const FAILED_LOG = '[wide-event:file] append-failure Wide-event file append failed. dropped=6 failed=2';

/**
 * Everything two observations may differ in without a difference being reported. Each rule is shown on real inputs:
 * a variation it permits, and one just beside that it must not. Nothing else is set aside anywhere.
 */
interface Answered {
  /** The procedure, when the rule depends on it. */
  readonly asked?: string;
  readonly by: string;
  readonly response: {
    readonly body: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly status: number;
  };
}

/** One answer as the comparison sees it, whoever gave it. */
const comparedAnswer = ({ asked = '/rpc/sync/setMachineLabel', by, response }: Answered): JsonValue => {
  const translated =
    by === 'candidate'
      ? rpcResponse({ method: 'POST', path: asked }, response)
      : withoutDeclaration({ method: 'POST', path: asked }, response);
  return 'failure' in translated
    ? translated
    : { body: readWire(translated.body), headers: comparedHeaders(translated.headers), status: translated.status };
};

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
  normalization<WrittenFiles>('index-of-a-log', 'replay/files.ts', (scratch) => ({
    from: DATABASES,
    near: {
      'a changed database': { ...DATABASES, [HISTORIES]: { content: 'other pages' } },
      'a changed database of Cursor': { ...DATABASES, [CONVERSATIONS]: { content: 'other pages' } },
      'a changed database of RTK': { ...DATABASES, [SAVINGS]: { content: 'other pages' } },
      'a log that lost its content': { ...DATABASES, [`${HISTORIES}-wal`]: { content: '' } },
      'an index that others can read': { ...DATABASES, [`${HISTORIES}-shm`]: { content: 'drawn: 1', mode: 0o644 } },
      'an index that was emptied': { ...DATABASES, [`${HISTORIES}-shm`]: { content: '' } },
      'no index': Object.fromEntries(Object.entries(DATABASES).filter(([file]) => file !== `${HISTORIES}-shm`)),
      'one more index, of another program': { ...DATABASES, 'home/.local/share/other/x.db-shm': { content: 'drawn' } },
      'one more index, of another database of RTK': {
        ...DATABASES,
        'home/.local/share/rtk/other.db-shm': { content: 'drawn' },
      },
    },
    normalize: (written) => compareWritten(scratch, written),
    permitted: {
      'another index of the same log': { ...DATABASES, [`${HISTORIES}-shm`]: { content: 'drawn: 2' } },
      'another index of the log of Cursor': { ...DATABASES, [`${CONVERSATIONS}-shm`]: { content: 'drawn: 2' } },
      'another index of the log of RTK': { ...DATABASES, [`${SAVINGS}-shm`]: { content: 'drawn: 2' } },
    },
  })),
  normalization('telemetry', 'replay/telemetry.ts', () => ({
    from: 'Refused.\n',
    near: {
      'a log that failed again after a slow write': [...SLOW_LOG, lostByLog(6, 2, 'open'), 'Refused.', ''].join('\n'),
      'a log that lost more once it wrote again': [
        ...SLOW_LOG,
        LOG_RESUMED,
        lostByLog(19, 1, 'closed'),
        'Refused.',
        '',
      ].join('\n'),
      'a log that lost records before a slow write': [
        ...SLOW_LOG.map((line) => line.replace('dropped=0', 'dropped=3')),
        lostByLog(6, 1, 'open'),
        'Refused.',
        '',
      ].join('\n'),
      'a log that says it writes again and is found not to': [
        ...SLOW_LOG,
        LOG_RESUMED,
        lostByLog(6, 1, 'open'),
        'Refused.',
        '',
      ].join('\n'),
      'a log that takes a failure back': [...SLOW_LOG, lostByLog(6, 0, 'open'), 'Refused.', ''].join('\n'),
      'a log that ends twice': [...SLOW_LOG, lostByLog(6, 1, 'open'), lostByLog(70, 1, 'open'), 'Refused.', ''].join(
        '\n',
      ),
      'a log that failed beside a slow write': ['Refused.', ...SLOW_LOG, FAILED_LOG, lostByLog(6, 2, 'open'), ''].join(
        '\n',
      ),
      'another line for a person': `Refused.\nTry again.\n${TELEMETRY}\n`,
      'nothing told': `${TELEMETRY}\n`,
      'records lost without a slow write': `Refused.\n${lostByLog(6, 1, 'closed')}\n`,
      'records lost on the console as well': [
        'Refused.',
        ...SLOW_LOG,
        lostByLog(6, 1, 'open').replace('console(dropped=0', 'console(dropped=1'),
        '',
      ].join('\n'),
    },
    normalize: withoutTelemetry,
    permitted: {
      'a log on a busy machine': [...SLOW_LOG, 'Refused.', lostByLog(6, 1, 'open'), ''].join('\n'),
      'a log that ends before the slow write does': [SLOW_LOG[0], 'Refused.', lostByLog(7, 0, 'open'), ''].join('\n'),
      'a log that writes again': [...SLOW_LOG, LOG_RESUMED, 'Refused.', lostByLog(6, 1, 'closed'), ''].join('\n'),
      'one line of telemetry': `${TELEMETRY}\nRefused.\n`,
    },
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
  normalization<readonly string[]>('stored-savings', 'replay/store-content.ts', (scratch) => ({
    from: storeOfSavings('{"commands":2,"saved":30}'),
    near: {
      'other savings': storeOfSavings('{"commands":2,"saved":31}'),
      'the same savings in another order than their hash': storeOfSavings('{"saved":30,"commands":2}'),
    },
    normalize: (statements) => readStoreMadeBy(scratch, statements),
    permitted: { 'another spelling in the same order': storeOfSavings('{ "commands": 2.0, "saved": 30 }') },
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
      normalize: (value: JsonValue) => {
        const files = storedFiles(HERE);
        files.seen(names);
        return files.named({ exists: true, tables: { places: [{ value }] } }).tables?.places?.[0] ?? null;
      },
      permitted: { 'the same file under another number': stored(11, 894, 65_025) },
    };
  }),
  normalization('answered-file-identities', 'replay/file-identity.ts', () => {
    const answered = (inode: string, device = '65024', named = '10') => ({
      // Somebody gave these names, and no path stands beside them.
      names: { dev: '65024', ino: named },
      target: { canonicalPath: '/work/home/a', dev: device, ino: inode },
    });
    return {
      from: answered('10'),
      near: {
        'another directory': answered('20'),
        'no directory there is': answered('11'),
        'another number among the names': answered('10', '65024', '12'),
        'the same directory under two numbers': {
          ...answered('10'),
          target: { canonicalPath: '/work/home/a', dev: 65_024, ino: 10 },
        },
      },
      normalize: (answer: JsonValue) => {
        const files = storedFiles(HERE);
        files.seen(
          new Map([
            ['65024:10', 'home/a'],
            ['65024:20', 'home/b'],
            ['65024:12', 'home/a'],
            ['65025:11', 'home/a'],
          ]),
        );
        return files.answered(answer);
      },
      permitted: { 'the same directory under another number': answered('11', '65025') },
    };
  }),
  normalization('process-numbers', 'replay/process-numbers.ts', () => {
    /** Four starts, numbered from `first`, and what is said of one of them. */
    const recorded = (first: number, start: number, others: Readonly<Record<string, JsonValue>> = {}) => ({
      first,
      said: {
        line: `started pid=${first + start}`,
        pid: first + start,
        pids: [first + start],
        why: `runs (pid ${first + start})`,
        ...others,
      },
    });
    const starts = [['--version'], ['exec', `-o=${A}`], ['exec', `-o=${B}`], ['--version']];
    return {
      from: recorded(7, 1),
      near: {
        'a number of something else': recorded(7, 1, { count: 8 }),
        'a number that no tool had': recorded(7, 4),
        'no number in the list': recorded(7, 1, { pids: [] }),
        'the number as a text': recorded(7, 1, { pid: '8' }),
        'the number of another start for the same': recorded(7, 2),
        'the number of another start in the list': recorded(7, 1, { pids: [9] }),
        'the number of what was asked before': recorded(7, 0),
      },
      normalize: ({ first, said }) => {
        const calls = starts.map((given, index) => ({ arguments: given, process: first + index, tool: 'codex' }));
        return nameStartedTools(said, startedTools(calls));
      },
      permitted: { 'the same start under another number': recorded(20, 1) },
    };
  }),
  normalization('begun-reviews', 'replay/begun-reviews.ts', () => {
    const begun = (
      state: JsonValue,
      { job = 'starting', logged = state, reused = false }: { job?: string; logged?: JsonValue; reused?: boolean } = {},
    ) => ({
      answers: [
        { attemptId: A, reused, state },
        { jobId: B, reused: false, state: job },
      ],
      log: `usage-engine review-attempt=${logged} attempt=${A} pid=7\nusage-engine delegation=${job} job=${B} pid=8`,
    });
    return {
      from: begun('starting'),
      near: {
        'a job that has ended': begun('starting', { job: 'finished' }),
        'a list of one state': begun(['starting']),
        'one that has ended': begun('finished'),
        'one that has ended, in the log': begun('starting', { logged: 'failed' }),
        'one that was there before': begun('starting', { reused: true }),
        'one that was only asked for': begun('requested'),
        'the log says another state than the answer': begun('starting', { logged: 'running' }),
        'one that is said to have begun': begun('begun'),
      },
      normalize: (raw) => begunReviews()(raw),
      permitted: {
        'a job whose reviewer was faster': begun('starting', { job: 'running' }),
        'a reviewer that was faster': begun('running'),
      },
    };
  }),
  normalization('measured-durations', 'replay/measured-durations.ts', () => {
    const reviews = (
      durationMs: JsonValue,
      { again = durationMs, ofOther = durationMs }: { readonly again?: JsonValue; readonly ofOther?: JsonValue } = {},
    ) => ({
      answered: [
        { attemptId: A, durationMs, numTurns: null, state: 'failed' },
        { attemptId: B, durationMs: ofOther, numTurns: 2, state: 'finished' },
      ],
      stored: { attempt_id: A, duration_ms: again, num_turns: null, state: 'failed' },
    });
    return {
      from: reviews(2461),
      near: {
        'a part of a millisecond': reviews(2461.5),
        'a time before its beginning': reviews(-1),
        'another time once it is stored': reviews(2461, { again: 2462 }),
        'more than a scenario takes': reviews(600_001),
        'no time': reviews(null),
        'no time at all, as a number': reviews(0),
        'the time in seconds': reviews(2),
        'the time in a text': reviews('2461'),
        'the time that a reviewer said itself': reviews(2461, { ofOther: 1_241_007 }),
      },
      normalize: (raw) => measuredDurations()(raw),
      permitted: { 'the same reviews in another run': reviews(1987, { ofOther: 2461 }) },
    };
  }),
  normalization('selection-digests', 'replay/selection-digests.ts', () => {
    const choosing = (qualificationId: string) => ({ kind: 'choice', qualificationId, routeId: 'one' });
    const job = (selection: JsonValue, digested: JsonValue, others: Readonly<Record<string, JsonValue>> = {}) => ({
      // Of what starts work alone: who made the choice is no part of it.
      selection_digest: typeof digested === 'string' || digested === null ? digested : digestJson(digested),
      selection_json: { json: { ...(selection as object), selectorVersion: 'synthetic/1' } },
      ...others,
    });
    return {
      from: job(choosing(A), choosing(A)),
      near: {
        'another choice under the same identifier': job(choosing(A), { ...choosing(A), routeId: 'two' }),
        'no digest': job(choosing(A), null),
        'one digest for all': job(choosing(A), 'a'.repeat(64)),
        'the digest of another choice': job(choosing(A), choosing(B)),
        'the digest of everything': job(choosing(A), { ...choosing(A), selectorVersion: 'synthetic/1' }),
        // Whatever stands for a right digest, no text that is stored can be it.
        ...Object.fromEntries(
          ['<digest of its selection>', '{"digestOf":"selection_json"}'].map((text) => [
            `the text ${text}`,
            job(choosing(A), text),
          ]),
        ),
      },
      normalize: (row: JsonValue) => {
        const content = nameSelectionDigests({ exists: true, tables: { delegation_jobs: [row as Row] } });
        return createLabeller(new Set()).label(content as unknown as JsonValue);
      },
      permitted: { 'another qualification, and the digest that goes with it': job(choosing(B), choosing(B)) },
    };
  }),
  normalization('preview-proofs', 'replay/preview-proofs.ts', () => {
    const [proof, digest] = [`v1.${'a'.repeat(64)}`, 'b'.repeat(64)];
    const shown = { confirmationToken: proof, documentDigest: digest, message: proof };
    return {
      from: shown,
      near: {
        'a proof of a kind that nobody takes': { ...shown, confirmationToken: `v2.${'a'.repeat(64)}` },
        'an empty proof': { ...shown, confirmationToken: '' },
        'another digest of the file': { ...shown, documentDigest: 'c'.repeat(64) },
        'no proof': { ...shown, confirmationToken: null },
        'the same text in another place': { ...shown, message: `v1.${'c'.repeat(64)}` },
        'the mark itself': { ...shown, confirmationToken: { proofOf: 'preview' } },
        'the text of the mark': { ...shown, confirmationToken: '{"proofOf":"preview"}' },
      },
      normalize: namePreviewProofs,
      permitted: { 'a proof of another store': { ...shown, confirmationToken: `v1.${'c'.repeat(64)}` } },
    };
  }),
  normalization('disk-order', 'replay/disk-order.ts', () => {
    const [ofState, ofTarget] = [
      { code: 'InvalidSourceState' },
      { code: 'MissingTarget', skillName: 'a', targetId: 't' },
    ];
    const [a, more] = [
      { code: 'SkillFileTooLarge', skillName: 'a' },
      { code: 'BinarySkillFileSkipped', skillName: 'a' },
    ];
    const [b, unnamed] = [
      { code: 'SkillNameMismatch', skillName: 'b' },
      { code: 'InvalidSkillDirectoryName', path: '/work/home/library/skills/C' },
    ];
    const library = (...diagnostics: readonly JsonValue[]): JsonValue => ({
      snapshot: { diagnostics, projections: [], skills: ['a', 'b'] },
    });
    return {
      from: library(ofState, a, more, b, unnamed, ofTarget),
      near: {
        'another order of the Skills': {
          snapshot: { diagnostics: [ofState, a, more, b, unnamed, ofTarget], projections: [], skills: ['b', 'a'] },
        },
        'less is said': library(ofState, a, b, unnamed, ofTarget),
        'said of another Skill': library(ofState, a, { ...more, skillName: 'b' }, b, unnamed, ofTarget),
        'what is said of one Skill in another order': library(ofState, more, a, b, unnamed, ofTarget),
        'what is said of the state after the Skills': library(a, more, b, unnamed, ofState, ofTarget),
        'what is said of the targets first': library(ofTarget, ofState, a, more, b, unnamed),
      },
      normalize: withoutDiskOrder,
      permitted: { 'another order of the directories': library(ofState, unnamed, b, a, more, ofTarget) },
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
  normalization('procedure-question', 'replay/rest.ts', () => {
    const PROCEDURE = '/rpc/sync/setMachineLabel';
    const ASKED = '{"json":{"label":"on\u00e9","of":9007199254740992}}';
    const BYTES = 64;
    /** Every question is as long as the others, unless its length is what is wrong with it. */
    const sent = (body: string, more: Partial<HttpRequest> = {}, bytes = BYTES) => ({
      body: body + ' '.repeat(bytes - Buffer.byteLength(body)),
      path: PROCEDURE,
      ...more,
    });
    return {
      from: sent(ASKED),
      near: {
        'a header added': sent(ASKED, { headers: { origin: 'http://127.0.0.1' } }),
        'a key twice': sent('{"json":{"label":"","label":"on\u00e9","of":9007199254740992}}'),
        'another input': sent('{"json":{"label":"two","of":9007199254740992}}'),
        'another method': sent(ASKED, { method: 'DELETE' }),
        'another procedure': sent(ASKED, { path: '/rpc/sync/setMachineLabels' }),
        'as many characters and one byte less': sent('{"json":{"label":"one","of":9007199254740992}}', {}, BYTES - 1),
        'one byte more': sent(ASKED, {}, BYTES + 1),
        'outside the procedures': sent(ASKED, { path: '/rpcs/sync/setMachineLabel' }),
        'the next integer, which a parser rounds to the first': sent(
          '{"json":{"label":"on\u00e9","of":9007199254740993}}',
        ),
      },
      normalize: ({ body, headers = {}, method = 'POST', path: asked }) => {
        const request = restRequest({ body, headers, method, path: asked });
        const input = request.body ?? '';
        return { ...request, body: { bytes: Buffer.byteLength(input), value: readWire(input) }, headers };
      },
      permitted: {
        'the same input, as long, spelled otherwise': sent('{ "json": {"of":9007199254740992 ,"label":"on\u00e9"} }'),
      },
    };
  }),
  normalization('procedure-answer', 'replay/rest.ts', () => {
    const answer = (body: string, status = 200, headers = { 'content-type': 'application/json' }) => ({
      body,
      headers,
      status,
    });
    const candidate = (body: string, status?: number, headers?: { 'content-type': string }) => ({
      by: 'candidate',
      response: answer(body, status, headers),
    });
    return {
      from: { by: 'reference', response: answer('{"json":{"rows":[1],"next":null}}') },
      near: {
        'a key twice': candidate('{"rows":[1],"rows":[1],"next":null}'),
        'a missing key': candidate('{"rows":[1]}'),
        'another status': candidate('{"rows":[1],"next":null}', 201),
        'another type': candidate('{"rows":[1],"next":null}', 200, { 'content-type': 'text/plain' }),
        'no JSON': candidate('rows'),
        'the envelope of the reference': candidate('{"json":{"rows":[1],"next":null}}'),
      },
      normalize: comparedAnswer,
      permitted: { 'the result alone': candidate('{"next":null,"rows":[1]}') },
    };
  }),
  normalization('procedure-refusal', 'replay/rest.ts', () => {
    const refused = (by: string, body: JsonValue, status = 409) => ({
      by,
      response: { body: JSON.stringify(body), headers: {}, status },
    });
    const error = { code: 'RevisionExpired', data: { reason: 'gone' }, message: 'It expired.' };
    return {
      from: refused('reference', { json: { ...error, defined: true, status: 409 } }),
      near: {
        'another code': refused('candidate', { error: { ...error, code: 'Conflict' } }),
        'another message': refused('candidate', { error: { ...error, message: 'Expired.' } }),
        'another status': refused('candidate', { error }, 410),
        'no data': refused('candidate', { error: { ...error, data: null } }),
        'something beside': refused('candidate', { error, ok: false }),
        'the shape of the reference': refused('candidate', { json: { ...error, status: 409 } }),
      },
      normalize: comparedAnswer,
      permitted: { 'one shape of refusal, without a word on the contract': refused('candidate', { error }) },
    };
  }),
  normalization('unavailable-procedure', 'replay/rest.ts', () => {
    const refused = (by: string, body: JsonValue, status = 503) => ({
      by,
      response: { body: JSON.stringify(body), headers: {}, status },
    });
    const said = { code: 'Unavailable', message: 'It could not be recorded.' };
    return {
      from: refused('reference', { json: { ...said, defined: false, status: 503 } }),
      near: {
        'before the procedure': refused('candidate', { error: { ...said, data: null } }, 500),
        'with a reason': refused('candidate', { error: { ...said, data: { reason: 'busy' } } }),
        'without the word that there is no data': refused('candidate', { error: said }),
      },
      normalize: comparedAnswer,
      permitted: { 'one shape of refusal, with no data': refused('candidate', { error: { ...said, data: null } }) },
    };
  }),
  normalization('request-refusal', 'replay/rest.ts', () => {
    const refused = (by: string, body: JsonValue, status = 403) => ({
      by,
      response: { body: JSON.stringify(body), headers: {}, status },
    });
    const message = 'It comes from another site.';
    const error = { code: 'CsrfRejected', data: null, message };
    return {
      from: refused('reference', { error: { message, tag: 'CsrfRejected' }, ok: false }),
      near: {
        'another code': refused('candidate', { error: { ...error, code: 'InvalidOrigin' } }),
        'another status': refused('candidate', { error }, 400),
        'data the reference does not give': refused('candidate', { error: { ...error, data: {} } }),
        'the refusal of a procedure': refused('candidate', { error: { ...error, code: 'Forbidden' } }),
        'the shape of the reference': refused('candidate', { error: { message, tag: 'CsrfRejected' }, ok: false }),
      },
      normalize: comparedAnswer,
      permitted: { 'one shape of refusal': refused('candidate', { error }) },
    };
  }),
  normalization('procedure-method', 'replay/rest.ts', () => {
    const refused = (by: string, body: JsonValue, allow: string, asked = '/rpc/report/revisionManifest') => ({
      asked,
      by,
      response: { body: JSON.stringify(body), headers: { allow }, status: 405 },
    });
    const said = (method: string) => ({
      code: 'MethodNotAllowed',
      data: null,
      message: `This operation requires ${method}.`,
    });
    return {
      from: refused(
        'reference',
        { error: { message: 'This operation requires GET.', tag: 'MethodNotAllowed' }, ok: false },
        'GET',
      ),
      near: {
        'for a procedure that changes something': refused(
          'candidate',
          { error: said('POST') },
          'POST',
          '/rpc/sync/setMachineLabel',
        ),
        'the header of the other method': refused('candidate', { error: said('POST') }, 'GET'),
        'the message of the other method': refused('candidate', { error: said('GET') }, 'POST'),
      },
      normalize: comparedAnswer,
      permitted: { 'a procedure read with POST': refused('candidate', { error: said('POST') }, 'POST') },
    };
  }),
];
