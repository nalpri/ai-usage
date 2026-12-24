/** Synthetic transcripts of Claude Code, the same ones for the same seed. */
import { createHash } from 'node:crypto';

let state = 0;
export const seedWith = (seed) => {
  state = Number(seed);
};
export const random = () => {
  state = (state + 0x6d_2b_79_f5) % 0x1_00_00_00_00;
  return createHash('sha256').update(String(state)).digest().readUIntBE(0, 6) / 2 ** 48;
};
export const below = (limit) => Math.floor(random() * limit);
export const pick = (values) => values[below(values.length)];
export const chance = (likelihood) => random() < likelihood;
export const maybe = (likelihood, make) => (chance(likelihood) ? make() : undefined);
export const several = (limit, make) => Array.from({ length: below(limit + 1) }, make);
export const uuid = () => {
  const digits = createHash('sha256').update(`id${random()}`).digest('hex');
  return `${digits.slice(0, 8)}-${digits.slice(8, 12)}-4${digits.slice(12, 15)}-8${digits.slice(15, 18)}-${digits.slice(18, 30)}`;
};
const agentId = () => uuid().replaceAll('-', '').slice(0, 17);

const MODELS = [
  'claude-opus-4-6',
  'claude-opus-4-6',
  'claude-sonnet-4-5-20250929',
  'claude-haiku-4-5-20251001',
  'claude-fable-5',
  'unheard-of-model',
  '<synthetic>',
  '',
];
const REQUESTS = [
  'Fix the login form',
  ' Fix\tit,\n then run   the tests ',
  'ok',
  ' a\u{85}b ',
  'é😀',
  '',
  '<command-name>/clear</command-name>',
  '<system-reminder>Not typed by a person</system-reminder>',
  '  Caveat: The messages below were generated',
  '[Request interrupted by user]',
  '#AGENTS.md instructions',
  'Read # AGENTS.md first',
];
const BRANCHES = ['main', 'main', 'feature/é 1', 'fix/a?b#c', `long-${'x'.repeat(260)}`, '', 'tab\tname', 'HEAD'];
const UNKNOWN_TYPES = ['brand-new', 'brand-new', 'with space/é', '😀', '', 'x'.repeat(70), ...'abcdefghij'];
const HOUSEKEEPING = [
  'mode',
  'last-prompt',
  'permission-mode',
  'attachment',
  'queue-operation',
  'file-history-snapshot',
];
const PULL_REQUESTS = [
  'https://github.com/example/alpha/pull/12',
  'https://github.com/example/alpha/pull/12',
  'https://github.com/example/alpha/pull/7?',
  'https://GitHub.com:443/example/alpha/../alpha/pull/7#',
  'https://gitlab.com/example/beta/-/merge_requests/3',
  'https://person:secret@github.com/example/alpha/pull/1',
  'https://github.com/example/alpha/pull/1?token=x',
  'http://github.com/example/alpha/pull/1',
  'not an address',
  '',
];
const ODD = [
  null,
  '',
  ' ',
  'x',
  0,
  -1,
  1.5,
  7,
  1e300,
  9_007_199_254_740_991,
  9_007_199_254_740_992,
  [],
  {},
  true,
  false,
];

/** One member anywhere in the value has another one, or is gone. */
const damaged = (value) => {
  const copy = structuredClone(value);
  let place = copy;
  for (;;) {
    const names = Object.keys(place);
    if (names.length === 0) {
      return copy;
    }
    const name = pick(names);
    if (place[name] !== null && typeof place[name] === 'object' && chance(0.7)) {
      place = place[name];
      continue;
    }
    if (chance(0.3)) {
      delete place[name];
    } else {
      const odd = pick(ODD);
      // The reference stops at a turn that began before there were dates, and with it the whole collection.
      place[name] = name === 'durationMs' && odd === Number.MAX_SAFE_INTEGER ? 1 : odd;
    }
    return copy;
  }
};

const written = (at) => {
  if (chance(0.97)) {
    return new Date(at).toISOString();
  }
  return pick([
    at,
    at + 0.5,
    new Date(at + 3_600_000).toISOString().replace('Z', '+01:00'),
    new Date(at).toISOString().slice(0, 10),
    'no date',
    null,
    '',
  ]);
};

const count = () => pick([0, 1, 12, 345, 6789, 12_345, 200_000, 3_000_000]);
const usage = () => ({
  input_tokens: count(),
  cache_creation_input_tokens: count(),
  cache_read_input_tokens: count(),
  output_tokens: count(),
  ...maybe(0.5, () => ({
    cache_creation: { ephemeral_5m_input_tokens: count(), ephemeral_1h_input_tokens: count() },
    server_tool_use: { web_search_requests: below(3) },
    service_tier: pick(['standard', 'priority']),
  })),
});

