import { createServer, type Socket } from 'node:net';
import path from 'node:path';
import { Schema } from 'effect';
import { decodeRecord, parseJsonText } from '../decode';
import { VerificationRefusal } from '../refusal';
import { uptimeMs } from './clock';
import { CALL_SOCKET_NAME } from './fake-tool-protocol';
import type { World } from './world';

const MAX_CALLS = 10_000;
const MAX_CALL_LENGTH = 64 * 1024;

const ToolCall = Schema.Struct({
  /** Cut after 16 arguments of 256 characters. */
  arguments: Schema.Array(Schema.String),
  /** JSON-RPC method, or `null` for the start of the process. */
  method: Schema.NullOr(Schema.String),
  /** What came with the method. Cut to a text after 8 KiB. */
  parameters: Schema.Unknown,
  /** Which start of the tool this is a call of, by its process number inside the sandbox. */
  process: Schema.Int,
  tool: Schema.String,
});

export type ToolCall = typeof ToolCall.Type;

/** When the runner received a call, by the clock that every process of the host shares. */
export interface ReceivedCall extends Pick<ToolCall, 'method' | 'tool'> {
  readonly atMs: number;
}

export interface CallLog {
  /** When each call of `calls` came, in the same order. */
  readonly arrivals: () => ReceivedCall[];
  /** In order of arrival. Refuses when anything but a well-formed call was received. */
  readonly calls: () => ToolCall[];
  readonly close: () => Promise<void>;
}

/** What a call asks, to count how often it was asked before. A malformed one is refused when the calls are read. */
const askedBy = (line: string): string => {
  try {
    const { method, tool } = JSON.parse(line) as Pick<ToolCall, 'method' | 'tool'>;
    return `${tool} ${method}`;
  } catch {
    return '';
  }
};

/**
 * The runner keeps the calls itself: a fake tool reports each one over a socket and waits for the answer before it
 * goes on. The answer says how often the same was asked before, which a tool without a memory cannot know. The
 * product could add a call that never happened, but it has no file to erase one from.
 */
export const openCallLog = async (world: World): Promise<CallLog> => {
  const lines: string[] = [];
  const receivedAt: number[] = [];
  const asked = new Map<string, number>();
  let isOverflowing = false;
  const receive = (socket: Socket): void => {
    if (lines.length === MAX_CALLS) {
      isOverflowing = true;
      socket.destroy();
      return;
    }
    let text = '';
    socket.setEncoding('utf8');
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk: string) => {
      text += chunk;
      if (text.endsWith('\n') || text.length > MAX_CALL_LENGTH) {
        const line = text.slice(0, MAX_CALL_LENGTH);
        lines.push(line);
        receivedAt.push(uptimeMs());
        const key = askedBy(line);
        const before = asked.get(key) ?? 0;
        asked.set(key, before + 1);
        socket.end(`recorded ${before}\n`);
      }
    });
  };
  const server = createServer(receive);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ path: path.join(world.effects, CALL_SOCKET_NAME) }, resolve);
  });
  server.unref();
  const calls = (): ToolCall[] => {
    if (isOverflowing) {
      throw new VerificationRefusal('evidence.invalid-call', `More than ${MAX_CALLS} calls were reported.`);
    }
    return lines.map((line) => {
      const call = parseJsonText(line, 'evidence.invalid-call', 'A call');
      return decodeRecord(ToolCall, call, 'evidence.invalid-call', 'A call');
    });
  };
  return {
    arrivals: () => calls().map(({ method, tool }, index) => ({ atMs: receivedAt[index] ?? 0, method, tool })),
    calls,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
};
