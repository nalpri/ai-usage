import { describe, expect, test } from 'bun:test';
import { isPublicErrorFamily, publicErrorFamilies, publicErrorMap, publicErrorSchema } from './errors';
import { standardValidate } from './test-fixtures/standard-schema';

describe('closed public errors', () => {
  test('freezes every public family required by the operation inventory', () => {
    expect(publicErrorFamilies).toEqual([
      'Conflict',
      'EngineUnavailable',
      'Forbidden',
      'ForbiddenDemo',
      'IncompatibleStore',
      'InvalidInput',
      'RevisionExpired',
      'SkillsConflict',
      'Unavailable',
    ]);
    expect(Object.keys(publicErrorMap)).toEqual([...publicErrorFamilies]);
  });

  test('provides closed oRPC-compatible error data schemas without private fields', () => {
    for (const definition of Object.values(publicErrorMap)) {
      expect(standardValidate(definition.data, {}).ok).toBe(true);
      expect(standardValidate(definition.data, { reason: 'engine-unavailable' }).ok).toBe(true);
      expect(standardValidate(definition.data, { privatePath: '/private/store.sqlite' }).ok).toBe(false);
    }
  });

  test('accepts a bounded sanitized public error and rejects undeclared fields', () => {
    expect(
      standardValidate(publicErrorSchema, {
        message: 'The served report revision expired.',
        reason: 'revision-expired',
        tag: 'RevisionExpired',
      }).ok,
    ).toBe(true);
    expect(
      standardValidate(publicErrorSchema, {
        message: 'The served report revision expired.',
        privatePath: '/private/report.sqlite',
        tag: 'RevisionExpired',
      }).ok,
    ).toBe(false);
  });

  test('rejects open-ended error tags and unsafe reasons', () => {
    expect(
      standardValidate(publicErrorSchema, {
        message: 'Raw exception.',
        tag: 'InternalServerError',
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(publicErrorSchema, {
        message: 'Unavailable.',
        reason: '/home/user/.config/secret',
        tag: 'Unavailable',
      }).ok,
    ).toBe(false);
    expect(isPublicErrorFamily('SkillsConflict')).toBe(true);
    expect(isPublicErrorFamily('RawException')).toBe(false);
  });
});