const thread = () => (chance(0.1) ? uuid().toUpperCase() : uuid());
const quoted = (text) => pick([`'${text}'`, `"${text}"`, text.replaceAll(' ', '\\ ')]);

/** A command that runs Codex, or nearly. `named` is the thread that it goes on with. */
const codexCommand = (named) => {
  const run = [
    ...several(1, () => pick(['A=1', "B='x y'", '"C"=1', 'D\\=1'])),
    ...(maybe(0.2, () => ['env', ...several(1, () => pick(['-i', 'E=1', '--ignore-environment', '-u']))]) ?? []),
    ...(maybe(0.2, () => ['timeout', pick(['600', '1.5', '10m', ''])]) ?? []),
    pick(['codex', 'codex', 'codex', '/opt/bin/codex', 'npx codex', '"codex"']),
    pick(['exec', 'exec', 'exec', 'exec', 'login']),
    ...several(3, () =>
      pick([
        '--json',
        '--full-auto',
        '-m gpt-6',
        '--model=gpt-6',
        '-C /work',
        '--cd',
        '--help',
        '-',
        '-x',
        '--color=never',
      ]),
    ),
    ...(maybe(named ? 0.95 : 0.1, () => ['resume', ...several(1, () => '--last'), named ?? thread()]) ?? []),
    ...several(1, () => '--'),
    ...several(2, () => quoted(pick(['Review it', 'a $HOME b', 'a `b` c', 'plain', '-x']))),
    ...several(1, () =>
      pick(['2>&1', '> out.log', '>> out.log 2>&1', '2>/dev/null', '< in.txt', '2>', '<<EOF', '3> x', '2>>e']),
    ),
  ].join(' ');
  const parts = [
    ...several(1, () => pick(['cd /work', 'cd -', 'cat log', 'X=1', 'echo $PWD', 'ls *', 'sleep 1'])),
    run,
    ...several(2, () => pick(['echo "exit=$?"', 'echo done', 'true', 'tail log', 'echo exit=$?', 'grep x y', run])),
  ];
  const line = parts.reduce(
    (left, right) => `${left}${pick([' && ', ' && ', '; ', ' ; ', ' | ', '\n', ' &\\\n& '])}${right}`,
  );
  return line + pick(['', '', '', ';', ' &&', ' # end', "'"]);
};

const codexOutput = (named) => {
  const id = named ?? thread();
  const lines = [
    pick([
      `session id: ${id}`,
      `  session id:${id}  `,
      JSON.stringify({ type: 'thread.started', thread_id: id }),
      `{"type":"thread\\u002estarted","thread_id":"${id}"}`,
      '{"type":"thread.started","thread_id":"none"}',
      `session id: ${id}x`,
      'nothing',
    ]),
    ...several(2, () => pick(['--------', '{broken', '{"type":"turn.started"}', 'text'])),
    ...several(1, () => `session id: ${thread()}`),
  ];
  return chance(0.2) ? lines.toReversed().join('\n') : lines.join('\r\n');
};

/** What the call of a Skill has with it. Of the last ones, nobody can say which Skill they mean. */
const SKILLS = [
  { skill: 'deploy', args: 'to staging' },
  { skill: 'deploy' },
  { skill: ' été 🖥️ ', args: ' ' },
  { name: 'review', args: 7 },
  { skill: ' ', name: 'review' },
  {},
  undefined,
];

const toolCall = (session) => {
  const id = chance(0.96) ? `toolu_${agentId()}` : undefined;
  const call = (name, input) => ({ type: 'tool_use', id, name, input });
  const kind = below(11);
  if (kind === 10) {
    return Object.assign(call('Skill', pick(SKILLS)), { isSkill: true });
  }
  if (kind < 4) {
    return call(pick(['Read', 'Edit', 'Bash', 'Grep']), { command: 'ls' });
  }
  if (kind < 6) {
    const agent = agentId();
    session.launched.push({ agent, call: id });
    return Object.assign(call(pick(['Agent', 'Task']), { description: 'Look', subagent_type: 'Explore' }), { agent });
  }
  if (kind === 6) {
    const run = `wf_${agentId()}`;
    session.launched.push({ agent: agentId(), run });
    return Object.assign(call('Workflow', { name: 'review' }), { run });
  }
  if (kind === 7) {
    const known = session.launched.length > 0 ? pick(session.launched).agent : 'reviewer';
    return call('SendMessage', { to: pick([known, ` ${known} `, 'reviewer', '', 7]), summary: 'More' });
  }
  const named = maybe(0.5, thread);
  return Object.assign(call('Bash', { command: codexCommand(named) }), { codex: { named } });
};

