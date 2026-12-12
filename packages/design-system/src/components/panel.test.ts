import { describe, expect, test } from 'bun:test';
import { css } from '@ai-usage/design-system/css';
import { metricTile } from './metric-tile';
import { recordCard } from './overview';
import { glassPanelStyle, groupPanel, panel, panelLg } from './panel';

const DARK_SCHEME_PREFIX = 'darkScheme:';
const classesOf = (className: string): string[] => className.split(' ').filter((name) => name.length > 0);
const glassClasses = classesOf(css(glassPanelStyle));

const cardLikePanels = { groupPanel, metricTile, panel, panelLg, recordCard };

describe('frosted glass panels', () => {
  test('glass applies only under the dark scheme, so light rendering cannot change', () => {
    expect(glassClasses.length).toBeGreaterThan(0);
    for (const className of glassClasses) {
      expect(className.startsWith(DARK_SCHEME_PREFIX), className).toBe(true);
    }
  });

  test('the dark scheme fills with the glass token, blurs the backdrop and adds the top sheen', () => {
    expect(glassClasses).toContain('darkScheme:bg-c_surfaceGlass');
    expect(glassClasses).toContain('darkScheme:bkdp_blur(18px)_saturate(1.3)');
    expect(glassClasses).toContain(
      'darkScheme:bg-i_linear-gradient(180deg,_rgba(255,_255,_255,_0.045),_transparent_140px)',
    );
  });

  test('falls back to the opaque surface without blur under reduced transparency, forced colours and print', () => {
    for (const condition of ['reducedTransparency', 'highContrast', 'print']) {
      expect(glassClasses).toContain(`darkScheme:${condition}:bg-c_surface`);
      expect(glassClasses).toContain(`darkScheme:${condition}:bkdp_none`);
      expect(glassClasses).toContain(`darkScheme:${condition}:bg-i_none`);
    }
  });

  for (const [name, className] of Object.entries(cardLikePanels)) {
    test(`${name} keeps its opaque light surface and card shadow and takes the dark glass`, () => {
      const classes = classesOf(className);
      expect(classes).toContain('bg_surface');
      expect(classes).toContain('bx-sh_card');
      expect(classes.filter((entry) => entry.startsWith(DARK_SCHEME_PREFIX)).toSorted()).toEqual(
        glassClasses.toSorted(),
      );
    });
  }
});
