/**
 * Records what the TypeScript parsers of the protocol answer to every value their own tests give them:
 *
 *   (cd packages && bun test --preload ../crates/ai-usage-control/tests/golden/record.js \
 *     usage-engine-control/src/contracts-acceptance.test.ts usage-engine-control/src/contracts.test.ts \
 *     report-core/src/work-wire-characterization.test.ts report-core/src/source-control-characterization.test.ts)
 *
 * One line of `parsers.jsonl` is one parser and one `value`, as JSON text in ASCII with its members sorted. `document` is
 * what it became where that is not the value itself. `refused` is the reason of a refusal, with its `message` where
 * the editor of project groups shows it. Values that JSON cannot hold are left out.
 *
 * Most values are one valid document with one change. `[base, head, text, tail]` is such a text: the first `head`
 * characters of a base, the text, and the last `tail` characters of the base. The bases of a value are those of its
 * parser that were written whole, counted from 0. The one base of a document is its value. A run of one letter is
 * written `<x*160>`: many values stand at a limit.
 */
import { afterAll, mock } from 'bun:test';
import path from 'node:path';

const PARSERS = {
  'report-core/src/source-control.ts':
    /^(?:parseSourceControlSnapshot|parseSourceControlEntryView|parseReportPublishedEvent)$/u,
  'report-core/src/work-routing-vocabulary.ts': /^parseRoutingQualification$/u,
  'report-core/src/work-thread.ts': /^parseWorkThreadCommand$/u,
  'usage-engine-control/src/contracts.ts': /^parse(?:Web)?UsageEngine/u,
  'usage-engine-control/src/rendezvous.ts': /^parseUsageEngine/u,
};
const SHOWN = 'parseUsageEngineProjectGroupReferenceCommand';
const NOT_ASCII = /[^\u0020-\u007e]/gu;
const RUN = /(\\u00e9|[a-zA-Z0-9])\1{39,}/gu;

const source = (file) => path.resolve(import.meta.dir, '../../../../packages', file);

const survivesJson = (value) => {
  try {
    return value !== undefined && Bun.deepEquals(JSON.parse(JSON.stringify(value)), value, true);
  } catch {
    return false;
  }
};

const sorted = (_key, value) =>
  value === null || typeof value !== 'object' || Array.isArray(value)
    ? value
    : Object.fromEntries(Object.entries(value).toSorted(([left], [right]) => (left < right ? -1 : 1)));

/** Every unit of a character: one outside the first 65,536 has two. */
const escaped = (character) =>
  Array.from({ length: character.length }, (_, unit) => character.charCodeAt(unit))
    .map((unit) => `\\u${unit.toString(16).padStart(4, '0')}`)
    .join('');

const textOf = (value) =>
  JSON.stringify(value, sorted)
    .replace(NOT_ASCII, escaped)
    .replace(RUN, (run, letter) => `<${letter}*${run.length / letter.length}>`);

const commonLength = (left, right) => {
  const end = Math.min(left.length, right.length);
  let length = 0;
  while (length < end && left[length] === right[length]) {
    length += 1;
  }
  return length;
};

/** The text on its own, or what it changes in the base closest to it. */
const against = (bases, text) => {
  const changes = bases.map((base, index) => {
    const head = commonLength(base, text);
    const reversed = (part) => [...part.slice(head)].reverse();
    const tail = commonLength(reversed(base), reversed(text));
    return [index, head, text.slice(head, text.length - tail), tail];
  });
  const [closest] = changes.toSorted(([, , left], [, , right]) => left.length - right.length);
  return closest !== undefined && closest[2].length < text.length / 4 ? closest : text;
};

const answerOf = (parse, value) => {
  try {
    const document = parse(value);
    return document === null ? { refused: 'invalid' } : { document };
  } catch (error) {
    return { message: error.message, refused: error.reason ?? 'invalid' };
  }
};

const recorded = new Map();
const recording = (parser, parse) => {
  recorded.set(parser, new Map());
  return (value) => {
    if (survivesJson(value)) {
      recorded.get(parser).set(textOf(value), { value: structuredClone(value), ...answerOf(parse, value) });
    }
    return parse(value);
  };
};

for (const [file, watched] of Object.entries(PARSERS)) {
  const members = Object.entries({ ...(await import(source(file))) });
  const module = Object.fromEntries(
    members.map(([name, member]) => [name, watched.test(name) ? recording(name, member) : member]),
  );
  mock.module(source(file), () => module);
}

const linesOf = (parser, cases) => {
  const bases = [];
  return [...cases].map(([text, { document, message, refused, value }]) => {
    const written = against(bases, text);
    if (written === text) {
      bases.push(text);
    }
    const isItself = document === undefined || Bun.deepEquals(document, value);
    return JSON.stringify({
      parser,
      value: written,
      ...(isItself ? {} : { document: against([text], textOf(document)) }),
      ...(refused === undefined ? {} : { refused }),
      ...(message !== undefined && parser === SHOWN ? { message } : {}),
    });
  });
};

afterAll(async () => {
  const lines = [...recorded].flatMap(([parser, cases]) => linesOf(parser, cases));
  await Bun.write(path.join(import.meta.dir, 'parsers.jsonl'), `${lines.join('\n')}\n`);
});
