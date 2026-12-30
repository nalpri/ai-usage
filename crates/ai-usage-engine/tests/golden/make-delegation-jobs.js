/**
 * Writes `delegation-jobs.json`: what the services of the TypeScript engine answer, tell and store when they qualify
 * requests, start jobs, cancel them, begin again after an engine that died, and end. Run it with
 * `bun make-delegation-jobs.js`. It also writes `delegation-digests.json`, with the digests of requests that they cannot
 * read.
 *
 * Each scene has a machine of its own: a checkout, a store, and the processes of this host. Only the two clients are
 * scripts. A step says what was done, how much time had gone by, and what came of it: the answer, the lines, the columns
 * that changed, whose private directories are there, and what a client got to do that has ended.
 * `src/delegations/tests/reference.rs` takes the same steps.
 *
 * What is never the same twice has a name, in the order in which it is seen: `<id 1>` is an id or a digest, for a digest
 * covers the path of the checkout, and so does the revision of the settings.
 *
 * Synthetic data only.
 */
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const reference = (name) => import(path.resolve(import.meta.dir, '../../../..', 'packages', name));
const { createDelegationService } = await reference('usage-engine-runtime/src/delegation.ts');
const { createRoutingQualificationService } = await reference('usage-engine-runtime/src/routing-qualification.ts');
const { successfulCommandCompletion } = await reference('usage-engine-runtime/src/runtime-command-completion.ts');
const { parseUsageEngineCommand } = await reference('usage-engine-control/src/contracts.ts');
const { claudeAccountFingerprint } = await reference('local-collectors/src/executor-observations.ts');
const { createLocalHistoryStorage } = await reference('local-machine/src/local-history.ts');
const { importExecutorObservations, importProviderQuotaBatch, initializeUsageStore } =
  await reference('usage-store/src/writer.ts');
const { runPromise } = await import(path.resolve(import.meta.dir, '../../../..', 'node_modules/effect/dist/Effect.js'));

const CLIENTS = path.resolve(import.meta.dir, '../../../ai-usage-sources/tests/clients');
const MACHINE = { id: 'engine-machine', label: 'Engine Machine' };
const NOW = Date.parse('2026-10-22T10:00:00.000Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Far longer than anything takes that a scene waits for. */
const PATIENCE = MINUTE;
/** Never given to anything. It keeps its spelling. */
const UNKNOWN = '00000000-0000-4000-8000-000000000001';
const MARKER = '00000000-0000-4000-8000-000000000002';
const TOOLS = process.env.PATH;

// Nothing of whoever runs this reaches a client.
for (const name of Object.keys(process.env)) {
  if (name !== 'PATH' && name !== 'TMPDIR') {
    delete process.env[name];
  }
}

const until = (check) => async () => {
  const deadline = Date.now() + PATIENCE;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error('it takes too long');
    }
    await Bun.sleep(5);
  }
};

const git = async (checkout, args) => {
  const who = { EMAIL: 'fixture@example.invalid', DATE: '2026-10-20T08:00:00Z', NAME: 'Fixture' };
  const env = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', PATH: TOOLS };
  for (const [name, value] of Object.entries(who)) {
    env[`GIT_AUTHOR_${name}`] = value;
    env[`GIT_COMMITTER_${name}`] = value;
  }
  const ran = Bun.spawn(['git', ...args], { cwd: checkout, env, stderr: 'inherit', stdout: 'pipe' });
  const said = await new Response(ran.stdout).text();
  if ((await ran.exited) !== 0) {
    throw new Error(`git ${args.join(' ')} failed`);
  }
  return said.trim();
};

/** With the keys of every object in one order, so that what is seen first does not depend on the engine. */
const sorted = (value) => {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const names = Object.keys(value).sort();
  return Object.fromEntries(names.map((name) => [name, sorted(value[name])]));
};

const TABLES = ['delegation_jobs', 'delegation_qualifications', 'delegation_evaluations'];

