/** Requests for the person and what came of them, each in a Session of its own, for `codex-fixed-homes.js`. */

const QUESTIONS = [
  { id: 'one', question: 'Which one?' },
  { id: 'two', question: 'And then?' },
];
const ask = (questions = QUESTIONS, more = {}) => [
  'response_item',
  {
    type: 'function_call',
    name: 'request_user_input',
    call_id: 'call',
    arguments: JSON.stringify({ questions }),
    ...more,
  },
];
const askLater = () => ask([{ title: 'Which one?' }], { name: 'request_user_input_async' });
const come = (output, more = {}) => [
  'response_item',
  { type: 'function_call_output', call_id: 'call', output, ...more },
];
const answer = (answers) => come(JSON.stringify({ answers }));
const yes = { answers: ['yes'] };
const accepted = come('{"accepted":true}');
const refused = come('{"error":"not now"}');

const CASES = {
  // As many letters as are kept, and one more.
  'kept-whole': [ask([{ id: 'one', question: 'é'.repeat(512) }])],
  'cut-short': [ask([{ id: 'one', question: 'é'.repeat(513) }])],
  private: [ask([{ id: 'one', isSecret: true, question: 'Which word?' }])],
  'without-an-answer': [ask()],
  'of-another-kind': [
    ask(undefined, { arguments: undefined, input: { questions: QUESTIONS }, type: 'custom_tool_call' }),
    come({ answers: { one: yes } }, { type: 'custom_tool_call_output' }),
  ],
  // A question that cannot be read may be the one that waits.
  'without-a-question': [ask([])],
  'with-one-name-twice': [ask([QUESTIONS[0], QUESTIONS[0]])],
  'asked-twice': [ask(), ask([{ id: 'other', question: 'Something else?' }])],

  accepted: [ask(), accepted],
  'accepted-twice': [ask(), accepted, accepted],
  'accepted-then-refused': [ask(), accepted, refused],
  'not-accepted': [ask(), come('{"accepted":false}')],
  refused: [ask(), refused],
  'refused-for-no-reason': [ask(), come('{"error":" "}')],
  'refused-twice': [ask(), refused, refused],
  'refused-then-accepted': [ask(), refused, accepted],
  'refused-at-once': [ask(), [...refused, 0]],
  'refused-before-it-asked': [ask(), [...refused, -1]],
  'refused-then-answered': [ask(), refused, answer({ one: yes })],
  // Codex says it in words when the mode has no such tool.
  'not-in-this-mode': [ask(), come('request_user_input is unavailable in Default mode\n')],
  'not-in-that-mode': [askLater(), come('Error: request_user_input_async is not available in Plan mode.')],
  'said-in-a-sentence': [ask(), come('He says that request_user_input is unavailable in Default mode')],

  answered: [ask(), answer({ one: yes, two: yes })],
  'answered-in-part': [ask(), answer({ one: yes })],
  'answered-in-parts': [ask(), answer({ one: yes }), answer({ two: yes })],
  'answered-twice': [ask(), answer({ one: yes }), answer({ one: yes })],
  'answered-with-nothing': [ask(), answer({ one: { answers: [] }, two: { answers: ['yes', ' '] } })],
  'answered-by-another-call': [ask(), come(JSON.stringify({ answers: { one: yes } }), { call_id: 'other' })],
  'answered-first-of-two': [ask(), ask(undefined, { call_id: 'later' }), answer({ one: yes })],
  // This tool says that it was asked, and never what was answered.
  'answered-later': [askLater(), answer({ one: yes })],
  'accepted-later': [askLater(), come(JSON.stringify({ accepted: true, answers: { one: yes } }))],
};

/** A task of the Session that it is a fork of, which began before it, and then one of its own. */
const forkedFile = (fixedFile, startedAt) => {
  const task = (id, started, call) => {
    const of = { internal_chat_message_metadata_passthrough: { turn_id: id } };
    return [
      ['event_msg', { type: 'task_started', turn_id: id, started_at: started }],
      ['turn_context', { turn_id: id, model: 'gpt-5.6-sol' }],
      ask(undefined, { call_id: call, ...of }),
      come('{"accepted":true}', { call_id: call, ...of }),
      ['event_msg', { type: 'task_complete', turn_id: id }],
    ];
  };
  const steps = [...task('copied', startedAt - 3600, 'copied'), ...task('own', startedAt + 60, 'own')];
  return fixedFile('forked', steps, { forked_from_id: 'answered' });
};

/** `startedAt` is the second in which the Sessions begin. */
export const fixedWorkFiles = (fixedFile, startedAt) => [
  ...Object.entries(CASES).map(([id, steps]) => fixedFile(id, steps)),
  forkedFile(fixedFile, startedAt),
];
