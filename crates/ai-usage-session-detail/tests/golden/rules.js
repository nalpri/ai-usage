/**
 * Writes rules.json: which details TypeScript accepts, what it takes from a row of the report, and what it finds when it
 * compares the two sides.
 * bun crates/ai-usage-session-detail/tests/golden/rules.js
 *
 * A case is a few edits of one of three details that are accepted. Next to each refusal is the same edit within the rule.
 */
import path from 'node:path';

const reference = (name) => import(path.resolve(import.meta.dir, '../../../..', 'packages/report-core/src', name));
const {
  compareSessionProjectionFacts,
  parseSessionDetail,
  sessionDetailCoverageReasons,
  sessionProjectionFactsForSerializedRow,
} = await reference('session-detail.ts');
const { serializeUsageRow } = await reference('report-data.ts');

const at = (seconds) => new Date(Date.UTC(2026, 6, 18, 10) + seconds * 1000).toISOString();
const span = (start, end) => ({ endAt: at(end), startAt: at(start) });
const tokens = (input, output, cacheRead, cacheWrite) => ({
  cacheRead,
  cacheWrite,
  input,
  output,
  total: input + output + cacheRead + cacheWrite,
});
const complete = { omittedCount: 0, reasons: [], status: 'complete' };
const partly = (omittedCount, ...reasons) => ({ omittedCount, reasons, status: 'partial' });
const missing = (...reasons) => ({ omittedCount: null, reasons, status: 'unavailable' });
const prompt = (id, seconds, words) => ({ id, text: words, timestamp: at(seconds), truncated: false });
const turn = (index, start, end, more) => ({
  calls: null,
  cost: null,
  costKind: 'unknown',
  durationMs: null,
  effort: null,
  effortKind: 'default',
  ...span(start, end),
  index,
  intervals: [],
  model: 'gpt-5.5',
  promptIds: [],
  timingStatus: 'unavailable',
  tokens: tokens(0, 0, 0, 0),
  tools: 0,
  ...more,
});
const phase = (start, end, more) => ({
  cost: null,
  costKind: 'unknown',
  effort: null,
  effortKind: 'unavailable',
  ...span(start, end),
  model: 'gpt-5.5',
  tokens: tokens(1, 2, 3, 4),
  ...more,
});

