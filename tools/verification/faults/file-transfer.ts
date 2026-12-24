import type { JsonValue } from '../digest';
import { valueAt } from '../replay/action';
import type { Row } from '../scenarios/projections';
import { transferredRow } from '../scenarios/transfer-files';
import { LATER, OTHER_MACHINE, webFileTransfer } from '../scenarios/web-file-transfer';
import type { Mutation } from './mutation';

const BUNDLE = 'packages/report-core/src/merge-bundle.ts';
const PEER_MERGE = 'packages/usage-store/src/peer-merge.ts';

/** The answer with another body in one of its responses. */
const withBody =
  (index: number, change: (body: Row) => Row) =>
  (answer: JsonValue): JsonValue => ({
    ...(answer as Row),
    responses: (valueAt(answer, ['responses']) as Row[]).map((response, position) =>
      position === index ? { ...response, body: change(response.body as Row) } : response,
    ),
  });

/** The page of Sessions with every cost rounded to a thousandth of a cent. */
const withRoundedCosts = (answer: JsonValue): JsonValue => {
  const [page = {}] = valueAt(answer, ['answers']) as Row[];
  const value = page.value as Row;
  const data = value.data as Row;
  const items = (data.items as Row[]).map((item) => {
    const row = item.row as Row;
    return { ...item, row: { ...row, costApprox: Math.round(Number(row.costApprox) * 100_000) / 100_000 } };
  });
  return { ...(answer as Row), answers: [{ ...page, value: { ...value, data: { ...data, items } } }] };
};

/** Every later look at the store shows what came in, or as what. */
const STORED_FROM_THE_TRANSFER_ON = [
  'transferred',
  'store-transferred',
  'renamed',
  'store-renamed',
  'store-looked-at',
  'collided',
  'store-collided',
];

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
    parity: { 'parity.result': ['transferred'] },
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
      'parity.result': ['refused', 'transferred'],
      'parity.stored': ['refused', 'store-refused', ...STORED_FROM_THE_TRANSFER_ON],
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
    invariants: ['listed', 'machines', 'stored', 'transfer'],
    parity: {
      'parity.result': ['transferred', 'renamed', 'looked-at', 'listed'],
      'parity.stored': STORED_FROM_THE_TRANSFER_ON,
    },
    scenario: webFileTransfer,
  },
  {
    fault: {
      file: 'packages/usage-engine-runtime/src/input-file.ts',
      from: `    await unlink(filePath);
    return true;`,
      kind: 'source',
      // Set aside under another name. The page that brought it looks for its own name alone.
      to: `    await rename(filePath, filePath + '.read');
    return true;`,
    },
    id: 'file-that-was-read-is-kept',
    invariants: ['nothing-left'],
    // Each start of the engine counts the files there that it does not know.
    parity: { 'parity.result': ['transferred', 'renamed', 'collided'] },
    scenario: webFileTransfer,
  },
  {
    fault: {
      action: 'looked-at',
      change: withBody(1, (file) => ({
        ...file,
        rows: [...(file.rows as Row[]), transferredRow(LATER, OTHER_MACHINE)],
      })),
      kind: 'answer',
    },
    id: 'export-gives-on-what-came-from-another-machine',
    invariants: ['exported'],
    parity: { 'parity.result': ['looked-at'] },
    scenario: webFileTransfer,
  },
  {
    fault: {
      action: 'looked-at',
      change: withBody(0, (body) => {
        const fleet = body.json as Row;
        return { ...body, json: { ...fleet, machines: (fleet.machines as Row[]).slice(0, 1) } };
      }),
      kind: 'answer',
    },
    id: 'machine-that-only-came-by-file-is-not-listed',
    invariants: ['machines'],
    parity: { 'parity.result': ['looked-at'] },
    scenario: webFileTransfer,
  },
  {
    fault: { action: 'listed', change: withRoundedCosts, kind: 'answer' },
    id: 'cost-of-a-few-tokens-is-listed-as-none',
    invariants: ['listed'],
    parity: { 'parity.result': ['listed'] },
    scenario: webFileTransfer,
  },
];
