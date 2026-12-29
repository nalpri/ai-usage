/** One transcript for each rule about what a transcript of Claude Code holds, in words that a person can check. */

const START = Date.parse('2026-08-20T10:00:00Z');
/** A date that many seconds after the start. */
export const at = (seconds) => new Date(START + seconds * 1000).toISOString();

export const ask = (id, seconds, text = 'Fix the login form', more = {}) => ({
  type: 'user',
  uuid: id,
  parentUuid: null,
  timestamp: at(seconds),
  message: { role: 'user', content: text },
  ...more,
});

const usageOf = (input, output, read = 0, write = 0) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
});

/** `message` may have other members than the usual ones. */
export const answer = (id, parent, seconds, message = {}, more = {}) => ({
  type: 'assistant',
  uuid: id,
  parentUuid: parent,
  timestamp: at(seconds),
  requestId: `req-${id}`,
  message: { id: `msg-${id}`, model: 'claude-opus-4-6', content: [], usage: usageOf(100, 10), ...message },
  ...more,
});

export const uses = (name, id, input = {}) => ({ type: 'tool_use', id, name, input });
export const calls = (id, parent, seconds, ...blocks) => answer(id, parent, seconds, { content: blocks });
export const result = (id, parent, seconds, call, content = 'done', { outcome, ...more } = {}) => ({
  type: 'user',
  uuid: id,
  parentUuid: parent,
  timestamp: at(seconds),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content, ...more }] },
  toolUseResult: outcome,
});
const ended = (parent, seconds, durationMs) => ({
  type: 'system',
  subtype: 'turn_duration',
  uuid: `end-${seconds}`,
  parentUuid: parent,
  timestamp: at(seconds),
  durationMs,
});
export const many = (count, make) => Array.from({ length: count }, (_, index) => make(index));
export const lines = (records) => records.map((record) => `${JSON.stringify(record)}\n`).join('');
/**
 * A transcript is made of parts, each with how often it comes. `{n}` in a part is the number of the time, from 0 on, and
 * `{p}` the one before.
 */
export const transcript = (records, more = {}) => ({ name: 'session', parts: [[1, lines(records)]], ...more });
/** The parts of a record in which the text `@` is that many letters. */
const long = (record, letters) => {
  const [before, after] = lines([record]).split('"@"');
  return [
    [1, `${before}"`],
    [letters, 'x'],
    [1, `"${after}`],
  ];
};
/** The parts of a record in which the item `@` of a list comes that many times, as another one. */
const crowded = (record, times, item) => {
  const [before, after] = lines([record]).split('"@"');
  return [
    [1, before],
    [times, `${JSON.stringify(item)},`],
    [1, `null${after}`],
  ];
};
const beside = (name, said, directory = 'subagents', times = 1) => ({
  times,
  path: `${directory}/agent-${name}.meta.json`,
  text: typeof said === 'string' ? said : JSON.stringify(said),
});
const threadId = (index) => `0000abcd-0000-4000-8000-${String(index).padStart(12, '0')}`;

const streamed = () => {
  const block = (id, parent, seconds, content, output, message = {}) =>
    answer(
      id,
      parent,
      seconds,
      { id: 'msg-1', content, usage: usageOf(100, output, 1000, 200), ...message },
      { requestId: 'req-1' },
    );
  const read = (id) => uses('Read', id);
  return transcript([
    ask('q', 0),
    block('a', 'q', 1, [{ type: 'text' }, read('t1'), read(undefined)], 5),
    // The usage that comes later says the same of what was asked, and more of what was answered.
    block('b', 'a', 2, [read('t2'), read('t2'), read(undefined)], 50),
    block('c', 'b', 3, [read('t3')], 20, { usage: { ...usageOf(7, 60, 7, 7), service_tier: 'priority' } }),
    block('d', 'c', 4, [read('t4')], 0, { usage: { output_tokens: -1 } }),
    block('e', 'd', 5, [read('t5')], 0, { usage: undefined }),
    // Its place is the one of the message, whatever it follows.
    block('f', 'lost', 6, [], 9_007_199_254_740_991),
    // The same message of another request is another one, and its calls are not counted again.
    answer(
      'g',
      'f',
      7,
      { id: 'msg-1', content: [read('t1'), read('t6')], usage: usageOf(1, 1) },
      { requestId: 'req-2' },
    ),
    // Without a name, a message cannot be told to be the same.
    ...many(2, (index) => answer(`h${index}`, 'g', 8, { id: '', usage: usageOf(3, 0) })),
    ended('f', 60, 30_000),
  ]);
};

/** The copy of the Session that another one goes on from. */
const origin = (more = {}) =>
  [ask('old-q', 0), answer('old-a', 'old-q', 1, { usage: usageOf(5000, 500) })].map((record) => ({
    ...record,
    ...more,
  }));
