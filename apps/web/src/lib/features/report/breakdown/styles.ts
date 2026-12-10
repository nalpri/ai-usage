import { css } from '@ai-usage/design-system/css';

export const stack = css({ display: 'grid', gap: '20px', minW: 0 });
export const row = css({ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' });
export const panel = css({
  display: 'grid',
  gap: '16px',
  borderTop: '1px solid token(colors.line)',
  py: '20px',
  minW: 0,
});
export const panelHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '10px',
  alignItems: 'center',
  justifyContent: 'space-between',
});
export const title = css({ fontSize: '18px', fontWeight: 550, letterSpacing: '-0.02em' });
export const muted = css({ color: 'muted', fontSize: '12px' });
export const fieldStyle = css.raw({
  h: { base: '44px', sm: '36px' },
  border: '1px solid token(colors.lineStrong)',
  borderRadius: 'sm',
  bg: 'surfaceMuted',
  color: 'ink',
  px: '12px',
  fontSize: '12px',
  outline: 'none',
  _placeholder: { color: 'faint' },
  _focusVisible: {
    borderColor: 'accent',
    boxShadow: '0 0 0 3px token(colors.focusRing)',
    // Forced colours drop the halo and repaint the border, so the focus draws a system-colour
    // ring in the halo's footprint instead.
    _highContrast: { outline: '2px solid Highlight', outlineOffset: '1px' },
  },
});
export const field = css(fieldStyle);
export const buttonStyle = css.raw({
  appearance: 'none',
  minH: '32px',
  border: '1px solid token(colors.line)',
  borderRadius: 'sm',
  bg: 'transparent',
  color: 'muted',
  px: '10px',
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer',
  _hover: { borderColor: 'accent', color: 'accent' },
  _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
  _disabled: { cursor: 'not-allowed', opacity: 0.5 },
});
export const button = css(buttonStyle);
export const selectedButton = css({ borderColor: 'accent', bg: 'accentTint', color: 'ink' });
export const list = css({ display: 'grid', gap: 0 });
export const item = css({
  display: 'grid',
  gridTemplateColumns: { base: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) auto' },
  gap: '10px',
  alignItems: 'center',
  borderTop: '1px solid token(colors.line)',
  pt: '10px',
});
export const partialBarTrack = css({ border: '1px dashed token(colors.accent)' });
export const toolbar = css({
  position: { base: 'static', md: 'sticky' },
  top: 0,
  zIndex: 20,
  display: { base: 'grid', sm: 'flex' },
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  flexDirection: { base: 'column', sm: 'row' },
  flexWrap: { base: 'nowrap', sm: 'wrap', xl: 'nowrap' },
  gap: { base: '8px', sm: '10px' },
  alignItems: 'center',
  py: { base: '8px', sm: '12px' },
  bg: 'canvas',
  // In the dark scheme the ridgeline scene runs behind the toolbar: a frosted night fill lets it
  // through without a hard-edged band, and still blurs the rows it covers once stuck. Opaque where
  // translucency is unwanted or cannot render (reduced transparency, forced colours).
  _darkScheme: {
    bg: 'color-mix(in srgb, token(colors.canvas) 72%, transparent)',
    backdropFilter: 'blur(18px) saturate(1.3)',
    _reducedTransparency: { bg: 'canvas', backdropFilter: 'none' },
    _highContrast: { bg: 'canvas', backdropFilter: 'none' },
  },
  borderBottom: '1px solid token(colors.line)',
  _print: { display: 'none' },
  '& > input': {
    flex: { base: 'none', sm: '1 1 240px', lg: '1 1 180px' },
    minH: { base: '44px', sm: '36px' },
    minW: { base: 0, sm: '180px' },
    w: { base: 'full', sm: 'auto' },
  },
});
export const controls = css({
  display: { base: 'none', sm: 'contents' },
  '&[data-expanded=true]': { display: { base: 'grid', sm: 'contents' } },
  gridColumn: '1 / -1',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  w: { base: 'full', sm: 'auto' },
  gap: { base: '8px', sm: '0' },
  alignItems: 'center',
  '& > *': {
    minW: 0,
    w: { base: 'full', sm: 'auto' },
  },
  '& button, & a': { minH: { base: '44px', sm: '36px' } },
  '& > :last-child:nth-child(odd)': { gridColumn: { base: '1 / -1', sm: 'auto' } },
});
export const actions = css({
  alignItems: 'center',
  display: { base: 'contents', sm: 'flex' },
  flexShrink: 0,
  gap: { base: '8px', sm: '6px' },
  ml: { base: 0, sm: 'auto' },
  minW: 0,
  '& > [aria-label="Collection source status"]': {
    ml: 0,
    gap: { base: '4px', sm: '8px' },
    '& > a, & > button': { px: { base: '4px', sm: '10px' } },
    '& > button': { whiteSpace: 'nowrap' },
  },
});

export const table = css({ w: 'full', borderCollapse: 'collapse', fontSize: '12px' });
export const tableCell = css({ borderTop: '1px solid token(colors.line)', p: '6px', textAlign: 'left' });

