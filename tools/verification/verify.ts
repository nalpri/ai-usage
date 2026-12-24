import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Check, Diagnose, Rejection } from './checks';
import { digestJson, sha256 } from './digest';
import { withLease } from './lease';
import { materializeReference } from './reference/materialize';
import { hostPlatform, type ReferencePin } from './reference/pin';
import { materializeWebReference } from './reference/web-build';
import { VerificationRefusal } from './refusal';
import { digestVerifier } from './register/closure';
import {
  assertOwnNotes,
  endJournal,
  isLatest,
  resumeJournal,
  saveJournal,
  withFinished,
  withProgress,
} from './register/journal';
import type { CheckResult, PacketRecord, ReceiptIdentity, ReceiptRecord } from './register/records';
import { type CurrentIdentities, loadRegister, type Register, writeReceipt } from './register/register';
import { assertChecksMatch, runPacket } from './run-packet';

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
  /** Leaves out the checks that take long or depend on real time. What it finds is no receipt. */
  readonly isFast: boolean;
  /**
   * Runs the packets asked for and none that they rest on. Somebody else verifies those at the same time, so that this
   * run proves something only together with the others. What it finds is no receipt either.
   */
  readonly isPart: boolean;
  readonly onCheck: (result: CheckResult) => void;
  readonly onDiagnostic: Diagnose;
  /** What an interrupted run left and why it is not taken over. */
  readonly onRejected: (rejection: Rejection) => void;
  readonly record: boolean;
  /** Packet ids, or none for all of them. */
  readonly requested: readonly string[];
}

