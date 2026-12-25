/**
 * Asks the TypeScript application and the Rust server the same questions about one store, and tells where the answers
 * differ:
 *
 *   SEED=<whole number> COUNT=<whole number> bun compare.js <index.json of stores.js> <name> <reference> <candidate>
 *
 * The last two are the origins of the servers, which read the store of that name. The report goes to the output as one
 * line of JSON.
 */
import { Database } from 'bun:sqlite';

import { activityConversations } from './activity.js';
import { breakdownConversations } from './breakdown.js';
import { differences } from './differences.js';
import { overviewConversations } from './overview.js';
import { randomOf } from './random.js';
import { reportConversations } from './report.js';
import { sessionConversations } from './session.js';
import { syncConversations } from './sync.js';

/** The conversations about each kind of operation. */
const CONVERSATIONS = [
  reportConversations,
  sessionConversations,
  overviewConversations,
  activityConversations,
  breakdownConversations,
  syncConversations,
];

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
];

const AT_ONCE = 6;
/** Enough to see what is wrong. */
const TOLD = 6;
const LONGEST_MS = 60_000;

const [indexFile, name, ...origins] = process.argv.slice(2);
const store = (await Bun.file(indexFile).json()).find((candidate) => candidate.name === name);
const count = Number(process.env.COUNT);
const random = randomOf(Number(process.env.SEED), 1 + store.number);

const answerOf = async (origin, { body, operation }) => {
  const response = await fetch(`${origin}api/v1/${operation.replace('.', '/')}`, {
    body,
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(LONGEST_MS),
  });
  const text = await response.text();
  try {
    return { bytes: Buffer.byteLength(text), status: response.status, value: JSON.parse(text) };
  } catch {
    return { bytes: 0, status: response.status, value: { notJson: text.slice(0, 200) } };
  }
};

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

/** The fingerprint of the same question to the TypeScript application with U+FFFD in place of half of a surrogate pair. */
const replacedFingerprintOf = async ({ body, operation }) => {
  if (!body.includes(HALF_OF_A_PAIR)) {
    return;
  }
  const replaced = { body: body.replace(HALF_OF_A_PAIR, '"\\ufffd"'), operation };
  const { value } = await answerOf(origins[0], replaced);
  return value.requestFingerprint;
};

const compared = async (asked) => {
  const question = { ...asked, replacedFingerprint: await replacedFingerprintOf(asked) };
  const [reference, candidate] = await Promise.all(origins.map((origin) => answerOf(origin, question)));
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
console.log(JSON.stringify({ ...report, told }));
