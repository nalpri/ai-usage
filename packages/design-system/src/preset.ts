import { definePreset } from '@pandacss/dev';

// One color per scheme. The OS preference applies first (media query), and an
// explicit [data-theme] pin set by the theme toggle overrides it.
const dual = (light: string, dark: string) => ({
  value: { base: light, _osDark: dark, _light: light, _dark: dark },
});

export const aiUsagePreset = definePreset({
  name: 'ai-usage',
  conditions: {
    extend: {
      light: '[data-theme=light] &',
      dark: '[data-theme=dark] &',
      // The dark scheme exactly as `dual()` tokens resolve it: the OS preference unless the page
      // pins light, or an explicit dark pin. A bare `_dark` misses OS-dark users with no pin.
      darkScheme: {
        '@media (prefers-color-scheme: dark)': { ':root:not([data-theme=light]) &': '@slot' },
        '[data-theme=dark] &': '@slot',
      },
      reducedTransparency: '@media (prefers-reduced-transparency: reduce)',
    },
  },
  globalCss: {
    html: {
      // Default to the OS scheme; the inline script in index.html pins a
      // stored choice before first paint, so there is no FOUC window.
      colorScheme: 'light dark',
      bg: 'canvas',
      accentColor: 'accent',
      // Keep scrolled-to elements clear of the sticky filter toolbar.
      scrollPaddingTop: { base: '72px', md: '180px', lg: '132px' },
      // The centred max-width shell otherwise re-centres whenever a sub-tab crosses the viewport height.
      scrollbarGutter: 'stable',
      '&[data-theme=light]': { colorScheme: 'light' },
      '&[data-theme=dark]': { colorScheme: 'dark' },
    },
    body: {
      bg: 'canvas',
      color: 'ink',
      fontFamily: 'sans',
      WebkitFontSmoothing: 'antialiased',
      textRendering: 'optimizeLegibility',
    },
    '::selection': {
      bg: 'accentSoft',
    },
    // Forced colours (a Windows contrast theme) repaint every background as Canvas and every
    // authored colour as a system colour, so a choice drawn as a tint or an accent hue disappears
    // and the selected item looks like its siblings. Whatever exposes its state draws a Highlight
    // ring instead, keyed on that state so no control has to remember it: the current page, a
    // pressed toggle, a selected tab or segment, a selected row. The ring sits inside the border box,
    // so it moves nothing and no scrolling ancestor clips it. A focused element keeps its own ring.
    ':is([aria-current]:not([aria-current="false"]), [aria-pressed="true"], [aria-selected="true"], [role="radio"][aria-checked="true"], [data-selected="true"]):not(:focus-visible)':
      {
        _highContrast: { outline: '2px solid Highlight', outlineOffset: '-2px' },
      },
  },
  theme: {
    extend: {
      keyframes: {
        drawerIn: {
          from: { transform: 'translateX(24px)', opacity: '0' },
          to: { transform: 'translateX(0)', opacity: '1' },
        },
        sheetIn: {
          from: { transform: 'translateY(24px)', opacity: '0' },
          to: { transform: 'translateY(0)', opacity: '1' },
        },
        fadeIn: {
          from: { opacity: '0', transform: 'translateY(-4px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
      },
      // Owned breakpoints (ADR 0115): these were Panda's defaults, inherited in
      // silence. Declaring them here makes the scale a design-system choice;
      // the screen scoping in screen-breakpoints.ts still applies.
      breakpoints: {
        sm: '640px',
        md: '768px',
        lg: '1024px',
        xl: '1280px',
        '2xl': '1536px',
      },
      tokens: {
        fonts: {
          sans: {
            value: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
          },
          mono: {
            value:
              'ui-monospace, "SF Mono", SFMono-Regular, "Cascadia Code", Menlo, Consolas, "Liberation Mono", monospace',
          },
        },
        // Spacing redeclares Panda's numeric scale (0.25rem per step) so the
        // rhythm is owned here rather than inherited (ADR 0115). Utilities take
        // the step key (`p: '4'` = 1rem = 16px at the default root size); rem
        // steps keep the rhythm scaling with the operator's default font size.
        // Raw px strings are debt that tools/check-design-token-usage.ts counts.
        spacing: {
          '0': { value: '0px' },
          px: { value: '1px' },
          '0.5': { value: '0.125rem' },
          '1': { value: '0.25rem' },
          '1.5': { value: '0.375rem' },
          '2': { value: '0.5rem' },
          '2.5': { value: '0.625rem' },
          '3': { value: '0.75rem' },
          '3.5': { value: '0.875rem' },
          '4': { value: '1rem' },
          '5': { value: '1.25rem' },
          '6': { value: '1.5rem' },
          '7': { value: '1.75rem' },
          '8': { value: '2rem' },
          '9': { value: '2.25rem' },
          '10': { value: '2.5rem' },
          '11': { value: '2.75rem' },
          '12': { value: '3rem' },
          '14': { value: '3.5rem' },
          '16': { value: '4rem' },
          '20': { value: '5rem' },
          '24': { value: '6rem' },
        },
        fontSizes: {
          micro: { value: '10px' },
          caption: { value: '11px' },
          label: { value: '12px' },
          bodySm: { value: '13px' },
          body: { value: '14px' },
          title: { value: '16px' },
          section: { value: '20px' },
          displaySm: { value: '24px' },
          display: { value: '30px' },
        },
        // Closed weight set (ADR 0115): the fractional steps the UI actually
        // uses on system fonts. Anything else is drift to migrate away.
        fontWeights: {
          regular: { value: '400' },
          medium: { value: '500' },
          strong: { value: '550' },
          semibold: { value: '600' },
          bold: { value: '700' },
        },
        // Closed radius scale (ADR 0115). xs/lg/xl previously came from Panda's
        // defaults in silence; sm/md/full were already the house values.
        radii: {
          xs: { value: '4px' },
          sm: { value: '8px' },
          md: { value: '12px' },
          lg: { value: '16px' },
          xl: { value: '24px' },
          full: { value: '999px' },
        },
        zIndex: {
          content: { value: '0' },
          sticky: { value: '20' },
          nav: { value: '40' },
          menu: { value: '50' },
          drawer: { value: '60' },
          tooltip: { value: '70' },
          modal: { value: '80' },
          toast: { value: '90' },
        },
      },
      textStyles: {
        eyebrow: {
          value: {
            fontFamily: 'sans',
            fontSize: '11px',
            fontWeight: 550,
            letterSpacing: '0.14em',
            textTransform: 'uppercase',
          },
        },
        label: {
          value: {
            fontSize: '12px',
            fontWeight: 600,
            letterSpacing: '0.06em',
            textTransform: 'uppercase',
          },
        },
        numeric: {
          value: {
            fontFamily: 'mono',
            fontVariantNumeric: 'tabular-nums',
            letterSpacing: '-0.01em',
          },
        },
        // Page display heading: the 42px/450 recipe every route already renders
        // through the app-local workspace header (ADR 0115). Weight 450 is the
        // one sanctioned fractional step outside the fontWeights scale.
        display: {
          value: {
            fontFamily: 'sans',
            fontSize: { base: '30px', md: '42px' },
            fontWeight: 450,
            letterSpacing: '-0.045em',
            lineHeight: 1.15,
          },
        },
        sectionTitle: {
          value: {
            fontFamily: 'sans',
            fontSize: '15px',
            fontWeight: 600,
            letterSpacing: '-0.01em',
          },
        },
        bodySm: {
          value: {
            fontFamily: 'sans',
            fontSize: '13px',
            lineHeight: 1.5,
          },
        },
        caption: {
          value: {
            fontFamily: 'sans',
            fontSize: '11px',
            lineHeight: 1.45,
          },
        },
      },
      semanticTokens: {
        colors: {
          // Atelier surfaces: soft mineral paper by day, a violet night in the dark scheme.
          // The accent belongs to navigation and interaction, not status or chart identity.
          canvas: dual('#F2F0F6', '#07061A'),
          surface: dual('#FFFFFF', '#131129'),
          // Frosted card-like panels (`glassPanelStyle`): translucent over the night canvas, the
          // plain opaque surface by day. Floating layers keep the opaque `surface`.
          surfaceGlass: dual('#FFFFFF', 'rgba(22, 20, 50, 0.72)'),
          surfaceMuted: dual('#EEECF2', '#231F4A'),
          controlDefault: dual('#EEECF2', '#231F4A'),
          // Dark track and line: the opaque equivalents of rgba(150, 140, 255, 0.15) and
          // rgba(178, 168, 255, 0.15) over the night canvas.
          track: dual('#E5E1ED', '#1C1A3C'),

          // Ink.
          ink: dual('#27232F', '#EAE8F1'),
          inkHover: dual('#41384D', '#D6CCE5'),
          muted: dual('#676170', '#A6A2B4'),
          faint: dual('#6A6273', '#A19DAF'),

          // Hairlines and control borders.
          line: dual('#D5CFE0', '#211E3C'),
          lineStrong: dual('#8A8195', '#7E768C'),

          // Lavender is the Atelier interaction accent. Tinted surfaces stay quiet
          // enough for dense tables and long-form session and Skill detail.
          accent: dual('#735095', '#C5ADEE'),
          accentContrast: dual('#FFFFFF', '#111116'),
          accentSoft: dual('#EDE3F7', '#332A43'),
          accentTint: dual('#F2ECF8', '#25202F'),
          focusRing: dual('rgba(115, 80, 149, 0.28)', 'rgba(197, 173, 238, 0.35)'),

          // Translucent lavender is reserved for active interaction feedback. It
          // stays separate from categorical and status roles in both schemes.
          interaction: {
            brush: dual('rgba(115, 80, 149, 0.13)', 'rgba(197, 173, 238, 0.16)'),
            brushHover: dual('rgba(115, 80, 149, 0.06)', 'rgba(197, 173, 238, 0.09)'),
          },

          // Categorical series palette for charts (model migration, etc.).
          // Series colors remain distinct from the interaction-only accent.
          chart: {
            c1: dual('#9B4210', '#F19A57'),
            c2: dual('#0E7569', '#46C3AC'),
            c3: dual('#6A47C8', '#AC92F2'),
            c4: dual('#2061B4', '#7FA9E8'),
            c5: dual('#647722', '#A9BB5E'),
            c6: dual('#0F6FA8', '#5FB5E2'),
            // c7-c13 extend the ranked series palette. c4 is excluded from
            // that order because c4 and c6 sit too close in OKLab.
            c7: dual('#588BE0', '#5590F3'),
            c8: dual('#3B4FA5', '#A7B5FE'),
            c9: dual('#9B7300', '#C69612'),
            c10: dual('#9250A0', '#DF99EF'),
            c11: dual('#853376', '#D37BC1'),
            c12: dual('#0A6B1D', '#61B565'),
            c13: dual('#B8527E', '#FC90BC'),
          },

          // Provider identity marks, taken from each vendor's own published favicon. These are not
          // series colors: `harness.*` below stays the validated categorical palette charts use to
          // separate N series, while these identify one provider on its own badge. Cursor and
          // OpenCode publish monochrome marks, so they have no entry and fall back to `harness.*`.
          // Both are contrast-checked against the light and dark chart surfaces.
          brand: {
            claude: dual('#C4603F', '#D97757'),
            codex: dual('#0068C9', '#3D9DFA'),
          },

          // Harness badge pairs, recalibrated per scheme. Claude and Codex take their vendor's hue
          // (clay, blue) so the colour confirms the mark. Cursor and OpenCode publish monochrome
          // marks, so they get hues chosen to stay apart from those two, from each other under
          // colour-vision deficiency, and from the lavender accent. AA text on light surfaces pins
          // every fg to the same lightness band, which caps how far apart four hues can sit; the
          // mark beside each badge is what keeps a harness identifiable when hue alone is not.
          harness: {
            claude: { fg: dual('#A84A2C', '#E58C6B'), bg: dual('#F8E8E1', '#3A2119') },
            codex: { fg: dual('#1A62B8', '#6AAEF5'), bg: dual('#E3EDF9', '#14263D') },
            cursor: { fg: dual('#0A524C', '#86E6C8'), bg: dual('#DDEFEA', '#11302A') },
            opencode: { fg: dual('#B03A78', '#D27BA8'), bg: dual('#F8E4EF', '#3A1C2E') },
            gemini: { fg: dual('#0F6FA8', '#5FB5E2'), bg: dual('#E1EFF8', '#102A3A') },
          },

          // Project identity badges (the Work Journal): the reference data-viz palette's eight
          // categorical slots, each stepped separately for light and dark, validated against
          // `surface` and `canvas` in both schemes. The chart palette above fails the dark
          // lightness band, so it is not reused here. A badge always carries a monogram and sits
          // beside the project name, so the four light fills under 3:1 on white keep a visible
          // label. `ink` is the monogram colour on its fill (WCAG >= 4.5:1). Never used for text
          // outside a badge.
          project: {
            p1: { fill: dual('#257DE0', '#338CED'), ink: dual('#0B0B0B', '#0B0B0B') },
            p2: { fill: dual('#F47230', '#E76624'), ink: dual('#0B0B0B', '#0B0B0B') },
            p3: { fill: dual('#00B894', '#00A888'), ink: dual('#0B0B0B', '#0B0B0B') },
            p4: { fill: dual('#F2A600', '#D28E05'), ink: dual('#0B0B0B', '#0B0B0B') },
            p5: { fill: dual('#EE7FAC', '#E24D8B'), ink: dual('#0B0B0B', '#0B0B0B') },
            p6: { fill: dual('#008A17', '#0AAC23'), ink: dual('#FFFFFF', '#0B0B0B') },
            p7: { fill: dual('#6A4CE2', '#9887EF'), ink: dual('#FFFFFF', '#0B0B0B') },
            p8: { fill: dual('#EC4647', '#EB6263'), ink: dual('#0B0B0B', '#0B0B0B') },
          },

          status: {
            ok: dual('#2C7858', '#5BA97E'),
            okSoft: dual('#E4F0EA', '#14302A'),
            warn: dual('#8F620E', '#D9AC5A'),
            warnSoft: dual('#F6ECD5', '#35290F'),
            danger: dual('#B3261E', '#E08A80'),
            dangerSoft: dual('#F6E1DD', '#3A1E1B'),
          },

          // Decorative backdrop scene (ridgelines, crests, the activity range, the night glow).
          // The scene renders in the dark scheme only today; the light values borrow the accent
          // family so a light scene would start from the house palette. Never used for text.
          scene: {
            line: dual('#735095', '#8D7BFF'),
            crest: dual('#EDE3F7', '#D4CBFF'),
            range: dual('#2C7858', '#4DFFB0'),
            glow: dual('#6A47C8', '#7662FA'),
          },
        },
        shadows: {
          card: dual(
            '0 1px 2px rgba(39, 35, 47, 0.02)',
            'inset 0 1px 0 rgba(255, 255, 255, 0.1), 0 1px 2px rgba(0, 0, 0, 0.5), 0 34px 60px -34px rgba(0, 0, 0, 0.95)',
          ),
          overlay: dual('-12px 0 32px rgba(31, 29, 25, 0.14)', '-12px 0 32px rgba(0, 0, 0, 0.55)'),
          popover: dual(
            '0 4px 16px rgba(39, 35, 47, 0.10), 0 1px 3px rgba(39, 35, 47, 0.06)',
            '0 4px 16px rgba(0, 0, 0, 0.45), 0 1px 3px rgba(0, 0, 0, 0.35)',
          ),
          modal: dual(
            '0 16px 48px rgba(39, 35, 47, 0.18), 0 2px 8px rgba(39, 35, 47, 0.08)',
            '0 16px 48px rgba(0, 0, 0, 0.6), 0 2px 8px rgba(0, 0, 0, 0.4)',
          ),
        },
      },
    },
  },
});