// Turns that overlap: 10 s to 30 s and 20 s to 50 s, of a Session that lasts 100 s.
const recorded = {
  activeDurationMs: 40_000,
  children: [
    {
      agentType: 'planner',
      evidence: 'claude-agent-link',
      label: 'Plan it',
      sourceSessionId: 'child-a',
      spawnTurnIndex: 4,
    },
    { agentType: null, evidence: 'claude-agent-meta', label: null, sourceSessionId: 'child-b', spawnTurnIndex: null },
  ],
  coverage: {
    childDiscovery: complete,
    grouping: partly(3, 'record-malformed'),
    interactionAttribution: missing('harness-no-spawn-evidence'),
    promptBodies: partly(1, 'prompt-body-budget', 'prompt-budget'),
    recordedTiming: complete,
  },
  durationStatus: 'recorded',
  efforts: ['high'],
  elapsedDurationMs: 100_000,
  endedAt: at(100),
  idleDurationMs: 60_000,
  interactions: [
    { at: at(12), childSourceSessionId: 'child-a', kind: 'spawn', label: 'Plan it', toolUseId: 'use-1', turnIndex: 4 },
    { at: at(60), childSourceSessionId: null, kind: 'message', label: null, toolUseId: 'use-2', turnIndex: null },
  ],
  models: ['gpt-5.5', 'claude-opus-4-8'],
  observedAt: at(500),
  phases: [
    phase(10, 40, { cost: 1.25, costKind: 'approximate', effort: 'high', effortKind: 'recorded' }),
    phase(20, 50, { model: 'claude-opus-4-8', tokens: tokens(5, 0, 0, 9) }),
  ],
  prompts: [prompt('prompt-1', 10, 'Build it'), prompt('prompt-2', 11, 'And test it'), prompt('prompt-3', 20, 'Again')],
  promptsTruncated: true,
  sourceSessionId: 'session-1',
  startedAt: at(0),
  turns: [
    turn(4, 10, 30, {
      calls: 2,
      cost: 0.5,
      costKind: 'reported',
      durationMs: 20_000,
      effort: 'high',
      effortKind: 'recorded',
      intervals: [span(10, 30)],
      promptIds: ['prompt-1', 'prompt-2'],
      timingStatus: 'recorded',
      tokens: tokens(7, 1, 0, 2),
      tools: 3,
    }),
    turn(2, 20, 50, {
      durationMs: 30_000,
      intervals: [span(20, 50)],
      model: 'claude-opus-4-8',
      promptIds: ['prompt-3'],
      timingStatus: 'recorded',
    }),
  ],
  turnsStatus: 'recorded',
};
// One turn that was timed and one that was not.
const partial = {
  ...recorded,
  activeDurationMs: 20_000,
  children: [],
  durationStatus: 'partial',
  idleDurationMs: 80_000,
  interactions: [],
  promptsTruncated: false,
  sourceSessionId: 'session-2',
  turns: [recorded.turns[0], turn(5, 60, 70, { promptIds: ['prompt-3'] })],
  turnsStatus: 'partial',
};
// Nothing was timed.
const untimed = {
  ...recorded,
  activeDurationMs: null,
  children: [],
  coverage: { ...recorded.coverage, recordedTiming: missing('timing-not-recorded') },
  durationStatus: 'unavailable',
  efforts: [],
  idleDurationMs: null,
  interactions: [],
  phases: [],
  prompts: [],
  sourceSessionId: 'session-3',
  turns: [turn(0, 0, 100)],
};
const details = { partial, recorded, untimed };

/** Applies an edit, as `src/tests.rs` does. */
const edit = (detail, change) => {
  const names = change.path.split('/').slice(1);
  const last = names.pop();
  const parent = names.reduce((value, name) => value[name], detail);
  if (change.remove) {
    delete parent[last];
  } else if (change.list) {
    const [count, item] = change.list;
    parent[last] = Array.from({ length: count }, (_, n) => JSON.parse(item.replaceAll('{n}', String(n))));
  } else if (change.text) {
    const [count, part] = change.text;
    parent[last] = part.repeat(count);
  } else {
    parent[last] = change.set;
  }
};

const cases = [];
const verdict = (of, edits) => {
  const detail = structuredClone(details[of]);
  for (const one of edits) {
    edit(detail, one);
  }
  try {
    parseSessionDetail(detail);
    return null;
  } catch (error) {
    return error.message;
  }
};
const keep = (rule, of, edits, isAccepted) => {
  const refusal = verdict(of, edits);
  if ((refusal === null) !== isAccepted) {
    throw new Error(`${rule}: ${refusal ?? 'accepted'}`);
  }
  cases.push({ edits, of, refusal, rule });
};
const accepted = (rule, of, ...edits) => keep(rule, of, edits, true);
const refused = (rule, of, ...edits) => keep(rule, of, edits, false);
const set = (place, value) => ({ path: place, set: value });
const remove = (place) => ({ path: place, remove: true });
const text = (place, count, part = 'x') => ({ path: place, text: [count, part] });
const list = (place, count, item) => ({ list: [count, item], path: place });

for (const of of Object.keys(details)) {
  accepted(`the ${of} detail`, of);
}

// The members: none that is unknown, none that is missing.
const objects = [
  '',
  '/children/1',
  '/coverage',
  '/coverage/grouping',
  '/interactions/1',
  '/phases/0',
  '/phases/0/tokens',
  '/prompts/0',
  '/turns/1',
  '/turns/1/intervals/0',
  '/turns/1/tokens',
];
const valueAt = (detail, place) =>
  place
    .split('/')
    .slice(1)
    .reduce((value, name) => value[name], detail);
