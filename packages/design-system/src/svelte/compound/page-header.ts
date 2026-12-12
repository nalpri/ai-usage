import type { Snippet } from 'svelte';

export interface PageHeaderProps {
  actions?: Snippet | undefined;
  /**
   * Decorative layer rendered first inside the header (the app's contour
   * atmosphere). The design system positions nothing; the snippet owns its
   * own absolute inset and must be aria-hidden.
   */
  decoration?: Snippet | undefined;
  description?: string | undefined;
  eyebrow?: string | null | undefined;
  heading: string;
  meta?: Snippet | undefined;
}
