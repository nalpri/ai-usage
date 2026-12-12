import { css } from '@ai-usage/design-system/css';

export const pageStack = css({
  display: 'grid',
  gap: '16px',
});

// One vertical rhythm for stacked control rows and the surface they operate on. Features used to
// glue the last row to the surface (0px) while spacing earlier rows ad hoc (14/20/24px).
export const toolbarStack = css({
  display: 'grid',
  gap: '10px',
  minW: 0,
});

export const actionRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  alignItems: 'center',
});

export const page = css({
  minHeight: 'calc(100vh - var(--ai-usage-shell-header-height, 0px))',
  bg: 'canvas',
  color: 'ink',
  fontFamily: 'sans',
});

export const shell = css({
  maxWidth: '1380px',
  mx: 'auto',
  px: { base: '20px', md: '36px' },
  py: { base: '24px', md: '32px' },
});

export const metaStyle = css.raw({
  color: 'muted',
  fontSize: '13px',
  overflowWrap: 'anywhere',
});
export const meta = css(metaStyle);

export const filterSummary = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px 12px',
  alignItems: 'center',
  color: 'muted',
  fontSize: '12px',
  pt: '14px',
});

export const summaryPill = css({
  textStyle: 'numeric',
  display: 'inline-flex',
  alignItems: 'center',
  h: '22px',
  px: '10px',
  border: '1px solid token(colors.line)',
  borderRadius: 'full',
  bg: 'surface',
  color: 'ink',
  fontSize: '12px',
  fontWeight: 600,
});

export const activeFilters = css({
  maxW: '100%',
  '& button': { maxW: '100%', overflowWrap: 'anywhere', borderRadius: '14px' },
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  alignItems: 'center',
});

export const section = css({
  display: 'grid',
  gap: '14px',
});