for (const place of objects) {
  refused(`an unknown member in ${place || '/'}`, 'recorded', set(`${place}/more`, null));
  for (const name of Object.keys(valueAt(recorded, place))) {
    refused(`no ${place}/${name}`, 'recorded', remove(`${place}/${name}`));
  }
}
for (const place of [
  '/activeDurationMs',
  '/coverage/recordedTiming/omittedCount',
  '/idleDurationMs',
  '/turns/0/durationMs',
]) {
  refused(`no ${place}, which would be null`, 'untimed', remove(place));
}

// The bounds of the texts, in UTF-16 units.
const labels = [
  '/children/0/agentType',
  '/children/0/label',
  '/efforts/0',
  '/interactions/0/label',
  '/models/0',
  '/phases/0/effort',
  '/phases/0/model',
  '/turns/0/effort',
  '/turns/0/model',
];
const ids = ['/children/1/sourceSessionId', '/interactions/1/toolUseId', '/sourceSessionId'];
for (const [places, most] of [
  [labels, 256],
  [ids, 512],
]) {
  for (const place of places) {
    accepted(`${place} of ${most} units`, 'recorded', text(place, most / 2, '😀'));
    refused(`${place} of ${most + 1} units`, 'recorded', text(place, most + 1));
    refused(`an empty ${place}`, 'recorded', set(place, ''));
  }
}
const named = (count) => [text('/prompts/2/id', count), text('/turns/1/promptIds/0', count)];
accepted('a prompt of 256 units that opens a turn', 'recorded', ...named(256));
refused('a prompt of 257 units that opens a turn', 'recorded', ...named(257));
const unnamed = (count) => [text('/prompts/2/id', count), set('/turns/1/promptIds', [])];
accepted('a prompt of 512 units that opens none', 'recorded', ...unnamed(512));
refused('a prompt of 513 units that opens none', 'recorded', ...unnamed(513));
refused('a prompt without a name', 'recorded', ...unnamed(0));
const child = (count) => [
  text('/children/0/sourceSessionId', count),
  text('/interactions/0/childSourceSessionId', count),
];
accepted('a child of 512 units that an interaction names', 'recorded', ...child(512));
refused('a child of 513 units that an interaction names', 'recorded', ...child(513));
accepted('a prompt that says 32768 units', 'recorded', text('/prompts/0/text', 16_384, '😀'));
refused('a prompt that says 32769 units', 'recorded', text('/prompts/0/text', 32_769));
for (const [place, most] of [
  ['/models/0', 256],
  ['/prompts/0/text', 32_768],
  ['/sourceSessionId', 512],
]) {
  refused(`${place} of fewer characters than ${most}, and more units`, 'recorded', text(place, most / 2 + 1, '😀'));
}
accepted('a prompt whose text did not fit', 'recorded', set('/prompts/0/text', ''), set('/prompts/0/truncated', true));
refused('a prompt that says nothing', 'recorded', set('/prompts/0/text', ''));

// The bounds of the lists. The items of one list have nothing else against them.
const json = (value) => JSON.stringify(value);
const children = json({ ...recorded.children[1], sourceSessionId: 'child-{n}' });
const interactions = json({ ...recorded.interactions[1], toolUseId: 'use-{n}' });
const prompts = json({ ...recorded.prompts[0], id: 'prompt-{n}' });
const turns = json(turn(0, 0, 1)).replace('"index":0', '"index":{n}');
for (const [place, most, item] of [
  ['/children', 512, children],
  ['/interactions', 2048, interactions],
  ['/phases', 256, json(recorded.phases[0])],
  ['/prompts', 1024, prompts],
  ['/turns', 1024, turns],
  ['/efforts', 256, '"high"'],
  ['/models', 256, '"model-{n}"'],
]) {
  accepted(`${most} of ${place}`, 'untimed', list(place, most, item));
  refused(`${most + 1} of ${place}`, 'untimed', list(place, most + 1, item));
}
// No more can be tried, since each of them is a prompt of the detail.
accepted(
  '1024 prompts of a turn',
  'untimed',
  list('/prompts', 1024, prompts),
  list('/turns/0/promptIds', 1024, '"prompt-{n}"'),
);
const interval = json(recorded.turns[0].intervals[0]);
accepted('2048 intervals of a turn', 'recorded', list('/turns/0/intervals', 2048, interval));
refused('2049 intervals of a turn', 'recorded', list('/turns/0/intervals', 2049, interval));
const reasonsOf = (from, to) => set('/coverage/grouping/reasons', sessionDetailCoverageReasons.slice(from, to));
accepted('the first 16 reasons', 'recorded', reasonsOf(0, 16));
accepted('the last 16 reasons', 'recorded', reasonsOf(-16));
refused('17 reasons', 'recorded', reasonsOf(0, 17));

