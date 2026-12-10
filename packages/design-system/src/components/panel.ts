import { css } from '@ai-usage/design-system/css';

// Frosted glass for card-like panels, in the dark scheme only: a translucent fill, a backdrop blur
// and a faint top sheen over the night canvas. Light keeps the opaque `surface` untouched. Where
// translucency is unwanted or cannot render faithfully (reduced transparency, forced colours,
// print) the panel falls back to the opaque `surface` without blur. Floating layers (popovers,
// menus, dialogs, drawers) keep the opaque `surface` and never take this style. Longhands only, so
// the panel's own `bg` shorthand stays the light rendering; Panda emits the `-webkit-` backdrop form.
const opaqueSurface = { backgroundColor: 'surface', backgroundImage: 'none', backdropFilter: 'none' };
export const glassPanelStyle = css.raw({
  _darkScheme: {
    backgroundColor: 'surfaceGlass',
    backgroundImage: 'linear-gradient(180deg, rgba(255, 255, 255, 0.045), transparent 140px)',
    backdropFilter: 'blur(18px) saturate(1.3)',
    _reducedTransparency: opaqueSurface,
    _highContrast: opaqueSurface,
    _print: opaqueSurface,
  },
});

export const panelStyle = css.raw({
  display: 'grid',
  gap: '14px',
  alignContent: 'start',
  p: { base: '16px', md: '20px 22px' },
  border: '1px solid token(colors.line)',
  borderRadius: 'md',
  bg: 'surface',
  boxShadow: 'card',
  minW: 0,
  ...glassPanelStyle,
});
export const panel = css(panelStyle);

// The panel recipe at the larger radius with start-aligned error copy:
// the unavailable-region surface, whose compact variant then only
// re-pads at breakpoints.
export const panelLgStyle = css.raw({
  borderRadius: 'lg',
  gap: '12px',
  justifyItems: 'start',
  fontSize: '13px',
});
export const panelLg = css(panelStyle, panelLgStyle);

// Same reading rhythm as `panel` without the card chrome: for sections that are read, not operated.
// Containment stays reserved for interactive charts, tables, forms, alerts, and overlays.
export const passivePanel = css({
  display: 'grid',
  gap: '14px',
  alignContent: 'start',
  pt: '18px',
  borderTop: '1px solid token(colors.line)',
  minW: 0,
});

export const panelHeader = css({
  display: 'grid',
  gap: '5px',
});

export const panelTitle = css({
  fontSize: '16px',
  fontWeight: 550,
  letterSpacing: '-0.015em',
});

export const panelSubStyle = css.raw({
  color: 'muted',
  fontSize: '13px',
  lineHeight: 1.5,
});
export const panelSub = css(panelSubStyle);

export const groupPanel = css(
  {
    border: '1px solid token(colors.line)',
    borderRadius: 'md',
    bg: 'surface',
    boxShadow: 'card',
    overflow: 'hidden',
  },
  glassPanelStyle,
);

export const groupHeader = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  gap: '10px',
  alignItems: 'center',
  p: { base: '14px 16px', md: '20px 22px' },
  borderBottom: '1px solid token(colors.line)',
});

export const groupTitle = css({
  fontSize: '14px',
  fontWeight: 550,
  overflowWrap: 'anywhere',
});

export const groupCount = css({
  textStyle: 'numeric',
  fontSize: '12px',
  color: 'faint',
});

export const groupRows = css({
  display: 'grid',
});

export const groupRowStyle = css.raw({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 96px',
  gap: '14px',
  alignItems: 'center',
  px: { base: '16px', md: '22px' },
  py: '12px',
  borderBottom: '1px solid token(colors.line)',
  _last: {
    borderBottom: '0',
  },
});
export const groupRow = css(groupRowStyle);

export const groupSub = css({
  color: 'muted',
  fontSize: '12px',
  mt: '2px',
});

export const groupValue = css({
  textStyle: 'numeric',
  fontSize: '13px',
  fontWeight: 600,
});

export const groupPct = css({
  textStyle: 'numeric',
  fontSize: '12px',
  color: 'muted',
  mt: '2px',
});
