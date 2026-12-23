import type { HttpRequest } from '../replay/action';
import type { Fixture } from '../sandbox/fixture';
import {
  claudeTranscript,
  codexToolInUse,
  engineRequest,
  machineFiles,
  type SyntheticSession,
} from '../scenarios/synthetic';

export const AT = '2026-07-15T10:00:00.000Z';
const RESETS_AT = '2026-07-15T13:00:00.000Z';
const NEWEST = Date.UTC(2026, 6, 15, 9);
const TEN_MINUTES_MS = 600_000;
/** More than any workload asks. */
const READINGS = 100;

/** Sessions of one call each, ten minutes apart, the newest first. */
export const syntheticSession = (index: number): SyntheticSession => ({
  at: new Date(NEWEST - index * TEN_MINUTES_MS).toISOString(),
  id: `30000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  inputTokens: 100 + (index % 50),
  outputTokens: 10,
});

/** A machine with this many Sessions and a signed-in provider whose quota moves each time it is asked. */
export const historyOf = (sessions: number, home: string): Fixture => {
  const histories = Array.from({ length: sessions }, (_, index) => claudeTranscript(syntheticSession(index)));
  const files = Object.assign({}, machineFiles, ...histories) as Fixture['files'];
  return {
    files: Object.fromEntries(Object.entries(files).map(([file, content]) => [`${home}/${file}`, content])),
    id: `measure.${sessions}-sessions`,
    tools: { codex: codexToolInUse(RESETS_AT, READINGS) },
    version: 1,
  };
};

export const commandRequest = (sequence: number, command: Parameters<typeof engineRequest>[1]): HttpRequest => ({
  body: engineRequest(sequence, command),
  headers: {
    authorization: 'Bearer {token}',
    'content-type': 'application/json',
    'x-ai-usage-protocol-version': '5',
  },
  method: 'POST',
  path: '/v1/commands',
});
