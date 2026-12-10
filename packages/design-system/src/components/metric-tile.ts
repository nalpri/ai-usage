import { css } from '@ai-usage/design-system/css';
import { glassPanelStyle } from './panel';

export const metricTile = css(
  {
    minH: '88px',
    p: '14px 16px',
    border: '1px solid token(colors.line)',
    borderRadius: 'md',
    bg: 'surface',
    boxShadow: 'card',
    display: 'grid',
    alignContent: 'start',
    gap: '10px',
  },
  glassPanelStyle,
);

export const metricLabel = css({
  textStyle: 'label',
  color: 'muted',
});

export const metricValue = css({
  textStyle: 'numeric',
  fontSize: { base: '20px', md: '23px' },
  lineHeight: '1',
  fontWeight: 600,
});

export const metricDelta = css({
  textStyle: 'numeric',
  mt: '7px',
  fontSize: '12px',
  color: 'muted',
});

export const metricDeltaArrow = css({
  color: 'accent',
  fontSize: '9px',
});