export interface VerifySummary {
  /** Checks that a fast run did not do. */
  readonly leftOut: readonly string[];
  readonly outcome: Outcome;
  readonly packets: Readonly<Record<string, string>>;
  /** Packets that those of a part rest on and that this run did not do. */
  readonly restsOn: readonly string[];
  /** Checks that an interrupted run had done. */
  readonly resumed: readonly string[];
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

const packetNamed = ({ packets }: Register, id: string): PacketRecord => {
  const packet = packets.find((candidate) => candidate.id === id);
  if (packet === undefined) {
    throw new VerificationRefusal('register.unknown-packet', `No packet ${id} is declared.`);
  }
  return packet;
};

/** A register with the packets asked for only. They rest on each other as before, and on none that is not there. */
const partOf = (register: Register, requested: readonly string[]): Register => {
  const named = new Set(requested.map((id) => packetNamed(register, id).id));
  const packets = register.packets
    .filter(({ id }) => named.has(id))
    .map((packet) => ({ ...packet, prerequisites: packet.prerequisites.filter((id) => named.has(id)) }));
  return { ...register, packets };
};

/** What the packets of a part rest on and the part does not have. */
const missingFrom = (whole: Register, { packets }: Register): string[] => {
  const present = new Set(packets.map(({ id }) => id));
  const needed = new Set(
    whole.packets.filter(({ id }) => present.has(id)).flatMap(({ prerequisites }) => prerequisites),
  );
  return [...needed].filter((id) => !present.has(id));
};

/** The packets asked for and what they rest on, in register order. */
const selectPackets = (register: Register, requested: readonly string[]): readonly PacketRecord[] => {
  if (requested.length === 0) {
    return register.packets;
  }
  const selected = new Set<string>();
  const include = (id: string): void => {
    selected.add(id);
    packetNamed(register, id).prerequisites.forEach(include);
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

/** The checks of a packet that this run does. The code must have them all, whichever they are. */
const selectChecks = (location: VerifierLocation, packet: PacketRecord, isFast: boolean) => {
  const { checks } = implementationOf(location, packet);
  assertChecksMatch(packet, checks);
  const selected = checks.filter(({ isLeftOutOfFastRun }) => !(isFast && isLeftOutOfFastRun === true));
  if (selected.length === 0) {
    throw new VerificationRefusal('register.nothing-fast', `A fast run would say nothing of packet ${packet.id}.`);
  }
  return { leftOut: checks.filter((check) => !selected.includes(check)).map(({ id }) => id), selected };
};

const commandOf = ({ isFast, isPart, record, requested }: VerifyRequest): string =>
  [
    'bun run verification verify',
    ...(isFast ? ['--fast'] : []),
    ...(isPart ? ['--part'] : []),
    ...(record ? ['--record'] : []),
    ...requested,
  ].join(' ');

const withReceipt = (register: Register, receipt: ReceiptRecord): Register => {
  const filed = register.receipts.get(receipt.packet) ?? [];
  const receipts = new Map(register.receipts).set(receipt.packet, [...filed.slice(0, receipt.attempt - 1), receipt]);
  return { ...register, receipts };
};

/**
 * Files a receipt unless the run that produced it had done so before it was interrupted. Another one in its place was
 * filed by somebody else in the meantime, and then this one is not recorded.
 */
const fileReceipt = async (directory: string, packet: PacketRecord, receipt: ReceiptRecord): Promise<void> => {
  const isFiled = isLatest(receipt, await loadRegister(directory));
  if (isFiled === undefined) {
    await writeReceipt(directory, packet, receipt);
  } else if (!isFiled) {
    throw new VerificationRefusal(
      'register.receipt-superseded',
      `Another receipt of ${packet.id} was filed meanwhile.`,
    );
  }
};

/**
 * Run the selected packets in dependency order and stop at the first one that does not pass. A run that was
 * interrupted goes on where it was, as long as nothing moved that its evidence rests on.
 */
const verifyHeldRegister = async (
  location: VerifierLocation,
  pin: ReferencePin,
  request: VerifyRequest,
): Promise<VerifySummary> => {
  const { isFast, isPart, onCheck, onDiagnostic, onRejected, record, requested } = request;
  const { register: directory, repository } = location;
  const command = commandOf(request);
  await assertOwnNotes(directory, repository);
  const whole = await loadRegister(directory);
  let register = isPart ? partOf(whole, requested) : whole;
  const identities = await identifyPackets(location, register, pin);
  const resumption = await resumeJournal(directory, command, { identities, register });
  resumption.rejections.forEach(onRejected);
  let { journal } = resumption;
  const tree = once(() => materializeReference(pin, { repository }));
  const webTree = once(() => materializeWebReference(pin, { repository }));
  const verdicts: Record<string, string> = {};
  const summary = { leftOut: [] as string[], restsOn: missingFrom(whole, register), resumed: [] as string[] };
  for (const packet of selectPackets(register, requested)) {
    const { leftOut, selected } = selectChecks(location, packet, isFast);
    summary.leftOut.push(...leftOut);
    const finished = journal.finished.find(({ packet: id }) => id === packet.id);
    const interrupted = journal.unfinished.find(({ packet: id }) => id === packet.id) ?? null;
    summary.resumed.push(...(finished?.execution.checks ?? interrupted?.checks ?? []).map(({ id }) => id));
    const receipt =
      finished ??
      (await runPacket({
        checks: selected,
        command,
        identities,
        interrupted,
        onCheck,
        onDiagnostic,
        onProgress: async (progress) => {
          journal = withProgress(journal, progress);
          await saveJournal(directory, journal);
        },
        packet,
        pin,
        register,
        repository,
        tree,
        webTree,
      }));
    if (finished === undefined) {
      journal = withFinished(journal, receipt);
      await saveJournal(directory, journal);
    }
    if (record) {
      await fileReceipt(directory, packet, receipt);
    }
    register = withReceipt(register, receipt);
    verdicts[packet.id] = receipt.decision.verdict;
    if (receipt.decision.verdict !== 'pass') {
      break;
    }
  }
  const failed = Object.keys(verdicts).find((id) => verdicts[id] !== 'pass');
  await endJournal(directory, journal, failed);
  return { ...summary, outcome: worstOutcome(Object.values(verdicts)), packets: verdicts };
};

/** One run at a time for one register: two would each take the other for an interrupted one. */
export const verifyPackets = async (
  location: VerifierLocation,
  pin: ReferencePin,
  request: VerifyRequest,
): Promise<VerifySummary> => {
  if (request.isFast && request.record) {
    throw new VerificationRefusal('register.partial-run', 'A fast run leaves checks out, so it is no receipt.');
  }
  if (request.isPart && request.record) {
    throw new VerificationRefusal('register.partial-run', 'A part does not run what it rests on, so it is no receipt.');
  }
  if (request.isPart && request.requested.length === 0) {
    throw new VerificationRefusal('register.unnamed-part', 'Name the packets that the part is made of.');
  }
  return await withLease(location.register, 'register.busy', () => verifyHeldRegister(location, pin, request));
};
