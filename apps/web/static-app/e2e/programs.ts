import path from 'node:path';

/** The programs under test: those of a candidate, which `bun run build:rust --out <directory>` makes. */

export const REPOSITORY_DIRECTORY = path.resolve(import.meta.dirname, '../../../..');

const directoryIn = (variable: string, options: string): string => {
  const directory = process.env[variable];
  if (directory === undefined || !path.isAbsolute(directory)) {
    throw new Error(`${variable} names no candidate. Make one: bun run build:rust ${options}--out <directory>`);
  }
  return directory;
};

/** As an operator gets it. */
export const candidateDirectory = (): string => directoryIn('AI_USAGE_STATIC_E2E_CANDIDATE', '');

/** The same programs, which take their clock from who starts them, and one more that writes the stores of the tests. */
export const verificationCandidateDirectory = (): string =>
  directoryIn('AI_USAGE_STATIC_E2E_VERIFICATION', '--verification ');
