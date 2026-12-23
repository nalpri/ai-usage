import path from 'node:path';
import type { Check } from '../checks';
import type { PacketImplementation } from '../verify';

const VERIFIER_DIRECTORY = path.resolve(import.meta.dir, '..');

/** A packet names itself as the module its evidence rests on, so no registry entry can point elsewhere. */
export const definePacket = (moduleFile: string, checks: readonly Check[]): PacketImplementation => ({
  checks,
  module: path.relative(VERIFIER_DIRECTORY, moduleFile),
});
