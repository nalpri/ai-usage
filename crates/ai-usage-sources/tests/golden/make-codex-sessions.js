/**
 * Writes `codex-sessions.json` from the TypeScript application: what it collects from synthetic histories of Codex.
 * `bun crates/ai-usage-sources/tests/golden/make-codex-sessions.js [seed] [homes] [file]`, where the last three are for
 * other histories than the ones that are kept.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';

const NOW = '2026-12-24T03:00:00.000Z';
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...parts) {
    super(...(parts.length === 0 ? [NOW] : parts));
  }

  static now() {
    return RealDate.parse(NOW);
  }
};
const [seed = '163', count = '24', file = path.join(import.meta.dir, 'codex-sessions.json')] = process.argv.slice(2);
const root = path.resolve(import.meta.dir, '../../../..');
const collectors = path.join(root, 'packages/local-collectors');
const reference = async (name) => await import(path.join(root, 'packages', name));
const { Effect } = await import(Bun.resolveSync('effect', collectors));
const { createLocalHistoryStorage, LocalHistoryStorage } = await reference('local-machine/src/local-history.ts');
const { readCodexUsageSessionsResultWith } = await reference('local-collectors/src/codex-history.ts');
const { collectCodexResultWith } = await reference('local-collectors/src/collectors/codex.ts');
const { stripProjectPath } = await reference('local-collectors/src/rtk-enrichment.ts');
const { toSerializedMergeRow } = await reference('report-core/src/merge-bundle.ts');
const { prepareMergeRow } = await reference('usage-store/src/local-rows.ts');

/** The same numbers for the same seed. */
let state = Number(seed);
const random = () => {
  state = (state + 0x6d_2b_79_f5) % 0x1_00_00_00_00;
  return createHash('sha256').update(String(state)).digest().readUIntBE(0, 6) / 2 ** 48;
};
const below = (limit) => Math.floor(random() * limit);
const pick = (values) => values[below(values.length)];
const chance = (likelihood) => random() < likelihood;
const maybe = (likelihood, make) => (chance(likelihood) ? make() : undefined);
const several = (limit, make) => Array.from({ length: below(limit + 1) }, make);
const shuffled = (values) =>
  values
    .map((value) => [random(), value])
    .sort((a, b) => a[0] - b[0])
    .map(([, value]) => value);
const uuid = () => {
  const digits = createHash('sha256').update(`id${random()}`).digest('hex');
  return `${digits.slice(0, 8)}-${digits.slice(8, 12)}-7${digits.slice(12, 15)}-8${digits.slice(15, 18)}-${digits.slice(18, 30)}`;
};

