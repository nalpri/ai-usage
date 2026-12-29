/**
 * Writes `claude-homes.json` from the TypeScript application: what it collects from synthetic homes of Claude Code.
 * `bun crates/ai-usage-sources/tests/golden/make-claude-homes.js [seed] [homes] [file]`, where the last three are for
 * other homes than the ones that are kept.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixedHomes } from './claude-fixed-homes';
import {
  below,
  chance,
  continued,
  maybe,
  observationOf,
  pick,
  seedWith,
  sessionOf,
  several,
  sidecarsOf,
  textOf,
  uuid,
} from './claude-records';

const [seed = '163', count = '5', file = path.join(import.meta.dir, 'claude-homes.json')] = process.argv.slice(2);
const root = path.resolve(import.meta.dir, '../../../..');
const collectors = path.join(root, 'packages/local-collectors');
const reference = async (name) => await import(path.join(root, 'packages', name));
const { Effect, Exit } = await import(Bun.resolveSync('effect', collectors));
const { createLocalHistoryStorage, LocalHistoryStorage } = await reference('local-machine/src/local-history.ts');
const { collectClaudeResultWith } = await reference('local-collectors/src/collectors/claude.ts');
const { stripProjectPath } = await reference('local-collectors/src/rtk-enrichment.ts');
const { toSerializedMergeRow } = await reference('report-core/src/merge-bundle.ts');
const { prepareMergeRow } = await reference('usage-store/src/local-rows.ts');

if (!(Number.isSafeInteger(Number(count)) && Number(count) > 0)) {
  throw new Error(`${count} is no number of homes`);
}
seedWith(seed);

const FOLDERS = ['{home}/work/alpha', '{home}/work/alpha/web', '{home}/work/beta', '{home}/trees/gamma', '/nowhere/é'];
const REMOTES = [
  'https://github.com/example/alpha',
  'git@github.com:Example/Alpha.git',
  'https://gitlab.com/x/y',
  'none',
];
const START = Date.parse('2026-08-20T10:00:00Z');

const checkoutsOf = () => {
  const clone = (folder) => ({
    path: `${folder}/.git/config`,
    text: `[core]\n[remote "${pick(['origin', 'origin', 'upstream'])}"]\n\turl = ${pick(REMOTES)}\n`,
  });
  return [
    ...several(1, () => clone('work/alpha')),
    ...several(1, () => clone('work/beta')),
    ...several(1, () => ({
      path: 'trees/gamma/.git',
      text: pick(['gitdir: {home}/work/alpha/.git/worktrees/gamma\n', 'gitdir: ../alpha/.git\n', 'nothing']),
    })),
  ];
};

const historyOf = (ids) =>
  several(12, () =>
    JSON.stringify({
      sessionId: pick([...ids, uuid(), 'again', 'again', 7]),
      timestamp: pick([START, START + below(1e9), START + below(1e9), String(START), null, 'x']),
      display: pick(['Fix it', 'Fix it', ' /clear ', '/model', 'ok', '', null]),
      project: pick([...FOLDERS, null, '']),
    }),
  );

const settingsOf = () => [
  ...several(1, () => ({ path: '.claude.json', text: pick(['{"hasApiKey":true}', '{"hasApiKey":""}', '{', '{}']) })),
  ...several(1, () => ({ path: '.claude/settings.json', text: pick(['{"cleanupPeriodDays":365}', '{}', '[]', '7']) })),
];

/** The start of a file, as a copy that was made while it was written. */
const startOf = (text) => text.split('\n').slice(0, below(20)).join('\n');

