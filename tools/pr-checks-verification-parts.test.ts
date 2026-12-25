import { describe, expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fixtureEnvironment } from './git-fixture.test-helper';
import { workflowJob, workflowScript, workflowShell } from './workflow-script.test-helper';

/**
 * The PR workflow runs the packets of the verification harness in parts, side by side. A packet that no part names
 * would never run, and nothing else would tell.
 */

const PACKETS = path.resolve(import.meta.dir, 'verification/register/packets');

const exitCodeWhen = async (parts: string): Promise<number> => {
  const child = Bun.spawn([...workflowShell(await workflowScript('verification-harness', 'parts'))], {
    env: fixtureEnvironment({ PARTS: parts }),
    stderr: 'ignore',
    stdout: 'ignore',
  });
  return await child.exited;
};

describe('the parts of the verification', () => {
  test('have every packet of the register, each in exactly one of them', async () => {
    const declared = (await readdir(PACKETS)).map((file) => path.basename(file, '.json'));
    const { strategy } = await workflowJob('verification-parts');
    const { matrix } = strategy as { readonly matrix: { readonly packets: readonly string[] } };
    // Another dimension runs a part more than once, and an exclusion leaves one out.
    expect(Object.keys(matrix)).toEqual(['packets']);
    expect(matrix.packets.flatMap((part) => part.split(' ')).sort()).toEqual(declared.sort());
  });

  test('are all required by the job that stands for them, which runs whatever became of them', async () => {
    const { if: condition, name, needs } = await workflowJob('verification-harness');
    const { if: conditionOfParts } = await workflowJob('verification-parts');
    expect(name).toBe('Verification Harness');
    expect(needs).toEqual(['changes', 'verification-parts']);
    expect(condition).toBe(`always() && ${conditionOfParts}`);
    expect(await exitCodeWhen('success')).toBe(0);
    for (const result of ['failure', 'cancelled', 'skipped', '']) {
      expect(await exitCodeWhen(result)).toBe(1);
    }
  });
});