const MODELS = [
  'gpt-5.5',
  'gpt-5.6-sol',
  'gpt-5.2-codex',
  'gpt-5.6-luna',
  'gpt-6.3-astra',
  'unheard-of-model',
  'codex',
  '',
];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', undefined, null, ' '];
const DIRECTORIES = [
  '/work/alpha',
  '/work/beta/',
  '/work/ga mma',
  '/',
  '',
  '//',
  'relative/delta',
  '/work/é/😀',
  '/work/x/..',
  null,
  undefined,
];
const LINES = [
  'Fix the login form',
  'Fix it. Then run the tests',
  'What is 1.5 of 3? Tell me',
  '# Task',
  '## A heading ##',
  '####### not a heading',
  '#no heading',
  '   # Indented heading',
  '    # Four blanks',
  '```',
  '```ts',
  '```log',
  '``` console output',
  '````log',
  '````',
  '`````log',
  '~~~',
  '~~~ terminal',
  '  ```',
  '``` ',
  '```not closing',
  '2026-01-01T10:00:00Z started',
  '[2026-01-01 10:00:00.123] started',
  'ERROR something failed',
  '[warn] careful',
  'warning: careful',
  'information for you',
  '{"level":"info","text":"x"}',
  '    at Object.run (file.js:1:2)',
  'Caused by: another one',
  'java.lang.IllegalStateException: no',
  'TypeError: x is not a function',
  '',
  '',
  ' ',
  '\u{FEFF}\u{A0}',
  'İstanbul ſtraße K…',
  'See [@src/login.ts](file:///work/alpha/src/login.ts) please.',
  'See [@src/login.ts](FILE:///work/alpha/src/login.ts) and [@b](file:///b)!',
  '<context>',
  '</context>',
  '<context kind="x">inner</context >',
  '<Context>upper</CONTEXT>',
  '<contexts>not one</contexts>',
  '<image name=[Image #1] path="/tmp/x.png">',
  '</image>',
  '<image />',
  '<system-reminder>secret</system-reminder>',
  '<log>line one',
  '</log>',
  '</logs>',
  '<output type="x">text</output>',
  '[log] inner [/console] after',
  '[terminal]',
  '[/terminal]',
  'a'.repeat(198),
  '😀 '.repeat(90),
  'w'.repeat(199),
  'word '.repeat(60),
  'end!)',
  'end…',
  'x\u{85}y\u{2028}z',
  'tab\tand\u{B}more',
];
const PREAMBLES = [
  '# AGENTS.md instructions for /work',
  '<environment_context>\n  <cwd>/work</cwd>\n</environment_context>',
  '<user_instructions>x</user_instructions>',
  '# Context from my IDE setup:\n## My request\nDo it',
  '#  Files mentioned by the user:\n\n## My request for Codex:\nRead it',
  'Caveat: x',
  '[Request interrupted by user]',
  'The following is the Codex agent history whose request action you are assessing.',
  'ab',
  ' a ',
  '',
];
const prompt = () => {
  if (chance(0.15)) {
    return pick(PREAMBLES);
  }
  return Array.from({ length: 1 + below(chance(0.4) ? 9 : 2) }, () => pick(LINES)).join(chance(0.1) ? '\r\n' : '\n');
};
const REMOTES = [
  'https://github.com/example/project.git',
  'git@github.com:example/project.git',
  'ssh://git@gitlab.example.com:2222/group/project.git',
  'https://user:secret@bitbucket.org/team/project',
  'https://user:pass@example.com/a/b?token=1#x',
  '/srv/git/project.git',
  'file:///srv/git/project',
  '../elsewhere',
  'C:\\work\\project',
  'not a url',
  '',
  ' ',
  7,
  null,
  undefined,
];
const git = () => ({
  branch: pick(['main', 'feature/x', '', ' ', 'HEAD', 'a'.repeat(300), 5, null, undefined]),
  commit_hash: pick([
    uuid().replaceAll('-', '').padEnd(40, 'a'),
    'ABCDEF0123'.repeat(4),
    'abc',
    '',
    12,
    null,
    undefined,
  ]),
  repository_url: pick(REMOTES),
});

const ODD = [null, '', ' ', 'x', 0, -1, 1.5, 7, 1e300, 9_007_199_254_740_991, 9_007_199_254_740_992, [], {}, true];
/** Another value somewhere in a record. */
const damaged = (value) => {
  const names = Object.keys(value);
  if (names.length === 0) {
    return value;
  }
  const name = pick(names);
  const member = value[name];
  if (member && typeof member === 'object' && !Array.isArray(member) && chance(0.7)) {
    return { ...value, [name]: damaged(member) };
  }
  if (chance(0.3)) {
    const { [name]: _, ...rest } = value;
    return rest;
  }
  return { ...value, [name]: pick(ODD) };
};
const written = (date) => {
  const iso = new Date(date).toISOString();
  if (chance(0.97)) {
    return iso;
  }
  return pick([
    iso.replace('Z', '+00:00'),
    iso.replace('.000Z', 'Z'),
    date,
    date / 1000,
    'yesterday',
    '',
    null,
    undefined,
  ]);
};
const seconds = (date) => (chance(0.95) ? date / 1000 : pick([undefined, null, String(date / 1000), -1, 1e14]));

/** One history file, as its records come. */
class Rollout {
  records = [];

  constructor(at, home) {
    this.at = at;
    this.home = home;
    this.total = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
  }

  wait(limit = 90) {
    this.at += below(limit) * 1000 + (chance(0.2) ? below(1000) : 0);
  }

  write(type, payload, at = this.at) {
    this.records.push({
      timestamp: written(at),
      ...maybe(0.2, () => ({ ordinal: this.records.length })),
      type,
      payload,
    });
  }

  usage(used) {
    const { input_tokens, output_tokens } = used;
    return {
      ...used,
      ...maybe(0.5, () => ({ reasoning_output_tokens: below(output_tokens + 1) })),
      total_tokens: input_tokens + output_tokens,
    };
  }

