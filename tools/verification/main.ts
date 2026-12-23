import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PACKETS } from './packets/registry';
import { collectInventory } from './reference/inventory';
import {
  assertInventoryRegistered,
  loadRegisteredInventory,
  REGISTERED_INVENTORY_PATH,
} from './reference/inventory-check';
import { materializeReference } from './reference/materialize';
import { loadReferencePin } from './reference/pin';
import { errorMessage, VerificationRefusal } from './refusal';
import type { CheckResult } from './register/records';
import { deriveStatuses, loadRegister } from './register/register';
import { identifyPackets, type Outcome, type VerifierLocation, verifyPackets } from './verify';

const REPOSITORY = path.resolve(import.meta.dir, '../..');
const LOCATION: VerifierLocation = {
  packets: PACKETS,
  register: path.join(import.meta.dir, 'register'),
  repository: REPOSITORY,
  verifier: import.meta.dir,
};

const USAGE = `Usage: bun run verification <operation>

  reference             materialize the pinned reference in the cache, or verify the copy already there
  inventory [--write]   compare the reference with the registered inventory; --write records it for review
  status                state of every packet, derived from its receipts and the current inputs
  verify [H<n>...]      run packets in dependency order, every one by default; --record files the receipts
`;

/** Zero means every requirement of the invoked scope passed. A refusal is not a product failure. */
const EXIT_CODES: Readonly<Record<Outcome, number>> = { fail: 1, invalid: 2, pass: 0 };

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
  await materializeReference(pin, { repository: REPOSITORY });
  print({
    bun: pin.toolchain.bun,
    commit: pin.commit,
    dependencySha256: pin.dependencySha256,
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

const runStatus = async (): Promise<Outcome> => {
  const pin = await loadReferencePin();
  const register = await loadRegister(LOCATION.register);
  const statuses = deriveStatuses(register, await identifyPackets(LOCATION, register, pin));
  const next = statuses.find(({ state }) => state !== 'passed');
  print({ next: next?.id ?? null, packets: statuses, reference: pin.commit });
  return statuses.every(({ state }) => state === 'passed') ? 'pass' : 'invalid';
};

const reportCheck = ({ durationMs, evidence, id, reason, verdict }: CheckResult): void => {
  report(`${verdict.padEnd(7)} ${id} (${reason}, ${durationMs} ms)`);
  if (verdict !== 'pass' && evidence !== undefined) {
    report(JSON.stringify(evidence, null, 2));
  }
};

const runVerify = async (requested: readonly string[], record: boolean): Promise<Outcome> => {
  const pin = await loadReferencePin();
  const { outcome, packets } = await verifyPackets(LOCATION, pin, {
    onCheck: reportCheck,
    onDiagnostic: report,
    record,
    requested,
  });
  print({ packets, recorded: record, reference: pin.commit, verdict: outcome });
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

const run = async (args: readonly string[]): Promise<Outcome> => {
  try {
    return await dispatch(args);
  } catch (error) {
    const { code, detail, message } =
      error instanceof VerificationRefusal
        ? error
        : { code: 'harness.unexpected-error', detail: errorMessage(error), message: 'The harness itself failed.' };
    if (detail !== undefined) {
      report(detail);
    }
    print({ code, message, verdict: 'invalid' });
    return 'invalid';
  }
};

if (import.meta.main) {
  const outcome = await run(process.argv.slice(2));
  process.exitCode = EXIT_CODES[outcome];
  // Explicit, once the output is written: a check given up at its deadline may still hold the process.
  process.stdout.write('', () => process.exit(EXIT_CODES[outcome]));
}