/** A machine and the engine on it. What is done to it is what the scene is made of. */
const createStage = async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'delegation-jobs-')));
  const home = path.join(root, 'home');
  const checkout = path.join(root, 'work', 'checkout');
  const state = path.join(root, 'state');
  const dbPath = path.join(root, 'store', 'usage.sqlite');
  for (const directory of [path.join(home, '.config', 'ai-usage'), checkout, path.join(root, 'bin'), state]) {
    await mkdir(directory, { mode: 0o700, recursive: true });
  }
  for (const name of ['claude', 'codex']) {
    await symlink(path.join(CLIENTS, 'client'), path.join(root, 'bin', name));
  }
  await writeFile(path.join(home, 'tools'), `PATH='${TOOLS}'\n`);
  await writeFile(path.join(home, '.config', 'ai-usage', 'machine.json'), JSON.stringify(MACHINE), { mode: 0o600 });
  await git(checkout, ['init', '-q', '-b', 'main']);
  for (const [text, subject] of [
    ['one\n', 'first'],
    ['one\ntwo\n', 'second'],
  ]) {
    await writeFile(path.join(checkout, 'a.txt'), text);
    await git(checkout, ['add', 'a.txt']);
    await git(checkout, ['commit', '-q', '-m', subject]);
  }
  Object.assign(process.env, {
    AI_USAGE_CLAUDE_EXECUTABLE: path.join(root, 'bin', 'claude'),
    AI_USAGE_CODEX_EXECUTABLE: path.join(root, 'bin', 'codex'),
    CODEX_HOME: path.join(root, 'codex'),
    HOME: home,
  });
  await runPromise(initializeUsageStore({ dbPath }));
  const db = new Database(dbPath);
  db.exec('PRAGMA busy_timeout = 60000');
  const storage = createLocalHistoryStorage(home);

  let gone = 0;
  const now = () => new Date(NOW + gone);
  const said = [];
  const engines = [];
  const begin = (runLimits) => {
    engines.push(
      createDelegationService({
        dbPath,
        machine: () => MACHINE,
        now,
        privateRoot: path.join(state, 'delegation'),
        report: (line) => said.push(line),
        runLimits,
        storage,
      }),
    );
  };
  const settle = () => Promise.all(engines.map((engine) => engine.settle()));
  begin({});
  const routing = createRoutingQualificationService({ dbPath, machine: () => MACHINE, now, storage });

  const names = new Map();
  const nameOf = (id) => {
    if (!names.has(id)) {
      names.set(id, `<id ${names.size + 1}>`);
    }
    return names.get(id);
  };
  const plain = (text) =>
    text
      .replaceAll(root, '<root>')
      .replaceAll(CLIENTS, '<clients>')
      .replaceAll(
        /(policy(?:R|_r)evision[\\":]+)([0-9a-f]{16})|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64}/gu,
        (found, key, revision) => {
          if (key) {
            return `${key}${nameOf(revision)}`;
          }
          return found.startsWith('00000000-') ? found : nameOf(found);
        },
      )
      .replaceAll(/pid=\d+/gu, 'pid=<pid>')
      .replaceAll(/\(pid \d[\d, ]*\)/gu, '(pid <pid>)');
  const plainly = (value) => JSON.parse(plain(JSON.stringify(sorted(value))));

  // The columns of each row that are other ones now.
  const kept = new Map(TABLES.map((table) => [table, []]));
  const changed = () => {
    const changes = [];
    for (const table of TABLES) {
      const rows = db.query(`SELECT * FROM ${table} ORDER BY rowid`).all();
      const before = kept.get(table);
      for (const [row, columns] of rows.entries()) {
        const found = plainly({ ...columns, ...(columns.pid ? { pid: '<pid>' } : {}) });
        const differs = ([name, value]) => value !== (before[row]?.[name] ?? null);
        const other = Object.entries(found).filter(differs);
        if (other.length > 0) {
          changes.push({ columns: Object.fromEntries(other), row, table });
        }
        before[row] = found;
      }
    }
    return changes;
  };

  /** What was given to the last client, once it has ended. */
  const given = async () => {
    if (engines.some((engine) => engine.live().length > 0)) {
      return {};
    }
    const got = {};
    for (const name of ['launched', 'prompt']) {
      const file = path.join(home, name);
      const text = await readFile(file, 'utf8').catch(() => null);
      if (text !== null) {
        got[name] = plain(text);
        await rm(file);
      }
    }
    return Object.keys(got).length > 0 ? { got } : {};
  };

  const steps = [];
  /** Does something, and keeps what came of it. */
  const step = async (told, act) => {
    gone += SECOND;
    // In the order in which it was sent: what is wrong with it is told in that order.
    const shown = JSON.parse(plain(JSON.stringify(told)));
    let result;
    try {
      result = { answer: await act() };
    } catch {
      result = { fails: true };
    }
    const answer = result.answer ? { answer: plainly(result.answer) } : {};
    const lines = said.splice(0).map(plain);
    const wrote = changed();
    const directories = (await readdir(path.join(state, 'delegation')).catch(() => [])).map(plain).sort();
    const got = await given();
    steps.push({
      ...shown,
      gone,
      ...(result.fails ? result : {}),
      ...answer,
      ...got,
      directories,
      said: lines,
      wrote,
    });
    return result.answer;
  };

  /** `untilTheEnd`: the step is over once every client has ended. */
  const command = async (input, { source, untilTheEnd } = {}) => {
    const parsed = parseUsageEngineCommand(input);
    const run = { source: source ?? null, startedAt: now().toISOString() };
    const engine = engines.at(-1);
    const answers = {
      'cancel-delegation': () => engine.cancel(parsed),
      'qualify-delegation': () => engine.qualify(parsed, run),
      'qualify-review-routing': () => routing.qualify(parsed, { ...run, startedAt: now().toISOString() }),
      'start-delegation': () => engine.start(parsed),
    };
    return await step({ command: input, source, untilTheEnd }, async () => {
      const output = await answers[parsed.command]();
      const job = { command: parsed, commandId: 'command' };
      if (untilTheEnd) {
        await settle();
      }
      return successfulCommandCompletion(job, output, now().toISOString()).output;
    });
  };

  return {
    checkout,
    root,
    steps,
    /** Lets time go by. */
    later: (time) => {
      gone += time;
    },
    command,
    /** The digest of a request that cannot be read, from its text. That is part of no step. */
    digest: async (request) => {
      const parsed = parseUsageEngineCommand({
        command: 'qualify-delegation',
        purpose: 'delegation',
        request: JSON.parse(request),
      });
      const { qualification } = await engines.at(-1).qualify(parsed, { source: null, startedAt: now().toISOString() });
      if (qualification.refusal?.reason !== 'invalid-request') {
        throw new Error(`${request} can be read`);
      }
      return qualification.request.digest;
    },
    /** Asks git something that is part of no step. */
    ask: (...args) => git(checkout, args),
    git: async (...args) => await step({ git: args }, () => git(checkout, args).then(() => undefined)),
    /** Writes files, named from the directory that has all of the machine. */
    places: async (files) => {
      await step({ places: files }, async () => {
        for (const [name, text] of Object.entries(files)) {
          await writeFile(path.join(root, name), text);
        }
      });
    },
    removes: async (name) => {
      await step({ removes: name }, () => rm(path.join(root, name)));
    },
    sees: async (observation) => {
      const act = () => runPromise(importExecutorObservations({ dbPath, observations: [observation] }));
      await step({ sees: observation }, () => act().then(() => undefined));
    },
    reads: async (observation) => {
      const sourceEventKey = `fixture-${steps.length}`;
      const items = [{ observation, sourceEventKey }];
      const act = () => runPromise(importProviderQuotaBatch({ checkpointUpdates: [], dbPath, items }));
      await step({ reads: observation, sourceEventKey }, () => act().then(() => undefined));
    },
    sql: async (statement) => {
      await step({ sql: statement }, () => {
        db.exec(statement);
      });
    },
    /** Another engine from now on. Those before it have died, but what they had started is still followed. */
    begins: async (limits = {}) => {
      await step({ begins: limits }, async () => begin(limits));
    },
    recovers: async () => {
      await step({ recovers: true }, async () => {
        await engines.at(-1).recoverLost();
      });
    },
    stops: async () => {
      await step({ stops: true }, () => engines.at(-1).shutdown());
    },
    /** Lets a client go on that waits for this file, and waits until a job is in this state. */
    awaits: async (wanted, file) => {
      const count = () => db.query('SELECT COUNT(*) AS count FROM delegation_jobs WHERE state = ?').get(wanted).count;
      await step({ awaits: wanted, lets: file }, async () => {
        await writeFile(path.join(home, file), '');
        await until(() => count() > 0)();
      });
    },
    /** Lets a client go on that waits for this file, or none, and waits for the end of all of them. */
    ends: async (file) => {
      await step({ ends: true, lets: file }, async () => {
        if (file) {
          await writeFile(path.join(home, file), '');
        }
        await settle();
      });
    },
    close: async () => {
      db.close();
      await rm(root, { force: true, recursive: true });
    },
  };
};

const CLAUDE_CAN =
  '--print --output-format --verbose --session-id --setting-sources --tools --strict-mcp-config --permission-mode --allowedTools --disallowedTools --model --effort --safe-mode';
const CODEX_CAN =
  '--cd --skip-git-repo-check --ignore-user-config --sandbox --config --disable --json --color --output-last-message --ignore-rules --output-schema --model';

/** What the clients answer when they are asked for themselves, and what a worker of them does. */
const clients = (work, claudeCan = CLAUDE_CAN) =>
  [
    'case "$(basename "$0") $*" in',
    `'claude --version') say '2.1.306 (Claude Code)'; exit ;;`,
    `'claude --help') say '${claudeCan}'; exit ;;`,
    `'claude auth status') cat "$HOME/account"; exit ;;`,
    `'codex --version') say 'codex-cli 0.164.0'; exit ;;`,
    `'codex exec --help') say '${CODEX_CAN}'; exit ;;`,
    `'codex login status') . "$HOME/login"; exit ;;`,
    `'codex app-server'*) exec '${CLIENTS}/reviewer' "$@" ;;`,
    'esac',
    ...work,
    '',
  ].join('\n');
/** The same, and the worker notes first what it is given. That takes a while, so it is for one that nobody stops then. */
const behaviour = (work, claudeCan) =>
  clients(
    [
      'cat > "$HOME/prompt"',
      `{ printf '%s\\n' "$@"; echo "depth $AI_USAGE_DELEGATION_DEPTH"; pwd -P; } > "$HOME/launched"`,
      ...work,
    ],
    claudeCan,
  );

const waits = (file) => `until [ -e "$HOME/${file}" ]; do [ -d "$HOME" ] || exit 9; sleep 0.01; done`;
const says = (event) => `say '${JSON.stringify(event).replaceAll("'", "'\\''")}'`;
/** Waits as well, but starts nothing meanwhile: a shell that starts a program is there twice for a moment. */
const waitsAlone = (file, ...before) => [
  `/bin/sh -c 'echo > "$1"`,
  `${waits(file)}' - "$HOME/alone-$$" &`,
  'until [ -e "$HOME/alone-$$" ]; do sleep 0.01; done',
  ...before,
  'wait',
];

const INIT = says({ type: 'system', subtype: 'init', session_id: 'native-one', model: 'claude-fixture' });
const USAGE = { cache_read_input_tokens: 50, input_tokens: 1000, output_tokens: 200 };
const result = (text, more = {}) =>
  says({
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 3,
    session_id: 'native-one',
    usage: USAGE,
    result: text,
    ...more,
  });
const REVIEW = JSON.stringify({
  checks: ['read a.txt'],
  coverage: { notReviewed: [], reviewed: 'a.txt' },
  findings: [
    {
      detail: 'A private detail: the second line adds nothing.',
      evidence: [{ line: 2, path: 'a.txt' }],
      severity: 'note',
      title: "It's redundant",
    },
  ],
  limits: ['no tests were run'],
  summary: 'One private note.',
});
const reviews = (file) => behaviour([waits(file), INIT, result(REVIEW)]);

const declared = (harness, accountScope, more = {}) => ({
  accountScope,
  authorization: 'allowed',
  capabilities: ['read-only-review'],
  declaredAt: '2026-10-21T08:00:00.000Z',
  harness,
  quality: 'review-capable',
  subscription: 'verified',
  targets: [{ kind: 'any-local-session' }],
  ...more,
});
const CLAUDE = `declared:${JSON.stringify([MACHINE.id, 'claude-code', 'personal'])}`;
const CODEX = `declared:${JSON.stringify([MACHINE.id, 'codex', 'work'])}`;
const settings = (stage, { claude = {}, codex = {}, delegation = {}, targets = [] } = {}) => ({
  'home/.config/ai-usage/config.json': JSON.stringify({
    delegation: {
      routes: [
        { accountScope: 'personal', context: 'personal', harness: 'claude-code' },
        { accountScope: 'work', context: 'professional', harness: 'codex' },
      ],
      ...delegation,
    },
    github: { accounts: [{ ghUser: 'octocat', host: 'github.com', owner: 'acme' }] },
    routing: {
      executors: [declared('claude-code', 'personal', claude), declared('codex', 'work', codex)],
      reviewTargets: [{ checkoutPath: path.join(stage.root, 'work'), label: 'fixture' }, ...targets],
    },
  }),
});
const at = (minutes) => new Date(NOW + minutes * MINUTE).toISOString();
const seen = (harness, more = {}) => ({
  accountFingerprint: null,
  authEvidence: `${harness} status exit 0`,
  authMethod: null,
  authState: 'logged-in',
  binaryPath: '/nowhere/client',
  harness,
  machineId: MACHINE.id,
  observedAt: at(-2),
  outcome: 'observed',
  version: '1.2.3',
  ...more,
});
const quota = (providerKey, usedPercent, observedAt = at(-3)) => ({
  accountScope: null,
  machineId: MACHINE.id,
  machineLabel: MACHINE.label,
  observedAt,
  plan: 'max',
  providerGeneratedAt: null,
  providerKey,
  providerLabel: providerKey,
  source: { confidence: 'authoritative', key: `fixture-${providerKey}`, mode: 'poll' },
  state: 'ok',
  windows: [
    {
      blocked: false,
      group: '5h',
      id: 'five_hour',
      label: '5h',
      limitSeconds: 18_000,
      remainingPercent: 100 - usedPercent,
      resetsAt: at(180),
      scope: 'global',
      usedPercent,
    },
  ],
});

/** What a caller names its request by, so that it is not done twice. */
const keyOf = (name) => `caller:${name.replaceAll(' ', '-')}`;

/** A machine where nothing stands in the way of a job, with a checkout of four commits. */
const ready = async (stage, asked = {}) => {
  await stage.places({ 'home/login': "say 'Logged in using ChatGPT'\n", 'home/mode': 'ok', ...settings(stage, asked) });
  await stage.sees(seen('claude-code'));
  await stage.sees(seen('codex'));
  await stage.reads(quota('claude', 30));
  await stage.reads(quota('codex', 30));
  await stage.git('config', 'user.email', 'fixture@example.invalid');
  await stage.git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  const commits = [await stage.ask('rev-parse', 'HEAD~1'), await stage.ask('rev-parse', 'HEAD')];
  for (const [text, subject] of [
    ['one\ntwo\nthree\n', 'third'],
    ['one\ntwo\nthree\nfour\n', 'fourth'],
  ]) {
    await stage.places({ 'work/checkout/a.txt': text });
    await stage.git('add', 'a.txt');
    await stage.git('commit', '-q', '-m', subject);
    commits.push(await stage.ask('rev-parse', 'HEAD'));
  }
  const requestOf = (commit, more = {}) => ({
    action: 'read-only-review',
    checkout: { path: stage.checkout },
    constraints: ['A private constraint'],
    criteria: ['A private criterion'],
    objective: `A private objective for commit ${commit}`,
    schemaVersion: 1,
    scope: { commit: typeof commit === 'number' ? commits[commit] : commit, kind: 'commit' },
    taskCategory: 'correctness',
    ...more,
  });
  const qualify = async (request, source, purpose = 'delegation') =>
    (await stage.command({ command: 'qualify-delegation', purpose, request }, { source }))?.qualification;
  const start = (name, request, selection, more) =>
    stage.command({ command: 'start-delegation', idempotencyKey: keyOf(name), request, selection }, more);
  /** Qualifies, and starts on Claude Code. Gives the id of the job. */
  const runs = async (name, request, more) => {
    const answer = await start(name, request, choice(await qualify(request)), more);
    return answer.job?.jobId;
  };
  const cancel = (jobId, more) => stage.command({ command: 'cancel-delegation', jobId }, more);
  return { cancel, commits, qualify, requestOf, runs, start };
};
const choice = (qualification, routeId = CLAUDE) => ({
  kind: 'choice',
  qualificationId: typeof qualification === 'string' ? qualification : qualification.qualificationId,
  routeId,
  selectorVersion: 'calling-model/test',
});

const entry = (more = {}) => ({
  availability: 'detected',
  cadenceMs: 15 * MINUTE,
  id: 'executors.capabilities',
  label: 'Executor capabilities',
  lastFinishedAt: at(60),
  lastOutcome: 'success',
  lifecycle: 'scheduled',
  policy: 'enabled',
  reason: { code: 'none' },
  warnings: [],
  ...more,
});

const scenes = {
  /** What is asked for is not taken, or nothing is there that could do it. */
  'what nobody can do': async (stage) => {
    const { qualify, requestOf, start } = await ready(stage);
    const good = await qualify(requestOf(1), entry());
    await qualify(requestOf(1), entry({ lastOutcome: 'warning' }), 'simulation');
    await qualify(requestOf(1), entry({ lastOutcome: 'timed-out', lifecycle: 'dormant', policy: 'disabled' }));
    const incomplete = { action: 'read-only-review', schemaVersion: 1 };
    const wrong = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`unknown-${index}`, 'é'.repeat(200)]));
    const unread = [
      incomplete,
      {},
      requestOf(1, wrong),
      requestOf(1, { taskCategory: 7 }),
      requestOf(1, { action: 'é'.repeat(400) }),
      requestOf(1, { action: 'publish', taskCategory: '' }),
      requestOf(1, { scope: { kind: 'working-tree' } }),
    ];
    for (const [index, request] of unread.entries()) {
      await qualify(request);
      await start(`unread-${index}`, request, choice(good));
    }
    await qualify(requestOf(1, { checkout: { path: `${stage.root}/elsewhere` } }));
    await qualify(requestOf('f'.repeat(40)));
    await qualify(requestOf(1, { scope: { base: 'HEAD~3', head: 'main', kind: 'range' } }));
    await qualify(requestOf(1, { retryOf: UNKNOWN }));
    await start('retry', requestOf(1, { retryOf: UNKNOWN }), choice(good));
    for (const selection of [{ kind: 'maybe' }, {}, { ...choice(good), ...wrong }, { ...choice(good), routeId: '' }]) {
      await start('choice', requestOf(1), selection);
    }
  },

  /** What was chosen does not hold any more, or never did. */
  'a choice that does not hold': async (stage) => {
    const { qualify, requestOf, start } = await ready(stage);
    const good = await qualify(requestOf(1));
    const head = await qualify(requestOf('HEAD'));
    const only = await qualify(requestOf(1), undefined, 'simulation');
    const nobody = choice(good, 'declared:nobody');
    await start('nobody', requestOf(1), nobody);
    await start('nobody', requestOf(1), nobody);
    await start('nobody', requestOf(1), choice(good));
    await start('nobody', requestOf(2), nobody);
    await start('unknown', requestOf(1), choice(UNKNOWN));
    await start('simulated', requestOf(1), choice(only));
    await start('another request', requestOf(2), choice(good));
    const abstention = {
      kind: 'abstain',
      note: 'A private note.',
      qualificationId: good.qualificationId,
      reason: 'no-suitable-route',
      selectorVersion: 'calling-model/test',
    };
    await start('abstained', requestOf(1), abstention);
    await start('abstained', requestOf(1), abstention);
    await start('abstained', requestOf(1), { ...abstention, reason: 'keep-with-caller' });

    await stage.places({ 'work/checkout/a.txt': 'five\n' });
    await stage.git('commit', '-q', '-a', '-m', 'fifth');
    await start('another head', requestOf('HEAD'), choice(head));
    await stage.places(settings(stage, { targets: [{ checkoutPath: '/srv/other' }] }));
    await start('another policy', requestOf(1), choice(good));
    await stage.places(
      settings(stage, { delegation: { rules: [{ effect: 'forbid', id: 'no-acme', match: { githubOwner: 'acme' } }] } }),
    );
    await start('forbidden', requestOf(1), choice(await qualify(requestOf(1))));
    await stage.places(settings(stage));
    stage.later(5 * MINUTE);
    await stage.sees(seen('claude-code', { authState: 'logged-out', observedAt: at(1) }));
    await start('signed out', requestOf(1), choice(good));
    await stage.sees(seen('claude-code', { observedAt: at(2) }));
    await stage.reads(quota('claude', 100, at(3)));
    await start('used up', requestOf(1), choice(good));
    await stage.reads(quota('claude', 30, at(4)));
    stage.later(16 * MINUTE);
    await start('too late', requestOf(1), choice(good));
    for (const file of ['config.json', 'machine.json']) {
      await stage.places({ [`home/.config/ai-usage/${file}`]: '{' });
      await qualify(requestOf(1));
      await qualify({});
      await start(file, requestOf(1), choice(good));
      await stage.places(settings(stage));
    }
  },

  /** One job from its start to its end, and what others get meanwhile. */
  'a job and those that come after it': async (stage) => {
    const { cancel, qualify, requestOf, start } = await ready(stage, { delegation: { defaults: { maxAttempts: 2 } } });
    await stage.places({ 'home/behaviour': reviews('go') });
    const [good, second] = [await qualify(requestOf(1)), await qualify(requestOf(2))];
    const first = await start('first', requestOf(1), choice(good));
    await start('first', requestOf(1), choice(good));
    await start('first', requestOf(1, { objective: 'Another private objective' }), choice(good));
    await start('the same target', requestOf(1), choice(good));
    await start('the same account', requestOf(2), choice(second));
    await qualify(requestOf(1));
    await qualify(requestOf(2));
    await stage.ends('go');
    await start('first', requestOf(1), choice(good));
    await cancel(first.job.jobId);
    await cancel(UNKNOWN);

    const retry = { retryOf: first.job.jobId };
    const third = await qualify(requestOf(3, retry));
    await stage.places({ 'home/behaviour': reviews('go-again') });
    await start('again', requestOf(2, retry), choice(await qualify(requestOf(2, retry))));
    await stage.ends('go-again');
    await start('once too often', requestOf(3, retry), choice(third));
  },

  /** What clients leave behind. */
  'how a job ends': async (stage) => {
    const { qualify, requestOf, start } = await ready(stage);
    const good = choice(await qualify(requestOf(1)));
    const prose = 'I looked at the diff and it seems fine to me.';
    const ends = {
      fenced: [INIT, result(`Here it is.\n\n\`\`\`json\n${REVIEW}\n\`\`\``)],
      prose: [INIT, result(prose, { usage: undefined })],
      'another shape': [INIT, result(JSON.stringify({ findings: 'none', summary: 'A private word' }))],
      long: [INIT, result('é'.repeat(9000))],
      nothing: [INIT, result('')],
      'no session': [result(REVIEW, { num_turns: undefined, session_id: undefined })],
      'an error': [INIT, result('A private error', { is_error: true, subtype: 'error_max_turns' })],
      'an exit': [INIT, "echo 'a private word' >&2", 'exit 3'],
      'an exit after the review': [INIT, result(REVIEW), 'exit 4'],
      silence: ['exit 0'],
      garbage: ["say 'not json'", 'exit 0'],
    };
    for (const [index, [name, work]] of Object.entries(ends).entries()) {
      await stage.places({ 'home/behaviour': behaviour([waits(`go-${index}`), ...work]) });
      await start(name, requestOf(1), good);
      await stage.ends(`go-${index}`);
    }
    await stage.begins({ timeoutMs: 300 });
    await stage.places({ 'home/behaviour': clients(['stay']) });
    await start('too slow', requestOf(1), good, { untilTheEnd: true });
  },

  /** Clients that never get to work. */
  'a job without a client': async (stage) => {
    const { commits, qualify, requestOf, start } = await ready(stage);
    const [good, second] = [choice(await qualify(requestOf(1))), choice(await qualify(requestOf(2)))];
    await stage.places({ 'home/behaviour': reviews('go'), 'state/delegation': 'no directory' });
    await start('has no private place', requestOf(1), good);
    await stage.removes('state/delegation');
    await stage.places({ 'home/behaviour': behaviour(['exit 0'], CLAUDE_CAN.replace(' --safe-mode', '')) });
    await start('cannot be safe', requestOf(1), good);
    await stage.places({ 'home/behaviour': 'exit 7\n' });
    await start('says nothing of itself', requestOf(1), good);
    await stage.places({ 'home/behaviour': reviews('go') });
    // The commit is still there, but not what it changed.
    const blob = await stage.ask('rev-parse', `${commits[2]}:a.txt`);
    await stage.removes(`work/checkout/.git/objects/${blob.slice(0, 2)}/${blob.slice(2)}`);
    await start('cannot be shown', requestOf(2), second);
    await stage.removes('bin/claude');
    await start('is not there', requestOf(1), good);
  },

  /** Somebody changes their mind. */
  'a job that is cancelled': async (stage) => {
    const { cancel, requestOf, runs } = await ready(stage);
    await stage.places({ 'home/behaviour': clients(['stay']) });
    const early = await runs('early', requestOf(1));
    await cancel(early, { untilTheEnd: true });
    await cancel(early);
    // This one takes its time.
    const stubborn = ["trap '' TERM", waits('begin'), INIT, waits('go'), 'exit 5'];
    await stage.places({ 'home/behaviour': behaviour(stubborn) });
    const late = await runs('late', requestOf(1));
    await stage.awaits('running', 'begin');
    await cancel(late);
    await cancel(late);
    await stage.ends('go');
    await cancel(late);
  },

  /** The client of the other maker, whose account is looked at before every job. */
  'a job of Codex': async (stage) => {
    const { qualify, requestOf, start } = await ready(stage);
    const events = [
      says({ thread_id: 'native-thread', type: 'thread.started' }),
      says({ item: { text: REVIEW, type: 'agent_message' }, type: 'item.completed' }),
      says({ type: 'turn.completed', usage: { cached_input_tokens: 50, input_tokens: 100, output_tokens: 20 } }),
    ];
    await stage.places({ 'home/behaviour': behaviour([waits('go'), ...events]) });
    const good = await qualify(requestOf(1));
    const logins = {
      'an API key': "say 'Logged in using an API key - sk-secret' >&2",
      'nobody at all': "say 'Not logged in' >&2; exit 1",
      'no answer': 'exit 9',
      // The last one may.
      'somebody of whom nothing else is said': "say 'Logged in as person@example.invalid'",
    };
    for (const [name, login] of Object.entries(logins)) {
      await stage.places({ 'home/login': `${login}\n` });
      await start(name, requestOf(1), choice(good, CODEX));
    }
    await stage.ends('go');
    const limited = says({ message: 'rate limited', type: 'error' });
    await stage.places({ 'home/behaviour': behaviour([waits('go-again'), events[0], limited]) });
    await start('limited', requestOf(1), choice(await qualify(requestOf(1)), CODEX));
    await stage.ends('go-again');
  },

  /** Only the account that was named may pay. */
  'a job of a pinned account': async (stage) => {
    const account = (name) => ({
      authMethod: 'claude.ai',
      email: `${name}@example.invalid`,
      loggedIn: true,
      orgId: name,
    });
    const pins = {
      claude: { accountFingerprint: claudeAccountFingerprint(account('one')) },
      // The one that the stand-in for the app server of Codex is signed in to.
      codex: { accountFingerprint: '0ba6bd87ec7119cf' },
    };
    const { qualify, requestOf, start } = await ready(stage, pins);
    await stage.sees(seen('claude-code', { ...pins.claude, authMethod: 'claude.ai', observedAt: at(-1) }));
    await stage.sees(seen('codex', { ...pins.codex, authMethod: 'chatgpt', observedAt: at(-1) }));
    await stage.places({ 'home/behaviour': reviews('go') });
    const good = await qualify(requestOf(1));
    for (const answer of [JSON.stringify(account('two')), '{"loggedIn":false}', 'nothing']) {
      await stage.places({ 'home/account': answer });
      await start(`claude ${answer.length}`, requestOf(1), choice(good));
    }
    await stage.places({ 'home/account': JSON.stringify(account('one')) });
    await start('claude', requestOf(1), choice(good));
    await stage.ends('go');
    await stage.places({ 'home/mode': 'api' });
    await start('codex api', requestOf(1), choice(good, CODEX));
    // It ends at once, and says nothing of an account.
    await stage.removes('home/mode');
    await start('codex silent', requestOf(1), choice(good, CODEX));
    await stage.places({ 'home/mode': 'ok' });
    await stage.places(settings(stage, { ...pins, codex: { accountFingerprint: 'fedcba9876543210' } }));
    stage.later(5 * MINUTE);
    await stage.sees(
      seen('codex', { accountFingerprint: 'fedcba9876543210', authMethod: 'chatgpt', observedAt: at(1) }),
    );
    await stage.reads(quota('codex', 30, at(2)));
    await start('codex other', requestOf(1), choice(await qualify(requestOf(1)), CODEX));
  },

  /** An engine that comes after one that died. */
  'jobs that were left behind': async (stage) => {
    const { cancel, qualify, requestOf, runs, start } = await ready(stage, {
      delegation: { defaults: { maxConcurrentPerPool: 4 } },
    });
    const alone = [waits('begin'), ...waitsAlone('go', INIT), result(REVIEW)];
    await stage.places({ 'home/behaviour': behaviour(alone) });
    const good = await qualify(requestOf(1));
    const left = await runs('left', requestOf(1));
    await stage.awaits('running', 'begin');
    await stage.begins();
    await stage.recovers();
    await stage.recovers();
    await qualify(requestOf(1));
    await start('its place', requestOf(1), choice(good));
    await cancel(left);
    // Whoever started it hears of its end after all.
    await stage.ends('go');
    await cancel(left);

    // Rows of every kind, from one that is whole. No process carries their mark.
    const copy = (id, changes) => {
      const other = { idempotency_key: `'${keyOf(id)}'`, job_id: `'${id}'`, launch_marker: `'${MARKER}'`, ...changes };
      const columns = Object.keys(other).join(', ');
      return `CREATE TEMP TABLE copied AS SELECT * FROM delegation_jobs WHERE idempotency_key = '${keyOf('left')}';
        UPDATE copied SET (${columns}) = (${Object.values(other).join(', ')}), released_at = NULL,
          release_evidence = NULL, ended_at = NULL, failure_reason = NULL, result_kind = NULL, result_json = NULL;
        INSERT INTO delegation_jobs SELECT * FROM copied;
        DROP TABLE copied;`;
    };
    const target = (digit) => `'${digit.repeat(40)}'`;
    await stage.sql(
      copy('requested', { head_sha: target('1'), pid: 'NULL', started_at: 'NULL', state: "'requested'" }),
    );
    await stage.sql(copy('starting', { head_sha: target('2'), state: "'starting'" }));
    await stage.sql(copy('unread', { head_sha: target('3'), request_json: `'{"x":1}'`, state: "'running'" }));
    await stage.sql(copy('unmarked', { head_sha: target('4'), launch_marker: 'NULL', state: "'running'" }));
    await stage.sql(
      copy('broken', { head_sha: target('5'), launch_marker: `'broken' || char(10)`, state: "'running'" }),
    );
    await stage.sql(copy('elsewhere', { head_sha: target('6'), machine_id: "'another-machine'", state: "'running'" }));
    for (const id of ['requested', 'unread', 'elsewhere']) {
      await cancel(id);
    }
    await stage.begins();
    await stage.recovers();
    for (const id of ['requested', 'unread', 'unmarked', 'broken', 'elsewhere']) {
      await cancel(id);
    }

    // One that was lost already is let go by the next start, wherever that one goes.
    await stage.sql(copy('lost', { head_sha: target('7'), state: "'lost'" }));
    await stage.places({ 'home/behaviour': reviews('go-after') });
    await start('after them', requestOf(2), choice(await qualify(requestOf(2))));
    await stage.ends('go-after');
    await stage.sql(copy('damaged', { head_sha: target('8'), state: "'running'" }));
    await stage.sql(`UPDATE delegation_jobs SET result_json = '{' WHERE job_id = 'damaged'`);
    await stage.recovers();
    await cancel('damaged');
  },

  /** The engine is told to end. */
  'jobs that end with the engine': async (stage) => {
    const { requestOf, runs, start, qualify } = await ready(stage, {
      delegation: { defaults: { maxConcurrentPerPool: 3 } },
    });
    await stage.stops();
    const good = await qualify(requestOf(1));
    await start('stopped', requestOf(1), choice(good));
    await stage.begins();
    await stage.places({ 'home/behaviour': behaviour([waits('begin'), INIT, 'stay']) });
    await runs('stopped', requestOf(1));
    await stage.awaits('running', 'begin');
    await stage.stops();
    // A row that nothing leads from to a process.
    await stage.begins();
    await stage.places({ 'home/behaviour': behaviour([waits('begin-again'), INIT, 'stay']) });
    await runs('one', requestOf(1));
    await stage.awaits('running', 'begin-again');
    await stage.sql(`INSERT INTO delegation_jobs (job_id, machine_id, idempotency_key, request_digest, request_json, action,
        task_category, attempt_number, state, requested_at, updated_at, trace_version)
      SELECT 'requested', machine_id, '${keyOf('requested')}', request_digest, request_json, action, task_category, 1, 'requested',
        requested_at, updated_at, trace_version FROM delegation_jobs LIMIT 1`);
    await stage.stops();
  },

  /** Which route had best review a session. Nothing is written for that. */
  'the review of a session': async (stage) => {
    await ready(stage, {
      claude: { accountFingerprint: '0123456789abcdef', alternateModels: ['Opus'], model: 'Fable' },
    });
    const recommend = (source, target = {}) =>
      stage.command(
        {
          command: 'qualify-review-routing',
          target: { desktopSessionId: null, harness: 'claude', sourceSessionId: 'cli-1', ...target },
        },
        { source },
      );
    await recommend();
    await stage.sees(seen('claude-code', { accountFingerprint: '0123456789abcdef', observedAt: at(-1) }));
    const outcomes = ['success', 'warning', 'failed', 'skipped', 'timed-out', 'not-run'];
    for (const lastOutcome of outcomes) {
      await recommend(entry({ lastOutcome }));
    }
    await recommend(entry({ lastFinishedAt: undefined }));
    await recommend(entry({ lastFinishedAt: at(-5) }));
    await recommend(entry({ policy: 'disabled', lifecycle: 'dormant' }));
    await recommend(entry({ availability: 'not-detected', lifecycle: 'dormant' }));
    await stage.sql(`INSERT INTO claude_desktop_sessions (machine_id, desktop_session_id, account_directory,
        organization_directory, cli_session_id, prior_cli_session_ids_json, file_path, file_modified_at, observed_at, format,
        content_hash, title, title_source, created_at, last_activity_at, archived, cwd, written_branches_json,
        open_suggestions_json, resolved_suggestions_json, declared_pull_requests_json, side_session_notes_json,
        first_imported_at, last_imported_at)
      VALUES ('engine-machine', 'local-one', 'account-a', 'org-a', 'cli-1', '[]', 'fixture.json', '${at(-60)}', '${at(-60)}',
        'claude-desktop-session-v1', 'hash', 'A private title', 'auto', '${at(-60)}', '${at(-60)}', 0, '/work/widgets', '[]',
        '[]', '{}', '[]', '[]', '${at(-60)}', '${at(-60)}')`);
    await recommend(entry());
    await recommend(entry(), { desktopSessionId: 'local-one' });
    const widgets = { targets: [{ kind: 'project', projectLabel: 'widgets' }] };
    await stage.places(settings(stage, { claude: widgets, codex: { authorization: 'forbidden' } }));
    await recommend(entry(), { desktopSessionId: 'local-one' });
    await recommend(entry(), { sourceSessionId: 'nobody' });
    await stage.places({ 'home/.config/ai-usage/config.json': '{}' });
    await recommend(entry());
    await stage.places({ 'home/.config/ai-usage/config.json': '{' });
    await recommend(entry());
  },
};

