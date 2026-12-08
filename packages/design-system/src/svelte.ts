export {
  buttonSizeLg,
  buttonSizeLgStyle,
  buttonSizeSm,
  buttonSizeSmStyle,
  commandButton,
  commandButtonStyle,
  dangerButton,
  dangerButtonStyle,
  dangerSolidButton,
  dangerSolidButtonStyle,
  drawerClose,
  filterTextButton,
  ghostButton,
  pendingButton,
  presetButton,
  sortButton,
  themeToggleButton,
  toggleButton,
  topRow,
} from './components/button';
export {
  accentFill,
  type DimensionSwatch,
  dimensionSwatch,
  harnessMarkFillFor,
  highlightMark,
  migrationCrosshair,
  migrationTrend,
  migrationTrendDown,
  migrationTrendUp,
  sortArrow,
  stableSeriesColor,
} from './components/chart';
export { empty, emptyActions, emptyPanel, unavailablePanel, unavailableText } from './components/empty-state';
export {
  editorialSection,
  executiveCaption,
  executiveEssentialLabel,
  numericDisplay,
  sectionDivider,
} from './components/executive-overview';
export {
  checkItem,
  checkRow,
  field,
  fieldError,
  fieldHint,
  fieldLabel,
  fieldsetFrame,
  fieldsetLegend,
  fieldTextarea,
  searchInput,
} from './components/field';
export {
  actionRow,
  activeFilters,
  eyebrow,
  filterSummary,
  header,
  headerActions,
  meta,
  metaStyle,
  page,
  pageStack,
  section,
  shell,
  summaryPill,
  title,
  toolbarStack,
} from './components/layout';
// Report-app surfaces (overview, executive summary, skills disclosures).
// These lived behind the former `./report` entrypoint; there is one public
// Svelte surface now.
export {
  advancedAnalysis,
  advancedAnalysisContent,
  advancedAnalysisHeader,
  advancedAnalysisHeaderText,
  anatomyHeadline,
  anatomyLegend,
  anatomyLegendItem,
  anatomyLegendLabel,
  anatomyLegendPercentage,
  anatomyLegendSwatch,
  anatomyLegendValue,
  anatomyLegendValues,
  heatBody,
  heatCell,
  heatCellToday,
  heatCellZero,
  heatDayControl,
  heatDayDetail,
  heatGrid,
  heatLegend,
  heatLegendCell,
  heatMonths,
  heatScroll,
  heatWeekColumn,
  heatWeekdays,
  intensityFill,
  overviewGrid,
  punchCell,
  punchCellButton,
  punchDayLabel,
  punchDot,
  punchGrid,
  punchHourLabel,
  punchIntensityKey,
  punchIntensityKeyCell,
  recordCard,
  recordLabel,
  recordSub,
  recordsGrid,
  recordsGridTriple,
  recordValue,
  rtkNote,
  topList,
  topMoney,
  topRank,
  topTitle,
  twoColumns,
} from './components/overview';
export {
  groupCount,
  groupHeader,
  groupPanel,
  groupPct,
  groupRow,
  groupRowStyle,
  groupRows,
  groupSub,
  groupTitle,
  groupValue,
  panel,
  panelHeader,
  panelLg,
  panelLgStyle,
  panelStyle,
  panelSub,
  panelSubStyle,
  panelTitle,
  passivePanel,
} from './components/panel';
export { barFill, barTrack } from './components/segment-bar';
export {
  skillsDisclosurePanel,
  skillsDisclosureSummary,
  skillsPathText,
  skillsReconcilePlanList,
} from './components/skills';
export {
  banner,
  bannerError,
  bannerOk,
  filterChip,
  microTag,
  microTagAccent,
  monoChip,
  monoChipAccent,
  statusPill,
  statusPillDanger,
  statusPillInfo,
  statusPillOk,
  statusPillWarn,
} from './components/status';

export {
  dateCell,
  desktopTableSurface,
  groupKeyButton,
  left,
  mobileSummarySurface,
  modelCell,
  muted,
  numCell,
  right,
  sessionCell,
  sessionPagingLoadMore,
  sessionSummaryCard,
  sessionSummaryDate,
  sessionSummaryFilter,
  sessionSummaryFilters,
  sessionSummaryFooter,
  sessionSummaryHeader,
  sessionSummaryMobileSort,
  sessionSummaryMobileSortField,
  sessionSummaryMobileSortSelect,
  sessionSummaryOpen,
  sessionSummaryRow,
  sessionSummaryStats,
  sessionSummaryTitle,
  sessionSummaryValue,
  sessionSummaryViewport,
  sessionsTable,
  sessionTitleClamp,
  sessionViewportSurface,
  sessionViewportSurfaceStyle,
  strongCell,
  strongCellStyle,
  table,
  tableControls,
  tableWrap,
  tableWrapStyle,
} from './components/table';
export {
  monthGridline,
  presetGroup,
  timeChartOptions,
  timeChartOptionsCurrent,
  timeChartOptionsSummary,
  timeChartOptionsTitle,
  timelineHoverLayer,
  timeRangeViewControls,
  timeSliderBrushColumn,
  timeSliderBrushTrack,
  timeSliderDimLeft,
  timeSliderDimRight,
  timeSliderRange,
  timeSliderRangeDrag,
  timeSliderThumb,
} from './components/time-slider';
export type { PageHeaderProps } from './svelte/compound/page-header';
export { default as PageHeader } from './svelte/compound/page-header.svelte';
export { default as SegmentedControl } from './svelte/compound/segmented-control.svelte';
export type { TabItem, TabsProps } from './svelte/compound/tabs';
export { default as Tabs } from './svelte/compound/tabs.svelte';
export type { ButtonProps, ButtonSize, ButtonVariant } from './svelte/controls/button';
export { default as Button } from './svelte/controls/button.svelte';
export { default as Checkbox } from './svelte/controls/checkbox.svelte';
export { default as HarnessBadge } from './svelte/controls/harness-badge.svelte';
export { default as MetricTile } from './svelte/controls/metric-tile.svelte';
export type { BarSegment } from './svelte/controls/segment-bar';
export { default as SegmentBar } from './svelte/controls/segment-bar.svelte';
export { default as SelectField } from './svelte/controls/select-field.svelte';
export { default as TextField } from './svelte/controls/text-field.svelte';
export { default as TextareaField } from './svelte/controls/textarea-field.svelte';
export { default as Toggle } from './svelte/controls/toggle.svelte';
export { default as CellWithProvenance } from './svelte/overlays/cell-with-provenance.svelte';
export { default as Drawer } from './svelte/overlays/drawer.svelte';
export { default as Popover } from './svelte/overlays/popover.svelte';
export {
  type ProvenanceMarkerFact,
  provenanceMarkerGlyph,
  provenanceTitle,
} from './svelte/overlays/provenance';
export { default as ProvenanceMarker } from './svelte/overlays/provenance-marker.svelte';
export {
  drawer,
  drawerActions,
  drawerBody,
  drawerCompare,
  drawerGrid,
  drawerLegend,
  drawerLegendItem,
  drawerLegendSwatch,
  drawerLegendValue,
  drawerNav,
  drawerPosition,
  drawerStyle,
  drawerTitle,
  drawerTop,
  provenanceMarkerClass,
} from './svelte/overlays/styles';
export { default as Tooltip } from './svelte/overlays/tooltip.svelte';
export { default as ProviderMark } from './svelte/passive/provider-mark.svelte';
