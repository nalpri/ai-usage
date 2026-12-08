import type { Snippet } from 'svelte';

export type ButtonVariant = 'danger' | 'dangerSolid' | 'icon' | 'primary' | 'quiet' | 'secondary';
export type ButtonSize = 'default' | 'lg' | 'sm';

export interface ButtonProps {
  ariaLabel?: string | undefined;
  children: Snippet;
  /** Extra Panda class names from the `…Style`/`css()` consts, appended last. */
  class?: string | undefined;
  disabled?: boolean | undefined;
  /** When set, renders an anchor instead of a button. */
  href?: string | undefined;
  onclick?: (() => void) | undefined;
  pending?: boolean | undefined;
  size?: ButtonSize | undefined;
  title?: string | undefined;
  type?: 'button' | 'reset' | 'submit' | undefined;
  variant?: ButtonVariant | undefined;
}
