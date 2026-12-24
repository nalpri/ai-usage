/**
 * Writes `accounts.json` from the TypeScript application: `bun crates/ai-usage-sources/tests/golden/make-accounts.js`.
 * What the clients say of synthetic accounts, and the digest under which the reference stores each one.
 */
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const collectors = path.join(root, 'packages/local-collectors/src');
const { codexAccountFingerprint } = await import(path.join(collectors, 'codex-app-server-client.ts'));
const { createOpenCodeUsageLimitsBatchSource } = await import(path.join(collectors, 'opencode-usage-limits.ts'));
const { Effect } = await import(Bun.resolveSync('effect', collectors));

const longest = 'a'.repeat(512);
const codex = [
  ['person@example.test', 'account-one'],
  ['  Person@Example.TEST ', '\taccount-one\n'],
  ['\u{feff}person@example.test', 'account-one'],
  ['ÉLODIE@example.test', 'account-one'],
  // Twice as long in lower case.
  ['İ'.repeat(257), 'account-one'],
  ['İ'.repeat(170), 'account-one'],
  ['person@example.test', 'account-two'],
  [longest, longest],
  [`${longest}a`, 'account-one'],
  ['person@example.test', `${longest}a`],
  ['person@example.test', '😀'.repeat(257)],
  ['person@example.test', '  '],
  ['', 'account-one'],
  [null, 'account-one'],
  ['person@example.test', 42],
].map(([email, accountId]) => ({
  accountId,
  email,
  scope: codexAccountFingerprint({ email, type: 'chatgpt' }, { accountId }),
}));

const scopeOf = async (data) => {
  const result = { durationMs: 1, exitCode: 0, stderrClass: null, stdout: JSON.stringify({ data }) };
  const source = createOpenCodeUsageLimitsBatchSource({ run: () => Effect.succeed(result), workingDirectory: '/' });
  const batch = await Effect.runPromise(source.collect({ machineId: 'machine-one', observedAt: new Date(0) }));
  return batch.observations[0].accountScope ?? null;
};
const opencode = await Promise.all(
  [
    { workspace: { id: 'workspace-one', name: 'One' } },
    { workspace: { id: ' workspace-one ' } },
    { workspace: { id: longest } },
    { workspace: { id: `${longest}a` } },
    { workspace: { id: 7 } },
    { workspace: [] },
    {},
  ].map(async (data) => ({ data, scope: await scopeOf(data) })),
);

await Bun.write(path.join(import.meta.dir, 'accounts.json'), `${JSON.stringify({ codex, opencode }, null, 2)}\n`);
