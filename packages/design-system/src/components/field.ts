import { css, cx } from '@ai-usage/design-system/css';

// The one input recipe: 44px touch height below `md`, 36px dense height at
// `md` and up (the button heights), halo focus that degrades to a
// system-colour ring under forced colours.
export const field = css({
  minH: { base: '44px', md: '36px' },
  px: '12px',
  border: '1px solid token(colors.lineStrong)',
  borderRadius: 'sm',
  bg: 'surface',
  color: 'ink',
  fontSize: '13px',
  outline: 'none',
  transition: 'border-color 0.15s, box-shadow 0.15s',
  _placeholder: {
    color: 'faint',
  },
  _focusVisible: {
    borderColor: 'accent',
    boxShadow: '0 0 0 3px token(colors.focusRing)',
    // Forced colours drop the halo and repaint the border, so the focus draws a system-colour
    // ring in the halo's footprint instead.
    _highContrast: { outline: '2px solid Highlight', outlineOffset: '1px' },
  },
});

export const searchInput = cx(field, css({ flex: '1 1 240px', minW: '180px' }));

export const fieldLabel = css({
  display: 'grid',
  gap: '4px',
  minW: 0,
  color: 'muted',
  fontSize: '12px',
  fontWeight: 600,
});

export const fieldTextarea = css({
  w: 'full',
  minW: 0,
  p: '10px',
  border: '1px solid token(colors.lineStrong)',
  borderRadius: 'sm',
  bg: 'surface',
  color: 'ink',
  fontSize: '13px',
  outline: 'none',
  transition: 'border-color 0.15s, box-shadow 0.15s',
  resize: 'vertical',
  _placeholder: {
    color: 'faint',
  },
  _focusVisible: {
    borderColor: 'accent',
    boxShadow: '0 0 0 3px token(colors.focusRing)',
    _highContrast: { outline: '2px solid Highlight', outlineOffset: '1px' },
  },
});

export const fieldHint = css({ color: 'faint', fontSize: '12px', fontWeight: 500, lineHeight: 1.5 });
export const fieldError = css({ color: 'status.danger', fontSize: '12px', fontWeight: 400, lineHeight: 1.5 });

export const fieldsetFrame = css({
  display: 'grid',
  gap: '10px',
  minW: 0,
  m: 0,
  p: '12px',
  border: '1px solid token(colors.line)',
  borderRadius: 'sm',
});

export const fieldsetLegend = css({ color: 'muted', fontSize: '12px', fontWeight: 600, px: '4px' });
export const checkRow = css({ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', minW: 0 });
export const checkItem = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  minH: '44px',
  color: 'ink',
  fontSize: '13px',
  fontWeight: 400,
  cursor: 'pointer',
  '& input': { w: '16px', h: '16px', m: 0, accentColor: 'token(colors.accent)' },
});
