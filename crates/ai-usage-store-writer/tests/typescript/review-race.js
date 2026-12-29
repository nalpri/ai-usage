/** Child of the Rust integration test. The winning process dies before it can return its answer. */
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { load, runPromise } from './steps.js';

const { requestReviewAttempt } = await load('packages/usage-store/src/review-attempt-store.ts');
const { requestDelegationJob } = await load('packages/usage-store/src/delegation-store.ts');
const directory = process.cwd();
const dbPath = path.join(directory, 'store.sqlite');
if (!(directory.startsWith(realpathSync(tmpdir()) + path.sep) && existsSync(dbPath))) {
  throw new Error('Expected the temporary store of the race test');
}
const request = JSON.parse(process.env.REVIEW_RACE_REQUEST);
const deadline = Date.now() + 60_000;
const replay = process.argv[2] === 'replay';
if (!replay) {
  writeFileSync('bun.ready', '');
}
while (!(replay || existsSync('start') || existsSync('bun.start'))) {
  if (Date.now() >= deadline) {
    throw new Error('Race barrier timed out');
  }
  await Bun.sleep(2);
}
const args = { ...request, dbPath };
const result = await runPromise(request.job ? requestDelegationJob(args) : requestReviewAttempt(args));
if (replay) {
  writeFileSync('bun.replay', JSON.stringify(result));
} else if (result.kind === 'inserted') {
  writeFileSync('bun.committed', '');
  await Bun.sleep(Math.max(0, deadline - Date.now()));
  throw new Error('Winner was never stopped');
} else {
  writeFileSync('bun.reply', result.kind);
}
