import { Schema } from 'effect';
import { INNER } from './environment';

const ScriptedAnswer = Schema.Struct({
  /** Words that stand side by side among the arguments. None stands for any. */
  asked: Schema.Array(Schema.String),
  /** How long it takes to answer, for a caller that goes on meanwhile. It counts from when others let it answer. */
  afterMs: Schema.optionalKey(Schema.Int),
  code: Schema.optionalKey(Schema.Int),
  /** It kills the process that started it, once it reported its call. Whoever was to hear the answer is gone. */
  endsCaller: Schema.optionalKey(Schema.Boolean),
  /** The signal that ends it once it has spoken, as another program would. */
  endsBy: Schema.optionalKey(Schema.Literal('SIGTERM')),
  /** Words that others are asked with. It answers once each of these is on its way too. */
  onceAsked: Schema.optionalKey(Schema.Array(Schema.Array(Schema.String))),
  /** Words that another one is asked with. It answers once none of these is on its way any more. */
  onceDone: Schema.optionalKey(Schema.Array(Schema.String)),
  /** It reads its standard input to the end first, and reports what it was, by a digest where that is long. */
  reads: Schema.optionalKey(Schema.Boolean),
  /** It converses before anything else: line-delimited JSON-RPC, as the kind of that name does. */
  results: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  /** The argument that a file with a JSON schema comes after. It reports the file, and fails when that is none. */
  schema: Schema.optionalKey(Schema.String),
  /** Once it has spoken it stays, until it is told to end. */
  stays: Schema.optionalKey(Schema.Boolean),
  stderr: Schema.optionalKey(Schema.String),
  /** `<argument after --name>` stands for what the caller gave there, and `<directory>` for where it was started. */
  stdout: Schema.optionalKey(Schema.String),
  /**
   * The file that holds what it says, named as `stdout` names things. A scenario may write it anew between two calls.
   * While there is none, this is no answer, and the next one that is asked for speaks.
   */
  stdoutOf: Schema.optionalKey(Schema.String),
  /** It reports the names of all variables of its environment. */
  tellsVariables: Schema.optionalKey(Schema.Boolean),
  /** Variables of its environment that it reports. */
  variables: Schema.optionalKey(Schema.Array(Schema.String)),
});

export type ScriptedAnswer = typeof ScriptedAnswer.Type;

/** What one fake executable does when called. The program itself is `fake-tool.ts`, or `scripted-tool.ts` for a script. */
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
  /** The first answer to what its command line asks. One that nothing answers fails, and says what it was. */
  Schema.Struct({ answers: Schema.Array(ScriptedAnswer), kind: Schema.Literal('script') }),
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
  [name]: {
    content: `#!${INNER.bun}\nimport '${INNER.verifier}/${behaviour.kind === 'script' ? 'scripted-tool' : 'fake-tool'}.ts';\n`,
    mode: 0o500,
  },
  [`${name}.behaviour.json`]: { content: JSON.stringify(behaviour), mode: 0o400 },
});