// The whole detail, in the bytes of its JSON: 31 prompts of 64 KiB, half of one, and one that fills what is left.
const large = (most) => {
  const last = 32;
  const edits = [
    list('/prompts', last + 1, prompts),
    ...Array.from({ length: last }, (_, n) => text(`/prompts/${n}/text`, n < last - 1 ? 32_768 : 16_384, 'é')),
  ];
  const detail = structuredClone(untimed);
  for (const one of [...edits, set(`/prompts/${last}/text`, '')]) {
    edit(detail, one);
  }
  const free = most - new TextEncoder().encode(json(detail)).byteLength;
  return [...edits, text(`/prompts/${last}/text`, free)];
};
accepted('2 MiB of JSON', 'untimed', ...large(2 * 1024 * 1024));
refused('a byte more than 2 MiB of JSON', 'untimed', ...large(2 * 1024 * 1024 + 1));

// The numbers.
for (const place of ['/activeDurationMs', '/elapsedDurationMs', '/idleDurationMs', '/turns/0/durationMs']) {
  refused(`${place} as a text`, 'recorded', set(place, String(valueAt(recorded, place))));
}
for (const place of ['/phases/0/cost', '/turns/0/cost']) {
  accepted(`${place} of nothing`, 'recorded', set(place, 0));
  refused(`${place} of less than nothing`, 'recorded', set(place, -0.01));
}
refused('a negative active time', 'recorded', set('/activeDurationMs', -1), set('/idleDurationMs', 100_001));
refused('a negative idle time', 'recorded', set('/idleDurationMs', -1), set('/activeDurationMs', 100_001));
for (const place of ['/coverage/grouping/omittedCount', '/turns/0/calls', '/turns/0/index', '/turns/0/tools']) {
  const others = place === '/turns/0/index' ? [set('/children', []), set('/interactions', [])] : [];
  accepted(`${place} of 2^53 - 1`, 'recorded', set(place, Number.MAX_SAFE_INTEGER), ...others);
  refused(`${place} of 2^53`, 'recorded', set(place, 2 ** 53), ...others);
  refused(`${place} of a half`, 'recorded', set(place, 0.5), ...others);
  refused(`${place} of less than nothing`, 'recorded', set(place, -1), ...others);
}
const counted = (place, index) => [set('/turns/0/index', index), set(place, index)];
const linked = ['/children/0/spawnTurnIndex', '/interactions/0/turnIndex'];
for (const [place, other] of [linked, linked.toReversed()]) {
  accepted(`${place} of 2^53 - 1`, 'recorded', ...counted(place, Number.MAX_SAFE_INTEGER), set(other, null));
  refused(`${place} of 2^53`, 'recorded', ...counted(place, 2 ** 53), set(other, null));
}
for (const owner of ['/phases/0', '/turns/0']) {
  const counts = (value) => set(`${owner}/tokens`, value);
  accepted(`${owner} with 2^53 - 1 tokens`, 'recorded', counts(tokens(Number.MAX_SAFE_INTEGER, 0, 0, 0)));
  refused(`${owner} with 2^53 tokens`, 'recorded', counts(tokens(2 ** 53, 0, 0, 0)));
  refused(`${owner} with half a token`, 'recorded', counts(tokens(0.5, 0.5, 0, 0)));
  refused(`${owner} with less than no tokens`, 'recorded', counts(tokens(-1, 2, 0, 0)));
  for (const name of ['cacheRead', 'cacheWrite', 'input', 'output', 'total']) {
    refused(`${owner} whose total is not the sum with ${name}`, 'recorded', set(`${owner}/tokens/${name}`, 12_345));
  }
}