  response() {
    const input = below(chance(0.1) ? 2_000_000 : 20_000);
    return { input_tokens: input, cached_input_tokens: below(input + 1), output_tokens: below(3000) };
  }

  count(at = this.at) {
    const used = this.response();
    if (chance(0.06)) {
      this.total = pick([
        () => ({ input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 }),
        () => this.response(),
      ])();
    }
    const total = {};
    for (const [name, value] of Object.entries(this.total)) {
      total[name] = value + used[name];
    }
    this.total = total;
    const limits = maybe(this.home.subscription, () => ({ rate_limits: { primary: { used_percent: 5 } } }));
    const info = chance(0.04)
      ? null
      : { total_token_usage: this.usage(total), ...maybe(0.9, () => ({ last_token_usage: this.usage(used) })) };
    this.write('event_msg', { type: 'token_count', info, ...limits }, at);
    if (chance(0.1)) {
      this.records.push(this.records.at(-1));
    }
  }

  ask(request) {
    const passthrough = maybe(0.1, () => ({ internal_chat_message_metadata_passthrough: { turn_id: this.turn } }));
    if (chance(0.8)) {
      const content = chance(0.9) ? [{ type: 'input_text', text: request }] : request;
      this.write('response_item', { type: 'message', role: 'user', content, ...passthrough });
    }
    if (chance(0.7)) {
      this.write('event_msg', { type: 'user_message', [chance(0.95) ? 'message' : 'text']: request, ...passthrough });
    }
  }

  call() {
    const id = `call-${below(1_000_000)}`;
    if (chance(0.7)) {
      const type = pick([
        'function_call',
        'custom_tool_call',
        'web_search_call',
        'tool_search_call',
        'local_shell_call',
      ]);
      this.write('response_item', { type, name: 'exec_command', arguments: '{"cmd":"ls"}', call_id: id });
      this.write('response_item', { type: 'function_call_output', call_id: id, output: 'ok' });
      return;
    }
    const isLater = chance(0.4);
    const name = `${chance(0.2) ? 'functions.' : ''}request_user_input${isLater ? '_async' : ''}`;
    const questions = Array.from({ length: 1 + below(3) }, (_, index) => ({
      ...maybe(0.95, () => ({ id: `question-${chance(0.9) ? index : 0}` })),
      [isLater ? 'title' : 'question']: chance(0.1) ? ` ${'long '.repeat(500)}` : pick(LINES),
      ...maybe(0.2, () => ({ isSecret: chance(0.5) })),
    }));
    const args = chance(0.05) ? pick(ODD) : { questions };
    this.write('response_item', {
      type: chance(0.9) ? 'function_call' : 'custom_tool_call',
      name,
      [chance(0.9) ? 'arguments' : 'input']: chance(0.9) ? JSON.stringify(args) : args,
      call_id: chance(0.95) ? id : pick(ODD),
    });
    this.wait();
    if (chance(0.8)) {
      const answers = Object.fromEntries(
        questions.map((question) => [question.id, { answers: several(2, () => pick(['yes', ' ', 'no'])) }]),
      );
      const output = pick([
        { answers },
        { answers },
        { accepted: true },
        { accepted: false },
        { error: 'not now' },
        'request_user_input is unavailable in Default mode',
        'Error: request_user_input_async is not available in Plan mode.',
        'cancelled',
      ]);
      const type = chance(0.9) ? 'function_call_output' : 'custom_tool_call_output';
      this.write('response_item', { type, call_id: id, output: chance(0.8) ? JSON.stringify(output) : output });
    }
  }

