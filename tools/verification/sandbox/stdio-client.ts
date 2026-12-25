/**
 * The client of a server that talks over its standard input and output, one JSON message a line:
 * `bun stdio-client.ts` with a plan as JSON on standard input. It starts the server, says one message after the other
 * and prints what it was told. A message with an identifier is a question, and the next one waits for its answer. It
 * ends its side of the conversation last, and tells how the server took it.
 *
 * Whatever the server does, the client ends in time and with a report of a bounded size: a server that says nothing,
 * too much, or keeps its output open is what the report tells of.
 */
import { setTimeout as after } from 'node:timers/promises';

/** How long the client waits, and how much it listens to. */
export interface Limits {
  /** For the answer to one question. The first one takes the start of the server as well. */
  readonly answerMs: number;
  /** For all the answers of a conversation together. */
  readonly conversationMs: number;
  /**
   * For the server to end once it had the time to start and to answer and the client is gone, and then for what it left
   * to let go of its output.
   */
  readonly endMs: number;
  /** Of the whole report. What repeats an identifier or ends many lines makes one longer than what was said. */
  readonly reportBytes: number;
  /** Of each stream, counted as the report spells it. A line that never ends is cut off there too. */
  readonly streamBytes: number;
}

interface Plan {
  readonly command: readonly string[];
  /** Added to the environment the client itself was given. */
  readonly env: Readonly<Record<string, string>>;
  /** Says everything at once and ends its side without waiting for an answer. It hears them all the same. */
  readonly hangsUp: boolean;
  readonly limits: Limits;
  /** Each as the line it is sent as. */
  readonly lines: readonly string[];
}

export interface Report {
  /** `stayed`: the client had to end it. `output-limit`: it said more than anybody reads, and that is not repeated. */
  readonly ending: 'exited' | 'output-limit' | 'stayed';
  /** `null` when the client ended it. */
  readonly exitCode: number | null;
  /** Whether its last line was ended like every other one. */
  readonly isLastLineEnded: boolean;
  readonly stderr: string;
  readonly told: readonly string[];
  /**
   * Questions that were not answered in time: an answer that comes later is told and changes nothing here. After the
   * first one nothing more is asked, unless all were asked at once and have that time together.
   */
  readonly unanswered: readonly unknown[];
  /** Answers to nothing that was asked by then: given twice, too early, or to somebody else. */
  readonly unasked: readonly unknown[];
}

/** Whether it came in time. What waits for the time does not keep the client. */
const inTime = (event: Promise<unknown>, limitMs: number): Promise<boolean> =>
  Promise.race([event.then(() => true), after(Math.max(0, limitMs), false, { ref: false })]);

const parsed = (line: string): { readonly id?: unknown; readonly method?: unknown } => {
  try {
    const message: unknown = JSON.parse(line);
    return typeof message === 'object' && message !== null ? message : {};
  } catch {
    // Said on purpose, or told by a server that writes something else there: a line all the same.
    return {};
  }
};

/** Hands over what a stream says until it ends or has said more than `limit`. */
const listen = async (
  stream: ReadableStream<Uint8Array>,
  limit: number,
  hear: (text: string) => void,
): Promise<'ended' | 'overrun'> => {
  const decoder = new TextDecoder();
  let length = 0;
  for await (const chunk of stream) {
    const text = decoder.decode(chunk, { stream: true });
    length += Buffer.byteLength(JSON.stringify(text));
    if (length > limit) {
      return 'overrun';
    }
    hear(text);
  }
  return 'ended';
};

/** What the server says on its standard output, line by line, joined with what it was asked. */
const createTranscript = () => {
  const told: string[] = [];
  const outstanding = new Set<unknown>();
  const late = new Set<unknown>();
  const unasked: unknown[] = [];
  let rest = '';
  let wake = (): void => undefined;
  const note = (line: string): void => {
    told.push(line);
    const { id, method } = parsed(line);
    // An error that answers nobody in particular has no identifier to give.
    if (id !== undefined && id !== null && method === undefined && !(outstanding.delete(id) || late.has(id))) {
      unasked.push(id);
    }
  };
  return {
    ask: (id: unknown): void => {
      outstanding.add(id);
    },
    /** Time is up for what is not answered yet. */
    expire: (): void => {
      for (const id of outstanding) {
        late.add(id);
      }
      outstanding.clear();
    },
    hear: (text: string): void => {
      const lines = (rest + text).split('\n');
      rest = lines.pop() ?? '';
      lines.forEach(note);
      wake();
    },
    isWaiting: (): boolean => outstanding.size > 0,
    /** Resolves with the next thing that is heard. */
    next: (): Promise<void> =>
      new Promise((resolve) => {
        wake = resolve;
      }),
    summary: () => {
      const isLastLineEnded = rest === '';
      if (!isLastLineEnded) {
        note(rest);
      }
      return { isLastLineEnded, told, unanswered: [...late, ...outstanding], unasked };
    },
  };
};

