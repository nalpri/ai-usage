/** Run with Bun. Only the stand-in in a fresh home answers the probes and reads the synthetic prompt. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

const reference = (name) => import(resolve(import.meta.dir, '../../../..', 'packages/local-collectors/src', name));
const { claudeReviewWorkerAdapter } = await reference('claude-review-worker.ts');
const { codexReviewWorkerAdapter } = await reference('codex-review-worker.ts');
const { ReviewWorkerLaunchError } = await reference('review-worker.ts');
const { DELEGATION_OUTPUT_JSON_SCHEMA } = await import(
  resolve(import.meta.dir, '../../../..', 'packages/report-core/src/delegation-result.ts')
);

const tools = process.env.PATH.split(':').filter(isAbsolute).join(':');
const marker = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const prompt = 'Synthetic prompt\n<<<patch\n+é\n>>>end of patch\n';
const read = (file) => readFileSync(file, 'utf8');
const run = async (adapter, mode) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'worker-')));
  try {
    const checkoutPath = join(home, 'repo');
    const privateDirectory = join(home, 'job');
    const copies = join(home, 'copies');
    for (const dir of [checkoutPath, privateDirectory, copies]) {
      mkdirSync(dir, { mode: 0o700 });
    }
    const executable = join(home, 'client');
    symlinkSync(join(import.meta.dir, '../clients/worker'), executable);
    writeFileSync(join(home, 'mode'), mode);
    const env = {
      HOME: home,
      LANG: 'C',
      LC_ALL: 'C',
      PATH: tools,
      TZ: 'UTC',
      XDG_CONFIG_HOME: join(home, 'xdg'),
      CLAUDE_CONFIG_DIR: join(home, 'claude'),
      CODEX_HOME: join(home, 'codex'),
      AI_USAGE_DELEGATION_DEPTH: '0',
      ANTHROPIC_API_KEY: 'synthetic',
      CODEX_API_KEY: 'synthetic',
      OPENAI_API_KEY: 'synthetic',
      LEAKED_SECRET: 'synthetic',
    };
    // The qualification commands inherit the bounded environment of Bun.
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('XDG_')) {
        Reflect.deleteProperty(process.env, key);
      }
    }
    Object.assign(process.env, { HOME: home, PATH: tools, LANG: 'C', LC_ALL: 'C', TZ: 'UTC' });
    const spec = {
      checkoutPath,
      effort: 'high',
      heartbeatMs: 15_000,
      launchMarker: marker,
      maxOutputBytes: 65_536,
      maxTurns: 7,
      model: 'declared',
      outputSchema: adapter.harness === 'codex' ? DELEGATION_OUTPUT_JSON_SCHEMA : null,
      privateDirectory,
      prompt,
      timeoutMs: 60_000,
    };
    const init = [];
    const launch = await adapter.launch(
      spec,
      {
        onInit: (id, model) => {
          init.push([id, model]);
        },
      },
      { env, executable },
    );
    const outcome = await launch.outcome;
    if (readdirSync(privateDirectory).length !== 0) {
      throw new Error('The worker left a private file behind');
    }
    const end = {
      ...outcome,
      durationMs:
        adapter.harness === 'claude-code' && ['success', 'exit', 'result-only'].includes(mode)
          ? outcome.durationMs
          : null,
    };
    if (mode !== 'success') {
      return { init, end };
    }
    const record = (name) => read(join(home, name)).replaceAll(home, '$HOME').replaceAll(`PATH=${tools}`, 'PATH=$PATH');
    const files = {};
    for (const name of readdirSync(copies).sort()) {
      const file = join(copies, name);
      files[name] = { mode: statSync(file).mode % 0o1000, contents: read(file) };
    }
    return {
      args: record('args'),
      probes: record('probes'),
      directory: record('directory'),
      environment: record('environment'),
      input: record('input'),
      files,
      guarantee: launch.guarantee,
      init,
      end,
    };
  } catch (error) {
    if (!(error instanceof ReviewWorkerLaunchError) || existsSync(join(home, 'leader'))) {
      throw error;
    }
    return { kind: error.kind, message: error.message };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};

const answers = {};
for (const adapter of [claudeReviewWorkerAdapter, codexReviewWorkerAdapter]) {
  const modes = [
    'success',
    'dead',
    'exit',
    'error',
    'garbage',
    'flags',
    'optional',
    'version',
    'probe-error',
    'overflow',
    'line',
    'echo',
    'prompt',
    'nested',
  ];
  modes.push(
    ...(adapter.harness === 'codex'
      ? [
          'array',
          'primitive',
          'infinite',
          'folded',
          'redactions',
          'twice',
          'partial',
          'config-race',
          'fallback',
          'blank',
        ]
      : ['result-only', 'absent']),
  );
  const results = {};
  for (const mode of modes) {
    results[mode] = await run(adapter, mode);
  }
  answers[adapter.harness] = results;
}
const text = `${JSON.stringify(answers, null, 2)}\n`;
if (text.includes(tools) || text.includes(tmpdir())) {
  throw new Error('Local path in the answers');
}
writeFileSync(join(import.meta.dir, 'workers.json'), text);