  compact(model) {
    const used = this.usage(this.response());
    const id = chance(0.9) ? `response-${below(1000)}` : pick(['', ' padded ', 'x'.repeat(600)]);
    const response = {
      response_id: id,
      session_id: this.id,
      thread_id: chance(0.95) ? this.id : 'another',
      turn_id: chance(0.95) ? this.turn : 'another',
      ...maybe(0.9, () => ({ model: chance(0.6) ? model : pick(MODELS) })),
      usage: { ...used, ...maybe(0.2, () => ({ cache_write_input_tokens: chance(0.8) ? 0 : 5 })) },
    };
    if (chance(0.95)) {
      this.write('token_usage_record', response);
    }
    if (chance(0.05)) {
      this.count();
    }
    const copy = chance(0.9) ? response : damaged(response);
    const [message, latest_token_usage_record] = ['', pick([copy, copy, null, undefined])];
    const replacement_history = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'old' }] }];
    this.write('compacted', { message, replacement_history, compaction_response_id: id, latest_token_usage_record });
  }

  noise() {
    pick([
      () => this.write('response_item', { type: 'reasoning', summary: [] }),
      () => this.write('event_msg', { type: 'agent_message', message: 'done' }),
      () => this.write('world_state', { full: true }),
      () => this.write('inter_agent_communication_metadata', { from: 'x' }),
      () => this.write(pick(['future_record', 'another.one', 'odd name', `type_${below(20)}`]), { type: 'x' }),
      () =>
        this.records.push(
          pick([
            '{"timestamp":"2026-01-01T00:00:00.000Z","type":"event_msg","payload":{"type":"token_count"',
            'user_message',
            '[]',
            '"task_started"',
            '{}',
            ' ',
            '{"type":"session_meta"}',
          ]),
        ),
      () =>
        this.records.push(`{"timestamp":"${NOW}","type":"future_record","payload":{"filler":"${'x'.repeat(5000)}"}}`),
      () => this.write('session_meta', { id: uuid(), cwd: '/work/other', source: 'cli' }),
    ])();
  }

  task(model, options = {}) {
    const { startedAt = this.at, turn = `turn-${uuid()}` } = options;
    this.turn = turn;
    const context = {
      ...maybe(0.95, () => ({ turn_id: turn })),
      cwd: '/work/alpha',
      model,
      [chance(0.8) ? 'effort' : 'reasoning_effort']: pick(EFFORTS),
    };
    if (chance(options.start ?? 0.97)) {
      this.write('event_msg', { type: 'task_started', turn_id: turn, started_at: seconds(startedAt) });
    }
    if (chance(0.97)) {
      this.write('turn_context', context);
    }
    if (chance(0.9)) {
      this.ask(options.request ?? prompt());
    }
    const steps = below(5);
    for (let step = 0; step < steps; step += 1) {
      this.wait();
      pick([
        () => this.count(),
        () => this.count(),
        () => this.count(),
        () => this.call(),
        () => this.call(),
        () => this.compact(model),
        () => this.noise(),
        () => this.write('turn_context', { ...context, model: pick(MODELS), effort: pick(EFFORTS) }),
        () => this.ask(prompt()),
      ])();
    }
    this.wait();
    if (chance(0.9)) {
      this.write('event_msg', {
        type: chance(0.9) ? 'task_complete' : 'turn_aborted',
        ...maybe(0.95, () => ({ turn_id: turn })),
        ...maybe(0.1, () => ({ started_at: seconds(startedAt) })),
        completed_at: seconds(this.at),
        duration_ms: chance(0.9) ? Math.max(0, this.at - startedAt - below(3000)) : pick(ODD),
      });
    }
  }

  text() {
    const lines = this.records
      .flatMap((record) => {
        const draw = random();
        if (draw < 0.01) {
          return [];
        }
        return draw < 0.02 ? [record, record] : [record];
      })
      .map((record) => {
        if (typeof record === 'string') {
          return record;
        }
        const odd = chance(0.02) ? damaged(record) : record;
        const line = JSON.stringify(odd);
        return chance(0.02) ? line.replaceAll('":', '": ').replaceAll(',"', ', "') : line;
      });
    if (chance(0.03)) {
      const from = below(lines.length);
      const to = below(lines.length);
      [lines[from], lines[to]] = [lines[to], lines[from]];
    }
    const text = lines.join(chance(0.05) ? '\r\n' : '\n');
    if (chance(0.1)) {
      return text.slice(0, text.length - below(60));
    }
    return chance(0.9) ? `${text}\n` : text;
  }
}

const REVIEW =
  'The following is the Codex agent history whose request action you are assessing.\nReviewed Codex session id: ';
