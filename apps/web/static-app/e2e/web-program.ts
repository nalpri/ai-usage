import path from 'node:path';

/**
 * The web server under test. It is the Rust one of the candidate. With `AI_USAGE_STATIC_E2E_APPLICATION=TypeScript`,
 * it is the application in use as `bun run build` made it, which holds the expectations about a page to both.
 */

const isCurrentApplication = (): boolean => {
  const application = process.env.AI_USAGE_STATIC_E2E_APPLICATION;
  if (application !== undefined && application !== 'TypeScript') {
    throw new Error('AI_USAGE_STATIC_E2E_APPLICATION is TypeScript, or is not set for the Rust candidate.');
  }
  return application === 'TypeScript';
};

/** The application in use makes its pages on its server, asks for the rest in another form, and has programs of its own. */
export const IS_CURRENT_APPLICATION = isCurrentApplication();

export const REPOSITORY_DIRECTORY = path.resolve(import.meta.dirname, '../../../..');

export const candidateDirectory = (): string => {
  const candidate = process.env.AI_USAGE_STATIC_E2E_CANDIDATE;
  if (candidate === undefined || !path.isAbsolute(candidate)) {
    throw new Error('AI_USAGE_STATIC_E2E_CANDIDATE names no candidate. Make one: bun run build:rust --out <directory>');
  }
  return candidate;
};

/** What starts the web server. It listens on the port that `PORT` names. */
export const webCommand = (): readonly [string, ...string[]] =>
  IS_CURRENT_APPLICATION
    ? [process.execPath, '--no-env-file', path.join(REPOSITORY_DIRECTORY, 'apps/web/start.mjs')]
    : [path.join(candidateDirectory(), 'bin/ai-usage-web')];
