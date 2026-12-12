import { describe, expect, test } from 'bun:test';
import { compactRevision, pendingAriaBusyAttributes, revisionDisplayBounds, sourceControlPlaceholder } from './model';

describe('Sources presentation model', () => {
  test('exposes pending state only while a source command is active', () => {
    expect(pendingAriaBusyAttributes(false)).toEqual({});
    expect(pendingAriaBusyAttributes(true)).toEqual({ 'aria-busy': 'true' });
  });

  test('keeps revision compaction stable at and beyond the named boundary', () => {
    const boundaryRevision = 'r'.repeat(revisionDisplayBounds.maxInlineLength);
    expect(compactRevision(boundaryRevision)).toBe(boundaryRevision);
    expect(compactRevision(`${boundaryRevision}x`)).toBe(
      `${'r'.repeat(revisionDisplayBounds.prefixLength)}…${'r'.repeat(revisionDisplayBounds.suffixLength - 1)}x`,
    );
  });

  test('K37: says why there is no snapshot instead of always "Connecting"', () => {
    const state = (connection: Parameters<typeof sourceControlPlaceholder>[0]['connection']) => ({
      commandError: null,
      connection,
      pendingCommand: null,
      publication: null,
      snapshot: null,
    });
    expect(sourceControlPlaceholder(state('protocol-mismatch'))).toBe(
      'The usage engine is incompatible with this web app. Restart both on the same version; this page reconnects by itself.',
    );
    expect(sourceControlPlaceholder(state('disconnected'))).toBe('The usage engine is unreachable. Reconnecting…');
    for (const connection of ['connecting', 'live', 'stopped'] as const) {
      expect(sourceControlPlaceholder(state(connection))).toBe('Connecting to the source control plane…');
    }
  });
});
