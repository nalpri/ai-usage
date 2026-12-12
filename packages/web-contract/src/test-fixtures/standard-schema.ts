/**
 * Test-only seam: validates through a schema's Standard Schema interface (`~standard.validate`), the
 * interface oRPC calls, so contract tests do not depend on the library behind the schema. Never
 * imported by production code.
 */

interface StandardPathSegment {
  readonly key: PropertyKey;
}

interface StandardIssue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | StandardPathSegment)[] | undefined;
}

type StandardResult<Output> =
  | { readonly issues?: undefined; readonly value: Output }
  | { readonly issues: readonly StandardIssue[] };

export interface StandardSchemaLike<Output = unknown> {
  readonly '~standard': {
    readonly validate: (value: unknown) => StandardResult<Output> | Promise<StandardResult<Output>>;
  };
}

export type StandardValidation<Output> =
  | { readonly ok: true; readonly value: Output }
  | { readonly ok: false; readonly paths: readonly string[] };

const pathText = (path: StandardIssue['path']): string =>
  (path ?? []).map((segment) => String(typeof segment === 'object' ? segment.key : segment)).join('.');

/** A validation with every issue's path and message: the issue list oRPC answers a refused input with. */
export type StandardOutcome<Output> =
  | { readonly ok: true; readonly value: Output }
  | { readonly issues: readonly { readonly message: string; readonly path: string }[]; readonly ok: false };

/** Like `standardValidate`, keeping each issue's message beside its path. */
export const standardOutcome = <Output>(
  schema: StandardSchemaLike<Output>,
  value: unknown,
): StandardOutcome<Output> => {
  const result = schema['~standard'].validate(value);
  if (result instanceof Promise) {
    throw new Error('Contract schemas must validate synchronously.');
  }
  return result.issues === undefined
    ? { ok: true, value: result.value }
    : { issues: result.issues.map((issue) => ({ message: issue.message, path: pathText(issue.path) })), ok: false };
};

/** Runs `schema['~standard'].validate(value)`; fails the test on an asynchronous result. */
export const standardValidate = <Output>(
  schema: StandardSchemaLike<Output>,
  value: unknown,
): StandardValidation<Output> => {
  const result = schema['~standard'].validate(value);
  if (result instanceof Promise) {
    throw new Error('Contract schemas must validate synchronously.');
  }
  return result.issues === undefined
    ? { ok: true, value: result.value }
    : { ok: false, paths: result.issues.map((issue) => pathText(issue.path)) };
};
