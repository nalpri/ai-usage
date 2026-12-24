/** Random registries of Claude Desktop, over several looks. A small number of ids has the Sessions, the turns and the
 * titles of them meet. */
import { below, chance, maybe, pick, several } from '../../../ai-usage-sources/tests/golden/claude-records';
import { DAY, full, MINUTE, placed, REGISTRY, START, session, turn } from './desktop-registry-cases';

const TITLES = [
  'Beans',
  ' Beans',
  'Peas\n',
  '',
  ' \u{a0}',
  'é😀',
  `${'x'.repeat(255)}😀`,
  'x'.repeat(257),
  'Beans\u{85}',
];
const BROKEN = [
  "claude_desktop_turn_declarations SET declared_at = 'soon'",
  'claude_desktop_turn_declarations SET superseded_at = NULL',
  'claude_desktop_turn_declarations SET superseded_at = NULL, superseded_by_key = NULL',
  'claude_desktop_turn_declarations SET replied_at = declared_at',
  "claude_desktop_turn_declarations SET status_category = ''",
  'claude_desktop_turn_declarations SET first_observed_at = declared_at',
  "claude_desktop_sessions SET cwd = ' '",
  "claude_desktop_sessions SET title = 'Other'",
  "claude_desktop_sessions SET content_hash = ''",
  "claude_desktop_sessions SET file_modified_at = ''",
  "claude_desktop_sessions SET written_branches_json = '[7]'",
  'claude_desktop_sessions SET completed_turns = -1',
];
const LENGTHS = [1, 20, 21, 63, 64, 65, 255, 256, 257, 512, 513, 1000, 1001, 4096, 4097];

const textOf = () => {
  const text = pick(['x', 'é', '😀', ' ', 'a\n']);
  return text.repeat(Math.ceil((pick(LENGTHS) + below(2)) / text.length));
};
const anything = () =>
  pick([
    () => null,
    () => pick([0, 1, -1, 0.5, 1e21, 2 ** 53, START, START + 0.25, -0]),
    () => chance(0.5),
    () => pick(['', ' ', '\u{feff}', 'a', '__proto__', '2026-06-20T10:00:00.000Z', '2026-06-20T10:00:00.1234Z']),
    textOf,
    () => [],
    () => ({}),
    () => [anything()],
    () => ({ [pick(['a', '7', 'title', 'sessionId'])]: anything() }),
  ])();

/** Another value somewhere in it, or none. */
const disturbed = (value) => {
  if (value === null || typeof value !== 'object' || Object.keys(value).length === 0 || chance(0.15)) {
    return anything();
  }
  const name = pick(Object.keys(value));
  if (Array.isArray(value)) {
    return chance(0.2)
      ? Array.from({ length: pick([19, 20, 21, 64, 65]) }, () => value[name])
      : value.map((item, at) => (at === Number(name) ? disturbed(item) : item));
  }
  if (chance(0.15)) {
    return Object.fromEntries(Object.entries(value).filter(([other]) => other !== name));
  }
  return { ...value, [name]: disturbed(value[name]) };
};

const activeAt = () => START - DAY + below(12) * MINUTE;
const randomTurn = () =>
  turn(pick(['blocked', 'completed', 'review_ready']), pick(['Done.', 'Waits.', '']), {
    needs_action: pick(['', 'Which?', ' ', null]),
    ...maybe(0.7, () => ({ summarizes_uuid: `turn-${below(14)}` })),
  });
const randomFile = () => {
  const id = pick(['a', 'b', 'c', 'd']);
  const whole = full(id);
  const names = Object.keys(whole).filter((name) => !(name in session(id)) && chance(0.4));
  let value = {
    ...session(id),
    ...Object.fromEntries(names.map((name) => [name, whole[name]])),
    lastActivityAt: activeAt(),
    ...maybe(0.5, () => ({ title: pick(TITLES) })),
    ...maybe(0.3, () => ({ cliSessionId: `cli-${pick(['a', 'b'])}` })),
    ...maybe(0.3, () => ({ priorCliSessionIds: several(3, () => `cli-${pick(['a', 'b', 'c'])}`) })),
    ...maybe(0.6, () => ({ latestUserFrameAt: activeAt() })),
    ...maybe(0.6, randomTurn),
    ...maybe(0.3, () => ({
      sideSessionNotes: several(24, () => ({ at: activeAt(), report: 'r', sessionId: 'x', title: 't' })),
    })),
  };
  if (chance(0.4)) {
    value = disturbed(value);
  }
  const directory = pick(['account/home', 'account/home', 'account/work', 'Other/é']);
  return placed(`${directory}/local_${id}.json`, value === undefined ? 'nothing' : value, {
    modifiedMs: START - DAY + below(4) * 250.25,
  });
};

const randomChange = () => {
  const change = randomFile();
  return pick([
    ...Array.from({ length: 12 }, () => change),
    { isGone: true, path: change.path },
    { ...change, text: change.text.slice(0, below(change.text.length)).toWellFormed() },
  ]);
};
/** The same Session again and again. */
const randomTurns = () =>
  Array.from({ length: 6 + below(10) }, () => ({
    changes: [
      placed(
        'account/home/local_a.json',
        session('a', {
          lastActivityAt: activeAt(),
          ...maybe(0.6, () => ({ latestUserFrameAt: activeAt() })),
          ...maybe(0.9, randomTurn),
        }),
        { modifiedMs: START - DAY },
      ),
    ],
    sql: several(1, () => broken(0.1)).flat(),
  }));
const broken = (likelihood) =>
  chance(likelihood) ? [`UPDATE ${pick(BROKEN)} WHERE desktop_session_id = 'local_${pick(['a', 'b'])}'`] : [];

export const randomSteps = () => {
  if (chance(0.3)) {
    return randomTurns();
  }
  const looks = 1 + below(5);
  return Array.from({ length: looks }, (_, at) => ({
    changes: [
      ...(at === 0 ? [{ isDirectory: true, path: REGISTRY }] : []),
      ...several(at === 0 ? 6 : 3, randomChange),
      // Nothing can be written there afterwards.
      ...(at === looks - 1 && chance(0.1)
        ? [{ isDirectory: true, mode: 0, path: `${REGISTRY}/${pick(['account/work', 'Other'])}` }]
        : []),
    ],
    sql: broken(0.25),
  }));
};