// The names of a kind.
for (const evidence of ['claude-agent-link', 'claude-agent-meta', 'codex-thread-edge', 'opencode-session-parent']) {
  accepted(`a child by ${evidence}`, 'recorded', set('/children/1/evidence', evidence));
}
for (const [place, value] of [
  ['/children/1/evidence', 'claude'],
  ['/coverage/grouping/reasons/0', 'budget'],
  ['/coverage/grouping/status', 'recorded'],
  ['/durationStatus', 'complete'],
  ['/interactions/1/kind', 'Message'],
  ['/phases/0/costKind', 'known'],
  ['/phases/1/effortKind', 'unknown'],
  ['/turns/0/costKind', 'known'],
  ['/turns/1/effortKind', 'unknown'],
  ['/turns/0/timingStatus', 'partial'],
  ['/turnsStatus', 'unavailable'],
]) {
  refused(`${place} of an unknown name`, 'recorded', set(place, value));
}

// A date has the one spelling of `Date.toISOString`.
for (const place of [
  '/endedAt',
  '/interactions/0/at',
  '/observedAt',
  '/phases/0/endAt',
  '/phases/0/startAt',
  '/prompts/0/timestamp',
  '/startedAt',
  '/turns/0/endAt',
  '/turns/0/intervals/0/endAt',
  '/turns/0/intervals/0/startAt',
  '/turns/0/startAt',
]) {
  refused(`${place} without milliseconds`, 'recorded', set(place, valueAt(recorded, place).replace('.000Z', 'Z')));
}
accepted('a year of six digits', 'recorded', set('/observedAt', '+010000-01-01T00:00:00.000Z'));
refused('a day that does not exist', 'recorded', set('/observedAt', '2026-02-30T00:00:00.000Z'));

// What is left out has a reason.
const coverage = (value) => set('/coverage/promptBodies', value);
for (const [what, value] of [
  ['with a reason', { ...complete, reasons: ['prompt-budget'] }],
  ['with something left out', { ...complete, omittedCount: 1 }],
  ['that knows no count', { ...complete, omittedCount: null }],
]) {
  refused(`a complete coverage ${what}`, 'recorded', coverage(value));
}
accepted('a partial coverage that knows no count', 'recorded', coverage(partly(null, 'prompt-budget')));
refused('a partial coverage without a reason', 'recorded', coverage(partly(1)));
accepted(
  'no coverage, and how much is missing',
  'recorded',
  coverage({ ...missing('prompt-budget'), omittedCount: 2 }),
);
refused('no coverage without a reason', 'recorded', coverage(missing()));
refused('a reason given twice', 'recorded', coverage(partly(1, 'prompt-budget', 'prompt-budget')));
for (const name of Object.keys(recorded.coverage)) {
  refused(`a wrong coverage in ${name}`, 'recorded', set(`/coverage/${name}`, partly(1)));
}

// The cost and the effort are there when their kind says so.
for (const owner of ['/phases/0', '/turns/0']) {
  accepted(`${owner} with a reported cost`, 'recorded', set(`${owner}/costKind`, 'reported'));
  accepted(`${owner} with an approximate cost`, 'recorded', set(`${owner}/costKind`, 'approximate'));
  refused(`${owner} with a cost of an unknown kind`, 'recorded', set(`${owner}/costKind`, 'unknown'));
  refused(`${owner} without the cost of its kind`, 'recorded', set(`${owner}/cost`, null));
  refused(`${owner} without the effort that was recorded`, 'recorded', set(`${owner}/effort`, null));
  for (const kind of ['default', 'unavailable']) {
    accepted(
      `${owner} without an effort: ${kind}`,
      'recorded',
      set(`${owner}/effort`, null),
      set(`${owner}/effortKind`, kind),
    );
    refused(`${owner} with an effort that was not recorded: ${kind}`, 'recorded', set(`${owner}/effortKind`, kind));
  }
}

