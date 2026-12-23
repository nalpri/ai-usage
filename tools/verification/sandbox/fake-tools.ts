import { readFile } from 'node:fs/promises';
import { Schema } from 'effect';
import { decodeRecord, parseJsonText } from '../decode';
import { errorCode } from '../refusal';
import { INNER } from './environment';

/** What one fake executable does when called. The program itself is `fake-tool.ts`. */
export const ToolBehaviour = Schema.Union([
  Schema.Struct({ code: Schema.Int, kind: Schema.Literal('exit'), stderr: Schema.String, stdout: Schema.String }),
  /** Line-delimited JSON-RPC on stdin and stdout. A method without a result answers `method not found`. */
  Schema.Struct({ kind: Schema.Literal('json-rpc'), results: Schema.Record(Schema.String, Schema.Unknown) }),
  /** Never answers and ignores polite termination. */
  Schema.Struct({ kind: Schema.Literal('hang') }),
  /** Writes to stdout until stopped. */
  Schema.Struct({ kind: Schema.Literal('flood') }),
  /** Touches this much memory and holds it. */
  Schema.Struct({ holdMs: Schema.Int, kind: Schema.Literal('allocate'), megabytes: Schema.Int }),
  /** Leaves a descendant in its own session, holding a loopback port, and exits. */
  Schema.Struct({ kind: Schema.Literal('detach'), port: Schema.Int }),
  /** The executable installed on the host. Always refused: it exists so that asking for it has a name. */
  Schema.Struct({ kind: Schema.Literal('host') }),
]);

export type ToolBehaviour = typeof ToolBehaviour.Type;

const ToolCall = Schema.Struct({
  /** Cut after 16 arguments of 256 characters. */
  arguments: Schema.Array(Schema.String),
  /** JSON-RPC method, or `null` for the start of the process. */
  method: Schema.NullOr(Schema.String),
  tool: Schema.String,
});

export type ToolCall = typeof ToolCall.Type;

export const toolFiles = (
  name: string,
  behaviour: ToolBehaviour,
): Record<string, { readonly content: string; readonly mode: number }> => ({
  [name]: { content: `#!${INNER.bun}\nimport '${INNER.verifier}/fake-tool.ts';\n`, mode: 0o500 },
  [`${name}.behaviour.json`]: { content: JSON.stringify(behaviour), mode: 0o400 },
});

export const readToolCalls = async (callLog: string): Promise<ToolCall[]> => {
  let text: string;
  try {
    text = await readFile(callLog, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return [];
    }
    throw error;
  }
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) =>
      decodeRecord(ToolCall, parseJsonText(line, 'evidence.invalid-call', 'A call'), 'evidence.invalid-call', 'A call'),
    );
};
