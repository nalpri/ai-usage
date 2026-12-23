import { Schema } from 'effect';
import { INNER } from './environment';

/** What one fake executable does when called. The program itself is `fake-tool.ts`. */
export const ToolBehaviour = Schema.Union([
  Schema.Struct({ code: Schema.Int, kind: Schema.Literal('exit'), stderr: Schema.String, stdout: Schema.String }),
  /** Line-delimited JSON-RPC on stdin and stdout. A method without a result answers `method not found`. */
  Schema.Struct({
    /** Memory it touches and holds while it answers, for no reason a caller could see. */
    ballastMegabytes: Schema.optionalKey(Schema.Int),
    /** The same, but held for this long by a process of its own that takes it once the tool is gone. */
    ballastOutlivesMs: Schema.optionalKey(Schema.Int),
    kind: Schema.Literal('json-rpc'),
    results: Schema.Record(Schema.String, Schema.Unknown),
    /** Methods that answer the next one of these each time they are asked, in every process of the tool alike. */
    turns: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.Unknown))),
  }),
  /** Never answers and ignores polite termination. */
  Schema.Struct({ kind: Schema.Literal('hang') }),
  /** Writes to stdout until stopped. */
  Schema.Struct({ kind: Schema.Literal('flood') }),
  /** Touches this much memory and holds it. */
  Schema.Struct({ holdMs: Schema.Int, kind: Schema.Literal('allocate'), megabytes: Schema.Int }),
  /**
   * Leaves a descendant in its own session and exits once that one holds the loopback port. The descendant takes this
   * much memory when it receives SIGUSR2.
   */
  Schema.Struct({ kind: Schema.Literal('detach'), megabytes: Schema.Int, port: Schema.Int }),
  /** Starts this endless command every millisecond, each in its own session and holding the same output. */
  Schema.Struct({ command: Schema.Array(Schema.String), kind: Schema.Literal('multiply') }),
  /** The executable installed on the host. Always refused: it exists so that asking for it has a name. */
  Schema.Struct({ kind: Schema.Literal('host') }),
]);

export type ToolBehaviour = typeof ToolBehaviour.Type;

export const toolFiles = (
  name: string,
  behaviour: ToolBehaviour,
): Record<string, { readonly content: string; readonly mode: number }> => ({
  [name]: { content: `#!${INNER.bun}\nimport '${INNER.verifier}/fake-tool.ts';\n`, mode: 0o500 },
  [`${name}.behaviour.json`]: { content: JSON.stringify(behaviour), mode: 0o400 },
});
