import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { MUTATIONS } from '../faults/mutations';
import { loadRegister } from '../register/register';
import { SCENARIOS } from '../scenarios/scenarios';
import { PACKETS } from './registry';

/** A scenario or a list of faults that moves from one packet to another could be left out of both, and all would pass. */

const CHECKS = Object.values(PACKETS).flatMap(({ checks }) => checks);

describe('the packets together', () => {
  test('are those that the register declares', async () => {
    const { packets } = await loadRegister(path.resolve(import.meta.dir, '../register'));
    expect(Object.keys(PACKETS)).toEqual(packets.map(({ id }) => id));
  });

  test('hold the reference to every scenario, each in one of them', () => {
    const names = CHECKS.map(({ id }) => id.slice(id.indexOf('.') + 1));
    const held = SCENARIOS.map(({ id }) => [id, names.filter((name) => name === id.replaceAll('.', '-')).length]);
    expect(held).toEqual(SCENARIOS.map(({ id }) => [id, 1]));
  });

  test('put in every deliberate fault, each in one of them', () => {
    const faults = CHECKS.flatMap((check) => check.faults ?? []);
    expect(faults.sort()).toEqual(MUTATIONS.map(({ id }) => id).sort());
  });
});
