import { css } from '@ai-usage/design-system/css';

// Sync-specific cells that have no design-system counterpart yet. Everything
// else (action rows, panel headers, pills, page stack, unavailable state)
// comes from the design system.
export const strongCell = css({ fontWeight: 600, overflowWrap: 'anywhere' });
