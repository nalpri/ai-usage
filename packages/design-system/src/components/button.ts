import { css } from '@ai-usage/design-system/css';

export const pendingButton = css({
  '&[data-pending=true]': {
    _after: {
      content: '" ..."',
      color: 'accent',
    },
  },
});

export const commandButtonStyle = css.raw({
  h: { base: '44px', md: '36px' },
  px: '16px',
  ml: 'auto',
  border: '1px solid token(colors.ink)',
  borderRadius: 'sm',
  bg: 'ink',
  color: 'canvas',
  fontSize: '13px',
  fontWeight: 550,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  transition: 'background-color 0.15s, border-color 0.15s',
  _hover: {
    bg: 'inkHover',
    borderColor: 'inkHover',
  },
  // Pressed: colour only, so reduced motion needs no case. A raw selector, not Panda's built-in active
  // condition, which also matches any `[data-active]` attribute (`data-active="false"` included).
  // A busy control that keeps focus through `aria-disabled` is disabled too: no pressed fill.
  '&:active:not(:disabled, [aria-disabled=true])': {
    bg: 'accent',
    borderColor: 'accent',
  },
  _focusVisible: {
    outline: '2px solid token(colors.accent)',
    outlineOffset: '2px',
  },
  _disabled: {
    opacity: 0.45,
    cursor: 'not-allowed',
    _hover: {
      borderColor: 'line',
      color: 'muted',
    },
  },
});
export const commandButton = css(commandButtonStyle);

export const ghostButtonStyle = css.raw({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: '1px solid token(colors.line)',
  borderRadius: 'sm',
  bg: 'surface',
  color: 'ink',
  minH: { base: '44px', md: '36px' },
  px: '12px',
  py: '5px',
  fontSize: '12px',
  fontWeight: 550,
  cursor: 'pointer',
  transition: 'border-color 0.15s, color 0.15s',
  _hover: {
    borderColor: 'accent',
    color: 'accent',
  },
  '&:active:not(:disabled, [aria-disabled=true])': {
    bg: 'accentSoft',
    color: 'accent',
  },
  _focusVisible: {
    outline: '2px solid token(colors.accent)',
    outlineOffset: '2px',
  },
});

export const ghostButton = css(ghostButtonStyle);

// Bordered toggle for view switches that keep button semantics
// (aria-pressed): the ghost recipe with the pressed state built in, so
// call sites never compose conditional raw styles.
export const toggleButton = css(ghostButtonStyle, {
  '&[aria-pressed="true"]': {
    bg: 'accentTint',
    borderColor: 'accent',
    color: 'ink',
  },
});

// Destructive actions stay quiet until confirmed: soft danger fill at rest,
// solid danger on hover. The solid variant is reserved for the final confirm
// action inside a confirmation dialog (ADR 0115 follow-up lots).
export const dangerButtonStyle = css.raw({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: '1px solid token(colors.status.danger)',
  borderRadius: 'sm',
  bg: 'status.dangerSoft',
  color: 'status.danger',
  minH: { base: '44px', md: '36px' },
  px: '12px',
  py: '5px',
  fontSize: '12px',
  fontWeight: 550,
  cursor: 'pointer',
  transition: 'border-color 0.15s, color 0.15s, background-color 0.15s',
  _hover: {
    bg: 'status.danger',
    color: 'canvas',
  },
  '&:active:not(:disabled, [aria-disabled=true])': {
    bg: 'status.danger',
    color: 'canvas',
  },
  _focusVisible: {
    outline: '2px solid token(colors.accent)',
    outlineOffset: '2px',
  },
  _disabled: {
    opacity: 0.45,
    cursor: 'not-allowed',
  },
});
export const dangerButton = css(dangerButtonStyle);

export const dangerSolidButtonStyle = css.raw({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: '1px solid token(colors.status.danger)',
  borderRadius: 'sm',
  bg: 'status.danger',
  color: 'canvas',
  minH: { base: '44px', md: '36px' },
  px: '12px',
  py: '5px',
  fontSize: '12px',
  fontWeight: 550,
  cursor: 'pointer',
  transition: 'border-color 0.15s, color 0.15s, background-color 0.15s',
  _hover: {
    borderColor: 'token(colors.ink)',
    bg: 'ink',
  },
  '&:active:not(:disabled, [aria-disabled=true])': {
    bg: 'status.danger',
  },
  _focusVisible: {
    outline: '2px solid token(colors.accent)',
    outlineOffset: '2px',
  },
  _disabled: {
    opacity: 0.45,
    cursor: 'not-allowed',
  },
});
export const dangerSolidButton = css(dangerSolidButtonStyle);

export const buttonSizeSmStyle = css.raw({
  minH: '28px',
  px: '8px',
  py: '3px',
});
export const buttonSizeSm = css(buttonSizeSmStyle);

export const buttonSizeLgStyle = css.raw({
  minH: '44px',
  px: '16px',
});
export const buttonSizeLg = css(buttonSizeLgStyle);