const transcriptsOf = () => {
  const files = new Map();
  const ids = [];
  const agents = [];
  for (let index = 1 + below(5); index > 0; index -= 1) {
    const id = pick([uuid(), uuid(), uuid(), pick([...ids, 'again'])]);
    const project = `.claude/projects/${pick(['-work-alpha', '-work-beta', '-work-B', '-work-é'])}`;
    const folders = Array.from({ length: 1 + below(3) }, () => pick(FOLDERS));
    const at = START + below(10_000_000);
    const { records, launched } = sessionOf({ id, folders, at });
    const origin = maybe(0.15, () => sessionOf({ id: pick([...ids, uuid()]), folders, at, steps: 5 }));
    files.set(`${project}/${id}.jsonl`, textOf(origin ? continued(origin.records, id, records) : records));
    ids.push(id);
    for (const { path: name, text } of sidecarsOf(launched)) {
      files.set(`${project}/${id}/${name}`, text);
    }
    for (const { agent, run } of launched.filter(() => chance(0.7))) {
      const directory = run ? `subagents/workflows/${run}` : 'subagents';
      const made = sessionOf({ id: `agent-${agent}`, owner: pick([id, id, id, uuid()]), isAgent: true, folders, at });
      const text = textOf(made.records);
      files.set(`${project}/${id}/${directory}/agent-${agent}.jsonl`, text);
      agents.push({ agent, text });
    }
    // One that goes on from another Session has its agents too.
    for (const { agent, text } of agents.filter(() => chance(0.2))) {
      const copy = pick([text, text, startOf(text), textOf([])]);
      files.set(`${project}/${id}/subagents/agent-${agent}.jsonl`, copy);
    }
  }
  // A directory cannot be where a file is.
  const isBelowAFile = (name) => [...files.keys()].some((other) => name.startsWith(`${other}/`));
  const written = [...files].filter(([name]) => !isBelowAFile(name));
  return { ids, files: written.map(([name, text]) => ({ path: name, text })) };
};

/** What happens to a home between two collections. */
const changeOf = (files, modified) => {
  const known = pick(files);
  return pick([
    [{ ...known, text: `${known.text}${startOf(pick(files).text)}\n`, modified }],
    [{ ...known, text: startOf(known.text), modified }],
    [{ path: known.path, isGone: true }],
    [{ ...known, mode: 0, modified }],
    checkoutsOf().map((change) => ({ ...change, modified })),
    settingsOf().map((change) => ({ ...change, modified })),
    [{ path: '.claude/history.jsonl', text: historyOf([]).join('\n'), modified }],
  ]);
};

export const homeOf = () => {
  const { ids, files } = transcriptsOf();
  const modified = () => 1_790_000_000 + below(40);
  const first = [...files, ...checkoutsOf(), ...settingsOf()].map((change) => ({
    ...change,
    modified: modified(),
    ...maybe(change.path.endsWith('.jsonl') ? 0.03 : 0, () => ({ mode: 0 })),
  }));
  const history = maybe(0.7, () => ({
    path: '.claude/history.jsonl',
    text: historyOf(ids).join('\n'),
    modified: modified(),
  }));
  const later = Array.from({ length: 1 + below(3) }, (_, index) => changeOf(files, 1_790_000_100 + index));
  const recordBytes = maybe(0.05, () => pick([300, 600]));
  // A home has another name each time, so a record that names it is as long as another one only without a limit.
  const placed = ({ text, ...changed }) => ({
    ...changed,
    text: recordBytes === undefined ? text : text?.replaceAll('{home}', '/nowhere'),
  });
  return {
    budget: { files: maybe(0.2, () => 1 + below(6)), record_bytes: recordBytes },
    passes: [[...first, ...(history ? [history] : [])], ...later].map((changes) => ({ changes: changes.map(placed) })),
  };
};

export const apply = (
  home,
  { path: name, text, size = 0, modified, mode, link, isGone = false, isDirectory = false },
) => {
  const target = path.join(home, name);
  const written = (value) => value.replaceAll('{home}', home);
  // Written again and not written to, for it may be closed.
  rmSync(target, { recursive: true, force: true });
  if (isGone) {
    return;
  }
  mkdirSync(isDirectory ? target : path.dirname(target), { recursive: true });
  if (link !== undefined) {
    symlinkSync(written(link), target);
  }
  if (text !== undefined) {
    writeFileSync(target, written(text).padStart(size));
    if (import.meta.main) {
      utimesSync(target, modified, modified);
    }
    chmodSync(target, mode ?? 0o600);
  }
};

