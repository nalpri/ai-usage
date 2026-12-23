import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Check, type CheckContext, runCheck } from './checks';
import { byCodeUnit, canonicalJson, digestJson } from './digest';
import type { ReferenceTree } from './reference/materialize';
import type { ReferencePin } from './reference/pin';
import { errorMessage, VerificationRefusal } from './refusal';
import { CHECK_DIRECTORY_PREFIX, type Current } from './register/journal';
import type { CheckResult, PacketRecord, ReceiptIdentity, ReceiptRecord } from './register/records';
import { type CurrentIdentities, deriveStatuses, type Register, verdictOf } from './register/register';
import { destroyOpenNamespaces } from './sandbox/namespace';
import { removeTree } from './sandbox/world';

export interface PacketRun {
  readonly checks: readonly Check[];
  readonly command: string;
  readonly identities: CurrentIdentities;
  /** What a run that was interrupted found out before. It holds for the same identity and prerequisites. */
  readonly interrupted: Current | null;
  readonly onCheck?: (result: CheckResult) => void;
  /** Receives diagnostics for the terminal. They never enter the receipt. */
  readonly onDiagnostic?: (detail: string) => void;
  /** Called before and after each check, so that a run that is killed can go on from there. */
  readonly onProgress?: (progress: Current) => Promise<void>;
  readonly packet: PacketRecord;
  readonly pin: ReferencePin;
  readonly register: Register;
  readonly repository: string;
  readonly tree: () => Promise<ReferenceTree>;
  readonly webTree: () => Promise<ReferenceTree>;
}

/** The code must implement exactly what the packet declares: an omitted check is a hole, not a pass. */
export const assertChecksMatch = (packet: PacketRecord, checks: readonly Check[]): void => {
  const implemented = checks.map(({ id }) => id).sort(byCodeUnit);
  const declared = [...packet.checks].sort(byCodeUnit);
  if (canonicalJson(implemented) !== canonicalJson(declared)) {
    const omitted = declared.find((id) => !implemented.includes(id));
    const undeclared = implemented.find((id) => !declared.includes(id));
    throw new VerificationRefusal(
      'register.checks-mismatch',
      `Packet ${packet.id}: ${omitted === undefined ? `check ${undeclared} is undeclared` : `check ${omitted} is not implemented`}.`,
    );
  }
};

/** Named before it is made, so that a run can say where it is about to work and never leaves what nobody knows of. */
export const nameCheckDirectory = (): string => path.join(tmpdir(), `${CHECK_DIRECTORY_PREFIX}${randomUUID()}`);

/** Runs one check in a directory that is made for it and removed with everything the check left. */
export const executeCheck = async (check: Check, context: CheckContext, onDiagnostic?: (detail: string) => void) => {
  const { temporaryDirectory } = context;
  await mkdir(temporaryDirectory, { mode: 0o700 });
  const startedAt = performance.now();
  const report = await runCheck(check, context, onDiagnostic);
  const durationMs = Math.round(performance.now() - startedAt);
  const result: CheckResult = { ...report, durationMs, id: check.id, kind: check.kind };
  try {
    await destroyOpenNamespaces();
    await removeTree(temporaryDirectory);
  } catch (error) {
    onDiagnostic?.(errorMessage(error));
    // A pass that left files behind is no pass. Any other verdict already says something more precise.
    if (report.verdict === 'pass') {
      const unclean: CheckResult = {
        durationMs,
        id: check.id,
        kind: check.kind,
        reason: 'harness.files-left',
        verdict: 'invalid',
      };
      return unclean;
    }
  }
  return result;
};

const nextActionFor = (verdict: CheckResult['verdict'], register: Register, packet: PacketRecord): string => {
  if (verdict !== 'pass') {
    return `Diagnose ${packet.id}: ${packet.stopCondition}`;
  }
  const following = register.packets.filter(({ prerequisites }) => prerequisites.includes(packet.id));
  return following.length === 0
    ? 'Stop for the handoff. No port packet starts without its own mandate.'
    : `Continue with ${following.map(({ id }) => id).join(', ')} once every prerequisite holds.`;
};

/** Run one packet whose prerequisites hold and return its receipt. The caller decides whether to file it. */
export const runPacket = async (run: PacketRun): Promise<ReceiptRecord> => {
  const { checks, identities, interrupted, packet, register } = run;
  const identity: ReceiptIdentity | undefined = identities.get(packet.id);
  if (identity === undefined) {
    throw new VerificationRefusal('register.no-identity', `Packet ${packet.id} has no current identity.`);
  }
  const state = deriveStatuses(register, identities).find(({ id }) => id === packet.id)?.state;
  if (state === 'pending') {
    throw new VerificationRefusal('register.prerequisite-not-passed', `A prerequisite of ${packet.id} does not hold.`);
  }
  if (state === 'blocked') {
    throw new VerificationRefusal(
      'register.attempts-exhausted',
      `Packet ${packet.id} is blocked: its attempts are spent.`,
    );
  }
  const startedAt = interrupted?.startedAt ?? new Date().toISOString();
  const prerequisites = Object.fromEntries(
    packet.prerequisites.map((id) => [id, digestJson(register.receipts.get(id)?.at(-1))]),
  );
  // All of them, a failure included: what was found out before an interruption is not asked again.
  const results: CheckResult[] = [...(interrupted?.checks ?? [])];
  const resumedChecks = results.map(({ id }) => id);
  const progress = (temporaryDirectory: string | null) =>
    run.onProgress?.({ checks: results, identity, packet: packet.id, prerequisites, startedAt, temporaryDirectory });
  for (const check of checks.filter(({ id }) => !resumedChecks.includes(id))) {
    const temporaryDirectory = nameCheckDirectory();
    await progress(temporaryDirectory);
    const result = await executeCheck(check, { ...run, identity, temporaryDirectory }, run.onDiagnostic);
    results.push(result);
    // Kept before it is told, so that nothing anybody saw is lost.
    await progress(null);
    run.onCheck?.(result);
  }
  const verdict = verdictOf(results);
  return {
    attempt: (register.receipts.get(packet.id)?.length ?? 0) + 1,
    decision: {
      approvedDifferences: [],
      nextAction: nextActionFor(verdict, register, packet),
      reason: results.find(({ verdict: outcome }) => outcome !== 'pass')?.reason ?? 'all-checks-passed',
      verdict,
    },
    execution: {
      checks: results,
      command: run.command,
      endedAt: new Date().toISOString(),
      resumedChecks,
      startedAt,
    },
    identity,
    packet: packet.id,
    prerequisites,
    version: 1,
  };
};
