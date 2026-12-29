import { mkdir, readdir, readlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SKILL_OBSERVATION_OBSERVABLE_HARNESS_KEYS } from '@ai-usage/report-core/skill-observation-evidence';
import { importSkillObservations } from '@ai-usage/usage-store/testing';
import { runPromise } from 'effect/Effect';
import { LOCAL_MACHINE } from './report-fixture';

/** A library of Skills in the home of a person who uses Claude Code. */
export interface SkillLibrary {
  readonly directory: string;
  /** The file that a Skill has its text in. */
  readonly fileOf: (skill: string) => string;
  /** The Skills that Claude Code finds, each with the directory that its link leads to. */
  readonly linked: () => Promise<Readonly<Record<string, string>>>;
}

export const skillText = (name: string, purpose: string): string =>
  `---\nname: ${name}\ndescription: To ${purpose}\n---\n\n# To ${purpose}\n`;

export const makeSkillLibrary = async (
  home: string,
  purposes: Readonly<Record<string, string>>,
): Promise<SkillLibrary> => {
  const directory = path.join(home, 'library');
  const found = path.join(home, '.claude/skills');
  const fileOf = (skill: string): string => path.join(directory, 'skills', skill, 'SKILL.md');
  await mkdir(found, { recursive: true });
  for (const [skill, purpose] of Object.entries(purposes)) {
    await mkdir(path.dirname(fileOf(skill)), { recursive: true });
    await writeFile(fileOf(skill), skillText(skill, purpose));
  }
  const linked = async (): Promise<Readonly<Record<string, string>>> => {
    const names = (await readdir(found)).toSorted();
    return Object.fromEntries(
      await Promise.all(names.map(async (name) => [name, await readlink(path.join(found, name))] as const)),
    );
  };
  return { directory, fileOf, linked };
};

/** Stores that each producer has read every history of the machine, and found no use of a Skill. */
export const passProducers = async (dbPath: string, now: Date): Promise<void> => {
  const complete = { rejected: 0, truncated: false };
  for (const harnessKey of SKILL_OBSERVATION_OBSERVABLE_HARNESS_KEYS) {
    await runPromise(
      importSkillObservations({
        collection: { completeness: { exposure: complete, invocation: complete }, harnessKey },
        dbPath,
        importedAt: now,
        machineId: LOCAL_MACHINE.id,
        observations: [],
      }),
    );
  }
};