// The Session and what it names.
refused('a Session that lasts longer than its dates', 'untimed', set('/elapsedDurationMs', 100_001));
refused('a Session that ends before it starts', 'untimed', set('/startedAt', at(200)));
accepted(
  'a Session of no time',
  'untimed',
  set('/endedAt', at(0)),
  set('/elapsedDurationMs', 0),
  set('/turns/0/endAt', at(0)),
);
refused('two prompts of one name', 'untimed', set('/prompts', [recorded.prompts[0], recorded.prompts[0]]));
refused('two turns of one index', 'recorded', set('/turns/1/index', 4));
refused('a turn that names an unknown prompt', 'recorded', set('/turns/1/promptIds', ['prompt-4']));
refused('two turns that name one prompt', 'recorded', set('/turns/1/promptIds', ['prompt-2']));
refused('a turn that names one prompt twice', 'recorded', set('/turns/1/promptIds', ['prompt-3', 'prompt-3']));
refused('two children of one name', 'recorded', set('/children/1/sourceSessionId', 'child-a'));
refused('a child of an unknown turn', 'recorded', set('/children/0/spawnTurnIndex', 0));
refused('an interaction of an unknown turn', 'recorded', set('/interactions/0/turnIndex', 0));
refused('an interaction with an unknown child', 'recorded', set('/interactions/0/childSourceSessionId', 'child-c'));
for (const [what, seconds] of [
  ['at the start', 0],
  ['at the end', 100],
]) {
  accepted(`an interaction ${what}`, 'recorded', set('/interactions/1/at', at(seconds)));
}
refused('an interaction before the start', 'recorded', set('/interactions/1/at', at(-0.001)));
refused('an interaction after the end', 'recorded', set('/interactions/1/at', at(100.001)));

// Each part of a Session is within it.
const spans = (place, start, end) => [set(`${place}/startAt`, at(start)), set(`${place}/endAt`, at(end))];
accepted('a phase as long as the Session', 'recorded', ...spans('/phases/0', 0, 100));
refused('a phase from before the Session', 'recorded', ...spans('/phases/0', -0.001, 100));
refused('a phase past the Session', 'recorded', ...spans('/phases/0', 0, 100.001));
refused('a phase that ends before it starts', 'recorded', ...spans('/phases/0', 40, 39.999));
accepted('a turn as long as the Session', 'partial', ...spans('/turns/1', 0, 100));
refused('a turn from before the Session', 'partial', ...spans('/turns/1', -0.001, 100));
refused('a turn past the Session', 'partial', ...spans('/turns/1', 0, 100.001));
refused('a turn that ends before it starts', 'partial', ...spans('/turns/1', 40, 39.999));
const timed = (durationMs, ...intervals) => [
  set('/turns/0/durationMs', durationMs),
  set('/turns/0/intervals', intervals),
];
const active = (activeDurationMs) => [
  set('/activeDurationMs', activeDurationMs),
  set('/idleDurationMs', 100_000 - activeDurationMs),
];
accepted('intervals side by side', 'partial', ...timed(20_000, span(20, 30), span(10, 20)));
accepted('intervals apart', 'partial', ...timed(9000, span(26, 30), span(10, 15)), ...active(9000));
accepted('intervals that overlap', 'partial', ...timed(15_000, span(10, 20), span(15, 25)), ...active(15_000));
accepted('an interval within another', 'partial', ...timed(20_000, span(10, 30), span(12, 20)));
accepted('an interval of no time', 'partial', ...timed(0, span(12, 12)), ...active(0));
refused('intervals that count twice', 'partial', ...timed(20_000, span(10, 20), span(15, 25)), ...active(20_000));
refused('a turn that lasts longer than its intervals', 'partial', ...timed(20_001, span(10, 30)));
refused('an interval from before its turn', 'partial', ...timed(20_001, span(9.999, 30)), ...active(20_001));
refused('an interval past its turn', 'partial', ...timed(20_001, span(10, 30.001)), ...active(20_001));
refused('an interval that ends before it starts', 'partial', ...timed(20_000, span(10, 30), span(20, 19.999)));
refused('a recorded turn without its time', 'partial', set('/turns/0/durationMs', null));
refused('a recorded turn without an interval', 'partial', ...timed(0), ...active(0));
refused('a turn without a record of its time', 'partial', set('/turns/1/durationMs', 0));
refused('a turn without a record of its intervals', 'partial', set('/turns/1/intervals', [span(60, 60)]));