const KINDS = [
  'person',
  'person',
  'person',
  'worker',
  'worker',
  'worker',
  'fork',
  'guardian',
  'review',
  'import',
  'plain',
];
const threadOf = (home) => {
  const kind = pick(KINDS);
  const above = home.threads.length > 0 && chance(0.9) ? pick(home.threads) : undefined;
  const parent = above?.id ?? pick([uuid(), 'nobody', undefined]);
  const at = (above?.at ?? home.at) + below(4000) * 1000;
  return { id: chance(0.97) ? uuid() : pick(['short', 'with-dash', ' padded ', 'é-id']), kind, parent, above, at };
};
const sourceOf = ({ kind, parent }) => {
  if (kind === 'worker') {
    const spawn = {
      parent_thread_id: parent,
      depth: 1,
      ...maybe(0.7, () => ({ agent_nickname: pick(['Euler', ' ', 'Noether  the 2nd']) })),
      ...maybe(0.5, () => ({ agent_role: 'explorer' })),
    };
    const source = { subagent: { thread_spawn: spawn } };
    return chance(0.95) ? source : JSON.stringify(source);
  }
  return (
    {
      guardian: { subagent: { other: 'guardian' } },
      review: { subagent: 'review' },
      plain: pick([undefined, null, '', { other: 1 }, { subagent: 'x' }, { subagent: { other: 'y' } }]),
    }[kind] ?? pick(['cli', 'exec', 'vscode', 'cli'])
  );
};
const metaOf = (thread) => {
  const { id, kind, parent, at } = thread;
  return {
    id,
    ...maybe(0.8, () => ({ timestamp: written(at) })),
    cwd: pick(DIRECTORIES),
    originator: pick(['codex_cli_rs', 'Codex Desktop', '', 7, 'x'.repeat(600)]),
    source: sourceOf(thread),
    thread_source: kind === 'person' ? pick(['user', 'user', undefined]) : pick(['subagent', undefined, 'user', '']),
    ...maybe(kind === 'fork' ? 1 : 0.03, () => ({
      [pick(['forked_from_id', 'forked_from', 'forked_from_thread_id'])]: parent,
    })),
    ...maybe(['guardian', 'review'].includes(kind) ? 0.6 : 0.05, () => ({ parent_thread_id: parent })),
    ...maybe(0.05, () => ({ subagent_history_start_ordinal: 4 })),
    ...maybe(0.4, () => ({ git: git() })),
  };
};
/** What came before, under the dates of the copy. The counters go on from there. */
const copyInto = (rollout, above) => {
  rollout.total = { ...above.total };
  if (chance(0.5)) {
    rollout.write('session_meta', { id: above.id, cwd: '/work/alpha', source: 'cli' });
  }
  for (let turn = 0; turn <= below(3); turn += 1) {
    rollout.task(pick(MODELS), {
      startedAt: above.at + turn * 1000,
      turn: chance(0.3) ? `rollout-${turn}` : undefined,
      start: 0.8,
    });
  }
};
const rolloutOf = (home, thread) => {
  const { id, kind, parent, above, at } = thread;
  const rollout = new Rollout(at, home);
  rollout.id = id;
  const model = pick(MODELS);
  if (chance(0.98)) {
    rollout.write('session_meta', metaOf(thread));
  }
  if (kind === 'import') {
    for (let turn = 0; turn <= below(3); turn += 1) {
      rollout.task('gpt-5.5', { turn: `external-import-turn-${turn}` });
    }
    return rollout;
  }
  if (above && ['worker', 'fork'].includes(kind) && chance(0.6)) {
    copyInto(rollout, above);
  }
  if (above && chance(0.1)) {
    rollout.total = { ...above.total };
    rollout.count();
  }
  for (let turn = 0; turn <= below(4); turn += 1) {
    rollout.wait(4000);
    const reviewed = chance(0.9) ? parent : 'nobody';
    rollout.task(chance(0.7) ? model : pick(MODELS), {
      request: kind === 'guardian' && chance(0.8) ? `${REVIEW}${reviewed}\nmore` : undefined,
      start: chance(0.9) ? 0.98 : 0,
    });
  }
  thread.total = rollout.total;
  return rollout;
};
const dayOf = (at) => new Date(at).toISOString().slice(0, 10).replaceAll('-', '/');
const nameOf = (thread) =>
  `rollout-${new Date(thread.at).toISOString().slice(0, 19).replaceAll(':', '-')}-${thread.id.trim()}`;