export const own = (record) => ({ ...record, sessionId: 'session' });
const snapshot = { type: 'file-history-snapshot', timestamp: at(2) };
const continuation = [own(ask('q', 10)), own(answer('a', 'q', 11))];
const copies = () => [
  transcript([...origin({ sessionId: 'session', forkedFrom: { sessionId: 'old' } }), ...continuation]),
  transcript([...origin({ sessionId: 'old' }), snapshot, { ...origin()[0], sessionId: 'old' }, ...continuation]),
  // What follows the first own record is no copy, whatever it says.
  transcript([continuation[0], ...origin({ sessionId: 'old' }), continuation[1]]),
  transcript([snapshot, { type: 'launched' }, ...continuation]),
  // They say nothing of the Session that they are of, so the copy may begin after them.
  ...['file-history-delta', 'file-history-snapshot', 'launched', 'started', 'mode'].map((type) =>
    transcript([{ type, timestamp: at(0) }, ...origin({ sessionId: 'old' }), ...continuation]),
  ),
  transcript(origin({ sessionId: 'old' })),
  transcript(origin({ sessionId: 'old', timestamp: undefined })),
  transcript([...origin({ sessionId: 'old' }), { type: 'mode' }, { type: 'brand-new' }]),
  transcript([...origin({ sessionId: 'old' }), { type: 'user' }]),
  transcript([snapshot, ...origin({ sessionId: 'old', timestamp: undefined })]),
  transcript([...origin({ forkedFrom: 'old', sessionId: 'session' }), ...continuation]),
  // An agent has the id of the Session that started it, and its copies are marked.
  transcript([...origin({ sessionId: 'old' }), answer('a', 'old-a', 5, {}, { sessionId: 'later' })], {
    name: 'agent-one',
  }),
  transcript([...origin({ sessionId: 'old', forkedFrom: {} }), ...continuation], { name: 'agent-one' }),
];

