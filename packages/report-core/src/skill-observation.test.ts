import { describe, expect, test } from 'bun:test';
import { parseSkillObservation } from './skill-observation';

describe('parseSkillObservation', () => {
  test('returns trimmed texts, a normalized instant and null for an absent nullable field', () => {
    expect(
      parseSkillObservation({
        harnessKey: ' claude ',
        observationKey: 'toolu_1\n',
        observedAt: '2026-10-22T12:05:00+02:00',
        projectPath: undefined,
        sessionId: '\tsession-1',
        skillName: '  review  ',
        tier: 'inferred',
      }),
    ).toStrictEqual({
      argsPresent: null,
      harnessKey: 'claude',
      observationKey: 'toolu_1',
      observedAt: '2026-10-22T10:05:00.000Z',
      projectPath: null,
      resolvedPath: null,
      sessionId: 'session-1',
      skillName: 'review',
      success: null,
      tier: 'inferred',
    });
  });

  test('refuses an unknown key and an unknown tier', () => {
    const stored = {
      harnessKey: 'claude',
      observationKey: 'toolu_1',
      observedAt: '2026-10-22T10:05:00.000Z',
      sessionId: 'session-1',
      skillName: 'review',
      tier: 'declared',
    };
    expect(parseSkillObservation(stored)).not.toBeNull();
    expect(parseSkillObservation({ ...stored, arguments: 'x' })).toBeNull();
    expect(parseSkillObservation({ ...stored, tier: 'offered' })).toBeNull();
  });
});
