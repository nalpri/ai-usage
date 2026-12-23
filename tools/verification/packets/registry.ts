import type { PacketImplementation } from '../verify';
import { h0Checks } from './h0';
import { h1Checks } from './h1';

/** Every packet with code behind it. A declared packet absent from here is refused, not skipped. */
export const PACKETS: Readonly<Record<string, PacketImplementation>> = {
  H0: { checks: h0Checks, module: 'packets/h0.ts' },
  H1: { checks: h1Checks, module: 'packets/h1.ts' },
};