// The active time is the one of the recorded turns, and the idle time the rest.
refused('turns that count twice', 'recorded', ...active(50_000));
refused('an idle time that is not the rest', 'recorded', set('/idleDurationMs', 60_001));
refused('an active time that is not the one of the turns', 'recorded', ...active(39_999));
for (const [of, name] of [
  ['recorded', 'activeDurationMs'],
  ['recorded', 'idleDurationMs'],
  ['partial', 'activeDurationMs'],
  ['partial', 'idleDurationMs'],
]) {
  refused(`a ${of} time without its ${name}`, of, set(`/${name}`, null));
}
refused(
  'no active nor idle time where some was recorded',
  'recorded',
  ...['active', 'idle'].map((name) => set(`/${name}DurationMs`, null)),
);
for (const status of ['partial', 'recorded']) {
  refused(`a ${status} time that is not told`, 'untimed', set('/durationStatus', status));
}
refused('an active time where none was recorded', 'untimed', set('/activeDurationMs', 0));
refused('an idle time where none was recorded', 'untimed', set('/idleDurationMs', 100_000));
refused('both times where none was recorded', 'untimed', ...active(0));
refused(
  'a recorded turn where no time was',
  'partial',
  set('/durationStatus', 'unavailable'),
  set('/activeDurationMs', null),
  set('/idleDurationMs', null),
);
accepted(
  'no turn at all, and a recorded time',
  'recorded',
  ...active(0),
  set('/turns', []),
  set('/children', []),
  set('/interactions', []),
);
refused('a recorded time with a turn that has none', 'partial', set('/durationStatus', 'recorded'));
accepted('a partial time with every turn recorded', 'recorded', set('/durationStatus', 'partial'));
refused('a partial time without a recorded turn', 'untimed', set('/durationStatus', 'partial'), ...active(0));
const whole = [...spans('/turns/0', 0, 100), ...timed(100_000, span(0, 100)), ...active(100_000)];
accepted(
  'a recorded time without an idle moment',
  'partial',
  ...whole,
  set('/durationStatus', 'recorded'),
  set('/turns', [{ ...recorded.turns[0], ...span(0, 100), durationMs: 100_000, intervals: [span(0, 100)] }]),
);
refused('a partial time without an idle moment', 'partial', ...whole);

