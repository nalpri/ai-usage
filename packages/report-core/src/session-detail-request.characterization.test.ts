/**
 * Characterization of the session detail request parsers, recorded on 0833f005, before their conversion to Effect Schema
 * (plan 148, packet C2). Each case (inputs in `session-detail-request.characterization.test-fixture.ts`) is accepted with a digest of its exact
 * output (key order, `undefined` keys, holes and `-0` included) or refused with its thrown class and exact
 * message. The table must pass unchanged on the converted parsers: a changed line is a changed answer.
 */
import { describe, expect, test } from 'bun:test';
import { outcomesOf } from './parser-characterization.test-fixture';
import { sessionDetailRequestCharacterizationCases } from './session-detail-request.characterization.test-fixture';

// recorded on 0833f005, 2026-12-07
const SESSION_DETAIL_REQUEST_OUTCOMES: Readonly<Record<string, string>> = {
  'parseSessionDetailRequest | valid': 'accepted 7033676d2ad48882b31da48a',
  'parseSessionDetailRequest | keys in another order': 'accepted 7033676d2ad48882b31da48a',
  'parseSessionDetailRequest | revision at its bound': 'accepted 409b3c3e9c50ab8a113d3f42',
  'parseSessionDetailRequest | revision over its bound':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | revision with a leading dot':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | rowId at its bound': 'accepted 680aba785c2f2265197395bc',
  'parseSessionDetailRequest | rowId over its bound':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | rowId of two-byte characters at the bound': 'accepted 1b41996d17490221166141ec',
  'parseSessionDetailRequest | rowId of astral characters at the UTF-16 bound': 'accepted 4b4944bf1cc2fcae36843eaf',
  'parseSessionDetailRequest | rowId of astral characters one unit over':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | rowId padded': 'accepted e2462bfc2618deccfb3b4cc4',
  'parseSessionDetailRequest | a bad revision and a bad rowId':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | an unknown key and a bad revision':
    'refused SessionDetailValidationError: Session detail request contains unknown fields',
  'parseSessionDetailRequest | a class instance': 'accepted 7033676d2ad48882b31da48a',
  'parseSessionDetailRequest | an array':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | a string':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | undefined':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = null':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = undefined':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = true':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = 0':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = -0':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = -1':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = 1.5':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = NaN':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = Infinity':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = the empty string':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = "x"':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = " padded "':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = an empty array':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'parseSessionDetailRequest | request: (root) = an empty object':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: (root) + unknown key':
    'refused SessionDetailValidationError: Session detail request contains unknown fields',
  'parseSessionDetailRequest | request: (root) + own __proto__ key':
    'refused SessionDetailValidationError: Session detail request contains unknown fields',
  'parseSessionDetailRequest | request: revision = null':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = undefined':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = true':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = 0':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = -0':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = -1':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = 1.5':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = NaN':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = Infinity':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = MAX_SAFE_INTEGER + 1':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = the empty string':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = "x"': 'accepted 0cc504a03d810b18a5a7c829',
  'parseSessionDetailRequest | request: revision = " padded "':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = an empty array':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision = an empty object':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: revision removed':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'parseSessionDetailRequest | request: rowId = null':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = undefined':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = true':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = 0':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = -0':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = -1':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = 1.5':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = NaN':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = Infinity':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = the empty string':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = "x"': 'accepted 81035f7d04b079a5317bc8f3',
  'parseSessionDetailRequest | request: rowId = " padded "': 'accepted 5381823a8f89c95cfc93db33',
  'parseSessionDetailRequest | request: rowId = an empty array':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId = an empty object':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: rowId removed':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'parseSessionDetailRequest | request: revision = null and rowId = null':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | valid': 'accepted aaea2430f409a39b260e45aa',
  'sessionDetailRequestFingerprint | keys in another order': 'accepted aaea2430f409a39b260e45aa',
  'sessionDetailRequestFingerprint | revision at its bound': 'accepted aaea2430f409a39b260e45aa',
  'sessionDetailRequestFingerprint | revision over its bound':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | revision with a leading dot':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | rowId at its bound': 'accepted 0be856ad642eda5104168197',
  'sessionDetailRequestFingerprint | rowId over its bound':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | rowId of two-byte characters at the bound': 'accepted 9835623991af8f005f9c6095',
  'sessionDetailRequestFingerprint | rowId of astral characters at the UTF-16 bound':
    'accepted 80171ba7bf633ccac75138e9',
  'sessionDetailRequestFingerprint | rowId of astral characters one unit over':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | rowId padded': 'accepted e78bc335866541b9772fa0f9',
  'sessionDetailRequestFingerprint | a bad revision and a bad rowId':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | an unknown key and a bad revision':
    'refused SessionDetailValidationError: Session detail request contains unknown fields',
  'sessionDetailRequestFingerprint | a class instance': 'accepted aaea2430f409a39b260e45aa',
  'sessionDetailRequestFingerprint | an array':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | a string':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | undefined':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = null':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = undefined':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = true':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = 0':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = -0':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = -1':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = 1.5':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = NaN':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = Infinity':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = the empty string':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = "x"':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = " padded "':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = an empty array':
    'refused SessionDetailValidationError: Session detail request must be an object',
  'sessionDetailRequestFingerprint | request: (root) = an empty object':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: (root) + unknown key':
    'refused SessionDetailValidationError: Session detail request contains unknown fields',
  'sessionDetailRequestFingerprint | request: (root) + own __proto__ key':
    'refused SessionDetailValidationError: Session detail request contains unknown fields',
  'sessionDetailRequestFingerprint | request: revision = null':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = undefined':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = true':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = 0':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = -0':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = -1':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = 1.5':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = NaN':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = Infinity':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = MAX_SAFE_INTEGER + 1':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = the empty string':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = "x"': 'accepted aaea2430f409a39b260e45aa',
  'sessionDetailRequestFingerprint | request: revision = " padded "':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = an empty array':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision = an empty object':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: revision removed':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
  'sessionDetailRequestFingerprint | request: rowId = null':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = undefined':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = true':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = 0':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = -0':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = -1':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = 1.5':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = NaN':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = Infinity':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = the empty string':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = "x"': 'accepted 386a0d20c1db9d01916e8ecc',
  'sessionDetailRequestFingerprint | request: rowId = " padded "': 'accepted 598c4ecbdca2a79107ba1499',
  'sessionDetailRequestFingerprint | request: rowId = an empty array':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId = an empty object':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: rowId removed':
    'refused SessionDetailValidationError: Session detail request.rowId must be a non-empty bounded string',
  'sessionDetailRequestFingerprint | request: revision = null and rowId = null':
    'refused Error: Session detail request.revision must be a canonical opaque identifier',
};

describe('session detail request parsers (characterization recorded on 0833f005)', () => {
  test('every case keeps its recorded outcome, class and message', () => {
    expect(outcomesOf(sessionDetailRequestCharacterizationCases())).toStrictEqual(SESSION_DETAIL_REQUEST_OUTCOMES);
  });
});
