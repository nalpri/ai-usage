import { describe, expect, test } from 'bun:test';
import { privateE2eOverridesEnabled } from './runtime-mode.server';

describe('privateE2eOverridesEnabled', () => {
  const cases: readonly [string, NodeJS.ProcessEnv, boolean][] = [
    ['enabled in e2e mode', { AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES: '1', VITE_AI_USAGE_E2E: '1' }, true],
    ['enabled in live mode', { AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES: '1' }, false],
    [
      'enabled in live mode with the e2e flag pinned off',
      { AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES: '1', VITE_AI_USAGE_DEMO: '0', VITE_AI_USAGE_E2E: '0' },
      false,
    ],
    ['enabled in demo mode', { AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES: '1', VITE_AI_USAGE_DEMO: '1' }, false],
    ['disabled in e2e mode', { AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES: '0', VITE_AI_USAGE_E2E: '1' }, false],
    ['unset in e2e mode', { VITE_AI_USAGE_E2E: '1' }, false],
  ];

  for (const [name, environment, expected] of cases) {
    test(`is ${expected} when ${name}`, () => {
      expect(privateE2eOverridesEnabled(environment)).toBe(expected);
    });
  }
});