/** None holds a path, so the digest of each one is the same everywhere. */
const unread = [
  '{}',
  '{"b":2,"a":1}',
  // A member of this name is lost at any depth, whatever it holds.
  '{"__proto__":{"a":1}}',
  '{"__proto__":null}',
  '{"__proto__":7}',
  '{"__proto__":["a"],"b":1}',
  '{"a":{"__proto__":{"b":1}}}',
  '{"a":{"__proto__":null,"b":1}}',
  '{"a":{"b":{"__proto__":7,"c":1}}}',
  '{"a":[{"__proto__":{"b":1}},{"__proto__":null},[{"__proto__":7,"b":1}]]}',
  '{"a":{"__proto__":{"__proto__":{"b":1},"c":1}}}',
  '{"a":"__proto__","b":["__proto__"],"proto":1,"__proto":2,"constructor":3,"prototype":{"a":1}}',
  // Names that are indexes come first and in their own order, the others in the one of their UTF-16 units.
  '{"b":1,"10":2,"9":3,"a":4,"0":5}',
  '{"01":1,"1":2,"-1":3,"1.5":4,"+1":5,"1e3":6," 1":7}',
  '{"4294967294":1,"4294967295":2,"4294967296":3,"4294967293":4,"5":5}',
  '{"\u{ffee}":1,"\u{1f600}":2,"\u{e000}":3,"é":4,"Z":5,"a":6,"":7,"\u{10ffff}":8}',
  '{"a":{"\u{1f600}":1,"\u{ffee}":2,"10":3,"9":4}}',
  // Numbers are written again as JavaScript writes them.
  '{"a":[1e21,1e20,-0,0,0.1,1e-7,1e-6,123456789012345680000]}',
  '{"a":[1.0,1e3,-1.50,5e-324,1.7976931348623157e308,9007199254740993,0.30000000000000004]}',
  '{"a":[1e400,-1e400]}',
  '{"a":[]}',
  '{"a":[3,1,[2,"b"],{"d":1,"c":[]},null,true,false,""]}',
  '{"a":"\\u0000\\u001f\\"\\\\\\/\\u007f\\u2028é\u{1f600}"}',
];

