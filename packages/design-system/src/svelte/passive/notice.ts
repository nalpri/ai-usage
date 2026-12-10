import type { Snippet } from 'svelte';

/** `error` is written into the `role="alert"` container; `success` and `info` into the polite `role="status"` one. */
export type NoticeTone = 'error' | 'info' | 'success';

export interface NoticeAction {
  readonly disabled?: boolean;
  readonly label: string;
  readonly onAction: () => void;
}

interface NoticeBaseProps {
  /** Drawn inside the notice box after the live containers, never announced with the message. */
  readonly details?: Snippet | undefined;
  /** `null` keeps the notice mounted with its live containers empty, so the next message is announced. */
  readonly message: string | null;
  /** Shows a "Dismiss notification" button; the consumer clears or replaces the message. */
  readonly onDismiss?: (() => void) | undefined;
  readonly placement?: 'floating' | 'inline' | undefined;
  readonly tone: NoticeTone;
  /** Markers for the consumer's own tests and styles, set on the element that holds the text and its controls. */
  readonly [attribute: `data-${string}`]: string | boolean | undefined;
}

/**
 * A notice with an action stays until it is replaced or dismissed; only a notice without one may hide
 * by itself, so passing both is a type error.
 */
export type NoticeProps = NoticeBaseProps &
  (
    | { readonly action: NoticeAction; readonly autoHideMs?: undefined }
    | { readonly action?: undefined; readonly autoHideMs?: number | undefined }
  );
