import { link, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { decodeRecord, parseJsonText } from '../decode';
import { byCodeUnit, canonicalJson, digestJson } from '../digest';
import { errorCode, VerificationRefusal } from '../refusal';
import { type CheckResult, PacketRecord, type ReceiptIdentity, ReceiptRecord } from './records';

const RECEIPT_FILE = /^(H\d+)-(\d{3})\.json$/;

export interface Register {
  readonly packets: readonly PacketRecord[];
  /** Every attempt of every packet, oldest first. */
  readonly receipts: ReadonlyMap<string, readonly ReceiptRecord[]>;
}

export type PacketState = 'blocked' | 'failed' | 'invalid' | 'passed' | 'pending' | 'ready' | 'stale';

export interface PacketStatus {
  readonly attempts: number;
  readonly id: string;
  /** The identity fields that moved since the latest receipt, for `stale`. */
  readonly moved: readonly string[];
  readonly state: PacketState;
}

const refuse = (code: string, message: string): never => {
  throw new VerificationRefusal(code, message);
};

const duplicateIn = (values: readonly string[]): string | undefined =>
  values.find((value, index) => values.indexOf(value) !== index);

const assertPackets = (packets: readonly PacketRecord[]): void => {
  if (packets.length === 0) {
    refuse('register.empty', 'The register declares no packet, so nothing it reports would mean anything.');
  }
  const ids = packets.map(({ id }) => id);
  const duplicate = duplicateIn(ids);
  if (duplicate !== undefined) {
    refuse('register.duplicate-packet', `Packet ${duplicate} is declared twice.`);
  }
  packets.forEach((packet, index) => {
    if (packet.checks.length === 0) {
      refuse('register.no-checks', `Packet ${packet.id} declares no check, so it could only pass vacuously.`);
    }
    const repeated = duplicateIn(packet.checks);
    if (repeated !== undefined) {
      refuse('register.duplicate-check', `Packet ${packet.id} declares ${repeated} twice.`);
    }
    // Declaration order is a valid execution order, which also rules out cycles.
    const unknown = packet.prerequisites.find((id) => !ids.slice(0, index).includes(id));
    if (unknown !== undefined) {
      refuse('register.unknown-prerequisite', `Packet ${packet.id} requires ${unknown}, which no earlier packet is.`);
    }
  });
};

export const verdictOf = (checks: readonly CheckResult[]): 'fail' | 'invalid' | 'pass' => {
  if (checks.some(({ verdict }) => verdict === 'fail')) {
    return 'fail';
  }
  return checks.some(({ verdict }) => verdict === 'invalid') ? 'invalid' : 'pass';
};

const sameMembers = (left: readonly string[], right: readonly string[]): boolean =>
  canonicalJson([...left].sort(byCodeUnit)) === canonicalJson([...right].sort(byCodeUnit));

/**
 * A receipt must support its own verdict: the packet's exact checks, each run once, with that outcome. A receipt of
 * an older packet record is judged on its own content only: it is history, and already stale.
 */
export const assertReceipt = (packet: PacketRecord, receipt: ReceiptRecord): void => {
  const executed = receipt.execution.checks.map(({ id }) => id);
  const isCurrent = receipt.identity.packetSha256 === digestJson(packet);
  if (receipt.packet !== packet.id) {
    refuse('register.receipt-packet-mismatch', `A receipt of ${receipt.packet} is filed under ${packet.id}.`);
  }
  if (isCurrent && !sameMembers(Object.keys(receipt.prerequisites), packet.prerequisites)) {
    refuse(
      'register.receipt-prerequisites-mismatch',
      `Receipt ${packet.id}-${receipt.attempt} does not name exactly the packet's prerequisites.`,
    );
  }
  if (receipt.decision.verdict === 'blocked') {
    return;
  }
  if (executed.length === 0) {
    refuse('register.receipt-empty', `Receipt ${packet.id}-${receipt.attempt} executed no check.`);
  }
  if (duplicateIn(executed) !== undefined || (isCurrent && !sameMembers(executed, packet.checks))) {
    refuse(
      'register.receipt-checks-mismatch',
      `Receipt ${packet.id}-${receipt.attempt} does not cover exactly the packet's checks.`,
    );
  }
  if (verdictOf(receipt.execution.checks) !== receipt.decision.verdict) {
    refuse(
      'register.receipt-verdict-mismatch',
      `Receipt ${packet.id}-${receipt.attempt} claims ${receipt.decision.verdict}; its checks say otherwise.`,
    );
  }
};

/**
 * Receipts are stored with a digest of their content. It catches corruption and a careless edit, not a forger:
 * whoever edits a receipt can compute the digest again. A receipt from an untrusted branch proves nothing, and
 * the checks themselves run again wherever the result matters.
 */
const openReceipt = (value: unknown, label: string): ReceiptRecord => {
  const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const { sha256: seal, ...content } = record;
  if (seal !== digestJson(content)) {
    refuse('register.receipt-altered', `${label} no longer matches the digest it was written with.`);
  }
  return decodeRecord(ReceiptRecord, content, 'register.invalid-receipt', label);
};

const readJson = async (filePath: string, code: string, label: string): Promise<unknown> =>
  parseJsonText(await readFile(filePath, 'utf8'), code, label);

const listFiles = async (directory: string): Promise<string[]> => {
  try {
    return (await readdir(directory)).sort(byCodeUnit);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return [];
    }
    throw error;
  }
};

