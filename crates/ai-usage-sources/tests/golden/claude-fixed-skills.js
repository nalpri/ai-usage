/** One transcript for each rule about the Skills that a Session of Claude Code invoked. */
import { ask, at, calls, lines, many, own, result, transcript, uses } from './claude-fixed-transcripts';

const SKILL_TEXT = 'Base directory for this skill: /skills/deploy\n\n# Deploy';
const skill = (id, input = { skill: 'deploy' }) => uses('Skill', id, input);
/** Claude Code gives the text of a Skill to the model in a record of its own. */
const skillText = (seconds, call, text = SKILL_TEXT, more = {}) => ({
  ...ask(`text-${seconds}`, seconds, [{ type: 'text', text }], { isMeta: true, sourceToolUseID: call }),
  ...more,
});
const nothing = (seconds) => ({ type: 'mode', timestamp: at(seconds), message: { content: [] } });

/** Each of them after one call, or after another one for each. */
const outcomes = () => {
  const worked = (seconds, call, success = true) =>
    result(`r-${seconds}`, 'a', seconds, call, 'done', { outcome: { success, commandName: 'deploy' } });
  const afterwards = [
    [worked(2, 't'), skillText(3, 't')],
    [worked(2, 't', false)],
    [worked(2, 't', 'yes'), worked(3, 't', null), worked(4, 't', false)],
    [worked(2, 't'), worked(3, 't', false), skillText(4, 't'), skillText(4, 't', 'Base directory for this skill: /b')],
    [skillText(2, 't'), skillText(3, 't', 'Base directory for this skill: /skills/other'), worked(4, 't')],
    // Not of this call.
    [worked(2, 'other'), skillText(3, 'other'), worked(4, 't')],
    [skillText(2, undefined), worked(3, 'other')],
    // The third record after the call is looked at, and no later one.
    [nothing(2), nothing(3), worked(4, 't'), skillText(5, 't')],
    [nothing(2), nothing(3), nothing(4), worked(5, 't')],
    // It may name the call in other ways, or no call at all.
    [skillText(2, undefined, SKILL_TEXT, { sourceToolAssistantUUID: 't' })],
    [skillText(2, 'other', SKILL_TEXT, { sourceToolAssistantUUID: 't' })],
    [{ type: 'user', timestamp: at(2), toolUseResult: { success: true } }],
    [{ type: 'user', timestamp: at(2), toolUseResult: { success: true }, message: { content: 'done' } }],
    [{ type: 'user', timestamp: at(2), toolUseResult: { success: true }, sourceToolUseID: null }],
    [{ type: 'user', timestamp: at(2), toolUseResult: { success: true }, sourceToolUseID: 'other' }],
    [{ type: 'user', timestamp: at(2), toolUseResult: [{ success: true }], message: 'done' }],
    // The records come in the order of the file.
    [worked(0, 't'), skillText(0, 't')],
  ];
  return afterwards.map((records) => transcript([ask('q', 0), calls('a', 'q', 1, skill('t')), ...records]));
};

const directories = () => {
  const texts = [
    'Base directory for this skill:/skills/a',
    'Base directory for this skill: \t /skills/a b \u00a0\r\nmore',
    'One\nBase directory for this skill: /skills/b\nBase directory for this skill: /skills/c',
    'One\u2028Base directory for this skill: /skills/b\u2029more',
    'One\rBase directory for this skill: /skills/b\rmore',
    'One\u0085Base directory for this skill: /skills/b',
    ' Base directory for this skill: /skills/a',
    'Base directory for this skill:\u00a0/skills/a',
    'Base directory for this skill: \ufeff/skills/a',
    'Base directory for this skill: \u0085/skills/a',
    'Base directory for this skill:  \n/skills/a',
    'base directory for this skill: /skills/a',
    `Base directory for this skill: ${'é'.repeat(4096)}`,
    `Base directory for this skill: ${'é'.repeat(4097)}`,
  ];
  const several = [
    { type: 'thinking', text: SKILL_TEXT },
    { type: 'text', text: 7 },
    { type: 'text', text: 'Nothing' },
    { type: 'text', text: 'Base directory for this skill: /skills/second' },
  ];
  return [
    ...texts.map((text) => transcript([calls('a', null, 1, skill('t')), skillText(2, 't', text)])),
    transcript([calls('a', null, 1, skill('t')), { ...skillText(2, 't'), message: { content: several } }]),
  ];
};

