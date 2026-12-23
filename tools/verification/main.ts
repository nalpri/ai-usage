import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Check } from './checks';
import { digestJson } from './digest';
import { h0Checks } from './packets/h0';
import { collectInventory } from './reference/inventory';
import {
  assertInventoryRegistered,
  loadRegisteredInventory,
  REGISTERED_INVENTORY_PATH,
} from './reference/inventory-check';
import { materializeReference, type ReferenceTree } from './reference/materialize';
import { hostPlatform, loadReferencePin, type ReferencePin } from './reference/pin';
import { VerificationRefusal } from './refusal';
import { digestVerifier } from './register/closure';
import type { CheckResult, PacketRecord, ReceiptIdentity } from './register/records';
import { type CurrentIdentities, deriveStatuses, loadRegister, type Register, writeReceipt } from './register/register';
import { runPacket } from './run-packet';

const VERIFIER_DIRECTORY = import.meta.dir;
const REPOSITORY = path.resolve(VERIFIER_DIRECTORY, '../..');
const REGISTER_DIRECTORY = path.join(VERIFIER_DIRECTORY, 'register');

const USAGE = `Usage: bun run verification <operation>

  reference             materialize the pinned reference in the cache, or verify the copy already there
  inventory [--write]   compare the reference with the registered inventory; --write records it for review
  status                state of every packet, derived from its receipts and the current inputs
  verify [H<n>...]      run packets in dependency order, every one by default; --record files the receipts
`;

/** Zero means every requirement of the invoked scope passed. A refusal is not a product failure. */
const EXIT_CODES = { fail: 1, invalid: 2, pass: 0 } as const;

type Outcome = keyof typeof EXIT_CODES;

interface PacketImplementation {
  readonly checks: readonly Check[];
  /** The module whose imports, with the runner's, are what the packet's evidence rests on. */
  readonly module: string;
}

const PACKETS: Readonly<Record<string, PacketImplementation>> = {
  H0: { checks: h0Checks, module: 'packets/h0.ts' },
};

const RUNNER_MODULE = 'run-packet.ts';

/** The harness draws no random input of its own; scenarios that need one derive it from this seed. */
const SEED = 163;
const CLOCK = 'fixture clocks are declared per scenario; durations are real';

const print = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
};

const report = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

