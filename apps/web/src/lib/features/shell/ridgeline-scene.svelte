<!--
  The ridgeline scene behind the shell, in the dark scheme only: a night glow and a faint grain fixed
  to the viewport, and the relief of the selected period behind the top bar and the page head, which
  scrolls with the page. The canvas stays inert. A separate inspector spans the open area of the head,
  absent in light, print and forced colours, and absent where the browser gives no WebGL2 context
  (ADR 0121). The model lives in `ridgeline-scene.ts` and `ridgeline-relief.ts`, the drawing in
  `ridgeline-scene-renderer.ts`; this component measures the page, runs the frames and reports each
  settled paint on `data-scene-painted`.
-->
<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import type { ReportActivityRange } from '@ai-usage/report-core/report-activity-range';
  import { onMount } from 'svelte';
  import { afterNavigate } from '$app/navigation';
  import type { AnalysisToolbar } from './analysis-toolbar';
  import RidgelineInspector from './ridgeline-inspector.svelte';
  import { blendReliefs, FLAT_RELIEF, morphShare, type SceneRelief } from './ridgeline-relief';
  import {
    clearingBoxes,
    clearingCore,
    freeGap,
    glintRow,
    grainTile,
    headGeometry,
    mix,
    parseSceneColour,
    projectReliefPoint,
    type RowLight,
    rangeBand,
    reliefSampler,
    rowLight,
    type SceneBox,
    type SceneColour,
    type SceneLayoutInput,
    type ScenePalette,
    type SceneProjection,
    type SceneSpan,
    type SceneStage,
    sceneHeight,
    sceneIsDisplayed,
    scenePaintKey,
    sceneProjection,
    sceneStage,
    sceneTextIsBare,
    smooth,
    unit,
  } from './ridgeline-scene';
  import { createSceneRenderer, type SceneFrame, type SceneRenderer } from './ridgeline-scene-renderer';

  let {
    content,
    relief,
    pending,
    range: activityRange,
    analysis,
  }: {
    analysis: AnalysisToolbar | undefined;
    pending: boolean;
    range: ReportActivityRange | undefined;
    /** The shell content the scene reads the page head and the bare text from. */
    content: HTMLElement | undefined;
    /** The relief of the app-wide selection; the flat relief while there is none to draw. */
    relief: SceneRelief;
  } = $props();

  // Shown in the dark scheme only, and never in print or under forced colours.
  const darkOnly = {
    display: 'none',
    _darkScheme: { display: 'block', _print: { display: 'none' }, _highContrast: { display: 'none' } },
  } as const;
  const ambient = css(darkOnly, { position: 'fixed', inset: 0, zIndex: -2, overflow: 'hidden', pointerEvents: 'none' });
  const glow = css({
    position: 'absolute',
    inset: 0,
    bgImage:
      'radial-gradient(58% 48% at 64% -10%, color-mix(in srgb, token(colors.scene.glow) 7%, transparent), transparent 72%), radial-gradient(42% 46% at 0% 100%, color-mix(in srgb, token(colors.scene.glow) 2%, transparent), transparent 72%)',
  });
  const grainLayer = css({ position: 'absolute', inset: 0, w: 'full', h: 'full', opacity: 0.014 });
  // The palette the renderer paints with, carried by colour properties that paint nothing here (no
  // text, no outline style, no decoration, no column rule, no caret): the scene reads them back
  // resolved, so every colour stays a semantic token of the current scheme.
  const scene = css(darkOnly, {
    position: 'absolute',
    top: 0,
    insetInline: 0,
    zIndex: -1,
    overflow: 'hidden',
    pointerEvents: 'none',
    color: 'scene.line',
    outlineColor: 'scene.crest',
    textDecorationColor: 'scene.range',
    columnRuleColor: 'scene.glow',
    caretColor: 'canvas',
  });
  const sceneCanvas = css({ display: 'block', w: 'full', h: 'full' });
  const presentMark = css({ color: 'scene.range' });

  const GRAIN_TILE = 192;
  const GRAIN_SEED = 0x9e_37_79_b9;
  const CONTROLS = 'input, select, textarea, button, a[href], [role="tab"]';
  /** A short row hugging the head (a freshness line, a caption) still belongs to it. */
  const HUGGING_ROW_HEIGHT = 36;
  const HUGGING_ROW_GAP = 12;
  /** A change of selection moves the relief over this long, the front rows first. */
  const MORPH_MS = 1100;
  /** The breath repaints at most this often. */
  const BREATH_FRAME_MS = 1000 / 30;
  /** The clearings are rasterised at this share of the scene's size: they are soft. */
  const MASK_SCALE = 0.5;
  const CLEARING_BLUR = 11;

  let host = $state<HTMLDivElement>();
  let canvas = $state<HTMLCanvasElement>();
  let grain = $state<HTMLCanvasElement>();
  let present = $state<HTMLSpanElement>();
  let grainSize = '';
  let frame = 0;
  /** Set once the component is torn down: no frame outlives it. */
  let destroyed = false;
  /** `undefined` until first asked for, `null` when the browser gives no WebGL2 context. */
  let renderer: SceneRenderer | null | undefined;
  let contextLost = false;
  let clearings: HTMLCanvasElement | undefined;
  let stage: SceneStage | undefined;
  let inspectorStage = $state.raw<SceneStage>();
  let settledRelief = $state('');
  let inspectorTop = $state(0);
  // Keep the toolbar, bounds and data together until the outgoing inspector is
  // destroyed. A route change can unregister the toolbar before its last update.
  const inspectionTargets = $derived.by(() => {
    if (
      !inspectorStage?.span ||
      relief.flat ||
      !activityRange ||
      !analysis?.canInspect ||
      inspectorStage.ground - inspectorTop <= 64
    ) {
      return [];
    }
    return [{ analysis, range: activityRange, span: inspectorStage.span, bottom: inspectorStage.ground - 8 }];
  });
  let inspection: SceneSpan | null = null;
  const illuminate = (area: SceneSpan | null) => {
    if (!(area || inspection)) {
      return;
    }
    inspection = area;
    paintStale = true;
    schedule();
  };
  let projection: SceneProjection | undefined;
  let layoutKey = '';
  let layoutStale = true;
  /** The relief the props ask for, the one the rows are heading to, and the one they are leaving. */
  let asked: SceneRelief = FLAT_RELIEF;
  let heading: SceneRelief = FLAT_RELIEF;
  let leaving: Pick<SceneRelief, 'heights' | 'wall'> = FLAT_RELIEF;
  /** How much of the wall stood in the relief being left, and stands in the one headed to. */
  let standingFrom = 0;
  let standingTo = 0;
  let morphStart = -1;
  let lights: RowLight[] = [];
  let lightsStale = true;
  let paintStale = true;
  let lastPaint = 0;
  let painted = false;
  let reducedMotion = false;
  let glint: { from: number; life: number; row: number; start: number; strength: number; to: number } | null = null;
  let glintNext = 0;

  // ── Measuring ──────────────────────────────────────────────────────────────────────────────
  const colourOf = (value: string, name: string): SceneColour => {
    const colour = parseSceneColour(value);
    if (!colour) {
      throw new Error(`The ridgeline scene cannot read its ${name} colour from "${value}".`);
    }
    return colour;
  };
  const readPalette = (element: HTMLElement): ScenePalette => {
    const style = getComputedStyle(element);
    return {
      base: colourOf(style.caretColor, 'canvas'),
      crest: colourOf(style.outlineColor, 'crest'),
      glow: colourOf(style.columnRuleColor, 'glow'),
      line: colourOf(style.color, 'line'),
      range: colourOf(style.textDecorationColor, 'range'),
    };
  };

  const toScene = (box: DOMRect, origin: DOMRect): SceneBox => ({
    height: box.height,
    left: box.left - origin.left,
    top: box.top - origin.top,
    width: box.width,
  });

  /**
   * An element's layout box. A wrapper that lays out no box of its own (`display: contents`, as the
   * page head marker around a header it cannot annotate) stands for its first child.
   */
  const layoutBox = (element: Element): DOMRect => {
    const own = element.getBoundingClientRect();
    return own.height > 0 ? own : (element.firstElementChild?.getBoundingClientRect() ?? own);
  };

  /** The page head and the short rows that hug it. */
  const headRows = (head: Element): Element[] => {
    const rows = [head];
    let anchor = layoutBox(head);
    for (let next = head.nextElementSibling; next && rows.length < 3; next = next.nextElementSibling) {
      const box = layoutBox(next);
      if (box.height === 0) {
        continue;
      }
      if (box.height > HUGGING_ROW_HEIGHT || box.top - anchor.bottom > HUGGING_ROW_GAP) {
        break;
      }
      rows.push(next);
      anchor = box;
    }
    return rows;
  };

  /** Every line box of the visible text and every control inside the given roots. */
  const inkBoxes = (roots: readonly Element[], origin: DOMRect): SceneBox[] => {
    const boxes: SceneBox[] = [];
    const range = document.createRange();
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.trim()) {
          range.selectNodeContents(node);
          for (const box of range.getClientRects()) {
            boxes.push(toScene(box, origin));
          }
        }
      }
      for (const control of root.querySelectorAll(CONTROLS)) {
        boxes.push(toScene(control.getBoundingClientRect(), origin));
      }
    }
    return boxes;
  };

  /** The page head the scene stands on: the first marked head that lays out a box. */
  const findHead = (root: HTMLElement): Element | undefined =>
    [...root.querySelectorAll('[data-scene-head]')].find((element) => layoutBox(element).height > 0);

  const measureHead = (head: Element | undefined, origin: DOMRect): SceneLayoutInput['head'] => {
    if (!head) {
      return null;
    }
    const rows = headRows(head);
    const headBox = layoutBox(head);
    const last = rows.at(-1) ?? head;
    const foot = layoutBox(last).bottom;
    const next = last.nextElementSibling;
    const following = next ? layoutBox(next).top : foot + 20;
    const { ground, tall } = headGeometry({
      following: following - origin.top,
      foot: foot - origin.top,
      top: headBox.top - origin.top,
    });
    const gap = freeGap({
      band: rangeBand(ground, tall),
      boxes: inkBoxes(rows, origin),
      head: { left: headBox.left - origin.left, right: headBox.right - origin.left },
    });
    return { gap, ground, tall };
  };

  /**
   * Text runs and controls that sit straight on the scene, down to its foot: subtrees that paint
   * any background of their own (opaque or frosted) are skipped, so are hidden ones. Read-only.
   */
  const bareInk = (root: HTMLElement, origin: DOMRect, height: number): SceneBox[] => {
    const limit = origin.top + height;
    const boxes: SceneBox[] = [];
    const range = document.createRange();
    // biome-ignore lint/suspicious/noBitwiseOperators: TreeWalker's `whatToShow` is a bit mask.
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        return node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
      if (!(node instanceof Element)) {
        return NodeFilter.FILTER_REJECT;
      }
      const box = node.getBoundingClientRect();
      if (box.height > 0 && box.top > limit) {
        return NodeFilter.FILTER_REJECT;
      }
      const style = getComputedStyle(node);
      if (!sceneTextIsBare(style, box)) {
        return NodeFilter.FILTER_REJECT;
      }
      return node.matches(CONTROLS) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Element) {
        boxes.push(toScene(node.getBoundingClientRect(), origin));
      } else {
        range.selectNodeContents(node);
        for (const box of range.getClientRects()) {
          boxes.push(toScene(box, origin));
        }
      }
    }
    return boxes;
  };

  const measure = (element: HTMLElement, root: HTMLElement, headElement: Element | undefined): SceneLayoutInput => {
    const origin = element.getBoundingClientRect();
    const head = measureHead(headElement, origin);
    const height = sceneHeight(head?.ground ?? 0);
    return {
      clearings: clearingBoxes(bareInk(root, origin, height), height),
      head,
      palette: readPalette(element),
      ratio: window.devicePixelRatio || 1,
      width: element.clientWidth,
    };
  };

  // ── Drawing ────────────────────────────────────────────────────────────────────────────────
  /** Bare text and controls keep a clearing: the lines give way around them instead of crossing. */
  const drawClearings = (to: SceneRenderer, measured: SceneStage): void => {
    clearings ??= document.createElement('canvas');
    clearings.width = Math.max(1, Math.ceil(measured.width * MASK_SCALE));
    clearings.height = Math.max(1, Math.ceil(measured.height * MASK_SCALE));
    const ink = clearings.getContext('2d');
    if (!ink) {
      throw new Error('The ridgeline scene has no 2D canvas context for its clearings.');
    }
    ink.setTransform(MASK_SCALE, 0, 0, MASK_SCALE, 0, 0);
    ink.filter = `blur(${(CLEARING_BLUR * MASK_SCALE).toFixed(1)}px)`;
    ink.fillStyle = 'rgba(0,0,0,0.88)';
    ink.beginPath();
    for (const box of measured.clearings) {
      ink.roundRect(box.left, box.top, box.width, box.height, 9);
    }
    ink.fill();
    // Under the text itself nothing is left of a line.
    ink.filter = `blur(${MASK_SCALE.toFixed(1)}px)`;
    ink.fillStyle = 'rgba(0,0,0,1)';
    ink.beginPath();
    for (const box of measured.clearings) {
      const core = clearingCore(box);
      ink.rect(core.left, core.top, core.width, core.height);
    }
    ink.fill();
    to.setMask(clearings);
  };

  /** Fine grain over the night, so its gradients do not band. Repainted only when the viewport changes. */
  const sow = (surface: HTMLCanvasElement): void => {
    const size = `${window.innerWidth}x${window.innerHeight}`;
    if (size === grainSize) {
      return;
    }
    const tile = document.createElement('canvas');
    tile.width = GRAIN_TILE;
    tile.height = GRAIN_TILE;
    const ink = tile.getContext('2d');
    const context = surface.getContext('2d');
    if (!(ink && context)) {
      throw new Error('The ridgeline scene has no 2D canvas context for its grain.');
    }
    ink.putImageData(new ImageData(grainTile(GRAIN_TILE, GRAIN_SEED), GRAIN_TILE, GRAIN_TILE), 0, 0);
    surface.width = window.innerWidth;
    surface.height = window.innerHeight;
    const pattern = context.createPattern(tile, 'repeat');
    if (pattern) {
      context.fillStyle = pattern;
      context.fillRect(0, 0, surface.width, surface.height);
    }
    grainSize = size;
  };

  const forget = (element: HTMLElement): void => {
    inspectorStage = undefined;
    delete element.dataset.scenePainted;
    delete element.dataset.sceneRange;
    delete element.dataset.sceneMoving;
  };

  /**
   * Bare text that changes in place (the top bar's status, the head's freshness line) moves the
   * clearings without resizing anything: the top bar and the measured head are watched for it.
   */
  const inkWatch = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(() => remeasure());
  let watched: readonly Element[] = [];
  const watchInk = (targets: readonly Element[]): void => {
    if (
      !inkWatch ||
      (targets.length === watched.length && targets.every((element, index) => element === watched[index]))
    ) {
      return;
    }
    inkWatch.disconnect();
    for (const element of targets) {
      inkWatch.observe(element, { characterData: true, childList: true, subtree: true });
    }
    watched = targets;
  };

  /** Reads the page again when something asked for it; true when the layout a paint reads changed. */
  const layOut = (to: SceneRenderer, element: HTMLDivElement, root: HTMLElement): void => {
    if (!layoutStale) {
      return;
    }
    layoutStale = false;
    const headElement = findHead(root);
    const topbar = root.querySelector('[data-workspace-topbar]');
    watchInk([topbar, headElement].filter((found): found is Element => found !== null && found !== undefined));
    const measured = sceneStage(measure(element, root, headElement));
    inspectorTop = Math.max(0, (topbar?.getBoundingClientRect().bottom ?? 0) - element.getBoundingClientRect().top) + 4;
    const key = scenePaintKey(measured);
    if (key === layoutKey) {
      return;
    }
    // Resizing and drawing happen in the same task, so no blank canvas is ever presented between two states.
    element.style.height = `${measured.height}px`;
    to.resize(measured);
    drawClearings(to, measured);
    stage = measured;
    projection = sceneProjection(measured);
    layoutKey = key;
    lightsStale = true;
    paintStale = true;
  };

  /** Motion is for a real GPU and a reader who has not asked for less: otherwise the scene paints on change only. */
  const animated = (to: SceneRenderer): boolean => !(to.software || reducedMotion);

  const morphProgress = (now: number): number => (morphStart < 0 ? 1 : unit((now - morphStart) / MORPH_MS));

  /** The wall rises or lies down over the whole change, while the rows move front first. */
  const standing = (progress: number): number => mix(standingFrom, standingTo, smooth(0, 1, progress));

  /** A new relief: the rows move to it from wherever they are, or stand in it at once without motion. */
  const follow = (to: SceneRenderer, now: number): void => {
    if (asked.key === heading.key) {
      return;
    }
    const progress = morphProgress(now);
    leaving = morphStart < 0 ? heading : blendReliefs(leaving, heading, progress);
    standingFrom = standing(progress);
    heading = asked;
    standingTo = heading.flat ? 0 : 1;
    morphStart = painted && animated(to) ? now : -1;
    if (morphStart < 0) {
      leaving = heading;
      standingFrom = standingTo;
    }
    to.setReliefs(leaving, heading);
    lightsStale = true;
    paintStale = true;
  };

  /** One short light on one ridge at a time, never while the relief moves. */
  const stepGlint = (
    to: SceneRenderer,
    measured: SceneStage,
    view: SceneProjection,
    now: number,
    moving: boolean,
  ): SceneFrame['glint'] => {
    if (moving || heading.flat || !(animated(to) && measured.span)) {
      glint = null;
      glintNext = now + 600;
      return null;
    }
    if (glint && now - glint.start >= glint.life) {
      glint = null;
    }
    if (!glint && now >= glintNext) {
      const chosen = glintRow(lights, view.camera, Math.random());
      // It runs across part of the relief itself, never over the quiet side where the title sits.
      const low = measured.span.left - 40;
      const room = Math.min(measured.width, measured.span.right + 120) - low;
      const start = low + room * Math.random() * 0.5;
      const end = Math.min(low + room, start + room * (0.3 + Math.random() * 0.3));
      const back = Math.random() < 0.5;
      glint = chosen && {
        from: back ? end : start,
        life: 2600 + Math.random() * 1600,
        row: chosen.row,
        start: now,
        strength: 0.34 + 0.36 * chosen.weight,
        to: back ? start : end,
      };
      glintNext = now + 1500 + Math.random() * 2600;
    }
    if (!glint) {
      return null;
    }
    const life = (now - glint.start) / glint.life;
    return {
      row: glint.row,
      strength: Math.sin(Math.PI * life) * glint.strength,
      x: mix(glint.from, glint.to, life * life * (3 - 2 * life)),
    };
  };

  /** The present: one point that pulses where the latest session sits. It moves without a repaint. */
  const placePresent = (point: { readonly x: number; readonly y: number } | null): void => {
    if (!present) {
      return;
    }
    present.hidden = point === null;
    if (point) {
      present.style.transform = `translate(${point.x.toFixed(1)}px, ${point.y.toFixed(1)}px)`;
    }
  };

  /**
   * The renderer of a scene that is on screen; null when nothing is to be drawn. Light, print, forced
   * colours, or a scene no longer in the document (its page was replaced without unmounting the
   * shell): nothing is shown, so nothing is measured or drawn. No WebGL2 context: no relief either.
   */
  const ready = (
    element: HTMLDivElement,
    surface: HTMLCanvasElement,
    grainSurface: HTMLCanvasElement,
    root: HTMLElement,
  ): SceneRenderer | null => {
    const connected = element.isConnected && root.isConnected;
    // A lost context draws nothing: until the browser restores it the scene reports no paint.
    if (contextLost || !sceneIsDisplayed({ connected, display: getComputedStyle(element).display })) {
      forget(element);
      return null;
    }
    if (renderer === undefined) {
      // A renderer that cannot be built is a defect: it throws once and is not asked for again.
      renderer = null;
      renderer = createSceneRenderer(surface);
      renderer?.setReliefs(leaving, heading);
    }
    sow(grainSurface);
    if (!renderer) {
      forget(element);
      return null;
    }
    return renderer;
  };

  /** Draws the scene as it stands at `now`: the relief at its progress, the breath, the light, the present. */
  const paint = (to: SceneRenderer, measured: SceneStage, base: SceneProjection, now: number): void => {
    const started = performance.now();
    const progress = morphProgress(now);
    const moving = progress < 1;
    const time = animated(to) ? now / 1000 : 0;
    const sample = reliefSampler(leaving, heading, (v) => morphShare(progress, v));
    const view: SceneProjection = { ...base, camera: { ...base.camera, wall: base.camera.wall * standing(progress) } };
    if (lightsStale || moving) {
      lights = view.rows.map((row) => rowLight(measured, view, row, sample, time));
      lightsStale = false;
    }
    to.draw({
      inspection,
      glint: inspection ? null : stepGlint(to, measured, view, now, moving),
      lights,
      projection: view,
      shares: view.rows.map((row) => morphShare(progress, row.v)),
      stage: measured,
      time,
    });
    placePresent(heading.now ? projectReliefPoint(measured, view, sample, heading.now, time) : null);
    performance.clearMeasures('ridgeline-scene-paint');
    performance.measure('ridgeline-scene-paint', { end: performance.now(), start: started });
    lastPaint = now;
    painted = true;
    paintStale = false;
  };

  /** A paint that ends a change of relief, or one that was not part of any: the scene reports it. */
  const settle = (to: SceneRenderer, element: HTMLDivElement, measured: SceneStage): void => {
    if (morphStart >= 0) {
      morphStart = -1;
      leaving = heading;
      standingFrom = standingTo;
      to.setReliefs(heading, heading);
    }
    // The breath repaints thirty times a second: the signal is written only when it changes.
    const signal = {
      scenePainted: `${layoutKey}/${heading.key}`,
      sceneRange: measured.span && !heading.flat ? String(heading.days) : 'none',
    };
    if (element.dataset.sceneMoving !== undefined) {
      delete element.dataset.sceneMoving;
    }
    if (element.dataset.scenePainted !== signal.scenePainted) {
      element.dataset.scenePainted = signal.scenePainted;
    }
    if (element.dataset.sceneRange !== signal.sceneRange) {
      element.dataset.sceneRange = signal.sceneRange;
    }
  };

  const run = (now: number): void => {
    frame = 0;
    if (destroyed || !(host && canvas && grain && content)) {
      return;
    }
    const to = ready(host, canvas, grain, content);
    if (!to) {
      return;
    }
    layOut(to, host, content);
    follow(to, now);
    if (!(stage && projection)) {
      return;
    }
    const moving = morphProgress(now) < 1;
    if (animated(to) && !document.hidden) {
      schedule();
    }
    if (!(paintStale || moving) && now - lastPaint < BREATH_FRAME_MS - 2) {
      return;
    }
    paint(to, stage, projection, now);
    if (moving) {
      settledRelief = '';
      if (host.dataset.sceneMoving !== 'true') {
        host.dataset.sceneMoving = 'true';
      }
      schedule();
      return;
    }
    settle(to, host, stage);
    inspectorStage = stage;
    settledRelief = heading.key;
  };

  /** At most one frame at a time, however many changes asked for it. */
  const schedule = (): void => {
    if (frame === 0 && !destroyed) {
      frame = requestAnimationFrame(run);
    }
  };

  /** Something the layout reads may have changed: the next frame measures the page again. */
  const remeasure = (): void => {
    layoutStale = true;
    schedule();
  };

  // A new relief is a new target; the frame reads the latest one.
  $effect(() => {
    asked = relief;
    schedule();
  });

  // The page head moves when a region loads or a tab changes: measure again whenever the content resizes.
  $effect(() => {
    if (!content) {
      return;
    }
    const resized = new ResizeObserver(remeasure);
    resized.observe(content);
    return () => resized.disconnect();
  });

  // A lost context takes the renderer with it; a restored one starts from a new renderer.
  $effect(() => {
    if (!canvas) {
      return;
    }
    const surface = canvas;
    const lost = (event: Event): void => {
      event.preventDefault();
      cancelAnimationFrame(frame);
      frame = 0;
      contextLost = true;
      if (host) {
        forget(host);
      }
    };
    const restored = (): void => {
      contextLost = false;
      renderer = undefined;
      layoutKey = '';
      painted = false;
      morphStart = -1;
      leaving = heading;
      standingFrom = standingTo;
      remeasure();
    };
    surface.addEventListener('webglcontextlost', lost);
    surface.addEventListener('webglcontextrestored', restored);
    return () => {
      surface.removeEventListener('webglcontextlost', lost);
      surface.removeEventListener('webglcontextrestored', restored);
    };
  });

  onMount(() => {
    const theme = new MutationObserver(remeasure);
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'], attributes: true });
    const media = ['(prefers-color-scheme: dark)', '(forced-colors: active)'].map((query) => window.matchMedia(query));
    for (const query of media) {
      query.addEventListener('change', remeasure);
    }
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const readMotion = (): void => {
      reducedMotion = motion.matches;
      paintStale = true;
      schedule();
    };
    motion.addEventListener('change', readMotion);
    readMotion();
    // The breath stops while the document is hidden and resumes with it.
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('resize', remeasure);
    document.fonts.ready.then(remeasure, remeasure);
    remeasure();
    return () => {
      destroyed = true;
      cancelAnimationFrame(frame);
      frame = 0;
      inkWatch?.disconnect();
      theme.disconnect();
      for (const query of media) {
        query.removeEventListener('change', remeasure);
      }
      motion.removeEventListener('change', readMotion);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('resize', remeasure);
      renderer?.dispose();
      renderer = null;
    };
  });
  afterNavigate(remeasure);
