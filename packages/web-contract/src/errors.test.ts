import { describe, expect, test } from 'bun:test';
import { decodeOwned } from '@ai-usage/report-core/schema-boundary';
import { ORPCError, validateORPCError } from '@orpc/contract';
import * as Result from 'effect/Result';
import { isPublicErrorFamily, PublicError, publicErrorFamilies, publicErrorMap } from './errors';
import { standardValidate } from './test-fixtures/standard-schema';

const acceptsPublicError = (value: unknown): boolean => Result.isSuccess(decodeOwned(PublicError)(value));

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
      acceptsPublicError({
        message: 'The served report revision expired.',
        reason: 'revision-expired',
        tag: 'RevisionExpired',
      }),
    ).toBe(true);
    expect(
      acceptsPublicError({
        message: 'The served report revision expired.',
        privatePath: '/private/report.sqlite',
        tag: 'RevisionExpired',
      }),
    ).toBe(false);
  });

  test('rejects open-ended error tags and unsafe reasons', () => {
    expect(acceptsPublicError({ message: 'Raw exception.', tag: 'InternalServerError' })).toBe(false);
    expect(
      acceptsPublicError({
        message: 'Unavailable.',
        reason: '/home/user/.config/secret',
        tag: 'Unavailable',
      }),
    ).toBe(false);
    expect(isPublicErrorFamily('SkillsConflict')).toBe(true);
    expect(isPublicErrorFamily('RawException')).toBe(false);
  });
});

describe('the closed public error schemas', () => {
  test('PublicError accepts a family, a bounded message and a stable reason, nothing else', () => {
    const cases: readonly (readonly [unknown, boolean])[] = [
      [{ message: 'The served report revision expired.', reason: 'revision-expired', tag: 'RevisionExpired' }, true],
      [{ message: 'Unavailable.', tag: 'Unavailable' }, true],
      [{ message: 'Unavailable.', privatePath: '/private/report.sqlite', tag: 'Unavailable' }, false],
      [{ message: 'Raw exception.', tag: 'InternalServerError' }, false],
      [{ message: 'Unavailable.', reason: '/home/user/.config/secret', tag: 'Unavailable' }, false],
      [{ message: '', tag: 'Unavailable' }, false],
      [{ tag: 'Unavailable' }, false],
      [null, false],
    ];
    for (const [value, accepted] of cases) {
      expect(acceptsPublicError(value)).toBe(accepted);
    }
  });

  test('every family reads its data through the Effect schema and refuses an undeclared key', async () => {
    for (const definition of Object.values(publicErrorMap)) {
      expect(standardValidate(definition.data, { reason: 'engine-unavailable' })).toEqual({
        ok: true,
        value: { reason: 'engine-unavailable' },
      });
      expect(standardValidate(definition.data, { reason: 'engine-unavailable', zzExtra: 1 })).toEqual({
        ok: false,
        paths: ['zzExtra'],
      });
    }
    // What oRPC does with a defined error whose data the map refuses: it stops being a defined error.
    const map = { Unavailable: publicErrorMap.Unavailable };
    const accepted = await validateORPCError(
      map,
      new ORPCError('Unavailable', { data: { reason: 'engine-unavailable' }, defined: true }),
    );
    const refused = await validateORPCError(
      map,
      new ORPCError('Unavailable', { data: { reason: 'engine-unavailable', zzExtra: 1 }, defined: true }),
    );
    expect({ data: accepted.data, defined: accepted.defined }).toEqual({
      data: { reason: 'engine-unavailable' },
      defined: true,
    });
    expect(refused.defined).toBe(false);
  });
});