/** Claude Code gives the text of a Skill to the model as one more request, which names its directory. */
const skillTextOf = ({ id }) => ({
  message: {
    role: 'user',
    content: pick([
      [{ type: 'text', text: 'Base directory for this skill: /skills/deploy\n\n# Deploy' }],
      [{ type: 'text', text: '# Deploy\r\nBase directory for this skill:\t/skills/a b \r\n' }],
      [{ type: 'text', text: 'Base directory for this skill:' }],
      'Base directory for this skill: /skills/deploy',
    ]),
  },
  isMeta: true,
  sourceToolUseID: pick([id, id, undefined, 'toolu_lost']),
});

const resultOf = (call) => {
  let content = pick(['done', [{ type: 'text', text: 'done' }], [], undefined]);
  if (call.codex) {
    const output = codexOutput(chance(0.7) ? call.codex.named : undefined);
    content = pick([output, [{ type: 'image' }, { type: 'text', text: output }]]);
  }
  return {
    block: {
      type: 'tool_result',
      tool_use_id: call.id ?? 'toolu_lost',
      content,
      is_error: maybe(0.3, () => chance(0.5)),
    },
    outcome: call.isSkill
      ? pick([{ success: true }, { success: false }, { success: 'yes' }, undefined])
      : maybe(0.8, () => ({ agentId: call.agent, runId: call.run })),
  };
};

/** The records that the Session writes for one step. */
const step = (session) => {
  const tick = (most) => {
    session.at += below(most);
    return session.at;
  };
  const parent = () => {
    if (chance(0.95) || session.uuids.length === 0) {
      return session.uuids.at(-1) ?? null;
    }
    return pick([null, uuid(), pick(session.uuids), undefined, '']);
  };
  const record = (type, more, id = uuid()) => {
    const made = {
      parentUuid: parent(),
      isSidechain: session.isAgent || chance(0.005),
      cwd: session.folder,
      sessionId: session.owner,
      gitBranch: session.branch,
      entrypoint: session.entrypoint,
      type,
      ...more,
      uuid: maybe(0.98, () => id),
      timestamp: written(tick(60_000)),
    };
    if (made.uuid) {
      session.uuids.push(made.uuid);
    }
    return made;
  };
  const kind = below(20);
  if (kind < 5) {
    const text = pick(REQUESTS);
    const prompt = { role: maybe(0.9, () => 'user'), content: pick([text, [{ type: 'text', text }]]) };
    session.promptId = maybe(0.9, uuid);
    const made = record('user', { message: prompt, promptId: session.promptId, isMeta: maybe(0.1, () => true) });
    return [made, ...several(chance(0.05) ? 1 : 0, () => structuredClone(made))];
  }
  if (kind < 13) {
    const calls = several(2, () => toolCall(session));
    const blocks = [...several(2, () => ({ type: 'text', text: 'I look at it' })), ...calls];
    const message = { id: `msg_${agentId()}`, role: 'assistant', model: pick(session.models) };
    const requestId = maybe(0.9, () => `req_${agentId()}`);
    const said = maybe(0.98, usage);
    const plain = ({ agent: _agent, run: _run, codex: _codex, isSkill: _isSkill, ...block }) => block;
    const answers = (blocks.length === 0 ? [[]] : blocks.map((block) => [block])).map((content, index) =>
      record('assistant', {
        message: { ...message, content: content.map(plain), usage: said && { ...said, output_tokens: 10 * index } },
        requestId,
      }),
    );
    const results = calls.filter(() => chance(0.9)).map(resultOf);
    return [
      ...answers,
      ...results.map(({ block, outcome }) =>
        record('user', {
          message: { role: 'user', content: [block] },
          promptId: session.promptId,
          toolUseResult: outcome,
        }),
      ),
      ...calls.filter(({ isSkill }) => isSkill).map((call) => record('user', skillTextOf(call))),
    ];
  }
  if (kind === 13) {
    return [record('system', { subtype: 'turn_duration', durationMs: pick([1, 20_000, 60_000, 90_000, 0, 1e9]) })];
  }
  if (kind === 14) {
    return [
      {
        type: 'ai-title',
        aiTitle: pick(['Repair the login', 'Repair  it ', '', 'é😀'.repeat(60)]),
        timestamp: written(tick(10)),
      },
    ];
  }
  if (kind === 15) {
    return [
      {
        type: 'pr-link',
        sessionId: pick([session.id, session.id, undefined, uuid(), null]),
        prNumber: pick([12, 7, 0, null]),
        prUrl: pick(PULL_REQUESTS),
        prRepository: pick(['example/alpha', undefined, '', 'a\nb']),
        timestamp: written(tick(1000)),
      },
    ];
  }
  if (kind === 16) {
    session.folder = pick(session.folders);
    session.branch = pick([pick(BRANCHES), pick(BRANCHES), undefined, null]);
    return [];
  }
  if (kind === 17 && session.uuids.length > 2) {
    // Claude Code writes an attachment again behind another record.
    return [record('attachment', {}, pick(session.uuids.slice(-6)))];
  }
  return [
    {
      type: pick([...HOUSEKEEPING, pick(UNKNOWN_TYPES)]),
      sessionId: session.id,
      timestamp: maybe(0.3, () => written(session.at)),
    },
  ];
};