</script>

<div aria-hidden="true" class={ambient} data-scene-ambient>
  <div class={glow}></div>
  <canvas class={grainLayer} bind:this={grain}></canvas>
</div>
<div
  aria-hidden="true"
  class={scene}
  data-activity-revision={activityRange?.revision}
  data-ridgeline-scene
  bind:this={host}
>
  <canvas class={sceneCanvas} bind:this={canvas}></canvas>
  <span class="present {presentMark}" data-scene-present hidden bind:this={present}></span>
</div>

<!-- Only the open band of the heading is interactive. Never put the hit target over a title, a control or a pending range. -->
{#each inspectionTargets as target (target.analysis)}
  <section aria-label="Explore usage over time">
    <RidgelineInspector
      {...target}
      disabled={pending || settledRelief !== relief.key}
      {illuminate}
      top={inspectorTop}
    />
  </section>
{/each}
<style>
  /*
   * The scene sits under the content at a negative z-index. The body becomes the stacking context it
   * is painted in, so it lands above the body's own background instead of under it; nothing else
   * changes, since every layer of the page already lives inside the body.
   */
  :global(body) {
    isolation: isolate;
  }

  /* The present: a point of the range colour and a ring that leaves it, placed by a transform. */
  .present {
    position: absolute;
    top: -4px;
    left: -4px;
    width: 8px;
    height: 8px;
  }

  .present::before,
  .present::after {
    position: absolute;
    inset: 0;
    content: "";
    border-radius: 50%;
  }

  .present::before {
    background: color-mix(in srgb, currentcolor 25%, white);
    box-shadow: 0 0 8px 2px color-mix(in srgb, currentcolor 90%, transparent);
    transform: scale(0.5);
  }

  .present::after {
    border: 1.5px solid color-mix(in srgb, currentcolor 90%, transparent);
    animation: present-ring 2.6s ease-out infinite;
  }

  @keyframes present-ring {
    0% {
      opacity: 0.9;
      transform: scale(0.6);
    }

    70%,
    100% {
      opacity: 0;
      transform: scale(3.4);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .present::after {
      animation: none;
    }
  }
</style>
