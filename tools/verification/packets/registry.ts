import type { PacketImplementation } from '../verify';
import { h0Checks } from './h0';

/** Every packet with code behind it. A declared packet absent from here is refused, not skipped. */
export const PACKETS: Readonly<Record<string, PacketImplementation>> = {
  H0: { checks: h0Checks, module: 'packets/h0.ts' },
};
