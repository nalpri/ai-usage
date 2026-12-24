/**
 * Writes `claude-transcripts.json` from the TypeScript application: what it reads of synthetic transcripts of Claude Code.
 * `bun crates/ai-usage-sources/tests/golden/make-claude-transcripts.js [seed] [transcripts] [file]`, where the last three
 * are for other transcripts than the ones that are kept. The fixed ones always come first.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixedSkills } from './claude-fixed-skills';
import { fixedTranscripts } from './claude-fixed-transcripts';
import {
  below,
  chance,
  continued,
  observationOf,
  pick,
  seedWith,
  sessionOf,
  sidecarsOf,
  textOf,
  uuid,
} from './claude-records';

const [seed = '163', count = '20', file = path.join(import.meta.dir, 'claude-transcripts.json')] =
  process.argv.slice(2);
const root = path.resolve(import.meta.dir, '../../../..');
const reference = async (name) => await import(path.join(root, 'packages', name));
const { Effect } = await import(Bun.resolveSync('effect', path.join(root, 'packages/local-collectors')));
const { createLocalHistoryStorage, LocalHistoryStorage } = await reference('local-machine/src/local-history.ts');
const { readClaudeSessionFile } = await reference('local-machine/src/claude-session-analysis.ts');
const { claudeLaunchEvidenceFromDetail } = await reference('report-core/src/session-lineage.ts');

if (!(Number.isSafeInteger(Number(count)) && Number(count) > 0)) {
  throw new Error(`${count} is no number of transcripts`);
}
seedWith(seed);

const randomTranscript = () => {
  const isAgent = chance(0.2);
  const id = isAgent ? `agent-${uuid().slice(0, 13)}` : uuid();
  const folders = ['/work/alpha', '/work/beta/', '/work/é', '/', ''].slice(0, 1 + below(5));
  const start = Date.parse('2026-08-20T10:00:00Z') + below(10_000_000);
  const { records, launched, end } = sessionOf({ id, owner: isAgent ? uuid() : id, isAgent, folders, at: start });
  let written = records;
  if (chance(0.2)) {
    const origin = sessionOf({ id: uuid(), folders, at: start, steps: 5 });
    written = continued(origin.records, id, chance(0.1) ? [] : records);
  } else if (chance(0.1)) {
    written = [...records, ...sessionOf({ id, isAgent, folders, at: end, steps: 5 }).records];
  }
  return {
    name: id,
    parts: [[1, textOf(written)]],
    beside: chance(0.5) ? sidecarsOf(launched) : [],
    ...(chance(0.05) ? { recordBytes: pick([200, 400, 800]) } : {}),
  };
};

/** A longer text of what is expected is kept as its digest. */
const MOST_KEPT = 20_000;
const directory = mkdtempSync(path.join(tmpdir(), 'claude-golden-'));

/** As often as it comes, each time with its number. */
const repeated = (times, text) =>
  Array.from({ length: times }, (_, time) => text.replaceAll('{n}', time).replaceAll('{p}', time - 1));

const read = async ({ name, parts, beside = [], recordBytes }, repository = null) => {
  const transcript = path.join(directory, 'projects/work', `${name}.jsonl`);
  mkdirSync(path.dirname(transcript), { recursive: true });
  writeFileSync(transcript, parts.flatMap(([times, text]) => repeated(times, text)).join(''));
  for (const { path: place, text, times = 1 } of beside) {
    for (const [index, numbered] of repeated(times, place).entries()) {
      const sidecar = path.join(directory, 'projects/work', name, numbered);
      mkdirSync(path.dirname(sidecar), { recursive: true });
      writeFileSync(sidecar, repeated(index + 1, text)[index]);
    }
  }
  const storage = createLocalHistoryStorage(directory);
  const { readLines } = storage;
  if (recordBytes !== undefined) {
    storage.readLines = (from, visit, limits) => readLines(from, visit, { ...limits, maxLineBytes: recordBytes });
  }
  const reading = readClaudeSessionFile(transcript, { resolveRepository: () => repository });
  try {
    return await Effect.runPromise(reading.pipe(Effect.provideService(LocalHistoryStorage, storage)));
  } finally {
    rmSync(path.join(directory, 'projects'), { recursive: true });
  }
};

/** The children, as the collector takes them from what was read. */
const childrenOf = ({ children, interactions }, named) => {
  const spawned = interactions.filter(
    ({ kind, childSourceSessionId }) => kind === 'spawn' && childSourceSessionId !== null,
  );
  const explicit = [...new Set(spawned.map(({ childSourceSessionId }) => childSourceSessionId))];
  const beside = children.map(({ sourceSessionId }) => sourceSessionId);
  return {
    children: explicit,
    children_beside: beside.filter((id) => named.includes(id) && !explicit.includes(id)),
  };
};

