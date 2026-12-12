import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Schema } from 'effect';
import { logEnvironmentReader } from './log-environment';

const WORKSPACE_NAME = 'ai-usage';

const readLogDirectoryOverride = logEnvironmentReader(
  'AI_USAGE_LOG_DIR',
  Schema.String.check(Schema.makeFilter((value: string) => path.isAbsolute(value), { expected: 'an absolute path' })),
  'an absolute path',
);

const packageJsonAt = async (directory: string): Promise<{ name?: string } | null> => {
  try {
    const text = await readFile(path.join(directory, 'package.json'), 'utf8');
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const name = Object.getOwnPropertyDescriptor(parsed, 'name')?.value;
    return typeof name === 'string' ? { name } : {};
  } catch {
    return null;
  }
};

/**
 * An absolute `AI_USAGE_LOG_DIR` as given; unset, `logs/` of the enclosing `ai-usage` workspace, else
 * `null`. Any other value rejects with `LogEnvironmentError`.
 */
export const resolveWideEventLogDirectory = async (
  env: NodeJS.ProcessEnv = process.env,
  startDirectory: string = path.dirname(fileURLToPath(import.meta.url)),
): Promise<string | null> => {
  const override = readLogDirectoryOverride(env);
  if (override !== undefined) {
    return override;
  }

  let current = path.resolve(startDirectory);
  for (;;) {
    const packageJson = await packageJsonAt(current);
    if (packageJson?.name === WORKSPACE_NAME) {
      return path.join(current, 'logs');
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return null;
};