const withTemporaryDirectory = async <Value>(operate: (directory: string) => Promise<Value>): Promise<Value> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-verification-'));
  try {
    return await operate(directory);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

const runReference = async (): Promise<Outcome> => {
  const pin = await loadReferencePin();
  const tree = await materializeReference(pin, { repository: REPOSITORY });
  print({
    bun: pin.toolchain.bun,
    commit: pin.commit,
    dependencySha256: tree.dependencySha256,
    sourceSha256: pin.sourceSha256,
    tree: pin.tree,
    verdict: 'pass',
  });
  return 'pass';
};

const runInventory = async (write: boolean): Promise<Outcome> => {
  const pin = await loadReferencePin();
  const tree = await materializeReference(pin, { repository: REPOSITORY });
  const observed = await withTemporaryDirectory((directory) => collectInventory(tree, pin.commit, directory));
  if (write) {
    await writeFile(REGISTERED_INVENTORY_PATH, `${JSON.stringify(observed, null, 2)}\n`);
  } else {
    assertInventoryRegistered(await loadRegisteredInventory(), observed);
  }
  const counts = Object.fromEntries(Object.entries(observed.surfaces).map(([surface, { count }]) => [surface, count]));
  print({ commit: observed.commit, counts, sha256: observed.sha256, verdict: write ? 'recorded' : 'pass' });
  return 'pass';
};

const implementationOf = (packet: PacketRecord): PacketImplementation => {
  const implementation = PACKETS[packet.id];
  if (implementation === undefined) {
    throw new VerificationRefusal('register.unimplemented-packet', `Packet ${packet.id} has no implementation.`);
  }
  return implementation;
};

const identifyPackets = async (register: Register, pin: ReferencePin): Promise<CurrentIdentities> => {
  const identities = new Map<string, ReceiptIdentity>();
  for (const packet of register.packets) {
    const { module } = implementationOf(packet);
    identities.set(packet.id, {
      candidateCommit: null,
      clock: CLOCK,
      locks: pin.locks,
      packetSha256: digestJson(packet),
      platform: hostPlatform(),
      referenceCommit: pin.commit,
      referenceSourceSha256: pin.sourceSha256,
      seed: SEED,
      toolchain: pin.toolchain,
      verifierSha256: await digestVerifier(VERIFIER_DIRECTORY, [RUNNER_MODULE, module], packet.data),
    });
  }
  return identities;
};

const runStatus = async (): Promise<Outcome> => {
  const pin = await loadReferencePin();
  const register = await loadRegister(REGISTER_DIRECTORY);
  const statuses = deriveStatuses(register, await identifyPackets(register, pin));
  const next = statuses.find(({ state }) => state !== 'passed');
  print({ next: next?.id ?? null, packets: statuses, reference: pin.commit });
  return statuses.every(({ state }) => state === 'passed') ? 'pass' : 'invalid';
};

/** The packets asked for and what they rest on, in register order. */
const selectPackets = (register: Register, requested: readonly string[]): readonly PacketRecord[] => {
  if (requested.length === 0) {
    return register.packets;
  }
  const selected = new Set<string>();
  const include = (id: string): void => {
    const packet = register.packets.find((candidate) => candidate.id === id);
    if (packet === undefined) {
      throw new VerificationRefusal('register.unknown-packet', `No packet ${id} is declared.`);
    }
    selected.add(id);
    packet.prerequisites.forEach(include);
  };
  requested.forEach(include);
  return register.packets.filter(({ id }) => selected.has(id));
};

const reportCheck = ({ durationMs, id, reason, verdict }: CheckResult): void =>
  report(`${verdict.padEnd(7)} ${id} (${reason}, ${durationMs} ms)`);

const worstOutcome = (verdicts: readonly string[]): Outcome => {
  if (verdicts.includes('fail')) {
    return 'fail';
  }
  return verdicts.length > 0 && verdicts.every((verdict) => verdict === 'pass') ? 'pass' : 'invalid';
};

const runVerify = async (requested: readonly string[], record: boolean): Promise<Outcome> => {
  const pin = await loadReferencePin();
  let register = await loadRegister(REGISTER_DIRECTORY);
  const identities = await identifyPackets(register, pin);
  let materialized: Promise<ReferenceTree> | undefined;
  const tree = (): Promise<ReferenceTree> => {
    materialized ??= materializeReference(pin, { repository: REPOSITORY });
    return materialized;
  };
  const verdicts: Record<string, string> = {};
  const command = ['bun run verification verify', ...requested].join(' ');
  for (const packet of selectPackets(register, requested)) {
    const { checks } = implementationOf(packet);
    const receipt = await runPacket({
      checks,
      command,
      identities,
      onCheck: reportCheck,
      packet,
      pin,
      register,
      repository: REPOSITORY,
      tree,
    });
    if (record) {
      await writeReceipt(REGISTER_DIRECTORY, packet, receipt);
      register = await loadRegister(REGISTER_DIRECTORY);
    } else {
      const receipts = new Map(register.receipts);
      receipts.set(packet.id, [...(receipts.get(packet.id) ?? []), receipt]);
      register = { ...register, receipts };
    }
    verdicts[packet.id] = receipt.decision.verdict;
    if (receipt.decision.verdict !== 'pass') {
      break;
    }
  }
  const outcome = worstOutcome(Object.values(verdicts));
  print({ packets: verdicts, recorded: record, reference: pin.commit, verdict: outcome });
  return outcome;
};

const dispatch = (args: readonly string[]): Promise<Outcome> => {
  const [operation, ...options] = args;
  if (operation === 'reference' && options.length === 0) {
    return runReference();
  }
  if (operation === 'inventory' && options.every((option) => option === '--write')) {
    return runInventory(options.includes('--write'));
  }
  if (operation === 'status' && options.length === 0) {
    return runStatus();
  }
  if (operation === 'verify') {
    const requested = options.filter((option) => option !== '--record');
    return runVerify(requested, options.includes('--record'));
  }
  process.stderr.write(USAGE);
  return Promise.resolve('invalid');
};

if (import.meta.main) {
  try {
    process.exitCode = EXIT_CODES[await dispatch(process.argv.slice(2))];
  } catch (error) {
    if (!(error instanceof VerificationRefusal)) {
      throw error;
    }
    print({ code: error.code, message: error.message, verdict: 'invalid' });
    process.exitCode = EXIT_CODES.invalid;
  }
}
