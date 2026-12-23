interface RefusalOptions {
  /**
   * What the person at the terminal may need and a receipt must not hold: raw stderr, a host path. It is
   * printed by the runner and never recorded.
   */
  readonly detail?: string;
}

/**
 * A verification step that could not reach a verdict about the product: the harness, its inputs or its
 * environment is not in the state the step needs. `code` is stable and machine-readable; a refusal is never
 * reported as a product failure, and never as a pass. `message` is recorded in receipts, which are public.
 */
export class VerificationRefusal extends Error {
  readonly code: string;
  readonly detail: string | undefined;

  constructor(code: string, message: string, { detail }: RefusalOptions = {}) {
    super(message);
    this.name = 'VerificationRefusal';
    this.code = code;
    this.detail = detail;
  }
}

export const errorCode = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
