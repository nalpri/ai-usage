import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Check, type CheckContext, runCheck } from './checks';
import { byCodeUnit, canonicalJson, digestJson } from './digest';
import type { ReferenceTree } from './reference/materialize';
import type { ReferencePin } from './reference/pin';
import { errorMessage, VerificationRefusal } from './refusal';
import type { CheckResult, PacketRecord, ReceiptIdentity, ReceiptRecord } from './register/records';
import { type CurrentIdentities, deriveStatuses, type Register, verdictOf } from './register/register';
import { destroyOpenNamespaces } from './sandbox/namespace';
import { removeTree } from './sandbox/world';

export interface PacketRun {
  readonly checks: readonly Check[];
  readonly command: string;
  readonly identities: CurrentIdentities;
  readonly onCheck?: (result: CheckResult) => void;
  /** Receives diagnostics for the terminal. They never enter the receipt. */
  readonly onDiagnostic?: (detail: string) => void;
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

export const executeCheck = async (
  check: Check,
  context: Omit<CheckContext, 'temporaryDirectory'>,
  onDiagnostic?: (detail: string) => void,
) => {
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-verification-'));
  const startedAt = performance.now();
  const { approvedDifferences = [], ...report } = await runCheck(
    check,
    { ...context, temporaryDirectory },
    onDiagnostic,
  );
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
      return { approvedDifferences, result: unclean };
    }
  }
  return { approvedDifferences, result };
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
  const { checks, identities, packet, register } = run;
  assertChecksMatch(packet, checks);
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
  const startedAt = new Date().toISOString();
  const results: CheckResult[] = [];
  const approvals = new Set<string>();
  for (const check of checks) {
    const { approvedDifferences, result } = await executeCheck(check, { ...run, identity }, run.onDiagnostic);
    results.push(result);
    for (const approved of approvedDifferences) {
      approvals.add(approved);
    }
    run.onCheck?.(result);
  }
  const verdict = verdictOf(results);
  const prerequisites = packet.prerequisites.map((id) => [id, digestJson(register.receipts.get(id)?.at(-1))]);
  return {
    attempt: (register.receipts.get(packet.id)?.length ?? 0) + 1,
    decision: {
      approvedDifferences: [...approvals].sort(byCodeUnit),
      nextAction: nextActionFor(verdict, register, packet),
      reason: results.find(({ verdict: outcome }) => outcome !== 'pass')?.reason ?? 'all-checks-passed',
      verdict,
    },
    execution: {
      checks: results,
      command: run.command,
      endedAt: new Date().toISOString(),
      resumedChecks: [],
      startedAt,
    },
    identity,
    packet: packet.id,
    prerequisites: Object.fromEntries(prerequisites) as Record<string, string>,
    version: 1,
  };
};