const MACHINE = { id: 'machine-1', label: 'Machine one' };
const launchesOf = ({ complete, edges, parentSourceSessionId }) => ({
  parent_session_id: parentSourceSessionId,
  is_complete: complete,
  launches: edges.map(({ launchKey, kind, occurredAt, childSourceSessionId }) => ({
    key: launchKey,
    kind,
    at: occurredAt,
    child_session_id: childSourceSessionId,
  })),
});

const collect = async (home, budget) => {
  // Its cache looks at the repository of the last folder only, and keeps the addresses that another one gave.
  rmSync(path.join(home, '.config'), { recursive: true, force: true });
  const storage = createLocalHistoryStorage(home);
  const { readLines } = storage;
  if (budget.record_bytes !== undefined) {
    storage.readLines = (name, visit, limits) =>
      readLines(name, visit, { ...limits, maxLineBytes: budget.record_bytes });
  }
  const collected = collectClaudeResultWith(budget.files === undefined ? {} : { maxFiles: budget.files });
  const exit = await Effect.runPromiseExit(collected.pipe(Effect.provideService(LocalHistoryStorage, storage)));
  if (Exit.isFailure(exit)) {
    return { fails: true };
  }
  const { launchEvidence, observationCompleteness, observations, retiredSourceSessionIds, rows, warnings } = exit.value;
  // Before the digests of the row are made, for every home has another name.
  const plain = (row) => {
    const sourcePath = row.source.sourcePath?.replace(home, '{home}') ?? null;
    return { ...row, source: { ...row.source, sourcePath } };
  };
  return {
    retired: retiredSourceSessionIds,
    // As the engine imports them.
    rows: rows
      .map(stripProjectPath)
      .map((row) => JSON.stringify(prepareMergeRow(toSerializedMergeRow(plain(row), MACHINE)).row)),
    warnings: warnings.map(({ operation, rejectedRecords, withheldSessions, affectedSessions }) => [
      operation,
      rejectedRecords ?? null,
      withheldSessions ?? null,
      affectedSessions ?? null,
    ]),
    launches: launchEvidence.map(launchesOf),
    skills: observations.map(({ projectPath, ...observation }) =>
      observationOf({ ...observation, projectPath: projectPath?.replaceAll(home, '{home}') ?? null }),
    ),
    missed_skills: [observationCompleteness.invocation, observationCompleteness.exposure].map(
      ({ rejected, truncated }) => [rejected, truncated],
    ),
  };
};

if (import.meta.main) {
  const temporary = mkdtempSync(path.join(tmpdir(), 'claude-golden-'));
  const homes = [];
  let sessions = 0;
  try {
    const fixed = fixedHomes();
    for (let index = 0; index < fixed.length + Number(count); index += 1) {
      const { budget, passes } = fixed[index] ?? homeOf();
      // Its name is the one of a project too.
      const home = path.join(temporary, 'home');
      mkdirSync(home);
      const collected = [];
      for (const { changes } of passes) {
        for (const one of changes) {
          apply(home, one);
        }
        const found = await collect(home, budget);
        sessions += found.rows?.length ?? 0;
        collected.push({ changes, ...found });
      }
      rmSync(home, { recursive: true });
      homes.push({ budget, passes: collected });
    }
  } finally {
    rmSync(temporary, { recursive: true });
  }
  await Bun.write(file, `[\n${homes.map((home) => JSON.stringify(home)).join(',\n')}\n]\n`);
  process.stdout.write(`seed ${seed}: ${homes.length} homes, ${sessions} rows\n`);
}