const numberOf = ({ id }: PacketRecord): number => Number(id.slice(1));

/** The packets in the order of their numbers, which the names of their files do not have. */
const loadPackets = async (directory: string): Promise<PacketRecord[]> => {
  const packets: PacketRecord[] = [];
  for (const name of await listFiles(directory)) {
    const label = `Packet record ${name}`;
    const value = await readJson(path.join(directory, name), 'register.invalid-packet', label);
    const packet = decodeRecord(PacketRecord, value, 'register.invalid-packet', label);
    if (name !== `${packet.id}.json`) {
      refuse('register.invalid-packet', `${label} describes ${packet.id}.`);
    }
    packets.push(packet);
  }
  packets.sort((left, right) => numberOf(left) - numberOf(right));
  assertPackets(packets);
  return packets;
};

export const loadRegister = async (directory: string): Promise<Register> => {
  const packets = await loadPackets(path.join(directory, 'packets'));
  const receipts = new Map<string, ReceiptRecord[]>(packets.map(({ id }) => [id, []]));
  for (const name of await listFiles(path.join(directory, 'receipts'))) {
    if (name === '.gitkeep') {
      continue;
    }
    const [, id, attempt] = RECEIPT_FILE.exec(name) ?? [];
    const packet = packets.find((candidate) => candidate.id === id);
    const attempts = receipts.get(id ?? '');
    if (packet === undefined || attempts === undefined) {
      throw new VerificationRefusal('register.unknown-receipt', `${name} belongs to no declared packet.`);
    }
    const label = `Receipt ${name}`;
    const receipt = openReceipt(
      await readJson(path.join(directory, 'receipts', name), 'register.invalid-receipt', label),
      label,
    );
    if (receipt.attempt !== Number(attempt) || receipt.attempt !== attempts.length + 1) {
      refuse('register.receipt-order', `${name} is not attempt ${attempts.length + 1} of ${packet.id}.`);
    }
    assertReceipt(packet, receipt);
    attempts.push(receipt);
  }
  return { packets, receipts };
};

export const receiptFileName = (packet: string, attempt: number): string =>
  `${packet}-${String(attempt).padStart(3, '0')}.json`;

/**
 * Write one attempt. It appears whole or not at all, and under a name that is not taken: a receipt is immutable for this
 * tool and never replaced.
 */
