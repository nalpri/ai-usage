import { parseRuntimeMode, type RuntimeMode, type RuntimeModeEnvironment } from '../lib/foundation/runtime-mode.ts';

export const getServerRuntimeMode = (
  environment: RuntimeModeEnvironment = {
    VITE_AI_USAGE_DEMO: process.env.VITE_AI_USAGE_DEMO,
    VITE_AI_USAGE_E2E: process.env.VITE_AI_USAGE_E2E,
  },
): RuntimeMode => parseRuntimeMode(environment);

/**
 * The dev e2e suites switch requests to fixtures through private headers. Only an `e2e` process
 * honours them, so a live or demo process ignores those headers whoever launched it.
 */
export const privateE2eOverridesEnabled = (environment: NodeJS.ProcessEnv = process.env): boolean =>
  environment.AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES === '1' &&
  getServerRuntimeMode({
    VITE_AI_USAGE_DEMO: environment.VITE_AI_USAGE_DEMO,
    VITE_AI_USAGE_E2E: environment.VITE_AI_USAGE_E2E,
  }) === 'e2e';