// What a row of the report says.
const counters = { calls: 2, tools: 3, turns: 4 };
const model = (name, [tokIn, tokOut, tokCr, tokCw]) => ({
  costApprox: 0.5,
  costKnown: true,
  model: name,
  tokCr,
  tokCw,
  tokIn,
  tokOut,
});
const reported = (models, more) => {
  const sum = (name) => models.reduce((total, segment) => total + segment[name], 0);
  return serializeUsageRow({
    ...counters,
    costActual: null,
    costApprox: 0.5 * models.length,
    costKnown: true,
    date: new Date(at(0)),
    durationMs: 1500.5,
    endDate: new Date(at(100)),
    harness: 'Codex',
    linesAdded: null,
    linesDeleted: null,
    model: models[0].model,
    modelSegments: models,
    name: 'A Session',
    project: 'project',
    provider: 'ChatGPT',
    tokCr: sum('tokCr'),
    tokCw: sum('tokCw'),
    tokIn: sum('tokIn'),
    tokOut: sum('tokOut'),
    ...more,
  });
};
const without = (row, ...names) => Object.fromEntries(Object.entries(row).filter(([name]) => !names.includes(name)));
const single = [model('gpt-5.5', [1, 2, 3, 4])];
const pair = [model('gpt-5.5', [1, 2, 3, 4]), model('Claude-opus', [50, 6, 700, 8])];
// `localeCompare` and the order of the code units differ on each of these.
const sorted = ['zeta', 'Beta', 'alpha', 'a-c', 'ab', 'é', 'f', '10', '9'].map((name, n) => model(name, [n, 1, 2, 3]));
const rows = {
  'one model': reported(single),
  'one model without its segment': without(reported(single), 'modelSegments'),
  'one model in a list of its own': { ...without(reported(single), 'modelSegments'), models: ['gpt-5.5'] },
  'two models': reported(pair, { models: pair.map((segment) => segment.model) }),
  'two models that are not told apart': {
    ...without(reported(pair), 'modelSegments'),
    models: ['gpt-5.5', 'Claude-opus'],
  },
  'models in another order': reported(sorted),
  'a part of the Session': reported(single, { partial: true }),
  'counters that nobody recorded': reported([model('gpt-5.5', [0, 0, 0, 0])], { calls: 0, usageUnavailable: true }),
  'no time': reported(single, { durationMs: null }),
  'the most tokens': reported([model('gpt-5.5', [Number.MAX_SAFE_INTEGER, 0, 0, 0])]),
};
const facts = Object.fromEntries(
  Object.entries(rows).map(([name, row]) => [name, sessionProjectionFactsForSerializedRow(row)]),
);

// What the comparison says when one thing differs, and when one side does not know it.
const base = facts['two models'];
const changed = {
  'one call more': { calls: base.calls + 1 },
  'a longer time': { durationMs: 1501 },
  'no time': { durationMs: null },
  'another model': {
    modelSegments: base.modelSegments.map((segment, n) => (n ? { ...segment, model: 'o3' } : segment)),
  },
  'other tokens of a model': {
    modelSegments: base.modelSegments.map((segment, n) => (n ? { ...segment, tokens: tokens(1, 2, 4, 3) } : segment)),
  },
  'one model less': { modelSegments: base.modelSegments.slice(1) },
  'models that are not told apart': { modelSegments: null },
  'a part of the Session': { partial: true },
  'other tokens': { tokens: tokens(52, 7, 703, 12) },
  'no tokens': { tokens: null },
  'one tool more': { tools: base.tools + 1 },
  'one turn more': { turns: base.turns + 1 },
  'everything else': {
    calls: 9,
    durationMs: 1,
    modelSegments: [],
    partial: true,
    tokens: tokens(1, 1, 1, 1),
    tools: 9,
    turns: 9,
  },
};
const histories = [
  ['the same', facts],
  ...Object.entries(changed).map(([name, change]) => [name, { 'two models': { ...base, ...change } }]),
  [
    'nothing that can be compared',
    { 'counters that nobody recorded': { ...facts['counters that nobody recorded'], calls: 7, tools: 8 } },
  ],
  [
    'nothing that can be compared, and other turns',
    { 'counters that nobody recorded': { ...facts['counters that nobody recorded'], turns: 8 } },
  ],
  ['no time either', { 'no time': facts['no time'] }],
];
const comparisons = histories.flatMap(([name, byRow]) =>
  Object.entries(byRow).map(([row, history]) => ({
    consistency: compareSessionProjectionFacts(facts[row], history),
    history,
    name,
    row,
  })),
);

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
await Bun.write(
  path.join(import.meta.dir, 'rules.json'),
  `{"details":${JSON.stringify(details)},\n"cases":${lines(cases)},\n"rows":${lines(
    Object.entries(rows).map(([name, row]) => ({ facts: facts[name], name, row })),
  )},\n"comparisons":${lines(comparisons)}}\n`,
);
const messages = new Set(cases.map(({ refusal }) => refusal));
process.stdout.write(`${cases.length} cases, ${messages.size - 1} refusals, ${comparisons.length} comparisons\n`);
