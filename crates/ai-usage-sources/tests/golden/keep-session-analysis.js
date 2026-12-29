/** bun crates/ai-usage-sources/tests/golden/keep-session-analysis.js
 * Keep the TypeScript answers and enough to rebuild each synthetic home without Bun.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { answer, ask, at, budgetTranscripts, calls, lines, result, uses } from './claude-fixed-transcripts';
import { LIVE } from './opencode-records';

const reference = (name) => import(path.resolve(import.meta.dir, '../../../..', 'packages', name));
const { readLocalSessionAnalysis } = await reference('local-machine/src/session-detail');
const { parseSessionDetail } = await reference('report-core/src/session-detail');
const OVER_BUDGET = /phases exceeds|intervals must be a bounded array/u;
const rows = [];
const text = (records) => [1, lines(records)];
const sample = (items) => ({ count: items.length, first: items.at(0) ?? null, last: items.at(-1) ?? null });
const summary = ({ detail, projection }) => ({
  coverage: detail.coverage,
  phases: sample(detail.phases),
  prompts: sample(detail.prompts),
  intervals: sample(detail.turns[0]?.intervals ?? []),
  turns: detail.turns.length,
  projection,
});

const keep = async (tool, name, files, compact = false) => {
  const homePath = mkdtempSync(path.join(tmpdir(), 'session-golden-'));
  try {
    for (const [file, parts] of Object.entries(files)) {
      const target = path.join(homePath, file);
      mkdirSync(path.dirname(target), { recursive: true });
      const contents = parts
        .flatMap(([n, part]) => Array.from({ length: n }, (_, i) => part.replaceAll('{n}', String(i))))
        .join('');
      if (file.endsWith('.db')) {
        const db = new Database(target);
        db.exec(contents);
        db.close();
      } else {
        writeFileSync(target, contents);
      }
    }
    const value = await readLocalSessionAnalysis({ homePath, harnessKey: tool, sourceSessionId: 'session' });
    value.detail.observedAt = '1970-01-01T00:00:00.000Z';
    let rejected = false;
    try {
      parseSessionDetail(value.detail);
    } catch (error) {
      if (!OVER_BUDGET.test(error.message)) {
        throw error;
      }
      rejected = true;
    }
    rows.push({ tool, name, files, compact, rejected, expected: compact ? summary(value) : value });
  } finally {
    rmSync(homePath, { recursive: true, force: true });
  }
};

const event = (seconds, type, payload) => ({ timestamp: at(seconds), type, payload });
await keep('codex', 'a measured task and an unfinished one', {
  '.codex/sessions/rollout-session.jsonl': [
    text([
      event(0, 'session_meta', { id: 'session' }),
      event(1, 'event_msg', { type: 'task_started', turn_id: 't' }),
      event(2, 'turn_context', { model: 'gpt-5.5', effort: 'high', turn_id: 't' }),
      event(3, 'event_msg', { type: 'user_message', message: 'Run checks' }),
      event(4, 'response_item', { type: 'function_call', name: 'shell' }),
      event(5, 'event_msg', {
        type: 'token_count',
        info: { total_token_usage: { total_tokens: 13, input_tokens: 10, cached_input_tokens: 3, output_tokens: 3 } },
      }),
      event(6, 'event_msg', { type: 'task_complete', turn_id: 't', duration_ms: 3700 }),
      event(8, 'event_msg', { type: 'task_started', turn_id: 'u' }),
      event(9, 'turn_context', { model: 'gpt-5.4', turn_id: 'u' }),
    ]),
  ],
});
await keep('opencode', 'one reported call and a child', {
  [LIVE]: [
    [
      1,
      `
 CREATE TABLE session_v2(id,parent_id,title,time_created,time_updated);
 CREATE TABLE session_message(id,session_id,type,seq,time_created,data);
 INSERT INTO session_v2 VALUES ('session',NULL,NULL,1,100),('child','session','Inspect',2,5);
 INSERT INTO session_message VALUES ('u','session','user',1,5,'{"text":"Run tests"}'),
 ('a','session','assistant',2,11,'{"providerID":"openai","modelID":"gpt-5.5","variant":"medium","tokens":{"input":10},"time":{"completed":87},"cost":0.14,"content":[{"type":"tool"}]}');
`,
    ],
  ],
});
const file = '.claude/projects/p/session.jsonl';
const claude = (name, parts) => keep('claude', name, { [file]: parts }, true);
const end = { type: 'system', subtype: 'turn_duration', parentUuid: 'a', timestamp: at(6), durationMs: 4000 };
await keep('claude', 'two kinds of launch evidence and one untimed request', {
  [file]: [
    text([
      ask('q', 0),
      calls(
        'a',
        'q',
        2,
        uses('Agent', 'launch', { description: 'Review', subagent_type: 'tester' }),
        uses('SendMessage', 'message', { to: 'one', summary: 'Check' }),
      ),
      result('r', 'a', 3, 'launch', 'ok', { outcome: { agentId: 'one' } }),
      end,
      ask('u', 10),
      answer('orphan', null, 11),
    ]),
  ],
  '.claude/projects/p/session/subagents/agent-two.meta.json': [[1, '{"description":"Plan","agentType":"planner"}']],
});
const budgets = budgetTranscripts();
for (const n of [1024, 1025, 99_998, 99_999]) {
  const example = budgets.find(({ parts }) => parts.at(-1)[0] === n && (n < 2000 || parts.length === 2));
  await claude(n < 2000 ? `${n} prompts` : `${n + 2} records`, example.parts);
}
const long = budgets.find(({ parts }) => parts.some(([n]) => n === 32_769));
await keep('claude', 'truncated prompt', { [file]: long.parts });
for (const n of [256, 257]) {
  const pair = lines([answer('a{n}', 'q', 1), answer('b{n}', 'q', 1, { model: 'claude-sonnet-4-5' })]);
  await claude(`${n} phases`, [text([ask('q', 0)]), [128, pair], text(n === 257 ? [answer('last', 'q', 2)] : [])]);
}
for (const n of [2048, 2049]) {
  await claude(`${n} intervals`, [text([ask('q', 0), answer('a', 'q', 1)]), [n, lines([{ ...end, uuid: 'e{n}' }])]]);
}
// Check that a constant in place of any of these fields would be detected.
const fields = [
  ...[
    'phases',
    'models',
    'efforts',
    'startedAt',
    'endedAt',
    'elapsedDurationMs',
    'idleDurationMs',
    'durationStatus',
    'turnsStatus',
    'promptsTruncated',
    'coverage.recordedTiming',
    'turns.cost',
    'turns.effort',
    'turns.intervals',
    'turns.timingStatus',
    'prompts.truncated',
    'children.label',
    'children.evidence',
    'interactions.kind',
    'interactions.label',
  ].map((key) => `detail.${key}`),
  'projection.tools',
  'projection.turns',
];
const answers = rows.filter((row) => !row.compact).map((row) => row.expected);
const values = (field) => field.split('.').reduce((items, key) => items.flatMap((item) => item[key]), answers);
const constant = fields.filter((field) => new Set(values(field).map((item) => JSON.stringify(item))).size < 2);
process.stdout.write(`Constant fields: ${JSON.stringify(constant)}\n`);
if (constant.length) {
  throw new Error('Insufficient golden coverage');
}
await Bun.write(
  path.join(import.meta.dir, 'session-analysis.json'),
  `[\n${rows.map((entry) => JSON.stringify(entry)).join(',\n')}\n]\n`,
);
