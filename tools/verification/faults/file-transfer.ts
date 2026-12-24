import type { JsonValue } from '../digest';
import { valueAt } from '../replay/action';
import { webFileTransfer } from '../scenarios/web-file-transfer';
import type { Mutation } from './mutation';

const BUNDLE = 'packages/report-core/src/merge-bundle.ts';
const PEER_MERGE = 'packages/usage-store/src/peer-merge.ts';

type Entry = Readonly<Record<string, JsonValue>>;

/** The answer with another body in one of its responses. */
const withBody =
  (index: number, change: (body: Entry) => Entry) =>
  (answer: JsonValue): JsonValue => ({
    ...(answer as Entry),
    responses: (valueAt(answer, ['responses']) as Entry[]).map((response, position) =>
      position === index ? { ...response, body: change(response.body as Entry) } : response,
    ),
  });

/** What was refused is taken in: every later look at the store shows it. */
const STORED_FROM_THE_REFUSAL_ON = ['refused', 'store-refused', 'store-previewed', 'transferred', 'store-transferred'];

export const FILE_TRANSFER_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: PEER_MERGE,
      from: 'canonicalBundleJson({ bundleDigest, generation, storeFingerprint })',
      kind: 'source',
      to: 'canonicalBundleJson({ bundleDigest })',
    },
    id: 'proof-of-a-preview-holds-for-any-store',
    invariants: ['transfer'],
    parity: { 'parity.result': ['previewed', 'transferred'] },
    scenario: webFileTransfer,
  },
  {
    fault: {
      file: PEER_MERGE,
      from: 'if (confirmationToken !== expectedConfirmationToken) {',
      kind: 'source',
      to: 'if (confirmationToken.length !== expectedConfirmationToken.length) {',
    },
    id: 'file-is-taken-without-a-preview',
    invariants: ['refusals', 'stored', 'transfer'],
    parity: {
      'parity.result': ['refused', 'previewed', 'transferred'],
      'parity.stored': STORED_FROM_THE_REFUSAL_ON,
    },
    scenario: webFileTransfer,
  },
  {
    fault: {
      file: BUNDLE,
      from: 'return contentHash === usageContentHash(content);',
      kind: 'source',
      to: 'return contentHash.length === usageContentHash(content).length;',
    },
    id: 'altered-session-is-not-noticed',
    invariants: ['refusals'],
    parity: { 'parity.result': ['refused'] },
    scenario: webFileTransfer,
  },
  {
    fault: {
      file: PEER_MERGE,
      from: `    const bundle = parseUsageMergeBundleValue(bundleInput);
    if (bundle.machine.id === localMachineId) {`,
      kind: 'source',
      to: `    const bundle = parseUsageMergeBundleValue(bundleInput);
    if (bundle.machine.id === localMachineId && bundle.rows.length === 0) {`,
    },
    id: 'file-of-this-machine-is-taken-for-that-of-another',
    invariants: ['refusals'],
    parity: { 'parity.result': ['refused'] },
    scenario: webFileTransfer,
  },
  {
    fault: {
      file: PEER_MERGE,
      from: "writeClassifiedMergeRows(db, preparedRows, classifiedRows, now, 'portable-opaque');",
      kind: 'source',
      to: "writeClassifiedMergeRows(db, preparedRows, classifiedRows, now, 'local-observed');",
    },
    id: 'taken-sessions-count-as-read-on-this-machine',
    invariants: ['machines', 'stored', 'transfer'],
    parity: {
      'parity.result': ['transferred', 'taken'],
      'parity.stored': ['transferred', 'store-transferred'],
    },
    scenario: webFileTransfer,
  },
  {
    fault: {
      action: 'taken',
      change: withBody(1, (file) => {
        const [row] = file.rows as Entry[];
        return { ...file, rows: [row ?? {}, { ...row, rowKey: 'v1:of-another-machine' }] };
      }),
      kind: 'answer',
    },
    id: 'export-gives-on-what-came-from-another-machine',
    invariants: ['exported'],
    parity: { 'parity.result': ['taken'] },
    scenario: webFileTransfer,
  },
  {
    fault: {
      action: 'taken',
      change: withBody(0, (body) => {
        const fleet = body.json as Entry;
        return { ...body, json: { ...fleet, machines: (fleet.machines as Entry[]).slice(0, 1) } };
      }),
      kind: 'answer',
    },
    id: 'machine-that-only-came-by-file-is-not-listed',
    invariants: ['machines'],
    parity: { 'parity.result': ['taken'] },
    scenario: webFileTransfer,
  },
];
