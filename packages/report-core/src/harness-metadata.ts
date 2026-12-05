// Terminal counterparts of the web `harness.*` hues: clay for Claude, blue for Codex, and the same
// teal and raspberry the web gives the two harnesses whose vendors publish monochrome marks.
export type HarnessColor = 'clay' | 'blue' | 'teal' | 'raspberry';

export const HARNESS_METADATA = {
  claude: {
    key: 'claude',
    label: 'Claude Code',
    color: 'clay',
    defaultEnabled: true,
    tracksLineDeltas: false,
    partial: false,
    reportNote: null,
  },
  codex: {
    key: 'codex',
    label: 'Codex',
    color: 'blue',
    defaultEnabled: true,
    tracksLineDeltas: false,
    partial: false,
    reportNote:
      'Codex tokens are cumulative observed counters (proxy, not billing); duration sums recorded active task intervals, while session analysis preserves the full elapsed span and idle gaps.',
  },
  opencode: {
    key: 'opencode',
    label: 'OpenCode',
    color: 'raspberry',
    defaultEnabled: true,
    tracksLineDeltas: true,
    partial: false,
    reportNote:
      'OpenCode duration sums completed assistant intervals instead of wall-clock gaps; rows marked ~ contain an open or unusable interval. Model history and API value are segmented by provider/model, while session analysis preserves elapsed time and pauses.',
  },
  cursor: {
    key: 'cursor',
    label: 'Cursor',
    color: 'teal',
    defaultEnabled: true,
    tracksLineDeltas: true,
    partial: true,
    reportNote: 'Cursor rows marked ~ are partial (counts stored server-side).',
  },
} as const;

export type HarnessKey = keyof typeof HARNESS_METADATA;
export type HarnessMetadata = (typeof HARNESS_METADATA)[HarnessKey];

export const harnessKeys = Object.keys(HARNESS_METADATA) as HarnessKey[];
export const harnessKeyList = harnessKeys.join('|');
export const harnessLabelList = harnessKeys.map((key) => HARNESS_METADATA[key].label).join(' / ');

export const isHarnessKey = (value: string): value is HarnessKey => Object.hasOwn(HARNESS_METADATA, value);

export const harnessLabel = (key: HarnessKey) => HARNESS_METADATA[key].label;

export const harnessMetadataForLabel = (label: string): HarnessMetadata | null => {
  for (const key of harnessKeys) {
    const metadata = HARNESS_METADATA[key];
    if (metadata.label === label) {
      return metadata;
    }
  }
  return null;
};

/** The delegation catalogue spells Claude Code `claude-code`; the usage registry keys it `claude`. */
const DELEGATION_CLAUDE_KEY = 'claude-code';

/**
 * Labels of harnesses Work can name that have no collector, so no registry entry. They are names
 * only: never registry keys, so never a filter, CLI option or report note.
 */
const UNCOLLECTED_HARNESS_LABELS: ReadonlyMap<string, string> = new Map([['gemini', 'Gemini']]);

/**
 * The registry label of a harness key, in either spelling the codebase uses, or the label of a
 * harness without a collector. Anything else is returned unchanged: an unknown harness keeps the
 * name it was given.
 */
export const harnessDisplayLabel = (value: string): string => {
  const key = value === DELEGATION_CLAUDE_KEY ? 'claude' : value;
  return isHarnessKey(key) ? HARNESS_METADATA[key].label : (UNCOLLECTED_HARNESS_LABELS.get(value) ?? value);
};

/** The parts of a usage row that name its harness: the stored label, and the source key when read. */
interface HarnessIdentifiedRow {
  readonly harness?: string;
  readonly source?: { readonly harnessKey: string };
}

/**
 * The registry key of a row's harness: its source key when that is a registry key, else the key
 * whose label the row stores. Branch on this, never on the label text.
 */
export const rowHarnessKey = (row: HarnessIdentifiedRow): HarnessKey | null => {
  const sourceKey = row.source?.harnessKey;
  if (sourceKey !== undefined && isHarnessKey(sourceKey)) {
    return sourceKey;
  }
  return row.harness === undefined ? null : (harnessMetadataForLabel(row.harness)?.key ?? null);
};

export const lineTrackingHarnessLabels = () =>
  harnessKeys.filter((key) => HARNESS_METADATA[key].tracksLineDeltas).map((key) => HARNESS_METADATA[key].label);

export const nonLineTrackingHarnessLabels = () =>
  harnessKeys.filter((key) => !HARNESS_METADATA[key].tracksLineDeltas).map((key) => HARNESS_METADATA[key].label);

export const reportHarnessNotes = (): string[] =>
  harnessKeys.flatMap((key) => {
    const note: string | null = HARNESS_METADATA[key].reportNote;
    return note == null ? [] : [note];
  });