const inputs = () => {
  const given = [
    { skill: 'deploy', args: 'to staging' },
    { skill: 'deploy', args: ' \n' },
    { skill: 'deploy', args: ['to staging'] },
    { skill: 'one', name: 'two' },
    { skill: 7, name: 'two' },
    { name: ' two ' },
    { skill: '', name: 'two' },
    { skill: 'é'.repeat(512) },
    { skill: 'é'.repeat(513) },
    {},
    null,
    'deploy',
  ];
  const one = (...blocks) => calls('a', null, 1, ...blocks);
  return [
    transcript([one(...given.map((input, index) => skill(`t${index}`, input)))]),
    // Without an id it is known by its place, among the records that could be read.
    {
      name: 'session',
      parts: [[1, `{\n${lines([ask('q', 0), one({ type: 'text' }, skill(undefined), skill('', {}), skill(''))])}`]],
    },
    transcript([one(skill(undefined), skill(7), skill(' '), skill('t'.repeat(4097))), skillText(2, 'other')]),
    transcript([one({ ...skill('t'), type: 'server_tool_use' }, { ...skill('u'), name: 'skill' }, 'Skill', null)]),
    // Two calls with the same id are two observations here.
    transcript([one(skill('t'), skill('t', { skill: 'review' }))]),
    // The members of the record.
    ...[
      { sessionId: 'session', cwd: ' /work/alpha ' },
      { sessionId: null, cwd: null },
      { sessionId: ' ' },
      { cwd: '' },
      { cwd: 'é'.repeat(4097) },
      { timestamp: undefined },
      { timestamp: '' },
      { timestamp: Date.parse(at(1)) },
      { timestamp: '2026-08-20' },
      { type: 'system' },
      { type: undefined, message: { content: [skill('t')] } },
      { message: { content: skill('t') } },
      { isSidechain: true },
    ].map((more) => transcript([{ ...one(skill('t')), ...more }, ask('q', 2)])),
    { ...transcript([{ ...one(skill('t')), sessionId: 'session' }]), name: 'agent-one' },
  ];
};

/** What the Session itself invoked. The one that it goes on from has its own transcript. */
const copies = () => {
  const old = (record) => ({ ...record, sessionId: 'old' });
  const first = calls('a', null, 1, skill(undefined));
  return [
    transcript([old(first), old(ask('q', 0)), own(calls('b', 'a', 2, skill(undefined)))]),
    transcript([old(first), own(skillText(2)), own(calls('b', 'a', 3, skill('t')))]),
    transcript([{ ...own(first), forkedFrom: { sessionId: 'old' } }]),
    // A record without a Session may be of either.
    transcript([{ type: 'started', message: { content: [skill('t')] }, timestamp: at(0) }, own(ask('q', 1))]),
    transcript([{ type: 'started', message: { content: [skill('t')] }, timestamp: at(0) }, old(ask('q', 1))]),
  ];
};

const budgets = () => {
  const one = (input) => lines([calls('a{n}', null, 1, skill('t{n}', input))]);
  const directory = `Base directory for this skill: ${'/skills'.repeat(600)}`;
  const small = `${JSON.stringify({ type: 'mode' })}\n`;
  const cut = (...parts) => ({ name: 'session', parts });
  return [
    ...[4096, 4097].map((count) => cut([count, one()])),
    // One that makes no sense takes no place, unless it comes too late.
    cut([2, one({})], [4096, one()]),
    cut([4096, one()], [2, one({})]),
    cut(
      [4095, one()],
      [1, lines([calls('b', null, 2, skill('u')), skillText(3, 'u', directory), calls('c', 'b', 4, skill('v'))])],
    ),
    cut([1, lines([calls('a', null, 1, ...many(4097, (index) => skill(`t${index}`)))])]),
    cut([99_999, small], [1, one()], [1, lines([skillText(2, 't0')])]),
    cut([100_000, small], [1, one()]),
  ];
};

export const fixedSkills = () => [...outcomes(), ...directories(), ...inputs(), ...copies(), ...budgets()];