export const converseWith = async ({ command, env, hangsUp, limits, lines }: Plan): Promise<Report> => {
  const startingUntil = performance.now() + limits.answerMs;
  const server = Bun.spawn([...command], {
    env: { ...process.env, ...env },
    stderr: 'pipe',
    stdin: 'pipe',
    stdout: 'pipe',
  });
  const transcript = createTranscript();
  let stderr = '';
  let hasOverrun = false;
  const reading = Promise.all(
    [
      listen(server.stdout, limits.streamBytes, transcript.hear),
      listen(server.stderr, limits.streamBytes, (text) => {
        stderr += text;
      }),
    ].map(async (stream) => {
      if ((await stream) === 'overrun') {
        hasOverrun = true;
        server.kill('SIGKILL');
      }
    }),
  );
  const isOver = Promise.race([reading, server.exited]);
  const talkingUntil = performance.now() + limits.conversationMs;

  /** Until everything asked so far is answered, or says why not: time is up, or the server ended and says nothing more. */
  const hearAnswers = async (): Promise<string> => {
    const until = Math.min(talkingUntil, performance.now() + limits.answerMs);
    let what = 'heard';
    while (transcript.isWaiting() && what === 'heard') {
      const heard = transcript.next().then(() => 'heard');
      const ended = isOver.then(() => reading).then(() => 'ended');
      what = await Promise.race([heard, ended, after(Math.max(0, until - performance.now()), 'late', { ref: false })]);
    }
    return what;
  };

  /** Whether everything asked so far is answered in time. */
  const isAnswered = async (): Promise<boolean> => {
    await hearAnswers();
    const isComplete = !transcript.isWaiting();
    transcript.expire();
    return isComplete;
  };

  for (const line of lines) {
    const { id, method } = parsed(line);
    const isQuestion = id !== undefined && method !== undefined;
    if (isQuestion) {
      transcript.ask(id);
    }
    try {
      server.stdin.write(`${line}\n`);
      await inTime(Promise.resolve(server.stdin.flush()), limits.answerMs);
    } catch {
      // It ended before it was told everything, which its ending shows.
      break;
    }
    if (isQuestion && !hangsUp && !(await isAnswered())) {
      break;
    }
  }
  await inTime(
    Promise.resolve(server.stdin.end()).catch(() => undefined),
    limits.endMs,
  );
  if (hangsUp) {
    // The server may still be starting, which is no part of its end. Once it has ended, its output is only read to the end.
    const what = await Promise.race([hearAnswers(), server.exited.then(() => 'ended')]);
    if (what === 'late') {
      transcript.expire();
    }
  }
  // Nor is it where nothing is asked. No answer then says that the server is there, so that it has all the time to start.
  // One that is there at once and lingers after its client is told only when it needs longer than both times together.
  const startMs = lines.length === 0 ? Math.max(0, startingUntil - performance.now()) : 0;
  const endedByItself = await inTime(server.exited, startMs + limits.endMs);
  if (!endedByItself) {
    server.kill('SIGKILL');
  }
  const exitCode = await server.exited;
  // What the server started and left behind may hold its output open for ever.
  await inTime(reading, limits.endMs);
  const { told, ...summary } = transcript.summary();
  const report: Report = endedByItself
    ? { ...summary, ending: 'exited', exitCode, stderr, told }
    : { ...summary, ending: 'stayed', exitCode: null, stderr, told };
  return hasOverrun || Buffer.byteLength(JSON.stringify(report)) > limits.reportBytes
    ? {
        ending: 'output-limit',
        exitCode: null,
        isLastLineEnded: false,
        stderr: '',
        told: [],
        unanswered: summary.unanswered,
        unasked: [],
      }
    : report;
};

if (import.meta.main) {
  const report = await converseWith(JSON.parse(await Bun.stdin.text()) as Plan);
  await Bun.write(Bun.stdout, `${JSON.stringify(report)}\n`);
  // Streams that are still open would keep it.
  process.exit(0);
}
