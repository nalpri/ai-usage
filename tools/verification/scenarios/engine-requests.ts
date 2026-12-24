import type { JsonValue } from '../digest';
import type { HttpRequest } from '../replay/action';
import { engineRequest } from './synthetic';

export const ENGINE_AUTHORIZATION = {
  authorization: 'Bearer {token}',
  'x-ai-usage-protocol-version': '5',
} as const;

/** One command, sent to a serving engine by a client it lets in. */
export const engineCommand = (sequence: number, command: JsonValue): HttpRequest => ({
  body: engineRequest(sequence, command),
  headers: { ...ENGINE_AUTHORIZATION, 'content-type': 'application/json' },
  method: 'POST',
  path: '/v1/commands',
});
