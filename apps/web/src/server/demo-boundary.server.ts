import type { RuntimeMode } from '../lib/foundation/runtime-mode';
import { getServerRuntimeMode } from './runtime-mode.server';

export const demoNotFoundResponse = (): Response =>
  new Response(null, {
    headers: { 'cache-control': 'no-store' },
    status: 404,
  });

export const runOutsideDemo = async <Result>(
  operation: () => Promise<Result> | Result,
  mode: RuntimeMode = getServerRuntimeMode(),
): Promise<Result | Response> => (mode === 'demo' ? demoNotFoundResponse() : await operation());

export const assertOutsideDemo = (mode: RuntimeMode = getServerRuntimeMode()): void => {
  if (mode === 'demo') {
    throw demoNotFoundResponse();
  }
};
