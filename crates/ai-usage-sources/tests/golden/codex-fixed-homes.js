/** Homes of Codex in which one rule more or less changes the outcome, for `make-codex-sessions.js`. */
import { fixedSkillFiles, largeSkillFiles } from './codex-fixed-skills.js';
import { fixedWorkFiles } from './codex-fixed-work.js';

const FIXED_START = Date.parse('2026-08-20T23:59:00Z');
/** One record each ten seconds. */
/** Each step comes ten seconds after the one before it, unless it says how many. */
const fixedFile = (id, steps, meta = {}, name = `rollout-${id}`) => {
  let at = FIXED_START;
  const all = [['session_meta', { id, cwd: '/work/family', source: 'cli', ...meta }], ...steps];
  const lines = all.map(([type, payload, seconds = 10]) => {
    at += seconds * 1000;
    return JSON.stringify({ timestamp: new Date(at).toISOString(), type, payload });
  });
  // No value of JavaScript is written so.
  const text = lines.join('\n').replaceAll('"OUT OF RANGE"', '1e400');
  return { id, path: `sessions/${name}.jsonl`, text: `${text}\n` };
};
const fixedUsage = (total) => ({
  input_tokens: total - 10,
  cached_input_tokens: 0,
  output_tokens: 10,
  total_tokens: total,
});
const fixedCounter = (total, last, more = {}) => [
  'event_msg',
  { type: 'token_count', info: { total_token_usage: fixedUsage(total), last_token_usage: fixedUsage(last) }, ...more },
];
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
  const usage = fixedUsage;
  const counter = fixedCounter;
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
        // The last one of the two counts, with what it does not say.
        ['root', '/work/first', 'The first one', null, 'user', null, null, null],
        ['root', null, 'The last one', null, null, null, null, null],
        ...files.slice(1, 11).map(({ id }) => [id, null, null, null, null, null, null, null]),
      ],
    },
    budget: { files: null, record_bytes: null },
  };
};

/** Where one rule more or less changes a row, each in a Session of its own. */
const rulesHome = () => {
  const counter = fixedCounter;
  const compaction = (id, thread, copied) => [
    ['token_usage_record', { response_id: id, thread_id: thread, turn_id: 'turn', usage: fixedUsage(1000) }],
    [
      'compacted',
      {
        message: '',
        compaction_response_id: id,
        latest_token_usage_record: { response_id: id, thread_id: thread, turn_id: 'turn', usage: fixedUsage(copied) },
      },
    ],
  ];
  // The first record is ten seconds after the start, and the second one ten seconds later.
  const atSecond = (after) => (FIXED_START + after * 1000) / 1000;
  const startedAt = (after) => [
    ['event_msg', { type: 'task_started', turn_id: 'turn', started_at: atSecond(after) }],
    ['turn_context', { turn_id: 'turn', model: 'gpt-5.6-sol' }],
    counter(100, 100),
    ['event_msg', { type: 'task_complete', turn_id: 'turn' }],
  ];
  const workerOf = (parent) => ({ source: { subagent: { thread_spawn: { parent_thread_id: parent } } } });
  const unknownTask = (type, more) => ['event_msg', { type, turn_id: 'late', ...more }];
  const limits = { rate_limits: { primary: { used_percent: 5 } } };
  const request = (message) => ['event_msg', { type: 'user_message', message }];
  // The parents of a family that is as deep as one is followed, and of one that is deeper.
  const generations = Array.from({ length: 34 }, (_, index) =>
    fixedFile(
      `generation-${index}`,
      index === 0 ? fixedTask(counter(400, 400), counter(500, 100)) : [counter(500, 100), ...fixedTask()],
      index === 0 ? {} : workerOf(`generation-${index - 1}`),
    ),
  );
  const files = [
    ...generations,
    // One file is a copy from another harness, and Codex went on with the same Session.
    fixedFile('went-on', [['event_msg', { type: 'task_started', turn_id: 'external-import-turn-1' }]], {}, 'imported'),
    fixedFile('went-on', fixedTask(counter(100, 100))),
    fixedFile('only-imported', [['event_msg', { type: 'task_started', turn_id: 'external-import-turn-1' }]]),
    fixedFile('other-thread', fixedTask(counter(100, 100), ...compaction('response', 'another', 1000))),
    fixedFile('other-copy', fixedTask(counter(100, 100), ...compaction('response', 'other-copy', 999))),
    fixedFile('same-copy', fixedTask(counter(100, 100), ...compaction('response', 'same-copy', 1000))),
    // The plan of the one that started it is the one that pays.
    fixedFile('subscribed', fixedTask(counter(100, 100, limits))),
    fixedFile('worker', fixedTask(counter(100, 100)), workerOf('subscribed')),
    fixedFile('no-limits', fixedTask(['event_msg', { type: 'token_count', info: null, rate_limits: 'OUT OF RANGE' }])),
    fixedFile('ordinal', fixedTask(counter(100, 100)), {
      ...workerOf('went-on'),
      subagent_history_start_ordinal: 'OUT OF RANGE',
    }),
    // Two files that are as complete as each other: the name decides, wherever they are.
    fixedFile('twice', fixedTask(request('The later one'), counter(100, 100)), {}, 'a/rollout-2-twice'),
    fixedFile('twice', fixedTask(request('The earlier one'), counter(100, 100)), {}, 'b/rollout-1-twice'),
    // Two seconds before is on time, and more is a copy. The Session begins at 10, and its task is written at 20.
    ...[9, 8, 7.999, 7].flatMap((after, index) => [
      fixedFile(`started-${index}`, startedAt(after)),
      fixedFile(`worker-started-${index}`, startedAt(after), workerOf('went-on')),
      fixedFile(`fork-started-${index}`, startedAt(after), { forked_from_id: 'went-on' }),
    ]),
    fixedFile('longer-than-it-was', [
      ...startedAt(20).slice(0, 3),
      ['event_msg', { type: 'task_complete', turn_id: 'turn', completed_at: atSecond(30), duration_ms: 60_000 }],
    ]),
    // Codex left the start of the task out, and the model changed before its end told when it was.
    fixedFile(
      'late',
      [
        ['turn_context', { turn_id: 'late', model: 'gpt-5.6-sol' }],
        counter(100, 100),
        ['turn_context', { turn_id: 'late', model: 'gpt-5.6-luna' }],
        counter(300, 200),
        unknownTask('task_complete', { started_at: atSecond(20), completed_at: atSecond(60) }),
      ],
      workerOf('went-on'),
    ),
  ];
  return {
    files: files.map((made, index) => ({ ...made, modified: 1_790_000_000 + index })),
    database: null,
    budget: { files: null, record_bytes: null },
  };
};

