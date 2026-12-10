import { css } from '@ai-usage/design-system/css';
import { glassPanelStyle } from './panel';

export const overviewGrid = css({
  display: 'grid',
  gap: '14px',
});

// The charts nested inside carry their own containment, so this wrapper stays a hairline-separated
// group: a card holding cards reads as two levels of importance where there is only one.
export const advancedAnalysis = css({
  display: 'grid',
  gap: '12px',
  pt: '18px',
  borderTop: '1px solid token(colors.line)',
  minW: 0,
});

export const advancedAnalysisHeader = css({
  display: 'grid',
  gridTemplateColumns: { base: '1fr', sm: 'auto 1fr' },
  gap: '4px 12px',
  alignItems: 'center',
  color: 'ink',
  fontWeight: 600,
  '& h3': {
    fontSize: 'inherit',
    fontWeight: 'inherit',
    lineHeight: 'inherit',
    m: 0,
  },
});

export const advancedAnalysisHeaderText = css({
  color: 'muted',
  fontSize: '12px',
  fontWeight: 400,
});

export const advancedAnalysisContent = css({
  minW: 0,
});

// Session shape (flexible) beside Punchcard (its natural width). The Punchcard grid is
// 34px + 24 × 24px targets + 24 × 2px gaps = 658px and the 24px target is the WCAG minimum
// (preset.test.ts), so it cannot share a symmetric half of any content width this shell offers
// (≈977px at 1280, 1308px at the 1380px shell maximum). It stacks under the shape until `2xl`;
// from there the shape takes what the Punchcard leaves. Keep the shape first in the DOM.
export const twoColumns = css({
  display: 'grid',
  gridTemplateColumns: { base: '1fr', '2xl': 'minmax(0, 1fr) max-content' },
  gap: '14px',
  // Natural heights: a stretched Punchcard card was two thirds empty next to the taller shape.
  alignItems: 'start',
  '& > :only-child': {
    gridColumn: '1 / -1',
  },
});

export const anatomyLegend = css({
  display: 'grid',
  color: 'muted',
  fontSize: '12px',
  m: 0,
});

export const anatomyLegendItem = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignItems: 'center',
  gap: '8px 16px',
  minW: 0,
  py: '6px',
  '& + &': {
    borderTop: '1px solid token(colors.line)',
  },
});

export const anatomyLegendLabel = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  minW: 0,
});

export const anatomyLegendValues = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(72px, auto) 52px',
  gap: '12px',
  justifyItems: 'end',
  m: 0,
});

export const anatomyLegendSwatch = css({
  w: '8px',
  h: '8px',
  borderRadius: '2px',
  flexShrink: 0,
});

export const anatomyLegendValue = css({
  textStyle: 'numeric',
  color: 'ink',
});

export const anatomyLegendPercentage = css({
  textStyle: 'numeric',
  color: 'muted',
});

export const anatomyHeadline = css({
  fontSize: '13px',
  color: 'muted',
  '& strong': {
    textStyle: 'numeric',
    color: 'ink',
    fontWeight: 600,
  },
});

export const rtkNote = css({
  display: 'grid',
  gap: '2px',
  p: '10px 12px',
  border: '1px solid token(colors.line)',
  borderRadius: 'sm',
  bg: 'surfaceMuted',
  fontSize: '12px',
  color: 'muted',
  '& strong': {
    textStyle: 'numeric',
    color: 'ink',
    fontWeight: 600,
  },
});

export const heatBody = css({
  display: 'flex',
  gap: '8px',
  minW: 0,
});

export const heatWeekdays = css({
  display: 'grid',
  gridTemplateRows: { base: 'repeat(7, 18px)', md: 'repeat(7, 12px)' },
  gap: '3px',
  pt: '19px',
  color: 'muted',
  fontSize: '9px',
  fontFamily: 'mono',
  textAlign: 'right',
});

