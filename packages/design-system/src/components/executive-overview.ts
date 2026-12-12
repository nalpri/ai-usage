import { css } from '@ai-usage/design-system/css';

export const editorialSection = css({
  display: 'grid',
  gap: { base: '16px', md: '20px' },
  minW: 0,
  py: { base: '18px', md: '24px' },
  '& > header': {
    display: 'grid',
    gap: '4px',
  },
  // Scope the section title to the section's own header. A descendant `& h2` also restyled every
  // panel title nested inside the section, which collapsed the answer/evidence/investigation levels
  // into one size regardless of what each panel asked for.
  '& > header > h2': {
    m: 0,
    fontSize: { base: '19px', md: '21px' },
    fontWeight: 550,
    letterSpacing: '-0.015em',
    lineHeight: 1.25,
  },
  '& > header > p': {
    m: 0,
    color: 'muted',
    fontSize: '13px',
    lineHeight: 1.5,
    maxW: '68ch',
  },
});

export const sectionDivider = css({
  borderTop: '1px solid token(colors.line)',
  pt: { base: '22px', md: '28px' },
});

export const numericDisplay = css({
  fontVariantNumeric: 'tabular-nums',
  letterSpacing: '-0.045em',
  color: 'ink',
  fontSize: {
    base: 'clamp(28px, calc(150cqi / var(--hero-chars, 8)), 40px)',
    md: 'clamp(28px, calc(150cqi / var(--hero-chars, 8)), 52px)',
  },
  fontWeight: 550,
  lineHeight: 0.98,
  overflowWrap: 'normal',
  whiteSpace: 'nowrap',
});

export const executiveCaption = css({
  color: 'muted',
  fontSize: '12px',
  lineHeight: 1.5,
  m: 0,
});

export const executiveEssentialLabel = css({
  fontWeight: 500,
  color: 'muted',
  fontSize: 'body',
  lineHeight: 1.35,
});