export const writeReceipt = async (
  directory: string,
  packet: PacketRecord,
  receipt: ReceiptRecord,
): Promise<string> => {
  if (receipt.identity.packetSha256 !== digestJson(packet)) {
    refuse('register.receipt-outdated', `This receipt was produced for another record of ${packet.id}.`);
  }
  assertReceipt(packet, receipt);
  const name = receiptFileName(packet.id, receipt.attempt);
  const text = `${JSON.stringify({ ...receipt, sha256: digestJson(receipt) }, null, 2)}\n`;
  const unfinished = path.join(directory, 'receipt.next');
  // A run killed after the link left another name of a filed receipt, and writing to it would alter that receipt.
  await rm(unfinished, { force: true });
  await writeFile(unfinished, text);
  try {
    await link(unfinished, path.join(directory, 'receipts', name));
  } finally {
    await rm(unfinished, { force: true });
  }
  return name;
};

/** The identity fields whose value moved, one level into records so a lockfile is named. */
export const movedFields = (recorded: ReceiptIdentity, current: ReceiptIdentity): string[] => {
  const before = Object.entries(recorded);
  const after = new Map<string, unknown>(Object.entries(current));
  return before.filter(([key, value]) => canonicalJson(value) !== canonicalJson(after.get(key))).map(([key]) => key);
};

export type CurrentIdentities = ReadonlyMap<string, ReceiptIdentity>;

/** The prerequisites whose latest receipt is not the one this receipt was built on. */
const prerequisitesMoved = (receipt: ReceiptRecord, { receipts }: Register): string[] =>
  Object.entries(receipt.prerequisites)
    .filter(([id, recorded]) => {
      const latest = receipts.get(id)?.at(-1);
      return latest === undefined || digestJson(latest) !== recorded;
    })
    .map(([id]) => `prerequisite ${id}`);

/**
 * Whether an attempt ran on today's inputs, its own and its prerequisites'. Proving a prerequisite again changes its
 * receipt but not its identity: it must not hand back the attempts already spent. Unknown counts as unchanged.
 */
const ranOnCurrentInputs = (receipt: ReceiptRecord, { receipts }: Register, identities: CurrentIdentities): boolean => {
  const identity = identities.get(receipt.packet);
  return (
    identity !== undefined &&
    movedFields(receipt.identity, identity).length === 0 &&
    Object.entries(receipt.prerequisites).every(([id, digest]) => {
      const relied = receipts.get(id)?.find((candidate) => digestJson(candidate) === digest);
      const current = identities.get(id);
      return relied === undefined || current === undefined || movedFields(relied.identity, current).length === 0;
    })
  );
};

/**
 * Completion is derived, never stored: a packet has passed when its latest receipt passed, describes the
 * current identity, and rests on prerequisites that themselves still hold.
 */
export const deriveStatuses = (register: Register, identities: CurrentIdentities): PacketStatus[] => {
  const states = new Map<string, PacketState>();
  return register.packets.map((packet) => {
    const attempts = register.receipts.get(packet.id) ?? [];
    const latest = attempts.at(-1);
    const identity = identities.get(packet.id);
    const status = (state: PacketState, movedNames: readonly string[] = []): PacketStatus => {
      states.set(packet.id, state);
      return { attempts: attempts.length, id: packet.id, moved: movedNames, state };
    };
    if (packet.prerequisites.some((id) => states.get(id) !== 'passed')) {
      return status('pending');
    }
    if (latest === undefined || identity === undefined) {
      return status('ready');
    }
    const failures = attempts.filter(
      (attempt) => attempt.decision.verdict !== 'pass' && ranOnCurrentInputs(attempt, register, identities),
    );
    if (
      failures.includes(latest) &&
      (latest.decision.verdict === 'blocked' || failures.length >= packet.attemptBudget)
    ) {
      return status('blocked');
    }
    const moved = [...movedFields(latest.identity, identity), ...prerequisitesMoved(latest, register)];
    if (moved.length > 0) {
      return status('stale', moved);
    }
    if (latest.decision.verdict === 'pass') {
      return status('passed');
    }
    return status(latest.decision.verdict === 'fail' ? 'failed' : 'invalid');
  });
};
