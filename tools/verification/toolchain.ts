import path from 'node:path';
import { VerificationRefusal } from './refusal';
import { hostToolEnvironment, runCommand } from './run-command';

export const PINNED_BUN_VARIABLE = 'AI_USAGE_VERIFICATION_BUN';

/**
 * The Bun binary that runs the reference. A different release is a different reference, so the version must
 * equal the pin: either this process already runs it, or `AI_USAGE_VERIFICATION_BUN` names it.
 */
export const resolvePinnedBun = async (version: string): Promise<string> => {
  const configured = process.env[PINNED_BUN_VARIABLE];
  if (configured === undefined || configured === '') {
    if (Bun.version === version) {
      return process.execPath;
    }
    throw new VerificationRefusal(
      'toolchain.version-mismatch',
      `The reference is pinned to Bun ${version}; this process runs ${Bun.version}. Set ${PINNED_BUN_VARIABLE} to the pinned binary.`,
    );
  }
  if (!path.isAbsolute(configured)) {
    throw new VerificationRefusal('toolchain.invalid-path', `${PINNED_BUN_VARIABLE} must be an absolute path.`);
  }
  const { exitCode, stdout } = await runCommand([configured, '--version'], {
    cwd: '/',
    env: hostToolEnvironment(),
    timeoutMs: 10_000,
  }).catch(() => ({ exitCode: 127, stdout: '' }));
  if (exitCode !== 0 || stdout.trim() !== version) {
    throw new VerificationRefusal(
      'toolchain.version-mismatch',
      `${PINNED_BUN_VARIABLE} does not run the pinned Bun ${version}.`,
      { detail: `It answered ${JSON.stringify(stdout.trim())}.` },
    );
  }
  return configured;
};
