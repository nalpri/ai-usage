import { describe, expect, test } from 'bun:test';
import {
  formatUsageEngineStartupDiagnostic,
  parseUsageEngineStartupDiagnostic,
  USAGE_ENGINE_STARTUP_DIAGNOSTIC_MAX_LENGTH,
  type UsageEngineStartupDiagnosticFields,
  usageEngineStartupDiagnosticFieldsText,
  usageEngineStartupFailureKinds,
} from './startup-diagnostic';

describe('usage engine startup diagnostic line', () => {
  test('formats the closed line the engine has always written', () => {
    expect(formatUsageEngineStartupDiagnostic({ kind: 'startup-failure', reason: 'log-level-invalid' })).toBe(
      'usage-engine startupFailureKind=startup-failure startupReason=log-level-invalid',
    );
    expect(
      formatUsageEngineStartupDiagnostic({
        kind: 'startup-failure',
        phase: 'store-initialization',
        reason: 'schema-too-new',
      }),
    ).toBe(
      'usage-engine startupFailureKind=startup-failure startupPhase=store-initialization startupReason=schema-too-new',
    );
    expect(formatUsageEngineStartupDiagnostic({ kind: 'writer-lock-contended' })).toBe(
      'usage-engine startupFailureKind=writer-lock-contended',
    );
    expect(usageEngineStartupDiagnosticFieldsText({ kind: 'command-failure', reason: 'busy' })).toBe(
      'startupFailureKind=command-failure startupReason=busy',
    );
  });

  test('parses back every kind, with and without a phase and a reason', () => {
    for (const kind of usageEngineStartupFailureKinds) {
      const variants: readonly UsageEngineStartupDiagnosticFields[] = [
        { kind },
        { kind, phase: 'writer-lease' },
        { kind, reason: 'perf-flag-invalid' },
        { kind, phase: 'source-control-start', reason: 'policy-unreadable' },
      ];
      for (const fields of variants) {
        expect(parseUsageEngineStartupDiagnostic(formatUsageEngineStartupDiagnostic(fields))).toEqual(fields);
      }
    }
  });

  test('keeps the longest accepted line within its published bound', () => {
    const longest = formatUsageEngineStartupDiagnostic({
      kind: 'writer-lock-contended',
      phase: `a${'b'.repeat(63)}`,
      reason: `c${'d'.repeat(63)}`,
    });
    expect(parseUsageEngineStartupDiagnostic(longest)).toBeDefined();
    expect(longest.length).toBeLessThanOrEqual(USAGE_ENGINE_STARTUP_DIAGNOSTIC_MAX_LENGTH);
  });

  test.each([
    ['an unknown kind', 'usage-engine startupFailureKind=crashed'],
    ['an uppercase reason', 'usage-engine startupFailureKind=startup-failure startupReason=Verbose'],
    ['a reason carrying a space', 'usage-engine startupFailureKind=startup-failure startupReason=log level'],
    ['a reason carrying a path', 'usage-engine startupFailureKind=startup-failure startupReason=/home/x'],
    [
      'fields out of order',
      'usage-engine startupFailureKind=startup-failure startupReason=busy startupPhase=writer-lease',
    ],
    ['a trailing field', 'usage-engine startupFailureKind=startup-failure startupReason=busy detail=x'],
    ['a prefix', 'note: usage-engine startupFailureKind=startup-failure'],
    ['a suffix', 'usage-engine startupFailureKind=startup-failure '],
    ['a carriage return', 'usage-engine startupFailureKind=startup-failure\r'],
    ['an over-long token', `usage-engine startupFailureKind=startup-failure startupReason=a${'b'.repeat(64)}`],
    ['a value with =', 'usage-engine startupFailureKind=startup-failure startupReason=a=b'],
    ['an empty token', 'usage-engine startupFailureKind=startup-failure startupPhase= startupReason=busy'],
    ['a token starting with a digit', 'usage-engine startupFailureKind=startup-failure startupReason=9lives'],
    ['the kind field missing', 'usage-engine startupReason=busy'],
    ['a doubled separator', 'usage-engine  startupFailureKind=startup-failure'],
    ['an empty line', ''],
  ])('refuses %s', (_label, line) => {
    expect(parseUsageEngineStartupDiagnostic(line)).toBeUndefined();
  });
});