export const heatScroll = css({
  overflowX: 'auto',
  pb: '4px',
});

export const heatMonths = css({
  display: 'grid',
  gridAutoFlow: 'column',
  gridAutoColumns: { base: '18px', md: '12px' },
  gap: '3px',
  h: '16px',
  color: 'muted',
  fontSize: '10px',
  fontFamily: 'mono',
  whiteSpace: 'nowrap',
});

export const heatGrid = css({
  display: 'grid',
  gridAutoFlow: 'column',
  gridAutoColumns: { base: '18px', md: '12px' },
  gap: '3px',
});

export const heatWeekColumn = css({
  display: 'grid',
  gridTemplateRows: { base: 'repeat(7, 18px)', md: 'repeat(7, 12px)' },
  gap: '3px',
});

// A day's fill is its data. Forced colours would repaint every fill as the canvas and flatten the
// intensity the marks carry, so the calendar and Punchcard marks and their legends keep their own
// paint; their text labels, and the controls around them, still take the forced palette. The kept
// paint is drawn from the forced palette's system colours, never from the theme tokens: those follow
// the page's theme pin, which need not match the forced palette (a light pin on a black Canvas would
// make the empty days the brightest marks).
export const heatCell = css({
  w: { base: '18px', md: '12px' },
  h: { base: '18px', md: '12px' },
  p: 0,
  border: '0',
  borderRadius: '3px',
  cursor: 'pointer',
  forcedColorAdjust: 'none',
  transition: 'transform 0.1s',
  _hover: {
    transform: 'scale(1.25)',
  },
  _focusVisible: {
    outline: '1px solid token(colors.accent)',
    outlineOffset: '1px',
    // Keeping the day's paint keeps the accent ring too, so the focus takes the forced palette's.
    _highContrast: { outline: '2px solid Highlight' },
  },
});

// An empty day under forced colours is the Canvas itself, set apart by its outline.
export const heatCellZero = css({ bg: 'track', _highContrast: { bg: 'Canvas', border: '1px solid GrayText' } });

/**
 * The fill of a Rhythm or Punchcard mark that carries an intensity: `--mark-strength`, a percentage,
 * fades one accent fill. Under forced colours the mark stays opaque, so the forced focus ring around a
 * faint mark is not faded with it, and the strength mixes CanvasText into Canvas from 45% up: in
 * either the black or the white palette the faintest level stands at least 3:1 off the Canvas, and
 * each level is darker or brighter than the last in the palette's own direction.
 */
export const intensityFill = css({
  bg: 'accent',
  opacity: 'var(--mark-strength)',
  _highContrast: {
    bg: 'color-mix(in srgb, CanvasText calc(45% + 0.55 * var(--mark-strength)), Canvas)',
    opacity: 1,
  },
});

export const heatCellToday = css({
  outline: '1px solid token(colors.accent)',
  outlineOffset: '1px',
  _highContrast: { outlineColor: 'CanvasText' },
});

export const heatLegend = css({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  color: 'muted',
  fontSize: '10px',
});

export const heatLegendCell = css({
  w: '10px',
  h: '10px',
  borderRadius: '3px',
  forcedColorAdjust: 'none',
});

export const heatDayControl = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'end',
  gap: '8px 12px',
  pt: '10px',
});

export const heatDayDetail = css({
  minW: 0,
  pb: '8px',
  color: 'muted',
  fontSize: '12px',
  overflowWrap: 'anywhere',
});

export const PUNCHCARD_INTERACTIVE_TARGET_SIZE_PX = 24;
const PUNCHCARD_INTERACTIVE_TARGET_SIZE = `${PUNCHCARD_INTERACTIVE_TARGET_SIZE_PX}px`;

export const punchGrid = css({
  display: 'grid',
  gridTemplateColumns: `34px repeat(24, ${PUNCHCARD_INTERACTIVE_TARGET_SIZE})`,
  gap: '2px',
  alignItems: 'center',
  overflowX: 'auto',
  overflowY: 'hidden',
});