const written = {};
for (const [name, scene] of Object.entries(scenes)) {
  const stage = await createStage();
  try {
    await scene(stage);
    written[name] = stage.steps;
  } finally {
    await stage.close();
  }
}
// One line for each step.
const lines = Object.entries(written).map(([name, steps]) => {
  const each = steps.map((step) => `    ${JSON.stringify(step)}`);
  return `  ${JSON.stringify(name)}: [\n${each.join(',\n')}\n  ]`;
});
await Bun.write(path.join(import.meta.dir, 'delegation-jobs.json'), `{\n${lines.join(',\n')}\n}\n`);
const digesting = await createStage();
const digests = {};
try {
  await digesting.places(settings(digesting));
  for (const request of unread) {
    digests[request] = await digesting.digest(request);
  }
} finally {
  await digesting.close();
}
await Bun.write(path.join(import.meta.dir, 'delegation-digests.json'), `${JSON.stringify(digests, null, 2)}\n`);
const count = Object.values(written).reduce((sum, steps) => sum + steps.length, 0);
const fails = Object.entries(written).flatMap(([name, steps]) =>
  steps.flatMap((step, index) => (step.fails ? [`${name} ${index}`] : [])),
);
process.stdout.write(`${Object.keys(written).length} scenes, ${count} steps, these failed: ${fails.join(', ')}\n`);
const { size } = await stat(path.join(import.meta.dir, 'delegation-jobs.json'));
process.stdout.write(`${size} bytes\n`);