const filesOf = (home, thread) => {
  const stem = chance(0.95) ? nameOf(thread) : `odd${below(100)}`;
  const active = `sessions/${dayOf(thread.at)}/${stem}.jsonl`;
  const archived = `archived_sessions/${stem}.jsonl`;
  const text = rolloutOf(home, thread).text();
  const place = chance(home.archive ? 0.8 : 1) ? active : archived;
  const files = [{ path: chance(0.3) ? `${place}.zst` : place, text }];
  if (chance(0.08)) {
    // The same history twice, of which one is older.
    const other = pick([active, `${active}.zst`, ...(home.archive ? [archived, `${archived}.zst`] : [])]);
    files.push({ path: other, text: text.slice(0, below(text.length)) });
  }
  if (chance(0.08)) {
    // A Session that was resumed goes on in another file.
    const later = nameOf({ ...thread, at: thread.at + 5_000_000 });
    files.push({ path: `sessions/${dayOf(thread.at)}/${later}.jsonl`, text: rolloutOf(home, thread).text() });
  }
  if (chance(0.02)) {
    files[0] = { path: `${active}.zst`, damaged: true, text: 'no archive' };
  }
  return files;
};

const threadRow = (thread) => {
  const { id, kind, parent } = thread;
  const source = sourceOf(thread) ?? null;
  const first = kind === 'guardian' ? `${REVIEW}${parent}` : prompt();
  return [
    chance(0.95) ? id : pick([null, ' ', uuid()]),
    pick(DIRECTORIES) ?? null,
    pick([first, first, null]),
    typeof source === 'string' ? source : source && JSON.stringify(source),
    pick(['user', 'subagent', '', null]),
    pick([...MODELS, null]),
    pick([thread.at / 1000, thread.at / 1000, null, 0, -5, 1e14]),
    pick([thread.at / 1000 + 500, null]),
  ];
};

const homeOf = () => {
  const home = {
    at: Date.parse('2026-02-01T00:00:00Z') + below(280 * 86_400) * 1000,
    archive: chance(0.6),
    subscription: pick([0, 0.5, 1]),
    threads: [],
  };
  const files = new Map();
  const size = 1 + below(9);
  for (let index = 0; index < size; index += 1) {
    const thread = threadOf(home);
    home.threads.push(thread);
    for (const made of filesOf(home, thread)) {
      files.set(made.path, made);
    }
  }
  if (chance(0.3)) {
    // A Session whose file is not there any more.
    files.delete(pick([...files.keys()]));
  }
  if (chance(0.2)) {
    files.set('sessions/notes.txt', { path: 'sessions/notes.txt', text: 'nothing' });
  }
  if (!home.archive && chance(0.2)) {
    files.set('archived_sessions', { path: 'archived_sessions', text: 'no directory' });
  }
  const dates = shuffled([...files.values()].map((_, index) => index));
  const made = [...files.values()].map((entry, index) => ({ ...entry, modified: 1_790_000_000 + dates[index] * 10 }));
  const database = maybe(0.6, () => ({
    path: pick(['state_5.sqlite', 'sqlite/state_5.sqlite']),
    broken: maybe(0.1, () => pick(['no edges', 'no database'])),
    edges: home.threads
      .filter(() => chance(0.5))
      .flatMap(({ id, parent }) => [
        [parent ?? null, id],
        ...(chance(0.1) ? [[pick([uuid(), parent ?? null, id, ' ']), id]] : []),
      ]),
    threads: home.threads.filter(() => chance(0.8)).map(threadRow),
  }));
  return {
    files: made,
    database: database ?? null,
    budget: { files: chance(0.1) ? 1 + below(3) : null, record_bytes: chance(0.1) ? 4096 : null },
  };
};

/** One record each ten seconds. */
const fixedFile = (id, steps, meta = {}) => {
  let at = Date.parse('2026-08-20T23:59:00Z');
  const all = [['session_meta', { id, cwd: '/work/family', source: 'cli', ...meta }], ...steps];
  const lines = all.map(([type, payload]) => {
    at += 10_000;
    return JSON.stringify({ timestamp: new Date(at).toISOString(), type, payload });
  });
  return { id, path: `sessions/rollout-${id}.jsonl`, text: `${lines.join('\n')}\n` };
};
const fixedTask = (...steps) => [
  ['event_msg', { type: 'task_started', turn_id: 'turn' }],
  ['turn_context', { turn_id: 'turn', model: 'gpt-5.6-sol' }],
  ...steps,
  ['event_msg', { type: 'task_complete', turn_id: 'turn' }],
];

