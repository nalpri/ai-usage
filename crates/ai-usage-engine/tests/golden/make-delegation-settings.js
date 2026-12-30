/** Run the TypeScript service against a private home and store. Only the random evaluation IDs change. */
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const reference = (name) => import(path.resolve(import.meta.dir, '../../../..', 'packages', name));
const { createDelegationService } = await reference('usage-engine-runtime/src/delegation.ts');
const { successfulCommandCompletion } = await reference('usage-engine-runtime/src/runtime-command-completion.ts');
const { parseUsageEngineCommand } = await reference('usage-engine-control/src/contracts.ts');
const { updateAiUsageConfig } = await reference('local-machine/src/machine-config.ts');
const { createLocalHistoryStorage, LocalHistoryStorage } = await reference('local-machine/src/local-history.ts');
const { readLocalRoutingDeclarations } = await reference('local-machine/src/routing-config.ts');
const { initializeUsageStore } = await reference('usage-store/src/writer.ts');
const { runPromise, provideService } = await import(
  path.resolve(import.meta.dir, '../../../..', 'node_modules/effect/dist/Effect.js')
);

const machine = { id: 'engine-machine', label: 'Desk' };
const now = '2026-07-15T10:00:00.000Z';
const executor = {
  accountScope: 'personal',
  authorization: 'allowed',
  capabilities: ['read-only-review'],
  declaredAt: now,
  harness: 'claude-code',
  quality: 'review-capable',
  subscription: 'verified',
  targets: [{ kind: 'any-local-session' }],
};
const reviewTargets = [{ checkoutPath: '/work/repo', label: 'Été' }];
const delegation = {
  defaults: { reservePercent: 40 },
  routes: [{ accountScope: 'team', context: 'professional', harness: 'codex', maxConcurrent: 2 }],
  rules: [{ effect: 'forbid', id: 'avoid', match: { githubOwner: 'acme' }, routes: { harnesses: ['codex'] } }],
};
const settings = {
  unknown: { before: 1, after: 2 },
  github: { accounts: [{ ghUser: 'octocat', host: 'github.com', owner: 'acme' }] },
  routing: { reviewTargets, executors: [] },
  delegation,
  other: ['untouched'],
};

// The page sends both entries, even though only the second one changed.
const edits = async (update, reset, file) => {
  const account = { ...executor, accountScope: 'pro' };
  const route = delegation.routes[0];
  const edit = async (initial, section) => {
    await reset(initial);
    const read = JSON.parse(await readFile(file, 'utf8'));
    const value = section === 'delegation' ? read.delegation : read.routing[section];
    const entries = section === 'delegation' ? value.routes : value;
    entries[1][section === 'executors' ? 'accountScope' : 'label'] = 'Changed';
    await update({ [section]: value }, undefined, section);
  };
  await edit({ routing: { executors: [{ ...executor, accountScope: 'perso\uD83D' }, account] } }, 'executors');
  await edit({ delegation: { routes: [{ ...route, accountScope: 'perso\uD83D' }, route] } }, 'delegation');
  await edit(
    { routing: { executors: [], reviewTargets: [{ checkoutPath: '/work/\uD83D' }, ...reviewTargets] } },
    'reviewTargets',
  );
  // An unknown member makes the entry invalid. The refusal must leave even its name alone.
  await edit({ routing: { executors: [{ ...executor, 'extra\uD83D': true }, account] } }, 'executors');
  await edit({ routing: { executors: [{ ...executor, accountScope: 'perso\uE03D' }, account] } }, 'executors');
  await edit(
    {
      campaignLabelOverrides: [{ campaignKey: 'one', label: 'cut\uD83D' }],
      delegation: { routes: [{ ...route, accountScope: 'perso\uE03D' }, route] },
    },
    'delegation',
  );
};

const changes = async (send, revision, reset, file) => {
  const update = async (sections, expectedRevision, edited) =>
    await send(
      {
        command: 'update-delegation-config',
        expectedRevision: expectedRevision ?? (await revision()),
        ...sections,
      },
      edited,
    );
  await reset(settings);
  const first = await revision();
  const invalid = {
    executors: [{ harness: 'codex', authorization: 'maybe' }],
    reviewTargets: [{ checkoutPath: 'relative' }],
    delegation: { rules: [{ effect: 'forbid', id: 'Bad Id', match: {} }] },
  };
  await update(invalid);
  await update({ executors: [executor] });
  await update(invalid, first);
  await update({ delegation: {} }, first);
  await update({ delegation: { ...delegation, defaults: { reservePercent: 25 } } });
  await update({ reviewTargets: [] });
  await update({ executors: [executor, { ...executor, machineId: machine.id }] });
  await update({ reviewTargets: Array.from({ length: 75 }, () => null) });
  const rules = Array.from({ length: 48 }, (_, index) => ({
    ...delegation.rules[0],
    id: `rule-${index}`,
    ['鍵'.repeat(350)]: true,
  }));
  await update({ delegation: { rules } });
  await reset({});
  await update({ reviewTargets });
  await reset({});
  await update({ delegation, executors: [executor], reviewTargets });
  await reset({ routing: { reviewTargets } });
  await update({ executors: [] }, first);
  await reset({ routing: { executors: [{ ...executor, accountScope: '\uD83D' }] } });
  await update({ reviewTargets }, first);
  await update({ reviewTargets });
  await edits(update, reset, file);
  // Write the original text directly. JSON.stringify would lose the number, repetition and order.
  for (const text of [
    '{"routing":{"executors":[{"limit":1e400}]}}',
    '{"delegation":{"defaults":{"reservePercent":10,"reservePercent":25}}}',
    '{"routing":{"executors":[{"10":"ten","2":"two"}]}}',
  ]) {
    await writeFile(file, text);
    await update({ reviewTargets });
  }
  await reset({});
};

