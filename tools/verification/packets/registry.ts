import type { PacketImplementation } from '../verify';
import { h0 } from './h0';
import { h1 } from './h1';
import { h2 } from './h2';
import { h3 } from './h3';
import { h4 } from './h4';
import { h5 } from './h5';
import { h6 } from './h6';
import { h7 } from './h7';
import { h8 } from './h8';
import { h9 } from './h9';
import { h10 } from './h10';
import { h11 } from './h11';
import { h12 } from './h12';
import { h13 } from './h13';
import { h14 } from './h14';
import { h15 } from './h15';
import { h16 } from './h16';
import { h17 } from './h17';

/** Every packet with code behind it. A declared packet absent from here is refused, not skipped. */
export const PACKETS: Readonly<Record<string, PacketImplementation>> = {
  H0: h0,
  H1: h1,
  H2: h2,
  H3: h3,
  H4: h4,
  H5: h5,
  H6: h6,
  H7: h7,
  H8: h8,
  H9: h9,
  H10: h10,
  H11: h11,
  H12: h12,
  H13: h13,
  H14: h14,
  H15: h15,
  H16: h16,
  H17: h17,
};