/** The archive cannot be listed, so the parent that is missing may be there. */
const closedArchiveHome = () => ({
  files: [
    fixedFile('waits', [fixedCounter(500, 100), ...fixedTask()], {
      source: { subagent: { thread_spawn: { parent_thread_id: 'archived' } } },
    }),
    { path: 'archived_sessions', text: 'no directory' },
  ].map((made) => ({ ...made, modified: 1_790_000_000 })),
  database: null,
  budget: { files: null, record_bytes: null },
});

/** Files of one date, more than are read. */
const sameDateHome = () => ({
  files: ['B', 'a', 'é', 'f', 'Z'].map((id) => ({
    ...fixedFile(id, fixedTask(fixedCounter(100, 100))),
    modified: 1_790_000_000,
  })),
  database: null,
  budget: { files: 3, record_bytes: null },
});

const homeOfFiles = (files) => ({
  files: files.map((made, index) => ({ ...made, modified: 1_790_000_000 + index })),
  database: null,
  budget: { files: null, record_bytes: null },
});
/** What tells of a Skill and what does not, each in a call of its own. */
const skillsHome = () => homeOfFiles(fixedSkillFiles(fixedFile));
/** Too long to be kept. */
export const largeSkillsHome = () => homeOfFiles(largeSkillFiles(fixedFile));
/** The first record is ten seconds after the start. */
const workHome = () => homeOfFiles(fixedWorkFiles(fixedFile, FIXED_START / 1000 + 10));

const invalidStartHome = () =>
  homeOfFiles([
    fixedFile(
      'invalid-start',
      [
        ['turn_context', { turn_id: 'turn', model: 'gpt-5.5' }],
        [
          'event_msg',
          { type: 'task_complete', turn_id: 'turn', completed_at: 1.5, duration_ms: Number.MAX_SAFE_INTEGER },
        ],
      ],
      { thread_source: 'subagent' },
    ),
  ]);

export const FIXED = [
  familyHome,
  requestsHome,
  rulesHome,
  closedArchiveHome,
  sameDateHome,
  skillsHome,
  workHome,
  invalidStartHome,
];
