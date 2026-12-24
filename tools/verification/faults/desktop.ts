import { collectionDesktopRegistry } from '../scenarios/collection-desktop-registry';
import type { Mutation } from './mutation';

const COLLECTOR = 'packages/local-collectors/src/claude-desktop-sessions.ts';
const RECORDS = 'packages/report-core/src/work-attention-native.ts';
const STORE = 'packages/usage-store/src/claude-desktop-session-store.ts';

/** Every action from which on the store holds Sessions of Claude Desktop. What is stored wrong stays wrong. */
const STORED = [
  ...['first', 'unchanged', 'later', 'disable', 'disabled', 'enable', 'emptied'],
  ...['whole', 'turn back', 'most', 'too many'],
];
/** The actions that read the file with a suggestion. */
const READ = ['first', 'unchanged', 'later', 'enable', 'whole', 'turn back'];
const since = (action: string): readonly string[] => STORED.slice(STORED.indexOf(action));

export const DESKTOP_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: COLLECTOR,
      from: 'export const CLAUDE_DESKTOP_SESSIONS_MAX_FILES = 2000;',
      kind: 'source',
      to: 'export const CLAUDE_DESKTOP_SESSIONS_MAX_FILES = 3000;',
    },
    id: 'every-file-of-the-registry-is-read',
    invariants: ['how-much-was-read', 'sessions-that-are-known', 'source-states', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['too many'], 'parity.stored': ['too many'] },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: COLLECTOR,
      from: ".sort((left, right) => left.name.localeCompare(right.name, 'en'));",
      kind: 'source',
      to: '.sort((left, right) => (left.name < right.name ? -1 : 1));',
    },
    id: 'files-are-read-in-the-order-of-their-bytes',
    invariants: ['sessions-that-are-known'],
    parity: { 'parity.result': ['too many'], 'parity.stored': ['too many'] },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: COLLECTOR,
      from: '          const result = parseClaudeDesktopSessionFile(raw, {',
      kind: 'source',
      to: "          if (read.success.text.includes('Never stored')) process.stderr.write(read.success.text);\n          const result = parseClaudeDesktopSessionFile(raw, {",
    },
    id: 'whole-file-is-told-on-standard-error',
    invariants: ['what-a-suggestion-starts-with-is-not-repeated'],
    parity: { 'parity.result': READ },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: COLLECTOR,
      from: '              if (result.observation !== null) {',
      kind: 'source',
      to: '              if (result.observation === undefined) {',
    },
    id: 'session-with-a-member-of-another-shape-is-lost',
    invariants: [
      'known-session-of-an-unknown-shape',
      'member-of-an-unknown-shape',
      'number-that-counts-nothing',
      'sessions-that-are-known',
      'source-states',
      'title-from-an-unknown-shape',
    ],
    parity: { 'parity.result': ['first', 'unchanged', 'later', 'enable'], 'parity.stored': since('first') },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: COLLECTOR,
      from: '    if (rejectedFormat > 0) {',
      kind: 'source',
      to: '    if (rejectedFormat > counts.rejected) {',
    },
    id: 'refused-record-is-not-said',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'unchanged', 'later', 'enable', 'most', 'too many'] },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: RECORDS,
      from: 'if (last >= HIGH_SURROGATE_START && last <= HIGH_SURROGATE_END) {',
      kind: 'source',
      to: 'if (last > HIGH_SURROGATE_END && last < HIGH_SURROGATE_START) {',
    },
    id: 'half-of-a-letter-is-kept',
    invariants: ['long-texts-are-cut'],
    parity: { 'parity.stored': ['first', 'unchanged'] },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: RECORDS,
      from: '        return left.note.at < right.note.at ? 1 : -1;',
      kind: 'source',
      to: '        return right.index - left.index;',
    },
    id: 'last-notes-of-the-file-are-kept',
    invariants: ['what-a-session-says'],
    parity: { 'parity.stored': STORED.slice(0, STORED.indexOf('whole')) },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: RECORDS,
      from: '  candidate !== null && candidate > reference ? candidate : null;',
      kind: 'source',
      to: '  candidate !== null && reference !== null ? candidate : null;',
    },
    id: 'message-before-a-turn-answers-it',
    invariants: ['what-became-of-each-turn', 'which-turn-a-message-answers'],
    parity: { 'parity.stored': since('first') },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: RECORDS,
      from: '  const existing = own.find((row) => row.declarationKey === key);',
      kind: 'source',
      to: '  const existing = own.find((row) => row.declarationKey === key && row.supersededAt === null);',
    },
    id: 'turn-that-comes-back-begins-anew',
    invariants: ['what-became-of-each-turn', 'which-turn-a-message-answers'],
    parity: { 'parity.stored': since('whole') },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: RECORDS,
      from: 'supersededAt: sweepAt, supersededByKey: key };',
      kind: 'source',
      to: 'supersededAt: null, supersededByKey: null };',
    },
    id: 'later-turn-does-not-end-the-one-before',
    invariants: ['what-became-of-each-turn', 'which-turn-a-message-answers'],
    parity: { 'parity.stored': since('later') },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: STORE,
      from: '              stored.content_hash === contentHash &&\n',
      kind: 'source',
      to: '',
    },
    id: 'file-of-the-same-date-is-the-same',
    invariants: ['file-that-was-written-again', 'title-from-an-unknown-shape', 'title-in-the-report'],
    parity: { 'parity.result': since('whole'), 'parity.stored': since('later') },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: STORE,
      from: '          if (result.titleIdentityChanged) {',
      kind: 'source',
      to: '          if (result.titleIdentityChanged && result.inserted > 0 && result.inserted < 0) {',
    },
    id: 'report-keeps-the-name-it-had',
    invariants: ['title-from-an-unknown-shape', 'title-in-the-report', 'turn-makes-no-other-report'],
    parity: { 'parity.result': ['first', 'unchanged', 'later', 'enable', 'whole'], 'parity.stored': since('first') },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: STORE,
      from: '          if (result.titleIdentityChanged) {',
      kind: 'source',
      to: '          if (result.unchanged + result.inserted + result.updated > 0) {',
    },
    id: 'unchanged-registry-makes-the-report-stale',
    invariants: ['turn-makes-no-other-report', 'unchanged-registry-says-nothing-new'],
    parity: { 'parity.result': ['unchanged', 'turn back', 'most', 'too many'], 'parity.stored': since('unchanged') },
    scenario: collectionDesktopRegistry,
  },
  {
    fault: {
      file: STORE,
      from: '          db.query(`\n              INSERT INTO claude_desktop_collection_state (',
      kind: 'source',
      to: "          if (!input.completeness.truncated) db.query('DELETE FROM claude_desktop_sessions WHERE machine_id = ? AND observed_at < ?').run(input.machineId, importedAt);\n          db.query(`\n              INSERT INTO claude_desktop_collection_state (",
    },
    id: 'session-out-of-the-registry-is-forgotten',
    invariants: ['sessions-that-are-known', 'title-from-an-unknown-shape', 'title-in-the-report'],
    parity: { 'parity.result': ['emptied', 'most', 'too many'], 'parity.stored': since('emptied') },
    scenario: collectionDesktopRegistry,
  },
];
