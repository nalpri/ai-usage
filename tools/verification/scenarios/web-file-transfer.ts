import { byCodeUnit, type JsonValue, sha256 } from '../digest';
import { type HttpRequest, type Observation, recordOf, valueAt } from '../replay/action';
import { framed } from '../replay/procedures';
import type { Scenario } from '../replay/replay';
import { EARLIER_REVISIONS } from '../replay/store-content';
import type { SnapshotMachine, SnapshotSession } from './histories';
import { listIn, pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { stepsOf } from './step-results';
import { claudeTranscript, MACHINE } from './synthetic';
import { openedAndClosed } from './synthetic-claude';
import { delegatingRow, richRow, transferFile, transferredRow, unnamedRow } from './transfer-files';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

/** Its label has capitals, blanks and a letter that no name of a file has here. */
const OWN_MACHINE: SnapshotMachine = { id: MACHINE.id, label: 'Büro  Nr. 2' };
/** Another machine of the same name, until its owner gives it one of its own. */
export const OTHER_MACHINE: SnapshotMachine = { id: '10000000-0000-4000-8000-000000000002', label: OWN_MACHINE.label };
/** It comes before the earlier name in the alphabet, so that the latest one is not the last one there. */
const RENAMED_MACHINE: SnapshotMachine = { ...OTHER_MACHINE, label: 'Atelier' };
const THIRD_MACHINE: SnapshotMachine = { id: '10000000-0000-4000-8000-000000000003', label: 'third-machine' };

const session = (number: number, at: string, inputTokens = 1000): SnapshotSession => ({
  at,
  id: `30000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
  inputTokens,
  outputTokens: inputTokens === 1 ? 0 : 200,
});

/** One that cost 0.000003 dollars, and one whose transcript is emptied after it was read. */
const OWN = session(1, '2026-07-15T09:00:00.000Z', 1);
const RETIRED = session(2, '2026-07-15T08:00:00.000Z');
/** A Session that went on between the two files of the other machine, and those that only the later one has. */
const CONTINUED = session(11, '2026-07-14T09:00:00.000Z');
export const LATER = session(11, CONTINUED.at, 5000);
const ADDED = session(12, '2026-07-13T09:00:00.000Z');
const REPLACED = session(13, '2026-07-12T09:00:00.000Z');
/** Of the other machine, with the identifier of a Session of this one. */
const NAMESAKE = session(1, '2026-07-11T09:00:00.000Z');

const written = (sessions: readonly SnapshotSession[], machine = OTHER_MACHINE): Row[] =>
  sessions.map((one) => transferredRow(one, machine));

const EARLIER_FILE = transferFile(OTHER_MACHINE, '2026-07-15T08:00:00.000Z', written([CONTINUED]));
/** Of the same moment and with the same Session, which used more. */
const FILE_LIKE_THE_EARLIER = transferFile(
  OTHER_MACHINE,
  '2026-07-15T08:00:00.000Z',
  written([{ ...CONTINUED, inputTokens: 2000 }]),
);
const LATER_FILE = transferFile(OTHER_MACHINE, '2026-07-15T09:00:00.000Z', written([LATER, ADDED, REPLACED, NAMESAKE]));
/** What an application wrote that knew nothing of branches yet. */
const FILE_OF_VERSION_2 = transferFile(
  OTHER_MACHINE,
  '2026-07-15T09:10:00.000Z',
  [transferredRow(session(14, '2026-07-10T09:00:00.000Z'), OTHER_MACHINE, { version: 2 })],
  { version: 2 },
);
/**
 * The other machine under its new name. It leaves out two Sessions that it gave before, which keep the old one, and has a
 * retired one that nobody here ever saw.
 */
const FILE_AFTER_RENAMING = transferFile(
  RENAMED_MACHINE,
  '2026-07-15T09:30:00.000Z',
  [
    richRow(session(15, '2026-07-14T10:00:00.000Z'), RENAMED_MACHINE),
    unnamedRow(session(16, '2026-07-14T11:00:00.000Z'), RENAMED_MACHINE),
    delegatingRow(session(17, '2026-07-14T12:00:00.000Z'), RENAMED_MACHINE),
    transferredRow(session(18, '2026-07-14T13:00:00.000Z'), RENAMED_MACHINE, { status: 'deleted' }),
    transferredRow(ADDED, RENAMED_MACHINE, { status: 'deleted' }),
    transferredRow(REPLACED, RENAMED_MACHINE, { status: 'superseded' }),
    ...written([LATER, LATER], RENAMED_MACHINE),
  ],
  { warnings: [{ harness: 'claude', message: 'One history\n  could not be read' }] },
);
/** One Session is there again. What another one used, which is stored, its machine does not know any more. */
const LAST_FILE = transferFile(RENAMED_MACHINE, '2026-07-15T09:40:00.000Z', [
  transferredRow(ADDED, RENAMED_MACHINE),
  transferredRow(LATER, RENAMED_MACHINE, { change: { usageUnavailable: true } }),
]);

const OWN_PAGE = { 'sec-fetch-site': 'same-origin' };
const ANOTHER_SITE = { 'sec-fetch-site': 'cross-site' };
/**
 * A browser names its page as the origin. The place of the server is not known here, so the type of the body says that no
 * form of another site sent this, although there is no body.
 */
const JSON_TYPE = { 'content-type': 'application/json' };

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

const preview = (body: string): HttpRequest => upload('preview', body);

/** With what a preview of this file proved, or with what the text says in its place. */
const confirmation = (body: string, token: string, digest: string): HttpRequest =>
  upload('confirm', body, { 'x-ai-usage-merge-confirmation': token, 'x-ai-usage-merge-digest': digest });

/** What an earlier step answered, by the place of its request there. One of an earlier action has that before its name. */
const shownIn = (step: string, place: number) => {
  const said = (field: string): string => `<from ${step}: responses/${place}/body/data/${field}>`;
  return { digest: said('documentDigest'), token: said('confirmationToken') };
};
const confirmed = (body: string, step: string, place: number): HttpRequest => {
  const { digest, token } = shownIn(step, place);
  return confirmation(body, token, digest);
};

const machines = framed({ input: {}, procedure: 'sync.fleet' });

type Requests = Readonly<Record<string, HttpRequest>>;

/** Refused for what they ask, or for whom, before anybody reads a file. */
const REFUSED_AT_ONCE: Requests = {
  'a confirmation with a proof of another kind': confirmation(LATER_FILE, `v2.${sha256('')}`, sha256(LATER_FILE)),
  'a confirmation without a proof': upload('confirm', LATER_FILE),
  'a file for another method': download({ method: 'GET' }),
  'a file for another site': download({ headers: { ...ANOTHER_SITE, ...JSON_TYPE } }),
  'a file for a request that brings one': download({ body: '{}' }),
  'a file of another site': upload('preview', LATER_FILE, ANOTHER_SITE),
  'an empty file': preview(''),
  'another action': upload('merge', LATER_FILE),
  'another type': upload('preview', LATER_FILE, { 'content-type': 'text/csv' }),
  'the machines for another site': { ...machines, headers: ANOTHER_SITE },
};

const fileWith = (row: Row, change: Row = {}): HttpRequest =>
  preview(transferFile(OTHER_MACHINE, instant(0), [row], change));

/** Files that each break one rule. Where a digest is not what is wrong, it is right. */
const REFUSED_FILES: Requests = {
  'half a file': preview(LATER_FILE.slice(0, -3)),
  'one of a later version': preview(transferFile(OTHER_MACHINE, instant(0), written([LATER]), { version: 4 })),
  'one of this machine': preview(transferFile(OWN_MACHINE, instant(0), written([LATER], OWN_MACHINE))),
  'one that nobody previewed': confirmation(LATER_FILE, `v1.${sha256('')}`, sha256(LATER_FILE)),
  'with a field that nobody knows': fileWith(transferredRow(LATER, OTHER_MACHINE), { note: 'synthetic' }),
  'with a number that is too large to be exact': fileWith(
    transferredRow(LATER, OTHER_MACHINE, { change: { tools: 2 ** 53 } }),
  ),
  // Nothing else in the Session follows from how many tools it used.
  'with a Session that was altered': preview(LATER_FILE.replace('"tools": 0', '"tools": 1')),
  'with a Session of a machine of the same name': fileWith(
    transferredRow(LATER, { ...THIRD_MACHINE, label: OTHER_MACHINE.label }),
  ),
  'with a Session of the machine under another name': fileWith(
    transferredRow(LATER, { ...OTHER_MACHINE, label: THIRD_MACHINE.label }),
  ),
  'with the key of another Session': fileWith(
    transferredRow(LATER, OTHER_MACHINE, { wrong: { rowKey: `v1:${OTHER_MACHINE.id}:claude:${ADDED.id}` } }),
  ),
  'with a wrong print of a Session': fileWith(
    transferredRow(LATER, OTHER_MACHINE, { wrong: { sourceFingerprint: sha256('') } }),
  ),
  'with a wrong sum': fileWith(transferredRow(LATER, OTHER_MACHINE, { change: { freshTokens: 1 } })),
};

/** In two parts, as the requests of one step share the time they are given. The last file would be taken: it is only shown. */
const REFUSED: Readonly<Record<string, Requests>> = {
  'at once': REFUSED_AT_ONCE,
  'for the file': { ...REFUSED_FILES, 'nothing, and nobody takes it': preview(LATER_FILE) },
};

const OLDER_VERSION_TAKEN: Requests = {
  'the file of version 2': confirmed(FILE_OF_VERSION_2, 'the smaller figures taken', 1),
  'the file with the new name shown': preview(FILE_AFTER_RENAMING),
};
/** One step is one start of the server of the pages. Its requests go one after the other. */
const TRANSFER: Readonly<Record<string, Requests>> = {
  shown: {
    'the earlier file': preview(EARLIER_FILE),
    'the later file': preview(LATER_FILE),
    'the file of version 2': preview(FILE_OF_VERSION_2),
  },
  'the earlier one taken': {
    'the earlier file with the proof of the later one': confirmed(EARLIER_FILE, 'shown', 1),
    'the later file and a space': confirmed(`${LATER_FILE} `, 'shown', 1),
    'the later file with the token of the earlier one': confirmation(
      LATER_FILE,
      shownIn('shown', 0).token,
      shownIn('shown', 1).digest,
    ),
    'another file with the same Session': confirmation(
      FILE_LIKE_THE_EARLIER,
      shownIn('shown', 0).token,
      sha256(FILE_LIKE_THE_EARLIER),
    ),
    'the earlier file': confirmed(EARLIER_FILE, 'shown', 0),
    'the later file as it was shown before': confirmed(LATER_FILE, 'shown', 1),
    // It has no Session that the store has.
    'the file of version 2 as it was shown before': confirmed(FILE_OF_VERSION_2, 'shown', 2),
    'the later file shown again': preview(LATER_FILE),
  },
  'the later one taken': {
    'the later file': confirmed(LATER_FILE, 'the earlier one taken', 7),
    'the later file twice': confirmed(LATER_FILE, 'the earlier one taken', 7),
    'the later file shown once more': preview(LATER_FILE),
  },
  'nothing new taken': {
    'the later file once more': confirmed(LATER_FILE, 'the later one taken', 2),
    'the later file once more with the same proof': confirmed(LATER_FILE, 'the later one taken', 2),
    'the earlier file shown': preview(EARLIER_FILE),
  },
  'the smaller figures taken': {
    'the earlier file': confirmed(EARLIER_FILE, 'nothing new taken', 2),
    'the file of version 2 shown': preview(FILE_OF_VERSION_2),
  },
  'an older version taken': OLDER_VERSION_TAKEN,
};
/** Asked last, when two machines have one name. */
const WITH_THE_MACHINES: typeof TRANSFER = {
  ...TRANSFER,
  'an older version taken': { ...OLDER_VERSION_TAKEN, machines },
};

/** Another engine takes in what the one before it has shown. */
const AFTER_RENAMING: Readonly<Record<string, Requests>> = {
  taken: {
    'the file with the new name': confirmed(FILE_AFTER_RENAMING, 'transferred/an older version taken', 1),
    'the last file shown': preview(LAST_FILE),
  },
  'one came back': { 'the last file': confirmed(LAST_FILE, 'taken', 1) },
};

const web = (requests: readonly HttpRequest[]) => ({ kind: 'web', requests }) as const;
const besideEngine = (requests: Requests) => ({ ...web(Object.values(requests)), besideEngine: true }) as const;
const inSteps = (steps: Readonly<Record<string, Requests>>) =>
  ({
    besideEngine: true,
    kind: 'steps',
    steps: Object.fromEntries(Object.entries(steps).map(([name, asked]) => [name, web(Object.values(asked))])),
  }) as const;

const responseOf = (result: JsonValue | undefined, index = 0): JsonValue =>
  valueAt(result ?? null, ['responses', index]) ?? null;

/** What a page is told of a file that was not given or not taken. */
const refusalIn = (response: JsonValue): JsonValue => [
  valueAt(response, ['status']) ?? null,
  valueAt(response, ['body', 'error', 'reason']) ?? valueAt(response, ['body', 'error', 'tag']) ?? null,
];

/** What a preview says would change, without what would not, and what a page is told of any other request for a change. */
const outcomeOf = (response: JsonValue): JsonValue => {
  const data = valueAt(response, ['body', 'data']);
  if (data === undefined) {
    return refusalIn(response);
  }
  const result = valueAt(data, ['result']);
  if (result === undefined) {
    return 'taken';
  }
  const { warnings: _, ...counts } = result as Row;
  const warnings = listIn(data, ['warningItems']);
  return {
    ...Object.fromEntries(Object.entries(counts).filter(([, count]) => count !== 0 && count !== false)),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
};

const byName = (requests: Requests, result: JsonValue | undefined, describe: typeof outcomeOf): JsonValue =>
  Object.fromEntries(Object.keys(requests).map((name, index) => [name, describe(responseOf(result, index))]));

const stepsByName = (observation: Observation, action: string, steps: Readonly<Record<string, Requests>>): JsonValue =>
  Object.fromEntries(
    Object.entries(steps).map(([step, requests]) => [
      step,
      byName(requests, stepsOf(observation, action)[step], outcomeOf),
    ]),
  );

const storedSessions = (observation: Observation, action: string): JsonValue =>
  rowsOf(observation, action, 'usage_rows')
    .map((row) => [
      typeof row.source_session_id === 'string' ? row.source_session_id.slice(-2) : 'none',
      row.machine_label ?? null,
      row.source_authority ?? null,
      row.token_total ?? null,
      row.status ?? null,
    ])
    .sort((one, other) => byCodeUnit(one.join(' '), other.join(' ')));

/** A file as a browser receives it: its name, and the Sessions in it with the digest of all it says of each. */
const fileIn = (response: JsonValue): JsonValue => ({
  headers: pick((valueAt(response, ['headers']) ?? {}) as Row, ['cache-control', 'content-disposition']),
  machine: valueAt(response, ['body', 'machine']) ?? null,
  sessions: ((valueAt(response, ['body', 'rows']) ?? []) as Row[]).map((row) => [
    row.rowKey ?? null,
    row.tokenTotal ?? null,
    row.status ?? null,
    row.contentHash ?? null,
  ]),
});

const givenFile = (minute: string) => ({
  headers: {
    'cache-control': 'no-store',
    'content-disposition': `attachment; filename="ai-usage-b-ro-nr-2-2026-07-15T10-${minute}-00-000Z.json"`,
  },
  machine: { ...OWN_MACHINE },
  sessions: [
    [
      `v1:${MACHINE.id}:claude:${OWN.id}`,
      1,
      'active',
      '79454131012513d83107e549b6ae33a80fb562f6153ee7bbd4e4c6b8137b8861',
    ],
    [
      `v1:${MACHINE.id}:claude:${RETIRED.id}`,
      1200,
      'deleted',
      '0e6fecacba44e839c93b3346f2e6a93600758a6cb1c2c773793fde5cddca4e16',
    ],
  ],
});

const listedMachines = (response: JsonValue): JsonValue =>
  ((valueAt(response, ['body', 'json', 'machines']) ?? []) as Row[]).map((machine) =>
    pick(machine, ['hasLocalObservedRows', 'hasPortableRows', 'label', 'sessionCount']),
  );

/** A page of all Sessions of one revision, the newest first. */
const sessionsOf = (revision: JsonValue) => ({
  answered: ['revision'],
  input: {
    cursor: null,
    filters: { fields: {}, harness: [], machine: [], query: '' },
    pageSize: 20,
    range: { from: null, to: null },
    revision,
    sort: [{ desc: true, id: 'date' }],
  },
  procedure: 'session.page',
});

/** The server of the pages leaves a file for the engine there, which takes it away once it has read it. */
const ENGINE_DIRECTORY = '<home>/.config/ai-usage/engine/';

const OWN_LISTED = { hasLocalObservedRows: true, hasPortableRows: false, label: OWN_MACHINE.label };
const OTHER_LISTED = { hasLocalObservedRows: false, hasPortableRows: true };

/** Every action after the first one that takes nothing in, and the store after it. */
const TAKING_NOTHING = ['emptied', 'refused'];
/** Which one it is, whose, whether it was read here or in a file, how much it is and whether it counts. */
type Stored = readonly [string, string, 'local-observed' | 'portable-opaque', number, string];
const OWN_STORED: readonly Stored[] = [
  ['01', OWN_MACHINE.label, 'local-observed', 1, 'active'],
  ['02', OWN_MACHINE.label, 'local-observed', 1200, 'deleted'],
];
const taken = (id: string, machine: SnapshotMachine, tokens: number, status = 'active'): Stored => [
  id,
  machine.label,
  'portable-opaque',
  tokens,
  status,
];
/** The retired Session that was never here is not stored, and no figures are lost to a Session without any. */
const STORED_AFTER_RENAMING = [
  ['01', OWN_MACHINE.label, 'local-observed', 1, 'active'],
  taken('01', OTHER_MACHINE, 1200),
  ['02', OWN_MACHINE.label, 'local-observed', 1200, 'deleted'],
  taken('11', RENAMED_MACHINE, 5200),
  taken('12', RENAMED_MACHINE, 1200),
  taken('13', RENAMED_MACHINE, 1200, 'superseded'),
  taken('14', OTHER_MACHINE, 1200),
  taken('15', RENAMED_MACHINE, 2),
  taken('17', RENAMED_MACHINE, 0),
  taken('none', RENAMED_MACHINE, 1200),
];

/**
 * The Sessions of a machine go to another one as a file: a page gives it, shows what a file would change, and has it
 * taken in with the proof of what was shown. The proof holds for that file and that store alone.
 */
export const webFileTransfer: Scenario = {
  cases: [
    ...sharedCases('web.file-transfer'),
    {
      // One that was retired is given as such. The Sessions that came from another machine are not given on.
      expected: { afterTaking: givenFile('04'), exported: givenFile('01') },
      id: 'web.file-transfer/exported',
      project: (observation) => ({
        afterTaking: fileIn(responseOf(recordOf(observation, 'looked-at').result, 1)),
        exported: fileIn(responseOf(recordOf(observation, 'emptied').result)),
      }),
    },
    {
      expected: {
        'at once': {
          'a confirmation with a proof of another kind': [400, 'InvalidConfirmation'],
          'a confirmation without a proof': [400, 'InvalidConfirmation'],
          'a file for a request that brings one': [400, 'unexpected-body'],
          'a file for another method': [405, null],
          'a file for another site': [403, 'CrossOriginRequest'],
          'a file of another site': [403, 'CrossOriginRequest'],
          'an empty file': [400, 'EmptyUpload'],
          'another action': [400, 'InvalidAction'],
          'another type': [415, 'UnsupportedMediaType'],
          'the machines for another site': [403, 'CrossOriginRequest'],
        },
        'for a Session that was read here': [500, 'merge-store-failed'],
        'for the file': {
          'half a file': [400, 'merge-invalid-json'],
          'nothing, and nobody takes it': { fleetChanged: true, inserted: 4 },
          'one of a later version': [422, 'merge-invalid-input'],
          'one of this machine': [409, 'merge-self-merge'],
          'one that nobody previewed': [409, 'preview-stale'],
          'with a Session of a machine of the same name': [422, 'merge-invalid-input'],
          'with a Session of the machine under another name': [422, 'merge-invalid-input'],
          'with a Session that was altered': [422, 'merge-invalid-input'],
          'with a field that nobody knows': [422, 'merge-invalid-input'],
          'with a number that is too large to be exact': [422, 'merge-invalid-input'],
          'with a wrong print of a Session': [422, 'merge-invalid-input'],
          'with a wrong sum': [422, 'merge-invalid-input'],
          'with the key of another Session': [422, 'merge-invalid-input'],
        },
      },
      id: 'web.file-transfer/refusals',
      project: (observation) => ({
        ...(stepsByName(observation, 'refused', REFUSED) as Row),
        // The machine goes by another identifier now, and finds its own Sessions in the file of a stranger.
        'for a Session that was read here': refusalIn(responseOf(recordOf(observation, 'collided').result)),
      }),
    },
    {
      expected: {
        'after renaming': {
          'one came back': { 'the last file': 'taken' },
          taken: {
            'the file with the new name': 'taken',
            'the last file shown': { fleetChanged: true, reactivated: 1, unchanged: 1, updated: 1 },
          },
        },
        'an older version taken': {
          'the file of version 2': 'taken',
          'the file with the new name shown': {
            deleted: 1,
            fleetChanged: true,
            inserted: 3,
            superseded: 1,
            unchanged: 2,
            updated: 1,
            warnings: ['One history could not be read'],
          },
        },
        'nothing new taken': {
          'the earlier file shown': { updated: 1 },
          'the later file once more': 'taken',
          'the later file once more with the same proof': 'taken',
        },
        shown: {
          'the earlier file': { fleetChanged: true, inserted: 1 },
          'the file of version 2': { fleetChanged: true, inserted: 1 },
          'the later file': { fleetChanged: true, inserted: 4 },
        },
        'the earlier one taken': {
          'another file with the same Session': [409, 'preview-stale'],
          'the earlier file': 'taken',
          'the earlier file with the proof of the later one': [409, 'preview-stale'],
          'the file of version 2 as it was shown before': [409, 'preview-stale'],
          'the later file and a space': [409, 'preview-stale'],
          'the later file as it was shown before': [409, 'preview-stale'],
          'the later file shown again': { fleetChanged: true, inserted: 3, updated: 1 },
          'the later file with the token of the earlier one': [409, 'preview-stale'],
        },
        'the later one taken': {
          'the later file': 'taken',
          'the later file shown once more': { unchanged: 4 },
          'the later file twice': [409, 'preview-stale'],
        },
        'the smaller figures taken': {
          'the earlier file': 'taken',
          'the file of version 2 shown': { fleetChanged: true, inserted: 1 },
        },
      },
      id: 'web.file-transfer/transfer',
      project: (observation) => ({
        ...(stepsByName(observation, 'transferred', TRANSFER) as Row),
        'after renaming': stepsByName(observation, 'renamed', AFTER_RENAMING),
      }),
    },
    {
      expected: {
        after: [
          { ...OWN_LISTED, sessionCount: 1 },
          { ...OTHER_LISTED, label: RENAMED_MACHINE.label, sessionCount: 7 },
        ],
        before: [{ ...OWN_LISTED, sessionCount: 2 }],
        'with one name': [
          { ...OWN_LISTED, sessionCount: 1 },
          { ...OTHER_LISTED, label: OTHER_MACHINE.label, sessionCount: 5 },
        ],
      },
      id: 'web.file-transfer/machines',
      project: (observation) => ({
        after: listedMachines(responseOf(recordOf(observation, 'looked-at').result)),
        before: listedMachines(responseOf(recordOf(observation, 'collected').result)),
        'with one name': listedMachines(
          responseOf(
            stepsOf(observation, 'transferred')['an older version taken'],
            Object.keys(OLDER_VERSION_TAKEN).length,
          ),
        ),
      }),
    },
    {
      expected: [
        ['claude 30000000', 'büro — Büro  Nr. 2', OWN_MACHINE.label, 1, 0.000_003],
        ['claude 30000000', 'repository — Atelier', RENAMED_MACHINE.label, 0, 0],
        ['claude 30000000', 'repository — Atelier', RENAMED_MACHINE.label, 1200, 0.006],
        ['Übersicht — 概要', 'Straße — Atelier', RENAMED_MACHINE.label, 2, 0.000_003_1],
        ['claude 30000000', 'repository — Atelier', RENAMED_MACHINE.label, 5200, 0.018],
        ['claude 30000000', 'repository — Atelier', RENAMED_MACHINE.label, 1200, 0.006],
        ['claude 30000000', 'repository — Atelier', OTHER_MACHINE.label, 1200, 0.006],
        ['claude 30000000', 'repository — Atelier', OTHER_MACHINE.label, 1200, 0.006],
      ],
      id: 'web.file-transfer/listed',
      project: (observation) =>
        (
          (valueAt(recordOf(observation, 'listed').result, ['answers', 0, 'value', 'data', 'items']) ?? []) as Row[]
        ).map((item) => {
          const row = (item.row ?? {}) as Row;
          return [
            row.name ?? null,
            row.projectLabel ?? null,
            valueAt(row, ['source', 'machineLabel']) ?? null,
            row.tokenTotal ?? null,
            row.costApprox ?? null,
          ];
        }),
    },
    {
      expected: {
        ...Object.fromEntries(TAKING_NOTHING.map((action) => [action, OWN_STORED])),
        'looked-at': STORED_AFTER_RENAMING,
        renamed: STORED_AFTER_RENAMING,
        transferred: [
          ['01', OWN_MACHINE.label, 'local-observed', 1, 'active'],
          ['01', OTHER_MACHINE.label, 'portable-opaque', 1200, 'active'],
          ['02', OWN_MACHINE.label, 'local-observed', 1200, 'deleted'],
          // The file that was taken last has the smaller figures of the first one.
          ...['11', '12', '13', '14'].map((id) => taken(id, OTHER_MACHINE, 1200)),
        ],
      },
      id: 'web.file-transfer/stored',
      project: (observation) =>
        Object.fromEntries(
          [...TAKING_NOTHING, 'transferred', 'renamed', 'looked-at'].map((action) => [
            action,
            storedSessions(observation, `store-${action}`),
          ]),
        ),
    },
    {
      // Each holds the history of a machine.
      expected: [],
      id: 'web.file-transfer/nothing-left',
      project: ({ actions }) =>
        actions.flatMap(({ files, name }) => {
          // Which directories an engine keeps there is its own affair.
          const isLeft = ({ change, kind, path }: (typeof files)[number]): boolean =>
            path.startsWith(ENGINE_DIRECTORY) && change !== 'removed' && kind !== 'directory';
          const left = files.filter(isLeft).length;
          return left === 0 ? [] : [{ action: name, left }];
        }),
    },
  ],
  fixture: {
    files: {
      '.config/ai-usage/machine.json': { content: `${JSON.stringify(OWN_MACHINE, null, 2)}\n` },
      ...claudeTranscript({ ...OWN, project: 'büro' }),
      ...claudeTranscript(RETIRED),
    },
    id: 'web.file-transfer',
    tools: {},
    version: 1,
  },
  id: 'web.file-transfer',
  perform: async ({ play, write }) => {
    const perform = async (name: string, action: Parameters<typeof play>[1], minute: number): Promise<JsonValue> => {
      const result = await play(name, action, instant(minute));
      await play(`store-${name}`, { kind: 'store' }, instant(minute));
      return result;
    };
    await perform('collected', besideEngine({ machines }), 0);
    const closed = openedAndClosed(RETIRED.id, instant(0)).map((line) => `${JSON.stringify(line)}\n`);
    await write(
      Object.fromEntries(
        Object.keys(claudeTranscript(RETIRED)).map((file) => [
          file,
          { content: closed.join(''), modifiedAt: instant(0) },
        ]),
      ),
    );
    await perform('emptied', besideEngine({ own: download() }), 1);
    await perform('refused', inSteps(REFUSED), 1);
    await perform('transferred', inSteps(WITH_THE_MACHINES), 2);
    await perform('renamed', inSteps(AFTER_RENAMING), 3);
    const manifest = framed({ input: {}, procedure: 'report.revisionManifest' });
    const seen = await perform('looked-at', web([machines, download(), manifest]), 4);
    const revision = valueAt(seen, ['responses', 2, 'body', 'json', 'manifest', 'revision']) ?? null;
    await play('listed', { calls: [sessionsOf(revision)], kind: 'procedures' }, instant(4));
    await write({
      '.config/ai-usage/machine.json': { content: `${JSON.stringify(THIRD_MACHINE, null, 2)}\n` },
    });
    const ofBefore = preview(transferFile(OWN_MACHINE, instant(4), written([OWN], OWN_MACHINE)));
    await perform('collided', besideEngine({ ofBefore }), 5);
  },
  // Several files are published in one instant.
  undecided: Object.fromEntries(
    ['transferred', 'renamed', 'looked-at', 'collided'].flatMap((action) => [
      [action, [EARLIER_REVISIONS]],
      [`store-${action}`, [EARLIER_REVISIONS]],
    ]),
  ),
};
