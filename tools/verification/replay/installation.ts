import path from 'node:path';
import type { JsonValue } from '../digest';
import { INNER } from '../sandbox/environment';
import type { Fixture } from '../sandbox/fixture';

/** Where an implementation reads what its installation is configured to do, and how that is written there. */
export interface ConfigurationFile {
  readonly content: string;
  /** Below the directory of the installation. */
  readonly file: string;
}

/**
 * The reference runs its configuration: it is a module that exports it. The module parses it, because an object that
 * is written out as code has no key of its own named `__proto__`, and one that is parsed has.
 */
export const asModule = (configuration: JsonValue): ConfigurationFile => ({
  content: `export default JSON.parse(${JSON.stringify(JSON.stringify(configuration))});\n`,
  file: 'ai-usage.config.ts',
});

/** An implementation in another language reads the same as data. */
export const asData = (configuration: JsonValue): ConfigurationFile => ({
  content: `${JSON.stringify(configuration, null, 2)}\n`,
  file: 'ai-usage.config.json',
});

/**
 * The directory of a configured installation: the product itself is read-only. It is the same one for every
 * implementation, because what is stored of an imported file is computed from its whole path.
 */
export const INSTALLATION = path.posix.join(INNER.work, 'installation');

/** The file that configures an installation, relative to the working directory. */
export const configurationFiles = ({ content, file }: ConfigurationFile): Fixture['files'] => ({
  [path.posix.relative(INNER.work, path.posix.join(INSTALLATION, file))]: { content },
});
