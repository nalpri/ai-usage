import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Check } from './checks';
import { digestJson, sha256 } from './digest';
import { materializeReference } from './reference/materialize';
import { hostPlatform, type ReferencePin } from './reference/pin';
import { materializeWebReference } from './reference/web-build';
import { VerificationRefusal } from './refusal';
import { digestVerifier } from './register/closure';
import type { CheckResult, PacketRecord, ReceiptIdentity } from './register/records';
import { type CurrentIdentities, loadRegister, type Register, writeReceipt } from './register/register';
import { runPacket } from './run-packet';

export type Outcome = 'fail' | 'invalid' | 'pass';

export interface PacketImplementation {
  readonly checks: readonly Check[];
  /** The module whose imports, with this one's, are what the packet's evidence rests on. */
  readonly module: string;
}

/** Where the verifier, its register and the clone it reads Git objects from live. */
export interface VerifierLocation {
  readonly packets: Readonly<Record<string, PacketImplementation>>;
  readonly register: string;
  readonly repository: string;
  readonly verifier: string;
}

export interface VerifyRequest {
  readonly onCheck: (result: CheckResult) => void;
  readonly onDiagnostic: (detail: string) => void;
  readonly record: boolean;
  /** Packet ids, or none for all of them. */
  readonly requested: readonly string[];
}

export interface VerifySummary {
  readonly outcome: Outcome;
  readonly packets: Readonly<Record<string, string>>;
}

const RUNNER_MODULE = 'verify.ts';

/** The harness draws no random input of its own; scenarios that need one derive it from this seed. */
const SEED = 163;
const CLOCK = 'fixture clocks are declared per scenario; durations are real';

const implementationOf = ({ packets }: VerifierLocation, packet: PacketRecord): PacketImplementation => {
  const implementation = packets[packet.id];
  if (implementation === undefined) {
    throw new VerificationRefusal('register.unimplemented-packet', `Packet ${packet.id} has no implementation.`);
  }
  return implementation;
};

/** What each packet's evidence would rest on if it ran now. A receipt holds only while this stays the same. */
export const identifyPackets = async (
  location: VerifierLocation,
  register: Register,
  pin: ReferencePin,
): Promise<CurrentIdentities> => {
  // The verifier runs on this checkout's dependencies, which the reference's own locks say nothing about.
  const verifierLock = sha256(await readFile(path.join(location.repository, 'bun.lock')));
  const identities = new Map<string, ReceiptIdentity>();
  for (const packet of register.packets) {
    const { module } = implementationOf(location, packet);
    identities.set(packet.id, {
      candidateCommit: null,
      clock: CLOCK,
      locks: { ...pin.locks, 'verifier bun.lock': verifierLock },
      packetSha256: digestJson(packet),
      platform: hostPlatform(),
      referenceCommit: pin.commit,
      referenceSourceSha256: pin.sourceSha256,
      seed: SEED,
      toolchain: pin.toolchain,
      verifierSha256: await digestVerifier(location.verifier, [RUNNER_MODULE, module], packet.data),
    });
  }
  return identities;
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

const worstOutcome = (verdicts: readonly string[]): Outcome => {
  if (verdicts.includes('fail')) {
    return 'fail';
  }
  return verdicts.length > 0 && verdicts.every((verdict) => verdict === 'pass') ? 'pass' : 'invalid';
};

const once = <Value>(produce: () => Promise<Value>): (() => Promise<Value>) => {
  let produced: Promise<Value> | undefined;
  return () => {
    produced ??= produce();
    return produced;
  };
};

/** Run the selected packets in dependency order and stop at the first one that does not pass. */
export const verifyPackets = async (
  location: VerifierLocation,
  pin: ReferencePin,
  { onCheck, onDiagnostic, record, requested }: VerifyRequest,
): Promise<VerifySummary> => {
  let register = await loadRegister(location.register);
  const identities = await identifyPackets(location, register, pin);
  const { repository } = location;
  const tree = once(() => materializeReference(pin, { repository }));
  const webTree = once(() => materializeWebReference(pin, { repository }));
  const verdicts: Record<string, string> = {};
  const command = ['bun run verification verify', ...requested].join(' ');
  for (const packet of selectPackets(register, requested)) {
    const receipt = await runPacket({
      checks: implementationOf(location, packet).checks,
      command,
      identities,
      onCheck,
      onDiagnostic,
      packet,
      pin,
      register,
      repository: location.repository,
      tree,
      webTree,
    });
    if (record) {
      await writeReceipt(location.register, packet, receipt);
      register = await loadRegister(location.register);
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
  return { outcome: worstOutcome(Object.values(verdicts)), packets: verdicts };
};
