import { describe, expect, test } from 'bun:test';
import { Cause, Data, Exit } from 'effect';
import { classifyExit, type FailureCauseRules, projectFailureCause } from './index';

class HistoryError extends Data.TaggedError('HistoryError')<{
  readonly cause?: unknown;
  readonly message: string;
  readonly operation: string;
  readonly path?: string;
  readonly sql?: string;
}> {}

class StoreError extends Data.TaggedError('StoreError')<{
  readonly cause?: unknown;
  readonly message: string;
  readonly operation: string;
  readonly reason: string;
}> {}

class RunError extends Data.TaggedError('RunError')<{
  readonly cause: unknown;
  readonly message: string;
  readonly sourceId: string;
}> {}

class UnlistedError extends Data.TaggedError('UnlistedError')<{
  readonly message: string;
  readonly reason: string;
}> {}

class CommandError extends Error {
  readonly code: string;
  override readonly name = 'CommandError';

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

class CliArgumentError extends Data.TaggedError('CliArgumentError')<{
  readonly message: string;
  readonly publicMessage?: string;
}> {}

const rules: FailureCauseRules = new Map([
  ['CommandError', { reasonField: 'code' }],
  ['Error', {}],
  ['HistoryError', { operationField: 'operation' }],
  ['RunError', { wrapsCause: true }],
  ['StoreError', { operationField: 'operation', reasonField: 'reason' }],
  ['SyntaxError', {}],
]);

const PRIVATE_PATH = '/home/operator/.claude/projects/private.jsonl';
const CREDENTIAL = 'Bearer private-token';

const errnoError = (code: string): Error => Object.assign(new Error(`${code}: open '${PRIVATE_PATH}'`), { code });

const leakedPrivateText = (value: unknown): string[] => {
  const serialized = JSON.stringify(value);
  return [PRIVATE_PATH, '/home/operator', 'private-token', 'Bearer', 'SELECT', 'secret message'].filter((leaked) =>
    serialized.includes(leaked),
  );
};

describe('failure cause projection', () => {
  test('matches a rule on own _tag and reads the operation and reason only from the named fields', () => {
    const projected = projectFailureCause(
      new StoreError({
        cause: errnoError('ENOENT'),
        message: `${CREDENTIAL} at ${PRIVATE_PATH}`,
        operation: 'publishServedReportRevision',
        reason: 'busy',
      }),
      rules,
    );
    expect(projected).toEqual({ code: 'busy', operation: 'publishServedReportRevision', tag: 'StoreError' });
    expect(leakedPrivateText(projected)).toEqual([]);
  });

  test('matches a plain Error subclass on its name and never reads its message', () => {
    expect(
      projectFailureCause(new CommandError('merge-invalid-json', `secret message ${PRIVATE_PATH}`), rules),
    ).toEqual({ code: 'merge-invalid-json', tag: 'CommandError' });
    const plain = projectFailureCause(new Error(`secret message ${CREDENTIAL}`), rules);
    expect(plain).toEqual({ tag: 'Error' });
    expect(leakedPrivateText(plain)).toEqual([]);
  });

  test('omits an operation or a reason that fails its pattern instead of truncating it', () => {
    expect(
      projectFailureCause(
        new StoreError({ message: 'm', operation: PRIVATE_PATH, reason: 'database is locked' }),
        rules,
      ),
    ).toEqual({ tag: 'StoreError' });
    expect(
      projectFailureCause(new StoreError({ message: 'm', operation: 'read lines', reason: 'a/b' }), rules),
    ).toEqual({ tag: 'StoreError' });
    expect(
      projectFailureCause(
        new StoreError({ message: 'm', operation: 'readLines', reason: `r${'x'.repeat(64)}` }),
        rules,
      ),
    ).toEqual({ operation: 'readLines', tag: 'StoreError' });
    const sqlOperation = projectFailureCause(
      new HistoryError({ message: 'm', operation: 'SELECT * FROM usage_rows', sql: 'SELECT 1' }),
      rules,
    );
    expect(sqlOperation).toEqual({ tag: 'HistoryError' });
    expect(leakedPrivateText(sqlOperation)).toEqual([]);
  });

  test('falls back to a Node errno or SQLite code on the own cause only when the rule yields no reason', () => {
    expect(
      projectFailureCause(
        new HistoryError({ cause: errnoError('ENOENT'), message: 'm', operation: 'readLines', path: PRIVATE_PATH }),
        rules,
      ),
    ).toEqual({ code: 'ENOENT', operation: 'readLines', tag: 'HistoryError' });
    expect(
      projectFailureCause(
        new HistoryError({ cause: errnoError('SQLITE_BUSY'), message: 'm', operation: 'sqlite.all' }),
        rules,
      ),
    ).toEqual({ code: 'SQLITE_BUSY', operation: 'sqlite.all', tag: 'HistoryError' });
    expect(
      projectFailureCause(
        new HistoryError({ cause: errnoError('not-an-errno'), message: 'm', operation: 'readText' }),
        rules,
      ),
    ).toEqual({ operation: 'readText', tag: 'HistoryError' });
    expect(
      projectFailureCause(
        new StoreError({ cause: errnoError('EACCES'), message: 'm', operation: 'openDatabase', reason: 'busy' }),
        rules,
      ),
    ).toEqual({ code: 'busy', operation: 'openDatabase', tag: 'StoreError' });
  });

  test('unwraps a wrapper to the first classified cause and never copies its fields', () => {
    const inner = new HistoryError({
      cause: errnoError('ENOENT'),
      message: 'm',
      operation: 'readLines',
      path: PRIVATE_PATH,
    });
    const projected = projectFailureCause(
      new RunError({ cause: inner, message: `secret message ${PRIVATE_PATH}`, sourceId: 'claude.sessions' }),
      rules,
    );
    expect(projected).toEqual({ code: 'ENOENT', operation: 'readLines', tag: 'HistoryError' });
    expect(JSON.stringify(projected)).not.toContain('claude.sessions');
    expect(leakedPrivateText(projected)).toEqual([]);
  });

  test('follows nested wrappers to depth four and returns the wrapper tag when the chain ends unclassified', () => {
    const wrap = (cause: unknown): RunError => new RunError({ cause, message: 'm', sourceId: 's' });
    const store = new StoreError({ message: 'm', operation: 'readServedRevision', reason: 'busy' });

    expect(projectFailureCause(wrap(wrap(wrap(wrap(store)))), rules)).toEqual({
      code: 'busy',
      operation: 'readServedRevision',
      tag: 'StoreError',
    });
    expect(projectFailureCause(wrap(wrap(wrap(wrap(wrap(store))))), rules)).toEqual({ tag: 'RunError' });
    expect(projectFailureCause(wrap(new UnlistedError({ message: 'm', reason: 'busy' })), rules)).toEqual({
      tag: 'RunError',
    });
    expect(projectFailureCause(wrap(`secret message ${PRIVATE_PATH}`), rules)).toEqual({ tag: 'RunError' });
  });

  test('terminates on a cause cycle', () => {
    const cyclic = new RunError({ cause: undefined, message: 'm', sourceId: 's' });
    Object.defineProperty(cyclic, 'cause', { value: cyclic });
    expect(projectFailureCause(cyclic, rules)).toEqual({ tag: 'RunError' });

    const first = new RunError({ cause: undefined, message: 'm', sourceId: 's' });
    const second = new RunError({ cause: first, message: 'm', sourceId: 's' });
    Object.defineProperty(first, 'cause', { value: second });
    expect(projectFailureCause(second, rules)).toEqual({ tag: 'RunError' });
  });

  test('projects unlisted, primitive and hostile values to unclassified', () => {
    const hostile = new Proxy(
      {},
      {
        get: () => {
          throw new Error('get trap');
        },
        getOwnPropertyDescriptor: () => {
          throw new Error('descriptor trap');
        },
        getPrototypeOf: () => {
          throw new Error('prototype trap');
        },
        has: () => {
          throw new Error('has trap');
        },
        ownKeys: () => {
          throw new Error('keys trap');
        },
      },
    );
    expect(projectFailureCause(hostile, rules)).toEqual({ tag: 'unclassified' });
    expect(projectFailureCause(new UnlistedError({ message: CREDENTIAL, reason: 'busy' }), rules)).toEqual({
      tag: 'unclassified',
    });
    expect(projectFailureCause(`secret message ${PRIVATE_PATH}`, rules)).toEqual({ tag: 'unclassified' });
    expect(projectFailureCause(null, rules)).toEqual({ tag: 'unclassified' });
    expect(projectFailureCause(undefined, rules)).toEqual({ tag: 'unclassified' });
    expect(projectFailureCause({ name: PRIVATE_PATH }, rules)).toEqual({ tag: 'unclassified' });
  });

  test('never reads an accessor for the tag, operation, reason or cause', () => {
    let reads = 0;
    const accessorError = new StoreError({ message: 'm', operation: 'readLines', reason: 'busy' });
    for (const key of ['operation', 'reason', 'cause']) {
      Object.defineProperty(accessorError, key, {
        get: () => {
          reads += 1;
          return PRIVATE_PATH;
        },
      });
    }
    expect(projectFailureCause(accessorError, rules)).toEqual({ tag: 'StoreError' });
    expect(reads).toBe(0);
  });
});

describe('classifyExit with failure-cause rules', () => {
  const cliPolicy = { allowedTags: new Set(['CliArgumentError']) };

  test('is unchanged without cause rules for the CLI policy', () => {
    expect(classifyExit(Exit.fail(new UnlistedError({ message: 'secret body', reason: 'busy' })), cliPolicy)).toEqual({
      error: null,
      outcome: 'failure',
    });
    expect(
      classifyExit(
        Exit.fail(new CliArgumentError({ message: 'internal detail', publicMessage: 'Unknown flag --x' })),
        cliPolicy,
      ),
    ).toEqual({ error: { message: 'Unknown flag --x', tag: 'CliArgumentError' }, outcome: 'failure' });
    expect(classifyExit(Exit.die(new SyntaxError(`Unexpected token in ${PRIVATE_PATH}`)), cliPolicy)).toEqual({
      error: null,
      outcome: 'failure',
    });
    expect(classifyExit(Exit.failCause(Cause.interrupt(1)), cliPolicy)).toEqual({
      error: null,
      outcome: 'interrupted',
    });
  });

  test('projects the typed failure, or else the defect, through the cause rules', () => {
    const policy = { allowedTags: new Set<string>(), causeRules: rules };

    const typed = classifyExit(
      Exit.fail(
        new StoreError({ message: `${CREDENTIAL} ${PRIVATE_PATH}`, operation: 'readServedRevision', reason: 'busy' }),
      ),
      policy,
    );
    expect(typed).toEqual({
      error: { code: 'busy', operation: 'readServedRevision', tag: 'StoreError' },
      outcome: 'failure',
    });
    expect(leakedPrivateText(typed)).toEqual([]);

    const defect = classifyExit(Exit.die(new SyntaxError(`Unexpected token in ${PRIVATE_PATH}`)), policy);
    expect(defect).toEqual({ error: { tag: 'SyntaxError' }, outcome: 'failure' });
    expect(leakedPrivateText(defect)).toEqual([]);

    expect(classifyExit(Exit.failCause(Cause.interrupt(1)), policy)).toEqual({ error: null, outcome: 'interrupted' });
    expect(classifyExit(Exit.succeed(1), policy)).toEqual({ error: null, outcome: 'success' });
  });

  test('keeps the allowlisted public projection ahead of the cause rules', () => {
    const policy = {
      allowedTags: new Set(['CliArgumentError']),
      causeRules: new Map([['CliArgumentError', {}]]),
    };
    expect(
      classifyExit(Exit.fail(new CliArgumentError({ message: 'internal', publicMessage: 'Unknown flag' })), policy),
    ).toEqual({ error: { message: 'Unknown flag', tag: 'CliArgumentError' }, outcome: 'failure' });
  });
});