const judgments = async (send) => {
  const evaluate = async (jobId, author, evaluation) =>
    await send({
      author,
      authorLabel: author === 'operator' ? 'web' : '  code   reviewer  ',
      command: 'record-delegation-evaluation',
      evaluation,
      jobId,
    });
  const accept = { kind: 'acceptance', verdict: 'accepted' };
  const verify = { kind: 'verification', verdict: 'confirmed' };
  await evaluate('unknown', 'operator', accept);
  await evaluate('running', 'operator', accept);
  await evaluate('running', 'calling-model', verify);
  await evaluate('failed', 'calling-model', verify);
  await evaluate('cancelled', 'operator', verify);
  await evaluate('finished', 'calling-model', accept);
  await evaluate('finished', 'calling-model', { ...verify, author: 'operator', authorLabel: 'web' });
  await evaluate('finished', 'operator', { ...accept, authorLabel: 'someone' });
  await evaluate('finished', 'operator', { kind: 'verification', verdict: 'accepted', checks: [0] });
  await evaluate('finished', 'operator', { ['鍵'.repeat(400)]: true });
  await evaluate('cancelled', 'operator', { ...accept, verdict: 'taken-over' });
  await evaluate('failed', 'operator', { ...accept, verdict: 'rejected' });
  await evaluate('finished', 'calling-model', { ...verify, checks: ['one', 'two'], note: 'Checked.' });
  for (let index = 0; index < 11; index += 1) {
    await evaluate('finished', 'operator', accept);
    await evaluate('finished', 'calling-model', verify);
  }
  await evaluate('finished', 'operator', verify);
};

const jobs = ['running', 'failed', 'cancelled', 'finished'];
const seed = `INSERT INTO delegation_jobs
  (job_id,machine_id,idempotency_key,request_digest,request_json,action,task_category,attempt_number,
   state,requested_at,updated_at,trace_version)
  VALUES (?1,'engine-machine',?1,'digest','{}','read-only-review','correctness',1,?1,'${now}','${now}',1)`;

// The file writer keeps unknown members even though the command refuses to declare them.
const draft = async (home, file) => {
  const before = JSON.stringify({ routing: { executors: [{ 'extra\uD83D': true }, executor] } });
  await writeFile(file, before);
  const write = updateAiUsageConfig((config) => {
    const [first, second] = config.routing.executors;
    return { ...config, routing: { executors: [first, { ...second, accountScope: 'Changed' }] } };
  });
  await runPromise(write.pipe(provideService(LocalHistoryStorage, createLocalHistoryStorage(home))));
  return { before, after: await readFile(file, 'utf8') };
};

const generate = async (home) => {
  const dbPath = path.join(home, 'store', 'usage.sqlite');
  const directory = path.join(home, '.config', 'ai-usage');
  const file = path.join(directory, 'config.json');
  await mkdir(directory, { mode: 0o700, recursive: true });
  await writeFile(path.join(directory, 'machine.json'), JSON.stringify(machine), { mode: 0o600 });
  await runPromise(initializeUsageStore({ dbPath }));
  const db = new Database(dbPath);
  try {
    for (const job of jobs) {
      db.query(seed).run(job);
    }
    const log = [];
    const engine = createDelegationService({
      adapters: [],
      dbPath,
      machine: () => machine,
      now: () => new Date(now),
      privateRoot: path.join(home, 'private'),
      report: (line) => log.push(line),
      storage: createLocalHistoryStorage(home),
    });
    const steps = [];
    const ids = [];
    const revision = async () => (await readLocalRoutingDeclarations(home)).revisions.policyRevision;
    const reset = async (value) => await writeFile(file, JSON.stringify(value), { mode: 0o600 });
    const send = async (input, edited) => {
      const command = parseUsageEngineCommand(input);
      const before = await readFile(file, 'utf8');
      const commandId = `command-${steps.length}`;
      const updating = command.command === 'update-delegation-config';
      let output;
      let operation;
      try {
        output = updating ? await engine.updateConfig(command) : await engine.recordEvaluation(command);
      } catch (error) {
        operation = error.operation;
        if (error.operation !== 'updateAiUsageConfig') {
          throw error;
        }
      }
      if (output?.evaluationId) {
        ids.push(output.evaluationId);
      }
      const completion = output ? successfulCommandCompletion({ command, commandId }, output, now) : null;
      if (completion?.output.evaluationId) {
        completion.output.evaluationId = ids.length;
      }
      if (updating && output && output.revision !== (await revision())) {
        throw new Error('The saved revision cannot be read back');
      }
      const after = await readFile(file, 'utf8');
      const { count } = db.query('SELECT COUNT(*) AS count FROM delegation_evaluations').get();
      steps.push({ after, before, command, completion, count, edited, log: log.splice(0), operation });
    };
    await changes(send, revision, reset, file);
    await judgments(send);
    const rows = db.query('SELECT * FROM delegation_evaluations ORDER BY rowid').all();
    for (const row of rows) {
      row.evaluation_id = ids.indexOf(row.evaluation_id) + 1;
    }
    return { draft: await draft(home, file), jobs, machine, rows, seed, steps };
  } finally {
    db.close();
  }
};

const root = await mkdtemp(path.join(tmpdir(), 'delegation-settings-'));
try {
  const result = await generate(root);
  await Bun.write(path.join(import.meta.dir, 'delegation-settings.json'), `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${result.steps.length} commands, ${result.rows.length} evaluations\n`);
} finally {
  await rm(root, { force: true, recursive: true });
}
