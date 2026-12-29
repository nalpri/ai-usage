/**
 * Asks the TypeScript application and the Rust server the same questions about one store, and tells where the answers
 * differ:
 *
 *   SEED=<whole number> COUNT=<whole number> bun compare.js <index.json of stores.js> <name> <logs> <reference> <candidate>
 *
 * The last two are the origins of the servers, which read the store of that name, and `logs` is where the Rust server
 * keeps its events. The report goes to the output as one line of JSON.
 */
import { Database } from 'bun:sqlite';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { shortened } from '../golden/orpc.js';
import { activityConversations } from './activity.js';
import { breakdownConversations } from './breakdown.js';
import { differences } from './differences.js';
import { overviewConversations } from './overview.js';
import { quotaConversations } from './quota.js';
import { randomOf } from './random.js';
import { reportConversations } from './report.js';
import { sessionConversations } from './session.js';
import { skillConversations } from './skills.js';
import { syncConversations } from './sync.js';
import { workConversations } from './work.js';

/** The conversations about each kind of operation. */
const CONVERSATIONS = [
  reportConversations,
  sessionConversations,
  overviewConversations,
  activityConversations,
  breakdownConversations,
  syncConversations,
  quotaConversations,
  workConversations,
  skillConversations,
];

const LONGEST_MS = 60_000;
const HALF_OF_A_PAIR = '"\\ud800"';
const OMITTED_MACHINES = {
  'report.focusedSupport': '$.data.machineFreshness.omittedMachines',
  'report.revisionBootstrap': '$.bootstrap.machineFreshness.omittedMachines',
};

/**
 * The differences that are accepted, each only where its cause can show. One that is never met has to leave the list:
 * it would hide the next difference in the same place.
 */
const KNOWN = [
  {
    isSeen: ({ replacedFingerprint }, { path, candidate }) =>
      ['$.requestFingerprint', '$.data.requestFingerprint'].includes(path) &&
      typeof candidate === 'string' &&
      candidate === replacedFingerprint,
    name: 'a fingerprint of half of a surrogate pair: serde_json cannot hold one and U+FFFD takes its place',
  },
  {
    isSeen: ({ operation }, { path, reference, candidate }) =>
      path === OMITTED_MACHINES[operation] &&
      Number.isInteger(reference) &&
      Number.isInteger(candidate) &&
      reference >= Number.MAX_SAFE_INTEGER - 1 &&
      Math.abs(reference - candidate) <= 2,
    name: 'omittedMachines close to 2^53: JavaScript rounds the sum',
  },
  {
    isSeen: ({ operation }, { path, reference, candidate }) =>
      ['quota.history', 'workThreads.list'].includes(operation) &&
      path === '$.generatedAt' &&
      Math.abs(Date.parse(reference) - Date.parse(candidate)) < LONGEST_MS,
    name: 'the moment of an answer: each server has its own',
  },
];

/** The log has no other name of a revision, as whoever asks can make one up. The TypeScript application writes all of them. */
const PUBLISHED = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const AT_ONCE = 6;
/** Enough to see what is wrong. */
const TOLD = 6;

const [indexFile, name, logs, ...origins] = process.argv.slice(2);
const store = (await Bun.file(indexFile).json()).find((candidate) => candidate.name === name);
const count = Number(process.env.COUNT);
const random = randomOf(Number(process.env.SEED), 1 + store.number);

const answerOf = async (origin, { body, operation }) => {
  const began = Date.now();
  const response = await fetch(`${origin}api/v1/${operation.replace('.', '/')}`, {
    body,
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(LONGEST_MS),
  });
  const text = await response.text();
  try {
    const value = JSON.parse(text);
    // Each server reads its own clock. Check the deadline against the interval of its request before comparing.
    if (operation === 'skills.observations' && response.ok) {
      const at = Date.parse(value.producerProofValidUntil) - 60_000;
      if (at >= began && at <= Date.now()) {
        value.producerProofValidUntil = 'one minute from the read';
      } else {
        value.invalidDeadline = origin;
      }
    }
    return { bytes: Buffer.byteLength(text), status: response.status, value };
  } catch {
    return { bytes: 0, status: response.status, value: { notJson: text.slice(0, 200) } };
  }
};

/** The fingerprints of questions with half of a surrogate pair, and the ones that the Rust server has for them. */
const replacedFingerprints = new Map();
const report = { answers: {}, asked: 0, different: 0, known: KNOWN.map((known) => ({ name: known.name, seen: 0 })) };
const told = [];

const isKnown = (question, difference) => {
  const place = KNOWN.findIndex(({ isSeen }) => isSeen(question, difference));
  if (place >= 0) {
    report.known[place].seen += 1;
  }
  return place >= 0;
};

const short = (value) => {
  const text = JSON.stringify(value) ?? 'nothing';
  return text.length > 200 ? `${text.slice(0, 200)}… (${text.length})` : text;
};