export const analysisTabs = css({
  minW: 0,
  '& [role="tablist"]': {
    display: { base: 'grid', md: 'flex' },
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    overflowX: 'visible',
    borderBottom: '1px solid token(colors.line)',
    gap: '4px',
    pb: '8px',
  },
  '& [role="tab"]': {
    minH: '44px',
    minW: 0,
    fontWeight: 500,
    px: { base: '10px', md: '16px' },
    textAlign: { base: 'left', md: 'center' },
    whiteSpace: { base: 'normal', md: 'nowrap' },
    borderRadius: { base: 'sm', md: 0 },
  },
  '& [role="tab"][data-selected]': {
    bg: { base: 'accentTint', md: 'transparent' },
    borderColor: { base: 'transparent', md: 'accent' },
  },
  '& [role="tabpanel"]': { pt: '24px' },
});
export const analysisPanel = css({ minW: 0, overflow: 'hidden', borderTop: '1px solid token(colors.line)' });
export const analysisActions = css({
  gridColumn: '1 / -1',
  minW: 0,
  '& > *': { minW: 0, maxW: 'full' },
  '& > input': {
    flex: { base: '1 1 100%', sm: '1 1 240px' },
    minH: { base: '44px', md: '36px' },
    w: { base: 'full', sm: 'auto' },
  },
  '& button': { minH: { base: '44px', md: '36px' } },
});
export const modelTableViewport = css({
  display: { base: 'none', md: 'block' },
  maxW: 'full',
  minW: 0,
  overflowX: 'auto',
  // Share the horizontal bounds of the group header toolbar above instead of bleeding to the
  // section edge while the toolbar stays inset.
  px: { base: '16px', md: '22px' },
});
export const modelTableStyle = css.raw({
  w: 'full',
  minW: '760px',
  borderCollapse: 'collapse',
  fontSize: '12px',
});
export const modelTable = css(modelTableStyle);
export const modelTableIntro = css({
  display: 'grid',
  gap: '3px',
  // Horizontal inset comes from modelTableViewport so the intro shares the table's bounds.
  p: '12px 0',
  borderBottom: '1px solid token(colors.line)',
});
export const modelTableIntroTitle = css({
  m: 0,
  color: 'ink',
  fontSize: '12px',
  fontWeight: 700,
});
export const modelTableDescription = css({
  m: 0,
  color: 'muted',
  fontSize: '12px',
  lineHeight: 1.5,
  overflowWrap: 'anywhere',
});
export const modelTableHeaderCell = css({
  p: '10px 12px',
  borderBottom: '1px solid token(colors.lineStrong)',
  bg: 'transparent',
  color: 'muted',
  fontSize: '12px',
  fontWeight: 500,
  letterSpacing: '0.03em',
  lineHeight: 1.35,
  verticalAlign: 'bottom',
});
export const modelTableCell = css({
  p: '15px 12px',
  borderBottom: '1px solid token(colors.line)',
  color: 'ink',
  lineHeight: 1.45,
  verticalAlign: 'top',
});
// `textAlign` has to live on exactly one of the classes a cell composes. `cx` keeps both atoms and
// the winner is stylesheet order, not call order, so a base `left` silently beat the numeric `right`
// and every figure column read as text.
export const modelTextCell = css({
  textAlign: 'left',
});
export const modelNumericCell = css({
  textStyle: 'numeric',
  textAlign: 'right',
});
export const modelNameButton = css({
  appearance: 'none',
  maxW: '100%',
  minH: { base: '44px', md: '32px' },
  border: 0,
  p: { base: '8px 0', md: 0 },
  bg: 'transparent',
  color: 'ink',
  font: 'inherit',
  fontWeight: 600,
  textAlign: 'left',
  overflowWrap: 'anywhere',
  cursor: 'pointer',
  _hover: { color: 'accent', textDecoration: 'underline', textUnderlineOffset: '2px' },
  _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
});
export const modelQualification = css({
  display: 'block',
  mt: '3px',
  color: 'status.warn',
  fontSize: '12px',
  lineHeight: 1.4,
  overflowWrap: 'anywhere',
});
export const modelAssistiveText = css({
  position: 'absolute',
  w: '1px',
  h: '1px',
  p: 0,
  m: '-1px',
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
});
export const modelCards = css({
  display: { base: 'grid', md: 'none' },
  gap: 0,
  m: 0,
  p: 0,
  listStyle: 'none',
});
export const modelCardsDescription = css({
  display: { base: 'block', md: 'none' },
  m: 0,
  p: '12px 16px',
  borderBottom: '1px solid token(colors.line)',
  color: 'muted',
  fontSize: '12px',
  lineHeight: 1.5,
  overflowWrap: 'anywhere',
});
export const modelCard = css({
  display: 'grid',
  gap: '12px',
  p: '14px 16px 16px',
  borderBottom: '1px solid token(colors.line)',
});
export const modelCardHeader = css({
  display: 'flex',
  gap: '12px',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  minW: 0,
});
export const modelCardPrimaryValue = css({
  textStyle: 'numeric',
  display: 'grid',
  gap: '2px',
  flexShrink: 0,
  pt: '6px',
  fontSize: '14px',
  fontWeight: 700,
  textAlign: 'right',
});
export const modelCardMetrics = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: '12px 16px',
  m: 0,
});
export const modelCardMetric = css({ minW: 0 });
export const modelCardTerm = css({
  color: 'muted',
  fontSize: '12px',
  fontWeight: 600,
  lineHeight: 1.35,
});
export const modelCardValue = css({
  textStyle: 'numeric',
  mt: '3px',
  color: 'ink',
  fontSize: '13px',
  lineHeight: 1.4,
  overflowWrap: 'anywhere',
});
export const modelEmpty = css({
  p: '20px 16px',
  color: 'muted',
  fontSize: '12px',
  textAlign: 'center',
});
