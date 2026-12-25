/**
 * The program behind a fake executable that is asked by its command line, such as `git` or the one that runs a review.
 * It reports how it was started, answers what its `<name>.behaviour.json` says, and may go on until it is stopped.
 *
 * It has a program of its own beside `fake-tool.ts`, which is part of what the measurements of the reference rest on.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { evidenceOfArguments, evidenceOfStream, evidenceOfText, evidenceOfValue } from './evidence-of';
import { CALL_SOCKET_NAME } from './fake-tool-protocol';
import type { ScriptedAnswer } from './fake-tools';

const CALL_SOCKET = `/effects/${CALL_SOCKET_NAME}`;
const RECORDED = /^recorded \d+$/m;
const ARGUMENT_AFTER = /<argument after ([^<>]+)>/g;
const PROCESS = /^\d+$/;
/** How often it looks whether the others are where it waits for them to be. */
const LOOKS_EVERY_MS = 20;

const executable = process.argv[1] ?? '';
const given = process.argv.slice(2);

/**
 * Reports one call and waits until the runner holds it. A tool that cannot report must not act. What came with it is
 * evidence already: summed up once more, its size and digest would be those of the sum.
 */
const record = async (method: string | null, parameters: unknown = null): Promise<void> => {
  const call = {
    arguments: evidenceOfArguments(given),
    method,
    parameters,
    process: process.pid,
    tool: path.basename(executable),
  };
  await new Promise<void>((resolve, reject) => {
    const socket = connect(CALL_SOCKET);
    let reply = '';
    socket.on('data', (chunk) => {
      reply += String(chunk);
    });
    socket.on('error', reject);
    socket.on('close', () => (RECORDED.test(reply) ? resolve() : reject(new Error('The call was not recorded.'))));
    socket.write(`${JSON.stringify(call)}\n`);
  });
};

/** Whether the arguments hold these words side by side. */
const isAskedFor = (words: readonly string[], asked: readonly string[] = given): boolean =>
  asked.some((_, start) => words.every((word, index) => asked[start + index] === word)) || words.length === 0;

/** What a process was started with, or nothing of one that is over. */
const startedWith = (pid: string): string[] => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
  } catch {
    // It ended since it was listed.
    return [];
  }
};

/** Whether this tool is asked with these words at this moment by somebody else. */
const isOnItsWay = (words: readonly string[]): boolean =>
  readdirSync('/proc')
    .filter((entry) => PROCESS.test(entry) && Number(entry) !== process.pid)
    .map(startedWith)
    .some((command) => command.includes(executable) && isAskedFor(words, command));

const argumentAfter = (name: string): string =>
  (given.includes(name) ? given[given.indexOf(name) + 1] : undefined) ?? '';

const said = (text: string): string =>
  text
    .replaceAll(ARGUMENT_AFTER, (_, name: string) => argumentAfter(name))
    .replaceAll('<directory>', () => process.cwd());

/** What a file it was given holds and who may open it, or nothing when it cannot be read. */
const openGiven = (location: string): { readonly content: string; readonly mode: string } | undefined => {
  try {
    return { content: readFileSync(location, 'utf8'), mode: (statSync(location).mode % 0o1000).toString(8) };
  } catch {
    // Nobody wrote it, or somebody took it away.
  }
};

/** Whether it reads as a schema at all. Which one it is shows in what is reported of it. */
const isSchema = (text: string): boolean => {
  try {
    const schema: unknown = JSON.parse(text);
    return typeof schema === 'object' && schema !== null && Object.hasOwn(schema, 'type');
  } catch {
    return false;
  }
};

/** Tells what it was given to answer by, and whether that is a schema. */
const hasSchema = async (option: string): Promise<boolean> => {
  const file = openGiven(argumentAfter(option));
  await record('schema', file === undefined ? null : { ...(await evidenceOfText(file.content)), mode: file.mode });
  return file !== undefined && isSchema(file.content);
};

const { answers } = JSON.parse(readFileSync(`${executable}.behaviour.json`, 'utf8')) as {
  readonly answers: readonly ScriptedAnswer[];
};
/** The bytes of a file, whatever they spell, or nothing when it cannot be read. */
const bytesIn = (location: string): Buffer | undefined => {
  try {
    return readFileSync(location);
  } catch {
    // Nobody wrote it, or somebody took it away.
  }
};

/** What an answer says, or nothing when it is one that a file holds and there is no such file. */
const wordsOf = ({ stdout = '', stdoutOf }: ScriptedAnswer): Buffer | string | undefined =>
  stdoutOf === undefined ? said(stdout) : bytesIn(said(stdoutOf));

/** The first answer to what it is asked for that has something to say, and what that is. */
const chosen = (): { readonly answer: ScriptedAnswer; readonly words: Buffer | string } | undefined => {
  for (const answer of answers) {
    const words = isAskedFor(answer.asked) ? wordsOf(answer) : undefined;
    if (words !== undefined) {
      return { answer, words };
    }
  }
};

const found = chosen();
await record(null);
if (found === undefined) {
  process.stderr.write(`Nothing is scripted for ${given.join(' ')}\n`);
  process.exit(64);
}

const { afterMs = 0, code = 0, endsBy, endsCaller, onceAsked = [], onceDone, reads, results, schema } = found.answer;
const { stays, stderr = '', variables = [] } = found.answer;
const told = {
  ...Object.fromEntries(variables.map((name) => [name, process.env[name] ?? null])),
  ...(found.answer.tellsVariables === true ? { variables: Object.keys(process.env).sort() } : {}),
};
await record('started', await evidenceOfValue({ directory: process.cwd(), ...told }));
if (endsCaller === true) {
  process.kill(process.ppid, 'SIGKILL');
  process.exit(0);
}
if (schema !== undefined && !(await hasSchema(schema))) {
  process.stderr.write(`${schema} names no schema\n`);
  process.exit(1);
}
if (results !== undefined) {
  for await (const line of console) {
    const message = JSON.parse(line === '' ? '{}' : line) as {
      id?: number | string;
      method?: string;
      params?: unknown;
    };
    if (message.method === undefined) {
      continue;
    }
    await record(message.method, await evidenceOfValue(message.params ?? null));
    if (message.id !== undefined) {
      const reply = Object.hasOwn(results, message.method)
        ? { result: results[message.method] }
        : { error: { code: -32_601, message: 'method not found' } };
      process.stdout.write(`${JSON.stringify({ id: message.id, ...reply })}\n`);
    }
  }
}
if (reads === true) {
  await record('read', await evidenceOfStream(Bun.stdin.stream()));
}
while (!onceAsked.every(isOnItsWay) || (onceDone !== undefined && isOnItsWay(onceDone))) {
  await Bun.sleep(LOOKS_EVERY_MS);
}
await Bun.sleep(afterMs);
process.stdout.write(found.words);
process.stderr.write(said(stderr));
if (stays === true) {
  process.on('SIGTERM', () => process.exit(143));
  setInterval(() => undefined, 60_000);
} else if (endsBy === undefined) {
  process.exitCode = code;
} else {
  process.stdout.write('', () => process.kill(process.pid, endsBy));
}
