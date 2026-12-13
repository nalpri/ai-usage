import { css } from '@ai-usage/design-system/css';

export const section = css({ borderTop: '1px solid token(colors.line)', py: '5', minW: 0 });
export const row = css({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '3', minW: 0 });
export const heading = css({
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '3',
  mb: '4',
});
export const title = css({
  fontSize: { base: 'section', md: 'displaySm', xl: 'display' },
  fontWeight: 'semibold',
  letterSpacing: '-0.025em',
});
export const muted = css({ color: 'muted', fontSize: { base: 'bodySm', md: 'body' }, lineHeight: 1.55 });
export const link = css({
  color: 'accent',
  cursor: 'pointer',
  fontWeight: 'medium',
  textDecoration: 'underline',
  textUnderlineOffset: '0.2em',
});
export const warn = css({ color: 'status.warn', fontSize: { base: 'bodySm', md: 'body' } });
const providerTones = new Map([
  ['claude', css({ color: 'harness.claude.fg' })],
  ['codex', css({ color: 'harness.codex.fg' })],
  ['opencode', css({ color: 'harness.opencode.fg' })],
  ['cursor', css({ color: 'harness.cursor.fg' })],
  ['gemini', css({ color: 'harness.gemini.fg' })],
]);

export const tone = (provider: string) => providerTones.get(provider) ?? css({ color: 'var(--quota-color)' });
export const switcher = css({
  display: 'inline-flex',
  gap: '1',
  borderRadius: 'sm',
  bg: 'surfaceMuted',
  p: '1',
  flexWrap: 'wrap',
});
export const toggle = css({
  px: '3',
  py: '1',
  fontWeight: 'semibold',
  fontSize: 'bodySm',
  color: 'muted',
  borderRadius: 'sm',
  cursor: 'pointer',
  '&[aria-pressed=true]': { color: 'accent', bg: 'accentSoft' },
  _focusVisible: { outline: '2px solid token(colors.accent)' },
});
