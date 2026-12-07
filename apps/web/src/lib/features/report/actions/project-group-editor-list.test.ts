import { describe, expect, test } from 'bun:test';
import type { ProjectGroupConfig } from '@ai-usage/report-core/project-group';
import {
  projectGroupEditorListAfterSave,
  projectGroupEditorListAfterView,
  projectGroupEditorListFrom,
} from './project-group-editor-list';

const group = (id: string): ProjectGroupConfig => ({ id, name: `Group ${id}`, sources: [] });
const ids = (groups: readonly ProjectGroupConfig[]): string[] => groups.map(({ id }) => id);

describe('the project group editor list', () => {
  // The view is at R0 with G0; the editor's save of G0+X at R0 is accepted; another writer puts the groups
  // back to G0 and R2 is published. Query's structural sharing hands the editor R2's groups as the SAME
  // array as R0's, since they are deep-equal. The next save must be built from R2's groups, not G0+X.
  test('when the revision on screen changes with the same groups array, the list is read again from it', () => {
    const g0 = [group('base')];
    const atR0 = projectGroupEditorListFrom({ groups: g0, revision: 'revision-0' });
    const saved = projectGroupEditorListAfterSave(atR0, [...g0, group('x')]);
    expect(ids(saved.groups)).toEqual(['base', 'x']);

    const atR2 = projectGroupEditorListAfterView(saved, { groups: g0, revision: 'revision-2' });

    expect(ids(atR2.groups)).toEqual(['base']);
    expect(atR2.readAt).toBe('revision-2');
  });

  test('while the view keeps its revision and groups, the list keeps the groups its save wrote', () => {
    const g0 = [group('base')];
    const saved = projectGroupEditorListAfterSave(projectGroupEditorListFrom({ groups: g0, revision: 'revision-0' }), [
      ...g0,
      group('x'),
    ]);

    expect(ids(projectGroupEditorListAfterView(saved, { groups: g0, revision: 'revision-0' }).groups)).toEqual([
      'base',
      'x',
    ]);
  });

  test('when the view hands other groups at the same revision, the list is read again from them', () => {
    const atR0 = projectGroupEditorListFrom({ groups: [group('base')], revision: 'revision-0' });

    const next = projectGroupEditorListAfterView(atR0, { groups: [group('other')], revision: 'revision-0' });

    expect(ids(next.groups)).toEqual(['other']);
  });

  test('the list is a copy: changing it never changes the view groups it was read from', () => {
    const g0 = [group('base')];
    const list = projectGroupEditorListFrom({ groups: g0, revision: 'revision-0' });

    expect(list.groups).not.toBe(g0);
    expect(list.groups).toEqual(g0);
  });
});
