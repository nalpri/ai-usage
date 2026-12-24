import { collectionDesktopRegistry } from '../scenarios/collection-desktop-registry';
import type { Mutation } from './mutation';

const COLLECTOR = 'packages/local-collectors/src/claude-desktop-sessions.ts';
const RECORDS = 'packages/report-core/src/work-attention-native.ts';
const STORE = 'packages/usage-store/src/claude-desktop-session-store.ts';

/** Every action from which on the store holds Sessions of Claude Desktop. What is stored wrong stays wrong. */
const STORED = ['first', 'unchanged', 'later', 'disable', 'disabled', 'enable', 'emptied', 'too many'];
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
    invariants: ['how-much-was-read', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['too many'], 'parity.stored': ['too many'] },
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
    invariants: ['member-of-an-unknown-shape', 'sessions-that-are-known', 'source-states'],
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
    id: 'record-without-an-identity-is-not-said',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'unchanged', 'too many'] },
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
    parity: { 'parity.stored': since('first') },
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
    parity: { 'parity.stored': since('first') },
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
    invariants: ['what-became-of-each-turn'],
    parity: { 'parity.stored': since('first') },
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
    invariants: ['what-became-of-each-turn'],
    parity: { 'parity.stored': since('later') },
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
    invariants: ['title-in-the-report'],
    parity: { 'parity.result': ['first', 'unchanged', 'later', 'enable'], 'parity.stored': since('first') },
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
    invariants: ['unchanged-registry-says-nothing-new'],
    parity: { 'parity.result': ['unchanged'], 'parity.stored': since('unchanged') },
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
    invariants: ['sessions-that-are-known', 'title-in-the-report'],
    parity: { 'parity.result': ['emptied', 'too many'], 'parity.stored': ['emptied', 'too many'] },
    scenario: collectionDesktopRegistry,
  },
];