const tell = (question, found) => {
  report.different += 1;
  if (told.length < TOLD) {
    told.push(
      [
        `[${name}] ${question.operation}: ${question.label}`,
        `  asked ${question.body.slice(0, 600)}`,
        ...(question.support === undefined ? [] : [`  with the support ${question.support.slice(0, 600)}`]),
        ...found.map(
          ({ path, reference, candidate }) =>
            `  at ${path}\n    TypeScript ${short(reference)}\n    Rust       ${short(candidate)}`,
        ),
      ].join('\n'),
    );
  }
};

/**
 * The fingerprint of the same question to the TypeScript application with U+FFFD in place of half of a surrogate pair. Both
 * are asked, so that both have as much to log.
 */
const replacedFingerprintOf = async ({ body, operation }) => {
  if (!body.includes(HALF_OF_A_PAIR)) {
    return;
  }
  const replaced = { body: body.replace(HALF_OF_A_PAIR, '"\\ufffd"'), operation };
  const [reference] = await Promise.all(origins.map((origin) => answerOf(origin, replaced)));
  return reference.value.requestFingerprint;
};

const compared = async (asked) => {
  const question = { ...asked, replacedFingerprint: await replacedFingerprintOf(asked) };
  const [reference, candidate] = await Promise.all(origins.map((origin) => answerOf(origin, question)));
  if (question.replacedFingerprint !== undefined) {
    replacedFingerprints.set(reference.value.requestFingerprint, question.replacedFingerprint);
  }
  const all = differences(
    { ...reference.value, 'HTTP status': reference.status },
    { ...candidate.value, 'HTTP status': candidate.status },
  );
  const found = all.filter((difference) => !isKnown(question, difference));
  // Equal values are written in as many bytes, and so are those that are accepted. The budget of an answer counts them.
  if (found.length === 0 && reference.bytes !== candidate.bytes) {
    found.push({ candidate: candidate.bytes, path: 'the length in bytes', reference: reference.bytes });
  }
  if (found.length > 0) {
    tell(question, found);
  }
  const answer = `${question.operation} ${reference.status}`;
  report.asked += 1;
  report.answers[answer] = (report.answers[answer] ?? 0) + 1;
  return reference.value;
};

let database;
const supportWith = (support) => {
  database ??= new Database(store.file, { readwrite: true });
  database.query('UPDATE served_report_support SET support_json = ?').run(support);
};

const waiting = CONVERSATIONS.flatMap((conversations) => conversations({ count, random, store }));
const converse = async () => {
  for (let conversation = waiting.shift(); conversation !== undefined; conversation = waiting.shift()) {
    let next = conversation.next();
    while (!next.done) {
      if (next.value.support !== undefined) {
        supportWith(next.value.support);
      }
      next = conversation.next(await compared(next.value));
    }
  }
};
await Promise.all(Array.from({ length: AT_ONCE }, converse));
database?.close(true);

/** How often each event was told. The questions of different conversations come in any order. */
const tallyOf = (events) => {
  const tally = new Map();
  for (const event of events) {
    const text = JSON.stringify([event.annotations.procedure, ...shortened(event)]);
    tally.set(text, (tally.get(text) ?? 0) + 1);
  }
  return tally;
};
/** An event of the TypeScript application with the notes that the Rust server has for it. */
const expected = (event) => {
  const { fingerprint, revision, ...notes } = event.annotations;
  if (fingerprint === undefined) {
    return event;
  }
  const annotations = {
    fingerprint: replacedFingerprints.get(fingerprint) ?? fingerprint,
    ...(PUBLISHED.test(revision) ? { revision } : {}),
    ...notes,
  };
  return { ...event, annotations };
};
const eventsOfCandidate = async () => {
  const files = (await readdir(logs, { recursive: true })).filter((file) => file.endsWith('.ndjson'));
  const texts = await Promise.all(files.map((file) => Bun.file(join(logs, file)).text()));
  return texts.flatMap((text) =>
    text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  );
};
const eventsOfReference = await (await fetch(`${origins[0]}events`)).json();
let eventsOfRust = await eventsOfCandidate();
// It answers before the last ones are written.
for (let waits = 0; eventsOfRust.length < eventsOfReference.length && waits < 50; waits += 1) {
  await Bun.sleep(100);
  eventsOfRust = await eventsOfCandidate();
}
report.events = eventsOfReference.length;
const [ofReference, ofCandidate] = [eventsOfReference.map(expected), eventsOfRust].map(tallyOf);
for (const event of new Set([...ofReference.keys(), ...ofCandidate.keys()])) {
  const times = [ofReference, ofCandidate].map((tally) => tally.get(event) ?? 0);
  if (times[0] !== times[1]) {
    report.different += 1;
    if (told.length < TOLD) {
      told.push(`[${name}] told ${times[0]} times by TypeScript and ${times[1]} times by Rust: ${event}`);
    }
  }
}
console.log(JSON.stringify({ ...report, told }));
