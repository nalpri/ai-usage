import type { JsonValue } from '../digest';

/** What each of these says concerns one transfer or one implementation. Any other header is compared. */
const LEFT_OUT: ReadonlySet<string> = new Set([
  // Follow from how the body was compressed, which the client asked for and undid.
  'content-encoding',
  'content-length',
  // The real time.
  'date',
  // Says that the web framework of the reference answered.
  'x-ai-usage-sveltekit',
]);

export const comparedHeaders = (headers: Readonly<Record<string, JsonValue>>): JsonValue =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !LEFT_OUT.has(name)));