const workplaceOf = ({ sourcePath, sourcePaths, vcs }, isPartial) => ({
  folders: sourcePaths,
  last_folder: sourcePath,
  branches: (vcs?.branches ?? []).map(({ name, firstObservedAt, lastObservedAt }) => ({
    name,
    first: firstObservedAt,
    last: lastObservedAt,
  })),
  pull_requests: (vcs?.pullRequests ?? []).map(({ url, number, repository, observedAt, provenance }) => ({
    url,
    number,
    repository,
    at: observedAt,
    is_linked: provenance === 'session-pr-link',
  })),
  has_versions: vcs !== undefined,
  is_partial: isPartial,
});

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

const sessionIn = (name, facts, { oversizedLines, unparseableLines, sidecars }, isPartial) => {
  const { detailFacts: detail, projection, report, source } = facts;
  const { childDiscovery, interactionAttribution } = detail.coverage;
  const unread = unparseableLines + oversizedLines + report.omittedRecords + report.unreadableRecords;
  const { in: input, out: output, cr: cache_read, cw: cache_write } = report.tokens;
  return {
    start: report.start.toISOString(),
    end: report.end.toISOString(),
    name: report.name,
    title_source: report.titleSource,
    is_agent: report.sidechain,
    launch_mode: source.launchMode ?? null,
    parent: source.parentSourceSessionId,
    model: report.model,
    segments: report.modelSegments,
    tokens: { input, output, cache_read, cache_write },
    calls: report.calls,
    requests: report.turns,
    tools: report.tools,
    active_ms: projection.durationMs,
    is_partial: projection.partial,
    workplace: workplaceOf(source, isPartial),
    codex_threads: (source.delegatedSessions ?? []).map(({ sourceSessionId }) => sourceSessionId),
    ...childrenOf(detail, sidecars.childSourceSessionIds),
    is_lineage_incomplete:
      childDiscovery.status !== 'complete' || interactionAttribution.reasons.includes('interaction-budget'),
    launches: launchesOf(claudeLaunchEvidenceFromDetail(name, detail, unread + report.unkeyedLaunchCalls)),
  };
};

const outcomeOf = (name, reading, isPartial) => {
  const { oversizedLines, parse, unparseableLines } = reading;
  if (parse.kind === 'facts') {
    return { Session: sessionIn(name, parse.facts, reading, isPartial) };
  }
  return parse.kind === 'empty' && unparseableLines + oversizedLines === 0 ? 'WithoutUsage' : 'Unknown';
};

/**
 * The numbers of the records that were omitted and of those without a place are not here: the collector tells nobody. It
 * only asks whether there were any, which `is_cut` and `is_complete` say.
 */
const expectedOf = (name, reading, isPartial) => {
  const { oversizedLines, parse, skillExtraction: skills, unparseableLines } = reading;
  const said = parse.kind === 'facts' ? parse.facts.report : parse;
  return {
    outcome: outcomeOf(name, reading, isPartial),
    unreadable_lines: unparseableLines,
    oversized_lines: oversizedLines,
    refused_usages: said.rejectedMetricRecords ?? 0,
    is_cut: said.omittedRecords > 0 || said.reason === 'record-budget',
    unknown_types: { records: said.unrecognizedRecords, names: said.unrecognizedTypes },
    skills: {
      observations: skills.observations.map(observationOf),
      rejected: skills.rejected,
      is_cut: skills.truncated,
    },
  };
};

/**
 * Whether the records themselves leave something out. Several folders do so too, unless they are of one repository, so
 * here they are.
 */
const isPartialIn = async (transcript) => {
  const webUrl = 'https://github.com/example/alpha';
  const repository = { host: 'github.com', ownerPath: 'example/alpha', provenance: 'local-derived', webUrl };
  const { parse } = await read(transcript, repository);
  return parse.kind === 'facts' && (parse.facts.source.vcs?.partial ?? false);
};

/** With the members of each object in the order of their names. */
const ordered = (value) => {
  if (Array.isArray(value)) {
    return value.map(ordered);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const names = Object.keys(value).sort();
  return Object.fromEntries(names.map((name) => [name, ordered(value[name])]));
};

const transcripts = [];
let sessions = 0;
try {
  const fixed = [...fixedTranscripts(), ...fixedSkills()];
  for (let index = 0; index < fixed.length + Number(count); index += 1) {
    const { recordBytes, ...transcript } = fixed[index] ?? randomTranscript();
    const reading = await read({ ...transcript, recordBytes });
    // As a part of a path: `.jsonl` alone would be no name at all.
    const id = path.basename(`/${transcript.name}.jsonl`, '.jsonl');
    const expected = expectedOf(id, reading, await isPartialIn({ ...transcript, recordBytes }));
    sessions += Number(typeof expected.outcome === 'object');
    const text = JSON.stringify(ordered(expected));
    const kept = text.length > MOST_KEPT ? { digest: createHash('sha256').update(text).digest('hex') } : { expected };
    transcripts.push({ ...transcript, record_bytes: recordBytes, ...kept });
  }
} finally {
  rmSync(directory, { recursive: true });
}
await Bun.write(file, `[\n${transcripts.map((transcript) => JSON.stringify(transcript)).join(',\n')}\n]\n`);
process.stdout.write(`seed ${seed}: ${transcripts.length} transcripts, ${sessions} of them with usage\n`);
