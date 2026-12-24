import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { BUN } from '../replay/adapter';
import { asData, asModule } from '../replay/installation';
import { DEFAULT_LAYOUT, INNER } from '../sandbox/environment';
import type { ProductTree } from '../sandbox/namespace';
import { withSandbox } from '../sandbox/sandbox';

const READ_TIMEOUT_MS = 20_000;

/** The name of the file that configures an installation of the reference. It is a module, which only a sandbox runs. */
const { file: MODULE } = asModule({});

/** What the reference is configured to do where a scenario configures nothing. `root` must not exist yet. */
export const configurationOf = (reference: ProductTree, root: string): Promise<JsonValue> =>
  withSandbox({ root, tree: reference }, async (sandbox) => {
    const { ending, exitCode, stderr, stdout } = await sandbox.run({
      command: [...BUN, `${INNER.verifier}/read-configuration.ts`, path.posix.join(DEFAULT_LAYOUT.product, MODULE)],
      timeoutMs: READ_TIMEOUT_MS,
    });
    if (ending !== 'exited' || exitCode !== 0) {
      const message = 'The configuration of the reference could not be read.';
      throw new VerificationRefusal('candidate.not-configured', message, {
        detail: `${ending} ${exitCode}\n${stderr}`,
      });
    }
    return JSON.parse(stdout);
  });

/** What the exporter of the application names for editors in every checkout. It configures nothing. */
const FOR_EDITORS = { $schema: './crates/ai-usage-config/ai-usage.config.schema.json' };

/**
 * Configures the installation of a candidate, in the file that a port reads and as an owner exports it from a checkout.
 * An installation belongs to its owner, so a build that brings a configuration is refused.
 */
export const configure = async (candidate: string, configuration: JsonValue): Promise<void> => {
  const { content, file } = asData({ ...FOR_EDITORS, ...(configuration as Readonly<Record<string, JsonValue>>) });
  const brought = [MODULE, file].find((name) => existsSync(path.join(candidate, name)));
  if (brought !== undefined) {
    throw new VerificationRefusal(
      'candidate.brings-configuration',
      `The candidate brings ${brought}, which says what the owner of an installation wants and not what a build is.`,
    );
  }
  await writeFile(path.join(candidate, file), content, { flag: 'wx' });
};