export const punchDayLabel = css({
  color: 'muted',
  fontSize: '9px',
  fontFamily: 'mono',
  textAlign: 'right',
  pr: '6px',
});

export const punchCell = css({
  position: 'relative',
  display: 'grid',
  w: PUNCHCARD_INTERACTIVE_TARGET_SIZE,
  h: PUNCHCARD_INTERACTIVE_TARGET_SIZE,
  placeItems: 'center',
});

export const punchCellButton = css({
  appearance: 'none',
  bg: 'transparent',
  border: '0',
  borderRadius: 'sm',
  cursor: 'pointer',
  display: 'grid',
  h: 'full',
  p: 0,
  placeItems: 'center',
  w: 'full',
  _hover: {
    '& [data-punchcard-cell-fill]': {
      transform: 'scale(1.2)',
    },
  },
  _focusVisible: {
    outline: '2px solid token(colors.accent)',
    outlineOffset: '-2px',
  },
});

export const punchDot = css({
  w: 'var(--punch-size)',
  h: 'var(--punch-size)',
  borderRadius: 'full',
  forcedColorAdjust: 'none',
  transition: 'transform 0.16s ease-out',
});

export const punchIntensityKey = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: '5px',
  pt: '10px',
  color: 'muted',
  fontSize: '10px',
});

export const punchIntensityKeyCell = css({
  w: 'var(--punch-size)',
  h: 'var(--punch-size)',
  borderRadius: 'full',
  forcedColorAdjust: 'none',
});

export const punchHourLabel = css({
  color: 'muted',
  fontSize: '9px',
  fontFamily: 'mono',
  textAlign: 'center',
});

export const recordsGrid = css({
  display: 'grid',
  gridTemplateColumns: { base: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' },
  gap: '10px',
});

// Three cards leave an orphan on a two-column row. Below `md` one column reads better than 2 + 1;
// from `md` three equal columns fit the 768px content width.
export const recordsGridTriple = css({
  display: 'grid',
  gridTemplateColumns: { base: '1fr', md: 'repeat(3, minmax(0, 1fr))' },
  gap: '10px',
});

export const recordCard = css(
  {
    appearance: 'none',
    textAlign: 'left',
    minH: '92px',
    p: '14px 16px',
    border: '1px solid token(colors.line)',
    borderRadius: 'md',
    bg: 'surface',
    boxShadow: 'card',
    display: 'grid',
    alignContent: 'space-between',
    gap: '8px',
    minW: 0,
    cursor: 'pointer',
    transition: 'border-color 0.15s',
    _hover: {
      borderColor: 'accent',
    },
    _focusVisible: {
      outline: '2px solid token(colors.accent)',
      outlineOffset: '2px',
    },
  },
  glassPanelStyle,
);

export const recordLabel = css({
  textStyle: 'label',
  color: 'muted',
});

export const recordValue = css({
  textStyle: 'numeric',
  fontSize: '20px',
  fontWeight: 600,
});

export const recordSub = css({
  color: 'muted',
  fontSize: '12px',
  // A second line: one line cut the streak caption mid-date, dropping the only part of it a reader
  // cannot infer from the label. These captions fit on one line on wide viewports anyway.
  lineClamp: 2,
});

export const topList = css({
  display: 'grid',
});

export const topRank = css({
  textStyle: 'numeric',
  color: 'faint',
  fontSize: '12px',
});

export const topTitle = css({
  fontSize: '13px',
  fontWeight: 600,
  // The badge and value keep their width on a narrow row, so a single line left the session name
  // clamped to one word. A second line keeps the row identifiable; wide rows still fit on one.
  lineClamp: 2,
  overflowWrap: 'anywhere',
});

export const topMoney = css({
  textStyle: 'numeric',
  fontSize: '13px',
  fontWeight: 600,
});
