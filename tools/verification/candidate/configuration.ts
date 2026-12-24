import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exportConfig } from '../../export-config';
import { errorMessage, VerificationRefusal } from '../refusal';
import { asData, asModule } from '../replay/installation';
import type { ProductTree } from '../sandbox/namespace';

/** The names of the file that configures an installation: as the reference runs it, and as a port reads it. */
const [MODULE, EXPORTED] = [asModule({}).file, asData({}).file];

/**
 * Configures the installation of a candidate as that of the reference is, with the program an owner runs to go from one
 * to the other. An installation belongs to its owner, so a build that brings a configuration is refused.
 */
export const configureLike = async (reference: ProductTree, candidate: string): Promise<void> => {
  const brought = [MODULE, EXPORTED].find((file) => existsSync(path.join(candidate, file)));
  if (brought !== undefined) {
    throw new VerificationRefusal(
      'candidate.brings-configuration',
      `The candidate brings ${brought}, which says what the owner of an installation wants and not what a build is.`,
    );
  }
  // The exporter writes beside the module it reads, and the reference is not written to.
  const installation = await mkdtemp(path.join(tmpdir(), 'verification-configuration-'));
  try {
    await copyFile(path.join(reference.directory, MODULE), path.join(installation, MODULE));
    await exportConfig({ AI_USAGE_ROOT_DIR: installation, HOME: installation });
    await copyFile(path.join(installation, EXPORTED), path.join(candidate, EXPORTED));
  } catch (error) {
    throw new VerificationRefusal(
      'candidate.not-configured',
      'The configuration of the reference could not be exported for the candidate.',
      { detail: errorMessage(error) },
    );
  } finally {
    await rm(installation, { force: true, recursive: true });
  }
};