const REQUESTS = [
  'Fix it. Then run the tests',
  `${'a'.repeat(199)}😀`,
  `${'a'.repeat(198)}😀 more`,
  '```\nERROR one\nTypeError: two\nthree\n```\nWhy is that?',
  '```\nERROR one\ntwo\nthree\n```\nWhy is that?',
  '```console\nanything\n```\nWhy is that?',
  '``` my logs \r\nanything\r\n```\r\nWhy is that?',
  '````log\n```\nanything\n````\nWhy is that?',
  '~~~log\nanything\n```\nWhy is that?',
  '2026-01-01T10:00:00Z started\n    at one (x.js:1)\n\nWhy is that?',
  '```\n# not this one\n```\n# Task\n\nThe line below. And more',
  '# Task\n## Another heading\nThe line below',
  '# Task',
  '<context a="b">\nlong\n</context>\nDo it',
  '<image name=[Image #1] path="/x.png">\nLook at this',
  '<system-reminder>one</system-reminder><attachment />Do it',
  '<log>one</logs> <output>two</output> [log]three[/terminal] Do it',
  'Read [@src/a.ts](file:///work/src/a.ts) please',
  '# AGENTS.md instructions\nDo it',
  'ok',
];
const requestsHome = () => ({
  files: [
    ...REQUESTS.map((message, index) =>
      fixedFile(`request-${index}`, fixedTask(['event_msg', { type: 'user_message', message }])),
    ),
    // The event is what the person wrote, even when it makes no title.
    fixedFile(
      'written-twice',
      fixedTask(
        ['event_msg', { type: 'user_message', message: 'ok' }],
        ['response_item', { type: 'message', role: 'user', content: 'Not written by a person' }],
      ),
    ),
  ].map((made, index) => ({ ...made, modified: 1_790_000_000 + index })),
  database: null,
  budget: { files: null, record_bytes: null },
});

/** Sessions whose work, parent or price depends on another one or on the moment, which chance seldom makes. */
const familyHome = () => {
  const usage = (total) => ({
    input_tokens: total - 10,
    cached_input_tokens: 0,
    output_tokens: 10,
    total_tokens: total,
  });
  const counter = (total, last) => [
    'event_msg',
    { type: 'token_count', info: { total_token_usage: usage(total), last_token_usage: usage(last) } },
  ];
  const task = fixedTask;
  const compaction = (id) => [
    ['token_usage_record', { response_id: 'response', thread_id: id, turn_id: 'turn', usage: usage(70) }],
    ['compacted', { message: '', compaction_response_id: 'response' }],
  ];
  // Of these, no task tells the work that their counters do.
  const goesOn = [counter(500, 100), ...task()];
  const files = [
    fixedFile('root', task(counter(400, 400), counter(500, 100))),
    fixedFile('equal', goesOn),
    fixedFile('larger', [counter(501, 100), ...task()]),
    // The same compaction twice.
    fixedFile('compacted', [counter(500, 100), ...task(...compaction('compacted'), ...compaction('compacted'))]),
    fixedFile('orphan', goesOn),
    fixedFile('of-damaged', goesOn),
    fixedFile('of-two', goesOn),
    fixedFile('of-itself', goesOn),
    fixedFile('circle-1', goesOn),
    fixedFile('circle-2', goesOn),
    fixedFile('grandchild', goesOn),
    fixedFile('without-row', goesOn),
    fixedFile('guardian', task(counter(100, 100)), { source: { subagent: { other: 'guardian' } } }),
    // From one price to the next one.
    fixedFile('long', task(...Array.from({ length: 6 }, (_, index) => counter(100 * (index + 1), 100)))),
    // One task begins before the other one ends, and a third one long after.
    fixedFile('at-once', [
      ...['turn-1', 'turn-2'].flatMap((turn_id) => [
        ['event_msg', { type: 'task_started', turn_id }],
        ['turn_context', { turn_id, model: 'gpt-5.6-sol' }],
      ]),
      ...['turn-1', 'turn-2'].map((turn_id) => ['event_msg', { type: 'task_complete', turn_id }]),
      ['world_state', {}],
      ...fixedTask(),
    ]),
    fixedFile('copied', task(counter(100, 100))),
    { path: 'sessions/rollout-later-copied.jsonl.zst', damaged: true, text: 'no archive' },
    { path: 'sessions/rollout-damaged.jsonl.zst', damaged: true, text: 'no archive' },
  ];
  const spawned = JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: 'root', agent_nickname: 'Euler' } } });
  return {
    files: files.map((entry, index) => ({ ...entry, modified: 1_790_000_000 + index })),
    database: {
      path: 'state_5.sqlite',
      edges: [
        ['root', 'without-row'],
        ['root', 'equal'],
        ['root', 'larger'],
        ['root', 'compacted'],
        ['gone', 'orphan'],
        ['damaged', 'of-damaged'],
        ['root', 'of-two'],
        ['equal', 'of-two'],
        ['of-itself', 'of-itself'],
        ['circle-2', 'circle-1'],
        ['circle-1', 'circle-2'],
        ['equal', 'grandchild'],
      ],
      threads: [
        ['guardian', null, 'Look at this', spawned, null, null, null, null],
        ...files.slice(1, 11).map(({ id }) => [id, null, null, null, null, null, null, null]),
      ],
    },
    budget: { files: null, record_bytes: null },
  };
};