/** Replies that are no usage, or that say nothing of it. */
const usages = () => {
  const only = (message, more) => transcript([answer('a', null, 1, message, more)]);
  const refused = [
    { input_tokens: -1 },
    { output_tokens: 1.5 },
    { cache_read_input_tokens: '7' },
    { cache_creation_input_tokens: 9_007_199_254_740_992 },
    { input_tokens: 9_007_199_254_740_991, output_tokens: 1 },
    { input_tokens: {} },
    [],
    'x',
    1,
    true,
  ];
  const nothing = [undefined, null, 0, '', false];
  const all = 9_007_199_254_740_991;
  return [
    ...refused.map((usage) => only({ usage })),
    ...nothing.map((usage) => only({ usage })),
    only({ usage: {} }),
    only({ usage: { input_tokens: null, output_tokens: 2 } }),
    only({ usage: { input_tokens: 20, output_tokens: 3.0 } }),
    transcript([ask('q', 0), ...refused.map((usage, index) => answer(`a${index}`, 'q', index, { usage }))]),
    // Too much together, for the Session or for one of its models.
    transcript([
      ask('q', 0),
      ...many(3, (index) => answer(`a${index}`, 'q', index, { usage: usageOf(all - index, 0) })),
    ]),
    // Each sum is rounded, also the ones of a single model: 2^53 - 1 with 2 and with 1 is 2^53.
    transcript([
      ask('q', 0),
      ...['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].flatMap(
        (counter, model) =>
          [all, 2, 1].map((count, index) =>
            answer(`a${model}-${index}`, 'q', index, { model: `claude-${model}`, usage: { [counter]: count } }),
          ),
      ),
    ]),
    // Told by Claude Code itself.
    only({ model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 529' }] }, { isApiErrorMessage: true }),
    transcript([ask('q', 0), answer('a', 'q', 1, { model: '<synthetic>' }), answer('b', 'a', 2)]),
    ...[undefined, null, 'x', []].map((message) => transcript([{ ...answer('a', null, 1), message }])),
    // What is told beside the four counters is a part of them, or has a price of its own that is not known here.
    only({
      usage: {
        ...usageOf(10, 20, 30, 40),
        cache_creation: { ephemeral_5m_input_tokens: 15, ephemeral_1h_input_tokens: 25 },
        server_tool_use: { web_search_requests: 3 },
        service_tier: 'priority',
        speed: 'fast',
      },
    }),
    // A file cut while it was written, or with a line that is none.
    { ...only({ model: '<synthetic>' }), parts: [[1, lines([ask('q', 0, 'ok'), snapshot])]] },
    {
      ...only({}),
      parts: [
        [1, lines([ask('q', 0, 'ok')])],
        [1, '{"type":"assist'],
      ],
    },
    {
      ...only({}),
      parts: [
        [1, lines([answer('a', null, 1)])],
        [3, '\n'],
        [1, '[]\n null\n7\n"x"\n'],
      ],
    },
    { ...only({}), parts: [[1, '']] },
  ];
};

const models = () => {
  const of = (...answers) =>
    transcript([
      ask('q', 0),
      ...answers.map(([model, usage, seconds], index) =>
        answer(`a${index}`, 'q', seconds ?? index + 1, { model, usage }),
      ),
    ]);
  const year = 365 * 24 * 3600;
  return [
    of(
      ['claude-opus-4-6', usageOf(1, 2, 3, 4)],
      ['claude-haiku-4-5', usageOf(100, 200, 300, 400)],
      ['claude-opus-4-6', usageOf(5, 6, 7, 8)],
    ),
    // The first one of those that did the same.
    of(['claude-haiku-4-5', usageOf(5, 5)], ['claude-opus-4-6', usageOf(9, 1)]),
    of(['', usageOf(5, 5)], [undefined, usageOf(5, 5)], [7, usageOf(1, 1)], ['unheard-of', usageOf(1, 1)]),
    // The price of the day, and thousands of small sums in their order.
    of(
      ...[-2 * year, -year, 0, 1, 7200, 20_000, year].map((seconds) => [
        'deepseek-v4-pro',
        usageOf(1000, 100, 10, 1),
        seconds,
      ]),
    ),
    of(
      ...many(90, (index) => [
        index % 3 ? 'claude-sonnet-4-5' : 'claude-opus-4-6',
        usageOf(index * 7, index * 13, index * 1001, index * 17),
      ]),
    ),
  ];
};

const rounds = () => {
  const attachment = (id, parent, seconds, more = {}) => ({
    type: 'attachment',
    uuid: id,
    parentUuid: parent,
    timestamp: at(seconds),
    ...more,
  });
  /** Records written twice, each time behind another one, inside each other. */
  const conflicts = (depth) =>
    many(depth, (index) => [
      attachment(`c${index}`, index === 0 ? 'q' : `c${index - 1}`, index + 1),
      attachment(`c${index}`, index === 0 ? 'q' : `d${index - 1}`, index + 1),
      attachment(`d${index}`, index === 0 ? 'q' : `c${index - 1}`, index + 1),
    ]).flat();
  /**
   * The time of the request is refused, so the time of the answer `a` counts only when it does not belong to the request.
   */
  const besideRefused = (above, ...between) =>
    transcript([
      ask('q', 0, 'One request', { promptId: 'p' }),
      answer('b', 'q', 1),
      ended('b', 2, 0),
      ...between,
      answer('a', above, 98),
      ended('a', 99, 1000),
    ]);
  return [
    transcript([ask('q', 0), answer('a', 'q', 1), answer('b', 'lost', 2), answer('c', null, 3), answer('d', 'd', 4)]),
    transcript([ask('q', 0), attachment('x', 'y', 1), attachment('y', 'x', 2), answer('a', 'x', 3)]),
    // Claude Code says to which request a record belongs, or the one before it does.
    transcript([
      ask('q', 0, 'One request', { promptId: 'p' }),
      answer('a', 'lost', 1, {}, { promptId: 'p' }),
      result('r', 'lost', 2, 'gone'),
      attachment('s', 'lost', 2, { promptId: 'p' }),
      answer('b', 's', 3),
      answer('c', 'r', 4, {}, { promptId: 'other' }),
    ]),
    // The same record behind two others: the request is the same, or none.
    transcript([
      ask('q', 0),
      attachment('x', 'q', 1),
      attachment('y', 'x', 1),
      attachment('x', 'y', 2),
      answer('a', 'x', 3),
    ]),
    transcript([
      ask('q', 0),
      ask('p', 1),
      attachment('x', 'q', 2),
      attachment('x', 'p', 2),
      answer('a', 'x', 3),
      ended('a', 9, 1000),
    ]),
    transcript([
      ask('q', 0),
      answer('a', 'q', 1),
      attachment('a', 'q', 2),
      answer('b', 'a', 3),
      answer('b', 'a', 4, { id: 'other' }),
    ]),
    transcript([ask('q', 0), ask('q', 0), ask('q', 1, 'Another one')]),
    transcript([ask('q', 0), ask(undefined, 1), answer(undefined, 'q', 2), answer('a', undefined, 3)]),
    transcript([ask('q', 0), ...conflicts(10), answer('a', 'c9', 99)]),
    ...[65, 66].map((depth) => besideRefused(`c${depth - 1}`, ...conflicts(depth))),
    besideRefused('x', ask('other', 3), attachment('x', 'q', 4), attachment('x', 'other', 4)),
    besideRefused('x', ...['lost', 'gone'].map((parent) => attachment('x', parent, 4, { promptId: 'p' }))),
    besideRefused('x', attachment('x', 'lost', 4, { promptId: 'p' })),
    // The first request that has the number.
    besideRefused(
      'x',
      ask('other', 3, 'Another one', { promptId: 'p' }),
      attachment('x', 'lost', 4, { promptId: 'p' }),
    ),
    // The chain comes back to itself, though the request is known.
    transcript([
      ask('q', 0, 'One request', { promptId: 'p' }),
      attachment('x', 'y', 1),
      attachment('y', 'x', 2),
      answer('a', 'x', 3, {}, { promptId: 'p' }),
    ]),
    transcript([ask('q', 0), ...[7, 8].map((type) => attachment('x', 'q', 1, { type }))]),
    {
      name: 'session',
      parts: [
        [1, lines([ask('q', 0), attachment('x-1', 'q', 1)])],
        [3000, lines([attachment('x{n}', 'x{p}', 1)])],
        [1, lines([answer('a', 'x2999', 2)])],
      ],
    },
  ];
};

const durations = () => {
  const two = (...more) =>
    transcript([ask('q', 0), answer('a', 'q', 100), ask('p', 200), answer('b', 'p', 300), ...more]);
  return [
    two(ended('a', 110, 60_000), ended('b', 310, 50_000)),
    // Two agents at once, and a pause.
    two(ended('a', 110, 60_000), ended('b', 310, 250_000), ended('b', 900, 1000)),
    two(ended('a', 110, 110_000)),
    two(ended('a', 110, 110_001), ended('b', 310, 1000)),
    // Before the last answer of its round.
    two(ended('b', 299, 1000)),
    two(ended('b', 300, 1000)),
    ...[0, -1, 1.5, '1000', null, undefined, 8e15].map((duration) => two(ended('b', 310, duration))),
    two(ended('b', 310, 1000), ended('b', 320, 0)),
    two(ended('lost', 310, 1000)),
    two(ended('q', 310, 1000)),
    two({ ...ended('b', 310, 1000), subtype: 'other' }),
    two({ ...result('r', 'b', 400, 'x'), uuid: 'r' }, ended('r', 500, 1000)),
  ];
};

const requests = () => {
  const spoken = [
    'ok',
    'yes',
    ' a\n b ',
    'a  b',
    'é😀',
    '😀',
    '\u{feff}abc\u{85}',
    '',
    '<command-name>/clear</command-name>',
    ' # agents.md rules',
    '# Files mentioned: x',
    '#Context from my IDE',
    '#  context FROM my ide',
    'CAVEAT: x',
    'The following is the Codex agent history',
    '[request interrupted by user]',
    'Read # AGENTS.md',
  ];
  const message = (content, more = {}) => ({ message: { role: 'user', content }, ...more });
  const text = (value) => ({ type: 'text', text: value });
  const others = [
    message([text('ok'), text(7), text('Fix it')]),
    message([text('Fix it'), { type: 'tool_result', tool_use_id: 'x' }]),
    message([]),
    message([7, null, 'x', { type: 'image' }, { text: 'Fix it' }]),
    message(null),
    message(undefined),
    message('Fix it', { isMeta: true }),
    message('Fix it', { isMeta: 'true' }),
    message('Fix it', { isSynthetic: true }),
    message('Fix it', { isSidechain: true }),
    { message: { content: 'Fix it' } },
    { message: { role: null, content: 'Fix it' } },
    { message: { role: 'assistant', content: 'Fix it' } },
    { message: 'Fix it' },
  ];
  return [...spoken.map((content) => message(content)), ...others].map((more) =>
    transcript([ask('q', 0, '', more), snapshot]),
  );
};

const dates = () => {
  const dated = (timestamp) => transcript([{ ...ask('q', 0), timestamp }, answer('a', 'q', 1)]);
  return [
    ...[
      START,
      START + 0.7,
      0,
      -1,
      8.64e15,
      8.64e15 + 1,
      String(START),
      '2026-08-20',
      '2026-08-20T12:00:00+02:00',
      'x',
      '',
      null,
      true,
      {},
    ].map(dated),
    transcript([
      ask('q', 0),
      { ...answer('a', 'q', 1), timestamp: undefined },
      { type: 'mode' },
      { uuid: 'x' },
      { type: 7 },
    ]),
    transcript([{ type: 'mode' }, { type: 'brand-new' }]),
    transcript([{ type: 'mode', timestamp: at(0) }, { type: 7 }]),
    transcript([{ type: 'mode', timestamp: at(0) }, { type: 'last-prompt' }]),
    // The order is the one of the dates, and the one of the file for the same date.
    transcript([
      answer('b', 'q', 9, { model: 'claude-haiku-4-5' }),
      answer('a', 'q', 5),
      ask('q', 5),
      { type: 'ai-title', aiTitle: 'Later', timestamp: at(7) },
      { type: 'ai-title', aiTitle: 'Earlier', timestamp: at(6) },
    ]),
  ];
};

const names = () => {
  const title = (aiTitle, seconds, more = {}) => ({ type: 'ai-title', aiTitle, timestamp: at(seconds), ...more });
  const titled = (titles, more) => transcript([ask('q', 0), ...titles], more);
  const entered = (...entrypoints) =>
    transcript([ask('q', 0), ...entrypoints.map((entrypoint) => ({ type: 'mode', entrypoint })), answer('a', 'q', 1)]);
  return [
    titled([title('Repair the login', 1), title(' Repair \n it', 2), title(7, 3)]),
    titled([title('Repair the login', 1), title('', 2)]),
    titled([title('Repair the login', 1, { timestamp: undefined })]),
    titled([title('Look at it', 1)], { name: 'agent-0123456789' }),
    titled([], { name: 'agent-0123456789' }),
    titled([], { name: 'é😀é😀é😀é😀' }),
    titled([], { name: 'x' }),
    transcript([ask('q', 0), answer('a', 'q', 1, {}, { isSidechain: true, entrypoint: 'cli' })]),
    entered('cli'),
    entered('sdk-cli', 'cli'),
    entered('claude-desktop', 'cli'),
    entered('', 'cli'),
    entered(7, null, 'cli'),
    // The parent of an agent is the last Session that its records name.
    transcript(
      [
        ask('q', 0, 'Look', { sessionId: 'one' }),
        answer('a', 'q', 1, {}, { sessionId: 'two' }),
        answer('b', 'a', 2, {}, { sessionId: 'agent-1' }),
        answer('c', 'b', 3),
      ],
      { name: 'agent-1' },
    ),
    transcript([
      ask('q', 0),
      ...many(12, (index) => ({ type: ['a b', 'a-b', '😀', '', 'x'.repeat(70)][index] ?? `new${index}` })),
    ]),
  ];
};

const workplaces = () => {
  const mode = (seconds, more) => ({ type: 'mode', timestamp: at(seconds), ...more });
  const link = (seconds, prUrl, more = {}) => ({
    type: 'pr-link',
    timestamp: at(seconds),
    sessionId: 'session',
    prNumber: 1,
    prUrl,
    prRepository: 'example/alpha',
    ...more,
  });
  const page = (index) => `https://github.com/example/alpha/pull/${index}`;
  const of = (...records) => transcript([ask('q', 0), ...records]);
  return [
    of(...['/a', '/b', '/a', '', '/c/', 7].map((cwd, index) => mode(index, { cwd }))),
    of(...many(70, (index) => mode(index, { cwd: `/work/${index}` })), mode(99, { cwd: '/work/3' })),
    of(
      ...['main', 'main', 'next', 'main', '', 'a\u{7f}', 'x'.repeat(256), 'x'.repeat(257), '\u{85}'].map(
        (gitBranch, index) => mode(index, { gitBranch }),
      ),
    ),
    of(mode(1, { gitBranch: null })),
    of(...['main', 'next', 'main'].map((gitBranch) => mode(1, { gitBranch }))),
    of(...many(40, (index) => mode(index, { gitBranch: `b${index}` })), mode(50, { gitBranch: 'b39' })),
    of(
      link(3, page(2)),
      link(2, page(1)),
      link(2, page('01')),
      link(4, `${page(1)}#`),
      link(5, page(1), { sessionId: 'other', prNumber: 7 }),
    ),
    of(
      link(1, page(1), { sessionId: 'other' }),
      link(2, page(1), { sessionId: null, prNumber: 5 }),
      link(3, page(1), { sessionId: undefined, prNumber: 6 }),
    ),
    of(...[0, -1, 1.5, '1', null, 2 ** 53].map((prNumber, index) => link(index, page(index), { prNumber }))),
    of(
      ...['', 'a\nb', null, 7, 'x'.repeat(257)].map((prRepository, index) =>
        link(index, page(index), { prRepository }),
      ),
    ),
    ...[
      undefined,
      7,
      '',
      'x',
      'http://a/b',
      'https://u@a/b',
      'https://:p@a/b',
      'https://a/b?c',
      'https://a/b#c',
      'https://',
      `https://a/${'x'.repeat(2050)}`,
      // As long as an address may be, once it is written out.
      `https://a/é${'x'.repeat(2032)}`,
      'https://A:443/é b/../c?',
    ].map((url) => of(link(1, url))),
    of(...many(20, (index) => link(20 - index, page(index)))),
    of(...[3, 1, 2].map((index) => link(1, page(index)))),
    // An agent repeats the link of the Session that started it.
    transcript([ask('q', 0), link(1, page(1), { sessionId: 'agent-1' })], { name: 'agent-1' }),
    of(link(1, page(1)), mode(2, { isSidechain: true }), link(3, page(1), { prNumber: 9 }), link(4, page(2))),
  ];
};

/** Every type that Claude Code gives its records, and one that it does not. */
const types = () => {
  const known = [
    ...['user', 'assistant', 'system', 'ai-title', 'pr-link', 'mode', 'last-prompt', 'bridge-session'],
    ...['permission-mode', 'agent-name', 'api-request', 'api-request-blob', 'api-request-shape'],
    ...['artifact-autoreact-ledger', 'artifact-comment-monitor', 'atis-latch', 'attachment', 'cost-state'],
    ...['custom-title', 'data-flow-incomplete', 'data-flow-records', 'denial-counts', 'derived-from', 'failed'],
    ...['file-history-delta', 'file-history-snapshot', 'fork-context-ref', 'frame-link', 'launched'],
    ...['queue-operation', 'relocated', 'result', 'session-owner', 'started', 'tools-used', 'worktree-state'],
  ];
  return [transcript([ask('q', 0), ...[...known, 'started2'].map((type) => ({ type, timestamp: at(1) }))])];
};

const launches = () => {
  const agent = (index, seconds = index) =>
    calls(`a${index}`, 'q', seconds, uses('Agent', `t${index}`, { description: 'Look' }));
  const found = (index, outcome, more) =>
    result(`r${index}`, `a${index}`, index + 1, `t${index}`, 'done', { ...more, outcome });
  const to = (value) => uses('SendMessage', `m${JSON.stringify(value)}`, { to: value });
  return [
    transcript([ask('q', 0), agent(1), found(1, { agentId: 'one' }), agent(3), found(3, { agentId: 'agent-three' })]),
    transcript([ask('q', 0), agent(1), found(1, { agentId: '' }), agent(3)], {
      beside: [
        beside('one', { toolUseId: ' t1 ', agentType: 7 }),
        beside('lost', {}),
        beside('two', { toolUseId: 't1' }),
      ],
    }),
    // Many launches of the same agent, whose id is too long to be kept with them.
    transcript([
      ask('q', 0),
      calls('a', 'q', 1, ...many(3, (index) => uses('Agent', `t${index}`)), uses('Agent', 'x'.repeat(600))),
      ...many(3, (index) =>
        result(`r${index}`, 'a', 2, `t${index}`, 'done', { outcome: { agentId: 'y'.repeat(600) } }),
      ),
      result('s', 'a', 3, 'x'.repeat(600), 'done', { outcome: { agentId: 'one' } }),
    ]),
    // The name is cut inside a character, and is then the one of nobody.
    ...[254, 255].map((length) =>
      transcript([ask('q', 0), calls('a', 'q', 1, to(`${'x'.repeat(length)}😀`), to('one'))]),
    ),
    // So is one that was written broken: whom a message is for, a call and an agent. A whole one may look the same.
    ...['a\ud800', '\udc00 b', 'a\ufffd'].map((name) =>
      transcript([ask('q', 0), calls('a', 'q', 1, to(name), to('one'))]),
    ),
    ...['a\ud800', 'a\ufffd'].map((name) =>
      transcript([
        ask('q', 0),
        calls('a', 'q', 1, uses('Agent', name), uses('Agent', 't')),
        result('r', 'a', 2, name, 'done', { outcome: { agentId: 'one' } }),
        result('s', 'a', 3, 't', 'done', { outcome: { agentId: name } }),
      ]),
    ),
    // What is left of it may be the whole name of another one.
    transcript([ask('q', 0), calls('a', 'q', 1, uses('Agent', `${'x'.repeat(255)}\u{fffd}`))], {
      beside: [beside('one', { toolUseId: `${'x'.repeat(255)}😀` })],
    }),
    transcript([ask('q', 0), calls('a', 'q', 1, uses('Agent', `${'x'.repeat(254)}😀`))], {
      beside: [beside('one', { toolUseId: `${'x'.repeat(254)}😀` })],
    }),
    transcript([
      ask('q', 0),
      calls('a', 'q', 1, to(`${'x'.repeat(255)}😀`), uses('Agent', 't')),
      result('r', 'a', 2, 't', 'done', { outcome: { agentId: `${'x'.repeat(255)}\u{fffd}` } }),
    ]),
    // It counts among those of a Session. Past the limit only the launch is left, whatever the name was.
    ...[510, 511, 512].map((others) =>
      transcript([], {
        parts: [
          [1, lines([ask('q', 0), calls('a', 'q', 1, to(`${'x'.repeat(255)}😀`))])],
          ...crowded(calls('b', 'a', 2, '@'), others, uses('SendMessage', 'm{n}', { to: 'other{n}' })),
          [
            1,
            lines([
              calls('c', 'b', 3, uses('Agent', 't')),
              result('r', 'c', 4, 't', 'done', { outcome: { agentId: `${'x'.repeat(255)}\u{fffd}` } }),
              calls('d', 'r', 5, to(`${'x'.repeat(255)}😀`), to(`${'y'.repeat(255)}😀`)),
            ]),
          ],
        ],
      }),
    ),
    // Names that a path takes for something else.
    ...['', '.', '..'].map((name) =>
      transcript([ask('q', 0), calls('a', 'q', 1, uses('Agent', 't'))], {
        name,
        beside: [beside('one', { toolUseId: 't' })],
      }),
    ),
    // Nothing is missing, so the evidence is complete. A name is an agent too, for all that is known.
    transcript([
      ask('q', 0),
      calls('a', 'q', 1, ...['one', ' two ', 'x'.repeat(300), '', 7].map(to), uses('SendMessage', 'none')),
    ]),
    transcript(
      [
        ask('q', 0),
        calls('a', 'q', 1, uses('Workflow', 'w')),
        result('r', 'a', 2, 'w', 'done', { outcome: { runId: 'run' } }),
      ],
      {
        beside: ['one', 'two'].map((name) => beside(name, {}, 'subagents/workflows/run')),
      },
    ),
    transcript(
      [
        ask('q', 0),
        calls('a', 'q', 1, uses('Workflow', 'w'), uses('Task', 'k')),
        result('r', 'a', 2, 'w', 'done', { outcome: { runId: 'other', agentId: 'z' } }),
      ],
      {
        beside: [beside('one', {}, 'subagents/workflows/run'), beside('one', { toolUseId: 'k' })],
      },
    ),
    transcript([
      ask('q', 0),
      calls('a', 'q', 1, uses('Agent', undefined), uses('Agent', ''), uses('Bash', undefined), uses('Read', undefined)),
    ]),
    transcript([
      ask('q', 0),
      calls('a', 'q', 1, uses('Agent', 't')),
      calls('b', 'q', 2, uses('Agent', 't')),
      result('r', 'a', 3, 't', 'done', { outcome: { agentId: 'one' } }),
    ]),
    transcript([
      ask('q', 0),
      { ...calls('a', 'q', 1, uses('Agent', 't')), message: { model: '<synthetic>', content: [uses('Agent', 't')] } },
    ]),
    ...[' ', 'x'.repeat(513), 'a\nb', 'a\u{85}b'].map((id) =>
      transcript([ask('q', 0), calls('a', 'q', 1, uses('SendMessage', id, { to: 'one' }))]),
    ),
    ...['{', '[]', `${' '.repeat(65_534)}{}`, `${' '.repeat(65_535)}{}`].map((text) =>
      transcript([ask('q', 0)], { beside: [beside('one', text), beside('two', {})] }),
    ),
    transcript([ask('q', 0)], {
      beside: [
        beside('', {}),
        beside('a b', {}),
        beside('-x', {}),
        beside('x'.repeat(200), {}),
        { path: 'subagents/agent-one.jsonl', text: '' },
      ],
    }),
    transcript([ask('q', 0)], { beside: [{ path: 'subagents', text: 'no directory' }] }),
    transcript([ask('q', 0)], { beside: [{ path: 'subagents/agent-one.meta.json/file', text: 'of a directory' }] }),
    // Nobody knows which run it was, though there are agents of none.
    transcript([ask('q', 0), calls('a', 'q', 1, uses('Workflow', 'w')), result('r', 'a', 2, 'w')], {
      beside: [beside('one', {})],
    }),
    transcript([ask('q', 0)], { beside: [{ path: 'subagents/workflows', text: 'no directory' }] }),
    transcript([ask('q', 0)], {
      beside: ['.run', 'r'.repeat(129), 'r'.repeat(128)].map((run, index) =>
        beside(`one${index}`, {}, `subagents/workflows/${run}`),
      ),
    }),
    // An agent has no files beside it.
    transcript([ask('q', 0)], { name: 'agent-1', beside: [beside('one', {})] }),
    ...[512, 513].map((count) => transcript([ask('q', 0)], { beside: [beside('n{n}', {}, 'subagents', count)] })),
    transcript([ask('q', 0)], { beside: [beside('n{n}', {}, 'subagents/workflows/r{n}', 66)] }),
    ...[512, 513].map((count) => ({
      name: 'session',
      parts: crowded(calls('a', 'q', 1, '@'), count, uses('SendMessage', 'm{n}', { to: 'n{n}' })),
    })),
    ...[2048, 2049].map((count) => ({
      name: 'session',
      parts: crowded(calls('a', 'q', 1, '@'), count, uses('SendMessage', 'm{n}', { to: 'one' })),
    })),
    transcript([
      ask('q', 0),
      answer('a', 'q', 1, { usage: 'x', content: [uses('SendMessage', 'm', { to: 'one' })] }),
      { type: 'user' },
    ]),
  ];
};

/** All that `codex exec` takes, with a value or without. */
const OPTIONS = [
  ...['-c', '--config', '-m', '--model', '-s', '--sandbox', '-p', '--profile', '-C', '--cd', '-i', '--image', '-o'],
  ...['--output-last-message', '--output-schema', '--color', '--add-dir', '--enable', '--disable', '--local-provider'],
].flatMap((option) => [`${option} value`, `${option}=value`]);
const FLAGS = [
  ...['--json', '--full-auto', '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', '--ephemeral'],
  ...['--oss', '--last', '--all'],
];

/** `THREAD` is another one for each command. */
const COMMANDS = [
  ...['printf a', 'grep a b', 'false', 'true', 'cat a'].map((first) => `${first}; codex exec resume THREAD a`),
  'codex exec "Review it"',
  "codex exec 'a' 2>&1",
  'codex exec a > log 2>&1',
  'codex exec a >> log',
  'codex exec a 2>> log',
  'codex exec a < in',
  'codex exec a <<EOF',
  'codex exec a 3> log',
  'codex exec a 2>',
  'codex exec a > ""',
  'codex exec > log a',
  'codex exec a >&1',
  'codex exec a b',
  'codex exec',
  'codex exec -',
  'codex exec -- -x',
  'codex exec --help',
  'codex exec -m',
  'codex exec -m gpt a',
  'codex exec --model=gpt --json a',
  'codex exec --json=1 a',
  'codex login exec',
  '/opt/codex exec a',
  'xcodex exec a',
  '"codex" exec a',
  "co'de'x exec a",
  'c\\odex exec a',
  'A=1 codex exec a',
  '"A"=1 codex exec a',
  'A=1 "B"=1 codex exec a',
  'A="b c" codex exec a',
  'A\\=1 codex exec a',
  '1A=1 codex exec a',
  'env codex exec a',
  'env -i A=1 codex exec a',
  'env -u A codex exec a',
  'env "A=1" codex exec a',
  'timeout 5 codex exec a',
  'timeout 1.5 codex exec a',
  'timeout 5m codex exec a',
  'timeout 5. codex exec a',
  'env A=1 timeout 5 codex exec a',
  'cd /work && codex exec a',
  'cd /work > log && codex exec a',
  'cd - && codex exec a',
  'cd && codex exec a',
  'A=1; codex exec a',
  'cat log; codex exec a',
  'codex exec a; echo "exit=$?"',
  'codex exec a; echo exit=$? 2>&1',
  'codex exec a; echo $?',
  'codex exec a; echo done',
  'codex exec a; codex exec b',
  'codex exec a | cat',
  'codex exec a & ',
  'codex exec a &&',
  'codex exec a;',
  'codex exec a;;',
  '; codex exec a',
  'codex exec a # end',
  'codex exec a\necho b',
  'codex \\\nexec a',
  'codex exec "$(cat file)"',
  'codex exec "a `b`"',
  "codex exec 'a $(b) `c`'",
  'codex exec "$HOME"',
  'codex exec \\$HOME',
  'codex exec "\\$HOME \\x"',
  'codex exec *.md',
  "codex exec '*.md'",
  'codex exec {a,b}',
  "codex exec 'a",
  'codex exec a\\',
  'codex\texec\ta',
  'codex\u{a0}exec a',
  'codex exec resume THREAD',
  'codex exec resume THREAD "go on"',
  'codex exec resume THREAD a b',
  'codex exec resume --last',
  'codex exec resume --json THREAD a',
  'codex exec --json resume THREAD a',
  'codex exec a resume THREAD',
  'codex exec resume thread a',
  'codex exec resume THREAD a; echo "exit=$?"',
  'codex exec resume THREAD a && echo done',
  'codex exec resume THREAD a; echo done',
  'codex exec resume THREAD a; echo done && true',
  'echo a; codex exec resume THREAD a',
  'codex exec resume THREAD a; ls',
  'codex exec resume THREAD a; echo $HOME',
  'codex exec resume THREAD a && sleep 1',
  'codex exec resume THREAD a; codex exec b',
  'codex exec resume THREAD a;',
  'codex exec resume resume THREAD',
  'env --ignore-environment codex exec a',
  'cd /work && codex exec a;',
  '"code\\x" exec a',
  'codex exec "3"> log',
];

const codex = () => {
  const ran = (command, index, output, more) => {
    const thread = threadId(index).toUpperCase();
    return [
      calls(`a${index}`, 'q', index, uses('Bash', `t${index}`, { command: command.replaceAll('THREAD', thread) })),
      result(`r${index}`, `a${index}`, index + 1, `t${index}`, output(thread), more),
    ];
  };
  const parts = (of, size) => many(Math.ceil(of.length / size), (index) => of.slice(index * size, (index + 1) * size));
  // The output names the thread, or it does not and the command failed or did not.
  const told = [
    [(thread) => `session id: ${thread}`, { is_error: true }],
    [() => 'done', { is_error: true }],
    [() => 'done', {}],
    // Another thread than the one that was asked for.
    [(thread) => `session id: ${thread.replace('0000', '1111')}`, { is_error: true }],
  ];
  const all = (commands, [output, more]) =>
    transcript([ask('q', 0), ...commands.flatMap((command, index) => ran(command, index, output, more))]);
  const everyCommand = parts(COMMANDS, 30).flatMap((commands) => told.map((outcome) => all(commands, outcome)));
  const everyOption = [...OPTIONS, ...FLAGS].map((option) => `codex exec ${option} resume THREAD a`);
  const outputs = [
    (thread) => `\r\n  session id:${thread}  \r\n`,
    (thread) => `the session id: ${thread}`,
    (thread) => `session id: ${thread} x`,
    (thread) => `session id: none\nsession id: ${thread}\nsession id: ${threadId(99)}`,
    (thread) => `{"type":"thread.started","thread_id":"${thread}"}`,
    (thread) => `{"type":"thread\\u002estarted","thread_id":"${thread}"}`,
    (thread) => `{"type":"thread.started","thread_id":"${thread}"`,
    (thread) => `{"type":"thread.stopped","thread_id":"${thread}"}`,
    (thread) => `x {"type":"thread.started","thread_id":"${thread}"}`,
    (thread) => [{ type: 'image' }, { type: 'text', text: 7 }, { type: 'text', text: `session id: ${thread}` }],
    (thread) => [`session id: ${thread}`],
    (thread) => ({ type: 'text', text: `session id: ${thread}` }),
    () => undefined,
  ];
  const [call, first] = ran('codex exec a', 1, (thread) => `session id: ${thread}`);
  const again = (seconds, content, more) => result(`r${seconds}`, 'a1', seconds, 't1', content, more);
  const resumed = ran('codex exec resume THREAD a; codex exec resume THREAD b; ls', 1, () => 'x')[0];
  const both = ran(`codex exec resume THREAD a; codex exec resume ${threadId(3)} b`, 1, () => 'x')[0];
  const named = ran('codex exec resume THREAD a; codex exec b', 1, () => 'x')[0];
  const [call2] = ran('codex exec a', 2, () => 'x');
  const again2 = (seconds, content) => result(`r${seconds}`, 'a2', seconds, 't2', content);
  return [
    ...everyCommand,
    ...parts(everyOption, 30).map((commands) => all(commands, [() => 'done', {}])),
    transcript([ask('q', 0), ...outputs.flatMap((output, index) => ran('codex exec a', index, output))]),
    // The first thread that is named, however often the result comes. A result before its call is none.
    transcript([ask('q', 0), call, again(3, 'none'), first, again(5, `session id: ${threadId(2)}`)]),
    transcript([ask('q', 0), call, again(0, `session id: ${threadId(2)}`)]),
    // At the time of the call it is one.
    transcript([ask('q', 0), call, again(1, `session id: ${threadId(2)}`)]),
    transcript([ask('q', 0), ran('codex exec resume THREAD a', 1, () => 'x')[0], again(1, 'x')]),
    transcript([
      ask('q', 0),
      resumed,
      again(3, 'none', { is_error: true }),
      again(4, `session id: ${threadId(1)}`),
      again(5, 'x'),
    ]),
    // In the order in which they ran, each once.
    transcript([
      ask('q', 0),
      ...[5, 3, 4].flatMap((index) => ran('codex exec a', index, (thread) => `session id: ${thread}`)),
      ...ran(`codex exec resume ${threadId(5)}`, 9, () => 'x'),
    ]),
    // A thread that went on did so when it was asked to, and one that is new when it was named.
    transcript([
      ask('q', 0),
      named,
      call2,
      again2(3, `session id: ${threadId(2)}`),
      again(4, `session id: ${threadId(1)}`),
    ]),
    transcript([ask('q', 0), named, again(0, `session id: ${threadId(1)}`)]),
    transcript([
      ask('q', 0),
      both,
      ...[1, 3].map((index) => again(1 + index, `session id: ${threadId(index)}`, { is_error: true })),
    ]),
    ...[32, 33].map((count) =>
      transcript([
        ask('q', 0),
        ...many(count, (index) => ran('codex exec a', index, (thread) => `session id: ${thread}`)).flat(),
      ]),
    ),
    transcript([
      ask('q', 0),
      calls('a', 'q', 1, uses('Bash', 't', {}), uses('Bash', 'u', { command: 7 }), uses('Bash', 'v', 'x')),
    ]),
  ];
};

/** More than is read of one transcript. */
export const budgetTranscripts = () => {
  const small = `${JSON.stringify({ type: 'mode', timestamp: at(1) })}\n`;
  const one = lines([ask('q', 0), answer('a', 'q', 1, { id: 'one' })]);
  const cut = (...parts) => ({ name: 'session', parts });
  return [
    ...[1024, 1025].map((count) => cut([count, lines([ask('q{n}', 0)])])),
    ...[32_768, 32_769].map((size) => cut(...long(ask('q', 0, '@'), size))),
    ...[32, 33].map((count) => cut(...many(count, (index) => long(ask(`q${index}`, index, '@'), 32_768)).flat())),
    ...[1023, 1024].map((count) =>
      cut(
        [1, lines([ask('q', 0)])],
        [count, lines([answer('a{n}', null, 1)])],
        [1, lines([ended(`a${count - 1}`, 5000, 1000)])],
      ),
    ),
    cut([1, one], [99_998, small]),
    cut([1, one], [99_999, small]),
    cut([99_999, small], [1, one]),
    cut([100_000, small], [1, one]),
    cut([100_000, small]),
    // The copy of another Session is not counted.
    cut([100_001, `${JSON.stringify({ type: 'mode', timestamp: at(1), sessionId: 'old' })}\n`], [1, one]),
  ];
};

const oversized = () => [
  // A line of 2 MiB is read.
  { name: 'session', parts: [[1, lines([ask('q', 0)])], ...long(answer('a', 'q', 1, { content: '@' }), 2 ** 21)] },
  transcript([ask('q', 0), answer('a', 'q', 1), ask('p', 2, 'x'.repeat(2000))], { recordBytes: 1000 }),
  transcript([ask('p', 2, 'x'.repeat(2000)), { type: 'mode', timestamp: at(0) }], { recordBytes: 1000 }),
];

export const fixedTranscripts = () => [
  streamed(),
  ...copies(),
  ...usages(),
  ...models(),
  ...rounds(),
  ...durations(),
  ...requests(),
  ...dates(),
  ...names(),
  ...workplaces(),
  ...types(),
  ...launches(),
  ...codex(),
  ...budgetTranscripts(),
  ...oversized(),
];
