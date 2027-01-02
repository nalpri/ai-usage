import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { verificationCandidateDirectory } from './programs';

/**
 * The stores of the tests are written by the functions that the engine writes its own with. `ai-usage-seams` calls them,
 * which is a program that only a verification candidate has.
 */

/** One thing to write, as `ai-usage-seams write-store` takes it. It refuses a step, or a member of one, that it does not know. */
export interface Step {
  readonly step: string;
  readonly [member: string]: unknown;
}

/** What the function of a step answered. */
export type Answer = Readonly<Record<string, unknown>>;

/** Writes the steps one after the other, and fails when the store refuses one. */
export type Store = (steps: readonly Step[]) => Promise<readonly Answer[]>;

/** The store in this file. It is made when it is not there. The environment is the one of the engine that reads it. */
export const storeAt =
  (dbPath: string, environment: Readonly<Record<string, string>>): Store =>
  async (steps) => {
    await mkdir(path.dirname(dbPath), { mode: 0o700, recursive: true });
    const program = Bun.spawn([path.join(verificationCandidateDirectory(), 'bin/ai-usage-seams'), 'write-store'], {
      env: { ...environment },
      stderr: 'inherit',
      stdin: Buffer.from(JSON.stringify({ dbPath, steps })),
      stdout: 'pipe',
    });
    const [said, code] = await Promise.all([new Response(program.stdout).text(), program.exited]);
    if (code !== 0) {
      throw new Error(`The store could not be written: ${code}.`);
    }
    const { answers, failure, step }: { answers?: readonly Answer[]; failure?: string; step?: number } =
      JSON.parse(said);
    if (answers === undefined) {
      throw new Error(`The store refused step ${step}: ${failure}`);
    }
    return answers;
  };
