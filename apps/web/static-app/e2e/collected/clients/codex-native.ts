import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { CODEX_LOG } from './said';

/**
 * Stands before the Codex of the host, which its second argument names, and its home, the third one. What an engine asks is
 * passed on and its method is noted, but a question that would begin a review ends both: nothing is generated.
 */

const [home = '', binary = '', nativeHome = '', ...args] = process.argv.slice(2);
const BEGINS_A_REVIEW = new Set(['thread/start', 'turn/start']);

const client = spawn(binary, args, { env: { ...process.env, CODEX_HOME: nativeHome }, stdio: 'pipe' });
client.stdout.pipe(process.stdout);
client.stderr.pipe(process.stderr);
client.on('exit', (code) => process.exit(code ?? 1));
process.on('SIGTERM', () => client.kill('SIGTERM'));

const questions = createInterface({ input: process.stdin });
questions.on('line', (line) => {
  const { method }: { readonly method?: string } = JSON.parse(line);
  appendFileSync(path.join(home, CODEX_LOG), `${JSON.stringify({ method: method ?? null })}\n`);
  if (method !== undefined && BEGINS_A_REVIEW.has(method)) {
    client.kill();
    process.exit(93);
  }
  client.stdin.write(`${line}\n`);
});
questions.on('close', () => client.stdin.end());
