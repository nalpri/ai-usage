/**
 * Inputs of the session detail request characterization table (plan 148, packet C2); the recorded
 * outcomes live in `session-detail-request.characterization.test.ts`.
 */
import {
  type CharacterizationCase,
  casesFor,
  pairedFaults,
  singleFaults,
} from './parser-characterization.test-fixture';
import {
  parseSessionDetailRequest,
  type SessionDetailRequest,
  sessionDetailRequestFingerprint,
} from './session-detail-request';

const valid = { revision: 'rev-1', rowId: 'session-row-v1:0123456789abcdef' };

const inputs = (): (readonly [string, unknown])[] => [
  ['valid', valid],
  ['keys in another order', { rowId: valid.rowId, revision: valid.revision }],
  ['revision at its bound', { ...valid, revision: `r${'a'.repeat(159)}` }],
  ['revision over its bound', { ...valid, revision: `r${'a'.repeat(160)}` }],
  ['revision with a leading dot', { ...valid, revision: '.rev' }],
  ['rowId at its bound', { ...valid, rowId: 'a'.repeat(512) }],
  ['rowId over its bound', { ...valid, rowId: 'a'.repeat(513) }],
  ['rowId of two-byte characters at the bound', { ...valid, rowId: 'é'.repeat(512) }],
  ['rowId of astral characters at the UTF-16 bound', { ...valid, rowId: '😀'.repeat(256) }],
  ['rowId of astral characters one unit over', { ...valid, rowId: `${'😀'.repeat(256)}a` }],
  ['rowId padded', { ...valid, rowId: ' row ' }],
  ['a bad revision and a bad rowId', { revision: '', rowId: '' }],
  ['an unknown key and a bad revision', { ...valid, extra: 1, revision: '' }],
  ['a class instance', Object.assign(Object.create({ inherited: 1 }), valid)],
  ['an array', []],
  ['a string', 'request'],
  ['undefined', undefined],
  ...singleFaults('request', valid),
  ...pairedFaults('request', valid),
];

export const sessionDetailRequestCharacterizationCases = (): CharacterizationCase[] => [
  ...casesFor('parseSessionDetailRequest', parseSessionDetailRequest, inputs()),
  ...casesFor(
    'sessionDetailRequestFingerprint',
    (input) => sessionDetailRequestFingerprint(input as SessionDetailRequest),
    inputs(),
  ),
];

/** The request inputs, for the contract parity test (plan 148, packet C2 step 4). */
export const sessionDetailRequestContractInputs = inputs;
