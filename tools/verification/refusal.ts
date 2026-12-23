/**
 * A verification step that could not reach a verdict about the product: the harness, its inputs or its
 * environment is not in the state the step needs. `code` is stable and machine-readable; a refusal is never
 * reported as a product failure, and never as a pass.
 */
export class VerificationRefusal extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'VerificationRefusal';
    this.code = code;
  }
}

export const errorCode = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
