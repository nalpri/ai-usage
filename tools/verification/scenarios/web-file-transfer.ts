import { digestJson, type JsonValue, sha256 } from '../digest';
import { type HttpRequest, type Observation, recordOf, valueAt } from '../replay/action';
import { framed } from '../replay/procedures';
import type { Scenario } from '../replay/replay';
import { EARLIER_REVISIONS } from '../replay/store-content';
import { snapshotRow } from './histories';
import { pick, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { stepsOf } from './step-results';
import { claudeTranscript, MACHINE, machineFiles } from './synthetic';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

const OWN = {
  at: '2026-07-15T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000001',
  inputTokens: 1000,
  outputTokens: 200,
};
const OTHER_MACHINE = { id: '10000000-0000-4000-8000-000000000002', label: 'other-machine' };
/** A Session that went on between the two files of the other machine, and one that only the later one has. */
const CONTINUED = { ...OWN, at: '2026-07-14T09:00:00.000Z', id: '30000000-0000-4000-8000-000000000011' };
const LATER = { ...CONTINUED, inputTokens: 5000 };
const ADDED = { ...CONTINUED, at: '2026-07-13T09:00:00.000Z', id: '30000000-0000-4000-8000-000000000012' };

type Row = Readonly<Record<string, JsonValue>>;

/** A Session as a machine writes it into its file: with its key, and with digests of what it is and of all it says. */
const transferredRow = (session: typeof OWN, machine: typeof OTHER_MACHINE): Row => {
  const row = snapshotRow(session, machine);
  const source = row.source as Row;
  const identity = pick(row, [
    ...['activeDate', 'date', 'endDate', 'harness', 'model', 'name', 'project', 'provider', 'tokenTotal'],
  ]);
  const content = {
    ...row,
    rowKey: `v1:${machine.id}:claude:${session.id}`,
    sourceFingerprint: digestJson({ ...identity, models: [], sourcePath: source.sourcePath ?? null, vcs: null }),
    status: 'active',
  };
  return { ...content, contentHash: digestJson(content) };
};

const fileOf = (
  machine: typeof OTHER_MACHINE,
  generatedAt: string,
  sessions: readonly (typeof OWN)[],
  change: Row = {},
): string =>
  JSON.stringify({
    generatedAt,
    machine: { ...machine },
    rows: sessions.map((session) => transferredRow(session, machine)),
    version: 3,
    warnings: [],
    ...change,
  });

const EARLIER_FILE = fileOf(OTHER_MACHINE, '2026-07-15T08:00:00.000Z', [CONTINUED]);
const LATER_FILE = fileOf(OTHER_MACHINE, '2026-07-15T09:00:00.000Z', [LATER, ADDED]);

const OWN_PAGE = { 'sec-fetch-site': 'same-origin' };
const JSON_TYPE = { 'content-type': 'application/json' };

/**
 * A browser names its page as the origin. The place of the server is not known here, so the type of the body says that no
 * form of another site sent this, although there is no body.
 */
const download = (change: Partial<HttpRequest> = {}): HttpRequest => ({
  headers: { ...OWN_PAGE, ...JSON_TYPE },
  method: 'POST',
  path: '/api/manual-merge/download',
  ...change,
});

const upload = (action: string, body: string, headers: Readonly<Record<string, string>> = {}): HttpRequest => ({
  body,
  headers: { ...OWN_PAGE, ...JSON_TYPE, 'x-ai-usage-merge-action': action, ...headers },
  method: 'POST',
  path: '/api/manual-merge/upload',
});

/** With what a preview of this file proved, or with what the text says in its place. */
const confirmation = (body: string, token: string, digest: string): HttpRequest =>
  upload('confirm', body, { 'x-ai-usage-merge-confirmation': token, 'x-ai-usage-merge-digest': digest });
const confirmed = (body: string, preview: string): HttpRequest => {
  const proof = (name: string): string => `<from ${preview}: responses/0/body/data/${name}>`;
  return confirmation(body, proof('confirmationToken'), proof('documentDigest'));
};

const machines = framed({ input: {}, procedure: 'sync.fleet' });

/** Each asks for a file, or for a change, in a way that must be refused. */
const REFUSED: Readonly<Record<string, HttpRequest>> = {
  'a file for another method': download({ method: 'GET' }),
  'a file for another site': download({ headers: { 'sec-fetch-site': 'cross-site' } }),
  'a file for a request that brings one': download({ body: '{}' }),
  'a file of another site': { ...upload('preview', LATER_FILE), headers: { 'sec-fetch-site': 'cross-site' } },
  'another action': upload('merge', LATER_FILE),
  'another type': upload('preview', LATER_FILE, { 'content-type': 'text/csv' }),
  'an empty file': upload('preview', ''),
  'half a file': upload('preview', LATER_FILE.slice(0, -1)),
  'a file of a later version': upload('preview', fileOf(OTHER_MACHINE, instant(0), [LATER], { version: 4 })),
  // Nothing else in the Session follows from how many tools it used.
  'a file whose Session was altered': upload('preview', LATER_FILE.replace('"tools":0', '"tools":1')),
  'a file of this machine': upload('preview', fileOf(MACHINE, instant(0), [LATER])),
  'a file that nobody previewed': confirmation(LATER_FILE, `v1.${sha256('')}`, sha256(LATER_FILE)),
  'a confirmation without a proof': upload('confirm', LATER_FILE),
  'the machines for another site': { ...machines, headers: { 'sec-fetch-site': 'cross-site' } },
};

const web = (requests: readonly HttpRequest[]) => ({ kind: 'web', requests }) as const;

/** The Sessions of the store: which one, of which machine, read here or in a file, and how much it is. */
const storedSessions = (observation: Observation, action: string): JsonValue =>
  rowsOf(observation, action, 'usage_rows')
    .map((row) => [
      row.source_session_id ?? null,
      row.machine_label ?? null,
      row.source_authority ?? null,
      row.token_total ?? null,
    ])
    .sort((one, other) => String(one[0]).localeCompare(String(other[0])));

const responseOf = (result: JsonValue | undefined, index = 0): JsonValue =>
  valueAt(result ?? null, ['responses', index]) ?? null;

/** What a page is told of a file that was not given or not taken. */
const refusalIn = (response: JsonValue): JsonValue => [
  valueAt(response, ['status']) ?? null,
  valueAt(response, ['body', 'error', 'reason']) ?? valueAt(response, ['body', 'error', 'tag']) ?? null,
];

/** What a preview says would change, and what a page is told of any other request for a change. */
const outcomeOf = (response: JsonValue): JsonValue => {
  const data = valueAt(response, ['body', 'data']);
  if (data === undefined) {
    return refusalIn(response);
  }
  const { inserted, updated } = (valueAt(data, ['result']) ?? {}) as Row;
  return inserted === undefined ? 'taken' : { inserted, updated: updated ?? null };
};

/** A file as a browser receives it: its name, and the Sessions in it with the digest of all it says of each. */
const fileIn = (response: JsonValue): JsonValue => ({
  headers: pick((valueAt(response, ['headers']) ?? {}) as Row, ['cache-control', 'content-disposition']),
  machine: valueAt(response, ['body', 'machine']) ?? null,
  sessions: ((valueAt(response, ['body', 'rows']) ?? []) as Row[]).map((row) => [
    row.rowKey ?? null,
    row.tokenTotal ?? null,
    row.contentHash ?? null,
  ]),
});

const givenFile = (minute: string) => ({
  headers: {
    'cache-control': 'no-store',
    'content-disposition': `attachment; filename="ai-usage-${MACHINE.label}-2026-07-15T10-${minute}-00-000Z.json"`,
  },
  machine: { ...MACHINE },
  sessions: [
    [`v1:${MACHINE.id}:claude:${OWN.id}`, 1200, '9026505c5348130085cbb7011ef8946a87fdbe2f7e47afad776dcbfa317d22d6'],
  ],
});

const listedMachines = (response: JsonValue): JsonValue =>
  ((valueAt(response, ['body', 'json', 'machines']) ?? []) as Row[]).map((machine) =>
    pick(machine, ['hasLocalObservedRows', 'hasPortableRows', 'label', 'sessionCount']),
  );

const OWN_STORED = [OWN.id, MACHINE.label, 'local-observed', 1200];
const OWN_LISTED = { hasLocalObservedRows: true, hasPortableRows: false, label: MACHINE.label, sessionCount: 1 };

/** Every action that takes nothing in, and the store after it. */
const TAKING_NOTHING = ['collected', 'served', 'refused', 'previewed'];

/**
 * The Sessions of a machine go to another one as a file: a page gives it, shows what a file would change, and has it
 * taken in with the proof of what was shown. The proof holds for that file and that store alone.
 */
export const webFileTransfer: Scenario = {
  cases: [
    ...sharedCases('web.file-transfer'),
    {
      // The Sessions that came from another machine are not given on.
      expected: { afterTaking: givenFile('03'), exported: givenFile('01') },
      id: 'web.file-transfer/exported',
      project: (observation) => ({
        afterTaking: fileIn(responseOf(recordOf(observation, 'taken').result, 1)),
        exported: fileIn(responseOf(recordOf(observation, 'exported').result)),
      }),
    },
    {
      expected: {
        'a confirmation without a proof': [400, 'InvalidConfirmation'],
        'a file for a request that brings one': [400, 'unexpected-body'],
        'a file for another method': [405, null],
        'a file for another site': [403, null],
        'a file of a later version': [422, 'merge-invalid-input'],
        'a file of another site': [403, null],
        'a file of this machine': [409, 'merge-self-merge'],
        'a file that nobody previewed': [409, 'preview-stale'],
        'a file whose Session was altered': [422, 'merge-invalid-input'],
        'an empty file': [400, 'EmptyUpload'],
        'another action': [400, 'InvalidAction'],
        'another type': [415, 'UnsupportedMediaType'],
        'half a file': [400, 'merge-invalid-json'],
        'the machines for another site': [403, 'CrossOriginRequest'],
      },
      id: 'web.file-transfer/refusals',
      project: (observation) => {
        const { result } = recordOf(observation, 'refused');
        return Object.fromEntries(
          Object.keys(REFUSED).map((name, index) => [name, refusalIn(responseOf(result, index))]),
        );
      },
    },
    {
      expected: {
        'another-file': [409, 'preview-stale'],
        'confirm-earlier': 'taken',
        'confirm-later': 'taken',
        'preview-again': { inserted: 1, updated: 1 },
        'preview-earlier': { inserted: 1, updated: 0 },
        'preview-later': { inserted: 2, updated: 0 },
        stale: [409, 'preview-stale'],
        twice: [409, 'preview-stale'],
      },
      id: 'web.file-transfer/transfer',
      project: (observation) =>
        Object.fromEntries(
          Object.entries(stepsOf(observation, 'transferred')).map(([step, result]) => [
            step,
            outcomeOf(responseOf(result)),
          ]),
        ),
    },
    {
      expected: {
        after: [
          OWN_LISTED,
          { hasLocalObservedRows: false, hasPortableRows: true, label: OTHER_MACHINE.label, sessionCount: 2 },
        ],
        before: [OWN_LISTED],
      },
      id: 'web.file-transfer/machines',
      project: (observation) => ({
        after: listedMachines(responseOf(recordOf(observation, 'taken').result)),
        before: listedMachines(responseOf(recordOf(observation, 'collected').result)),
      }),
    },
    {
      expected: {
        ...Object.fromEntries(TAKING_NOTHING.map((action) => [action, [OWN_STORED]])),
        transferred: [
          OWN_STORED,
          [LATER.id, OTHER_MACHINE.label, 'portable-opaque', 5200],
          [ADDED.id, OTHER_MACHINE.label, 'portable-opaque', 1200],
        ],
      },
      id: 'web.file-transfer/stored',
      project: (observation) =>
        Object.fromEntries(
          [...TAKING_NOTHING, 'transferred'].map((action) => [action, storedSessions(observation, `store-${action}`)]),
        ),
    },
  ],
  fixture: { files: { ...machineFiles, ...claudeTranscript(OWN) }, id: 'web.file-transfer', tools: {}, version: 1 },
  id: 'web.file-transfer',
  perform: async ({ play }) => {
    const perform = async (name: string, action: Parameters<typeof play>[1], minute: number): Promise<void> => {
      await play(name, action, instant(minute));
      await play(`store-${name}`, { kind: 'store' }, instant(minute));
    };
    const besideEngine = (requests: readonly HttpRequest[]) => ({ ...web(requests), besideEngine: true }) as const;
    await perform('collected', besideEngine([machines]), 0);
    await play('exported', web([download()]), instant(1));
    await perform('served', besideEngine([]), 1);
    await perform('refused', besideEngine(Object.values(REFUSED)), 1);
    await perform('previewed', besideEngine([upload('preview', LATER_FILE)]), 1);
    await perform(
      'transferred',
      {
        besideEngine: true,
        kind: 'steps',
        steps: {
          'preview-earlier': web([upload('preview', EARLIER_FILE)]),
          'preview-later': web([upload('preview', LATER_FILE)]),
          'another-file': web([confirmed(EARLIER_FILE, 'preview-later')]),
          'confirm-earlier': web([confirmed(EARLIER_FILE, 'preview-earlier')]),
          stale: web([confirmed(LATER_FILE, 'preview-later')]),
          'preview-again': web([upload('preview', LATER_FILE)]),
          'confirm-later': web([confirmed(LATER_FILE, 'preview-again')]),
          twice: web([confirmed(LATER_FILE, 'preview-again')]),
        },
      },
      2,
    );
    await play('taken', web([machines, download()]), instant(3));
  },
  // The start and both files are published in one instant.
  undecided: { 'store-transferred': [EARLIER_REVISIONS], transferred: [EARLIER_REVISIONS] },
};