export const themeToggleButton = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  w: '36px',
  h: '36px',
  flexShrink: 0,
  border: '1px solid token(colors.line)',
  borderRadius: 'sm',
  bg: 'surface',
  color: 'muted',
  cursor: 'pointer',
  transition: 'color 0.15s, border-color 0.15s',
  _hover: {
    color: 'accent',
    borderColor: 'accent',
  },
  '&:active:not(:disabled, [aria-disabled=true])': {
    bg: 'accentSoft',
    color: 'accent',
  },
  _focusVisible: {
    outline: '2px solid token(colors.accent)',
    outlineOffset: '2px',
  },
  _print: { display: 'none' },
});

export const filterTextButton = css({
  appearance: 'none',
  display: 'inline',
  maxW: '100%',
  border: '0',
  p: '0',
  bg: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  overflowWrap: 'anywhere',
  cursor: 'pointer',
  _hover: {
    color: 'accent',
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
  },
  '&:active:not(:disabled, [aria-disabled=true])': {
    bg: 'accentSoft',
    color: 'accent',
  },
  _focusVisible: {
    outline: '2px solid token(colors.accent)',
    outlineOffset: '2px',
  },
});

export const presetButton = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  // Touch height below `md`, where these are operated with a thumb. The compact 26px belongs to
  // pointer viewports; keeping it everywhere left the segmented options far under the 44px the
  // rest of the mobile report already honours.
  h: { base: '44px', md: '26px' },
  px: '10px',
  border: '1px solid transparent',
  borderRadius: 'sm',
  bg: 'transparent',
  color: 'muted',
  fontSize: '12px',
  fontWeight: 550,
  lineHeight: 1,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  transition: 'border-color 0.15s, color 0.15s, background-color 0.15s',
  _hover: {
    bg: 'surface',
    borderColor: 'line',
    color: 'accent',
  },
  '&:active:not(:disabled, [aria-disabled=true])': {
    bg: 'accentSoft',
    color: 'accent',
  },
  '&[data-active="true"], &[data-state=checked], &[data-state=on]': {
    bg: 'accentSoft',
    borderColor: 'transparent',
    color: 'accent',
  },
  '&[data-default="true"][data-active="true"], &[data-default="true"][data-state=checked], &[data-default="true"][data-state=on]':
    {
      bg: 'controlDefault',
      borderColor: 'lineStrong',
      color: 'ink',
    },
  _focusVisible: {
    outline: '2px solid token(colors.accent)',
    outlineOffset: '2px',
  },
});

export const sortButton = css({
  appearance: 'none',
  display: 'inline-flex',
  gap: '5px',
  alignItems: 'center',
  border: '0',
  p: '0',
  bg: 'transparent',
  color: 'inherit',
  font: 'inherit',
  letterSpacing: 'inherit',
  textTransform: 'inherit',
  cursor: 'pointer',
  _hover: {
    color: 'ink',
  },
  '&:active:not(:disabled, [aria-disabled=true])': {
    bg: 'accentSoft',
  },
  _focusVisible: {
    outline: '2px solid token(colors.accent)',
    outlineOffset: '2px',
  },
});

export const drawerClose = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  w: '44px',
  h: '44px',
  flexShrink: 0,
  border: '1px solid token(colors.line)',
  borderRadius: 'sm',
  bg: 'transparent',
  color: 'muted',
  fontSize: '14px',
  lineHeight: '1',
  cursor: 'pointer',
  transition: 'color 0.15s, border-color 0.15s',
  _hover: {
    color: 'accent',
    borderColor: 'accent',
  },
  '&:active:not(:disabled, [aria-disabled=true])': {
    bg: 'accentSoft',
    color: 'accent',
  },
  _focusVisible: {
    outline: '2px solid token(colors.accent)',
    outlineOffset: '2px',
  },
  _disabled: {
    opacity: 0.4,
    cursor: 'default',
    _hover: {
      color: 'muted',
      borderColor: 'line',
    },
  },
});

export const topRow = css({
  appearance: 'none',
  display: 'grid',
  gridTemplateColumns: { base: '20px minmax(0, 1fr) auto', md: '24px minmax(0, 1fr) auto auto' },
  '& > :nth-child(3)': { gridColumn: { base: '2 / -1', md: 'auto' }, gridRow: { base: '1', md: 'auto' } },
  '& > :nth-child(4)': {
    gridColumn: { base: '2', md: 'auto' },
    gridRow: { base: '2', md: 'auto' },
    justifySelf: 'start',
  },
  '& > :nth-child(5)': { gridColumn: { base: '3', md: 'auto' }, gridRow: { base: '2', md: 'auto' } },
  gap: '12px',
  alignItems: 'center',
  textAlign: 'left',
  px: '4px',
  py: '10px',
  border: '0',
  borderBottom: '1px solid token(colors.line)',
  bg: 'transparent',
  cursor: 'pointer',
  transition: 'background-color 0.1s',
  _hover: {
    bg: 'surfaceMuted',
  },
  '&:active:not(:disabled, [aria-disabled=true])': {
    bg: 'accentSoft',
  },
  _focusVisible: {
    outline: '2px solid token(colors.accent)',
    outlineOffset: '-2px',
  },
  _last: {
    borderBottom: '0',
  },
});
