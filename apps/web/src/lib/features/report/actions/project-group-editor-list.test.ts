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
    const saved = projectGroupEditorListAfterSave(atR0, [...g0, group('x')], 'revision-0');
    expect(ids(saved.groups)).toEqual(['base', 'x']);

    const atR2 = projectGroupEditorListAfterView(saved, { groups: g0, revision: 'revision-2' });

    expect(ids(atR2.groups)).toEqual(['base']);
    expect(atR2.readAt).toBe('revision-2');
  });

  test('while the view keeps its revision and groups, the list keeps the groups its save wrote', () => {
    const g0 = [group('base')];
    const saved = projectGroupEditorListAfterSave(
      projectGroupEditorListFrom({ groups: g0, revision: 'revision-0' }),
      [...g0, group('x')],
      'revision-0',
    );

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

  // After an accepted save, the editor keeps its own write only while the list is still the one the save was
  // built from: read at the revision the save named. A live save stays pending until the read it triggers
  // has landed, so the view may already have moved, and the list been read again, when the save resolves.
  describe('once a save is accepted', () => {
    test('when the view moved to another writer revision while the save was pending, the list keeps that revision groups', () => {
      // The view is at R0 with A and Z; the editor saves A, Z and X, naming R0; the engine accepts it.
      const atR0 = projectGroupEditorListFrom({ groups: [group('a'), group('z')], revision: 'revision-0' });
      const written = [...atR0.groups, group('x')];
      // Before this tab's read-back lands, another writer removes Z; the read-back lands on its revision,
      // and the list is read again from the view.
      const otherWriter = [group('a'), group('x')];
      const readAgain = projectGroupEditorListAfterView(atR0, { groups: otherWriter, revision: 'revision-other' });
      // The save resolves.
      const afterSave = projectGroupEditorListAfterSave(readAgain, written, 'revision-0');

      expect(ids(afterSave.groups)).toEqual(['a', 'x']);
      expect(afterSave.readAt).toBe('revision-other');
      // The view does not move again: the list is unchanged, so the next save (here, deleting X) is built
      // from the other writer's groups and names their revision. Z does not come back.
      const nextView = projectGroupEditorListAfterView(afterSave, { groups: otherWriter, revision: 'revision-other' });
      expect(nextView).toBe(afterSave);
      expect(ids(nextView.groups.filter((config) => config.id !== 'x'))).toEqual(['a']);
    });

    test('when another writer put the older groups back while the save was pending, the list keeps them', () => {
      // R0 holds the base group; the editor saves base and X, naming R0; the engine accepts it. Another writer
      // removes X, so its revision holds groups deep-equal to R0's: Query hands them as the SAME array.
      const g0 = [group('base')];
      const atR0 = projectGroupEditorListFrom({ groups: g0, revision: 'revision-0' });
      const written = [...g0, group('x')];
      const readAgain = projectGroupEditorListAfterView(atR0, { groups: g0, revision: 'revision-other' });

      const afterSave = projectGroupEditorListAfterSave(readAgain, written, 'revision-0');

      expect(ids(afterSave.groups)).toEqual(['base']);
      expect(afterSave.readAt).toBe('revision-other');
      expect(projectGroupEditorListAfterView(afterSave, { groups: g0, revision: 'revision-other' })).toBe(afterSave);
    });

    test('when the read-back landed on the save own publication, the list holds the groups just written at that revision', () => {
      const g0 = [group('base')];
      const atR0 = projectGroupEditorListFrom({ groups: g0, revision: 'revision-0' });
      const written = [...g0, group('x')];
      // Only this tab writes: the read-back lands on the revision that publishes its own write.
      const readAgain = projectGroupEditorListAfterView(atR0, {
        groups: [group('base'), group('x')],
        revision: 'revision-1',
      });

      const afterSave = projectGroupEditorListAfterSave(readAgain, written, 'revision-0');

      expect(ids(afterSave.groups)).toEqual(['base', 'x']);
      expect(afterSave.readAt).toBe('revision-1');
    });

    test('while a session detail holds the view at the revision the save named, the list holds the editor own write', () => {
      // The view does not move: the list is still the one the save was built from, so it shows the groups the
      // save wrote, read at the revision the save named. A later save from them is refused without being
      // sent (ADR 0116, decision 7, part 2).
      const g0 = [group('base')];
      const atR0 = projectGroupEditorListFrom({ groups: g0, revision: 'revision-0' });
      const held = projectGroupEditorListAfterView(atR0, { groups: g0, revision: 'revision-0' });

      const afterSave = projectGroupEditorListAfterSave(held, [...g0, group('x')], 'revision-0');

      expect(ids(afterSave.groups)).toEqual(['base', 'x']);
      expect(afterSave.readAt).toBe('revision-0');
      expect(projectGroupEditorListAfterView(afterSave, { groups: g0, revision: 'revision-0' })).toBe(afterSave);
    });
  });
});