/** Records as Claude Code writes them, before anything happens to them. */
export const sessionOf = ({ id, owner = id, isAgent = false, folders, at, steps = 2 + below(24) }) => {
  const session = {
    id,
    owner,
    isAgent,
    folders,
    at,
    folder: pick(folders),
    branch: pick(BRANCHES),
    entrypoint: pick(['cli', 'sdk-cli', 'claude-desktop', undefined]),
    models: [pick(MODELS), pick(MODELS)],
    uuids: [],
    launched: [],
  };
  const records = Array.from({ length: steps }, () => step(session)).flat();
  return { records, launched: session.launched, end: session.at };
};

const forked = (records, id) =>
  records.map((record) =>
    'sessionId' in record ? { ...record, sessionId: id, forkedFrom: { sessionId: record.sessionId } } : record,
  );

/** The transcript of a Session that goes on from another one: its records come first, marked in one way or the other. */
export const continued = (origin, id, records) => [...(chance(0.5) ? forked(origin, id) : origin), ...records];

const lineOf = (record) => {
  const line = JSON.stringify(record);
  if (chance(0.995)) {
    return line;
  }
  return pick(['', '[]', 'null', '7', '{"type":"user"', line.slice(0, below(line.length)), `${line} `, `\t${line}`]);
};

/** The text of a transcript, with what happens to a file: some records are damaged, lost, repeated or out of order. */
export const textOf = (records) => {
  const isDamaged = chance(0.4);
  const lines = records.flatMap((record) => {
    if (!isDamaged || chance(0.95)) {
      return [lineOf(record)];
    }
    return pick([[lineOf(damaged(record))], [lineOf(damaged(record))], [], [lineOf(record), lineOf(record)]]);
  });
  if (isDamaged && lines.length > 3 && chance(0.3)) {
    const from = below(lines.length - 1);
    lines.push(...lines.splice(from, 1 + below(3)));
  }
  return `${chance(0.02) ? '\u{feff}' : ''}${lines.join(chance(0.05) ? '\r\n' : '\n')}${chance(0.9) ? '\n' : ''}`;
};

/** The files that Claude Code writes beside the transcript, by their path below the directory of the Session. */
export const sidecarsOf = (launched) => {
  const files = launched
    .filter(() => chance(0.7))
    .map(({ agent, call, run }) => {
      const said = { agentType: 'Explore', description: 'Look', toolUseId: maybe(0.8, () => call) };
      const text = chance(0.95) ? JSON.stringify(said) : pick(['{', '[]', JSON.stringify(damaged(said))]);
      const directory = run && chance(0.9) ? `subagents/workflows/${run}` : 'subagents';
      return { path: `${directory}/agent-${agent}.meta.json`, text };
    });
  return [
    ...files,
    ...(maybe(0.05, () => [
      { path: 'subagents/agent-bad id.meta.json', text: '{}' },
      { path: 'subagents/notes.txt', text: 'x' },
    ]) ?? []),
    ...(maybe(0.02, () => [{ path: 'subagents/workflows', text: 'no directory' }])?.filter(
      ({ path }) => !files.some((file) => file.path.startsWith(path)),
    ) ?? []),
  ];
};

/** An observation as the Rust application writes it. The harness is not in it, for all of them are of Claude Code. */
export const observationOf = ({ observationKey, observedAt, sessionId, skillName, tier, ...rest }) => ({
  session_id: sessionId,
  tier,
  key: observationKey,
  skill: skillName,
  at: observedAt,
  project_path: rest.projectPath,
  resolved_path: rest.resolvedPath,
  has_arguments: rest.argsPresent,
  has_succeeded: rest.success,
});
