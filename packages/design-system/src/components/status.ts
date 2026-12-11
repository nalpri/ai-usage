import { css } from '@ai-usage/design-system/css';

export const statusPill = css({
  display: 'inline-flex',
  alignItems: 'center',
  h: '22px',
  px: '8px',
  border: '1px solid token(colors.line)',
  borderRadius: 'full',
  fontSize: '12px',
  fontWeight: 600,
  lineHeight: 1,
  whiteSpace: 'nowrap',
});

export const statusPillOk = css({
  bg: 'status.okSoft',
  borderColor: 'status.ok',
  color: 'status.ok',
});

export const statusPillWarn = css({
  bg: 'status.warnSoft',
  borderColor: 'status.warn',
  color: 'status.warn',
});

export const statusPillDanger = css({
  bg: 'status.dangerSoft',
  borderColor: 'status.danger',
  color: 'status.danger',
});

export const statusPillInfo = css({
  bg: 'surfaceMuted',
  borderColor: 'line',
  color: 'muted',
});

// Interactive neutral pill: removable filter chips and popover triggers that
// read as one facet of the current view. Promoted from the breakdown filter
// bar and source-freshness trigger, which carried identical copies.
export const filterChip = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minH: '28px',
  border: '1px solid token(colors.line)',
  borderRadius: 'full',
  bg: 'surfaceMuted',
  color: 'ink',
  px: '10px',
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer',
  _hover: { borderColor: 'accent', color: 'accent' },
  _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
});

// Monospace identifier chip (session and agent ids in prose). Compose with a
// local wrapping delta when an id must break instead of truncating.
export const monoChip = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  px: '6px',
  py: '1px',
  borderRadius: 'sm',
  bg: 'surfaceMuted',
  color: 'ink',
  fontFamily: 'mono',
  fontSize: '12px',
  whiteSpace: 'nowrap',
});

export const monoChipAccent = css({
  bg: 'accentTint',
  color: 'accent',
});

// The circular exposure dots that used to live here were replaced by letterform marks rendered by
// the skills surfaces themselves: at 12–15px a dashed ring and a plain ring were indistinguishable,
// and two of the state hues share a deutan appearance — shape and letter now carry the state.

export const banner = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  gap: '12px',
  alignItems: 'center',
  p: '10px 12px',
  border: '1px solid token(colors.line)',
  borderRadius: 'sm',
  bg: 'surface',
  color: 'ink',
  fontSize: '13px',
});

export const bannerError = css({
  borderColor: 'status.danger',
});

export const bannerOk = css({
  borderColor: 'status.ok',
});