const writeHome = (home, { files, database }) => {
  const codex = path.join(home, '.codex');
  mkdirSync(path.join(codex, 'sessions'), { recursive: true });
  for (const { path: name, text, modified, damaged: isDamaged } of files) {
    const target = path.join(codex, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, name.endsWith('.zst') && !isDamaged ? zstdCompressSync(text) : text);
    utimesSync(target, modified, modified);
  }
  if (database) {
    const target = path.join(codex, database.path);
    mkdirSync(path.dirname(target), { recursive: true });
    if (database.broken === 'no database') {
      writeFileSync(target, 'no database at all, but long enough to be read as one'.repeat(20));
      return;
    }
    const db = new Database(target, { create: true });
    db.exec('PRAGMA synchronous = OFF');
    db.exec(
      'CREATE TABLE threads (id TEXT, cwd TEXT, first_user_message TEXT, source TEXT, thread_source TEXT, model TEXT, created_at INTEGER, updated_at INTEGER)',
    );
    for (const row of database.threads) {
      db.query('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(...row);
    }
    if (database.broken !== 'no edges') {
      db.exec('CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT)');
      for (const row of database.edges) {
        db.query('INSERT INTO thread_spawn_edges VALUES (?, ?)').run(...row);
      }
    }
    db.close();
  }
};

const collect = async (home, budget) => {
  const storage = createLocalHistoryStorage(home);
  const { readLines } = storage;
  if (budget.record_bytes !== null) {
    storage.readLines = (name, visit, limits) =>
      readLines(name, visit, { ...limits, maxLineBytes: budget.record_bytes });
  }
  const options = budget.files === null ? {} : { maxFiles: budget.files };
  const collected = collectCodexResultWith(readCodexUsageSessionsResultWith(undefined, options));
  return await Effect.runPromise(collected.pipe(Effect.provideService(LocalHistoryStorage, storage)));
};

const FIXED = [familyHome, requestsHome];
const MACHINE = { id: 'machine-1', label: 'Machine one' };
const temporary = mkdtempSync(path.join(tmpdir(), 'codex-golden-'));
const homes = [];
try {
  while (homes.length < Number(count)) {
    const home = (FIXED[homes.length] ?? homeOf)();
    const directory = path.join(temporary, String(homes.length));
    writeHome(directory, home);
    const result = await collect(directory, home.budget);
    rmSync(directory, { recursive: true });
    homes.push({
      ...home,
      retired: result.retiredSourceSessionIds,
      // As the engine imports them.
      rows: result.rows
        .map(stripProjectPath)
        .map((row) => JSON.stringify(prepareMergeRow(toSerializedMergeRow(row, MACHINE)).row)),
      // Skills are not collected with the Sessions.
      warnings: result.warnings
        .filter(({ operation }) => !operation.startsWith('skillObservation'))
        .map(({ operation, rejectedRecords, withheldSessions, affectedSessions, lastObservedAt }) => [
          operation,
          rejectedRecords ?? null,
          withheldSessions ?? null,
          affectedSessions ?? null,
          lastObservedAt ?? null,
        ]),
      work: result.workObservations,
    });
  }
} finally {
  rmSync(temporary, { recursive: true });
}
const lines = homes.map((home) => JSON.stringify(home));
await Bun.write(file, `{"now":${JSON.stringify(NOW)},"homes":[\n${lines.join(',\n')}\n]}\n`);
const sessions = homes.reduce((sum, { rows }) => sum + rows.length, 0);
process.stdout.write(`seed ${seed}: ${homes.length} homes, ${sessions} rows\n`);
