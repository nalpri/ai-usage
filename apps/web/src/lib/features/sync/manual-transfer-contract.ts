export interface ManualOperationError {
  message: string;
  reason?: string;
  tag: string;
}

export type ManualOperationResult<T> = { data: T; ok: true } | { error: ManualOperationError; ok: false };

// The only action that writes a merge bundle: its button, the stale-machine guidance and the
// invalid-file failure text all name it, so the guidance always points at an action that exists.
export const MANUAL_TRANSFER_EXPORT_ACTION = 'Export current machine';
