/**
 * Asks one loopback server the same thing again and again, as `bun probe-latency.ts` with the question as JSON on
 * standard input, and prints one line per answer: when it was asked, by the clock that every process of the host
 * shares, and how long the answer took. Each question waits for the answer before. It ends when it is told to.
 */
import { readFileSync } from 'node:fs';
import { uptimeMs } from './clock';

interface Question {
  readonly body?: string;
  readonly everyMs: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly method: string;
  readonly path: string;
  readonly port: number;
  readonly rendezvous?: string;
}

const { body, everyMs, headers, method, path, port, rendezvous } = JSON.parse(await Bun.stdin.text()) as Question;
const token = rendezvous === undefined ? '' : String(JSON.parse(readFileSync(rendezvous, 'utf8')).token);
const withToken = Object.fromEntries(
  Object.entries(headers).map(([name, value]) => [name, value.replace('{token}', token)]),
);

let isOver = false;
process.on('SIGTERM', () => {
  isOver = true;
});
while (!isOver) {
  const askedAtMs = uptimeMs();
  const startedAt = performance.now();
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...(body === undefined ? {} : { body }),
    headers: withToken,
    method,
  });
  await response.arrayBuffer();
  if (!response.ok) {
    throw new Error(`Answered ${response.status}.`);
  }
  process.stdout.write(`${JSON.stringify({ askedAtMs, tookMs: performance.now() - startedAt })}\n`);
  await Bun.sleep(everyMs);
}
