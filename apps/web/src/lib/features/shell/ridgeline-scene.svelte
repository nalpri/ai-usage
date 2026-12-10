<!--
  The ridgeline scene behind the shell, in the dark scheme only: a night glow and a faint grain fixed
  to the viewport, and a terrain of ridgelines behind the top bar and the page head that scrolls with
  the page. Decoration only: out of the accessibility tree, never hit by the pointer, absent in light,
  print and forced colours. The geometry lives in `ridgeline-scene.ts`; this component measures the
  page, paints the model on a 2D canvas and reports each completed paint on `data-scene-painted`.
-->
<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import { onMount } from 'svelte';
  import { afterNavigate } from '$app/navigation';
  import {
    activityShares,
    clearingBoxes,
    DISSOLVE_REACH,
    freeGap,
    grainTile,
    headGeometry,
    lighten,
    parseSceneColour,
    rangeBand,
    rgba,
    type SceneActivityDay,
    type SceneBox,
    type SceneColour,
    type SceneLayoutInput,
    type ScenePalette,
    type SceneStage,
    sceneHeight,
    sceneIsDisplayed,
    scenePaintKey,
    sceneStage,
    sceneTextIsBare,
    type Terrain,
    type TerrainRow,
    terrain,
    tint,
  } from './ridgeline-scene';

  let {
    activity,
    content,
  }: {
    /** Sessions per day, oldest first; `undefined` while there is none to draw. */
    activity: readonly SceneActivityDay[] | undefined;
    /** The shell content the scene reads the page head and the bare text from. */
    content: HTMLElement | undefined;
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
      'radial-gradient(58% 48% at 64% -10%, color-mix(in srgb, token(colors.scene.glow) 20%, transparent), transparent 72%), radial-gradient(42% 46% at 0% 100%, color-mix(in srgb, token(colors.scene.glow) 9%, transparent), transparent 72%)',
  });
  const grainLayer = css({ position: 'absolute', inset: 0, w: 'full', h: 'full', opacity: 0.05 });
  // The palette the canvas paints with, carried by colour properties that paint nothing here (no
  // text, no outline style, no decoration, no column rule, no caret): the canvas reads them back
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

  const GRAIN_TILE = 192;
  const GRAIN_SEED = 0x9e_37_79_b9;
  const CONTROLS = 'input, select, textarea, button, a[href], [role="tab"]';
  /** A short row hugging the head (a freshness line, a caption) still belongs to it. */
  const HUGGING_ROW_HEIGHT = 36;
  const HUGGING_ROW_GAP = 12;

  let host = $state<HTMLDivElement>();
  let canvas = $state<HTMLCanvasElement>();
  let grain = $state<HTMLCanvasElement>();
  const shares = $derived(activityShares(activity));
  let latestShares: readonly number[] = [];
  let paintedKey = '';
  let grainSize = '';
  let sheet: HTMLCanvasElement | undefined;
  let frame = 0;
  /** Set once the component is torn down: no frame outlives it. */
  let destroyed = false;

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
      shares: latestShares,
      width: element.clientWidth,
    };
  };

  // ── Painting ───────────────────────────────────────────────────────────────────────────────
  const halo = (
    context: CanvasRenderingContext2D,
    at: { x: number; y: number; radius: number; squash: number },
    colour: SceneColour,
    alpha: number,
  ): void => {
    context.save();
    context.globalCompositeOperation = 'lighter';
    context.translate(at.x, at.y);
    context.scale(1, at.squash);
    const light = context.createRadialGradient(0, 0, 0, 0, 0, at.radius);
    light.addColorStop(0, rgba(colour, alpha));
    light.addColorStop(0.36, rgba(colour, alpha * 0.42));
    light.addColorStop(1, rgba(colour, 0));
    context.fillStyle = light;
    context.fillRect(-at.radius, -at.radius, at.radius * 2, at.radius * 2);
    context.restore();
  };

  const trace = (target: CanvasRenderingContext2D, xs: readonly number[], ys: readonly number[]): void => {
    target.beginPath();
    for (const [index, x] of xs.entries()) {
      const y = ys[index] ?? 0;
      if (index === 0) {
        target.moveTo(x, y);
      } else {
        target.lineTo(x, y);
      }
    }
  };

  const traceGround = (
    target: CanvasRenderingContext2D,
    xs: readonly number[],
    row: TerrainRow,
    floor: number,
  ): void => {
    trace(target, xs, row.ys);
    target.lineTo(xs.at(-1) ?? 0, floor);
    target.lineTo(xs[0] ?? 0, floor);
    target.closePath();
  };

  /** Night under the row, and the row's ground hiding the lines behind it. */
  const paintGround = (
    context: CanvasRenderingContext2D,
    lines: CanvasRenderingContext2D,
    stage: SceneStage,
    xs: readonly number[],
    row: TerrainRow,
  ): void => {
    const floor = Math.min(stage.height, stage.ground + DISSOLVE_REACH + 12);
    traceGround(context, xs, row, floor);
    context.fillStyle = rgba(stage.palette.base, row.groundAlpha);
    context.fill();
    lines.globalCompositeOperation = 'destination-out';
    traceGround(lines, xs, row, floor);
    lines.fillStyle = `rgba(0,0,0,${row.hideAlpha.toFixed(3)})`;
    lines.fill();
    lines.globalCompositeOperation = 'source-over';
    if (row.strength > 0.03) {
      const wash = lines.createLinearGradient(0, row.peak.y, 0, row.peak.y + row.peak.lift * row.scale);
      wash.addColorStop(0, rgba(stage.palette.range, 0.26 * row.strength));
      wash.addColorStop(1, rgba(stage.palette.range, 0));
      lines.fillStyle = wash;
      lines.fill();
    }
  };

  /** Crests catch the light, hollows stay in shade. */
  const strokeRow = (
    lines: CanvasRenderingContext2D,
    stage: SceneStage,
    xs: readonly number[],
    row: TerrainRow,
  ): void => {
    trace(lines, xs, row.ys);
    const light = lines.createLinearGradient(0, row.highest, 0, Math.max(row.highest + 1, row.lowest));
    light.addColorStop(0, rgba(tint(stage.palette.line, stage.palette.crest, 0.62), row.weight * 1.55));
    light.addColorStop(1, rgba(stage.palette.line, row.weight * 0.55));
    lines.lineJoin = 'round';
    lines.lineWidth = row.lineWidth;
    lines.strokeStyle = light;
    lines.stroke();
  };

  /** Only the stretch that carries the range glows: a glow is the costly part of a repaint. */
  const lightRange = (
    lines: CanvasRenderingContext2D,
    stage: SceneStage,
    xs: readonly number[],
    row: TerrainRow,
  ): void => {
    const span = stage.span;
    if (!span || row.strength <= 0.03) {
      return;
    }
    const lit = lines.createLinearGradient(0, row.peak.y, 0, row.peak.y + row.peak.lift * row.scale);
    lit.addColorStop(0, rgba(lighten(stage.palette.range, 0.6), row.strength));
    lit.addColorStop(0.6, rgba(stage.palette.range, 0.5 * row.strength));
    lit.addColorStop(1, rgba(stage.palette.range, 0));
    lines.beginPath();
    let started = false;
    for (const [index, x] of xs.entries()) {
      if (x < span.left - 28 || x > span.right + 28) {
        continue;
      }
      const y = row.ys[index] ?? 0;
      if (started) {
        lines.lineTo(x, y);
      } else {
        lines.moveTo(x, y);
        started = true;
      }
    }
    lines.save();
    lines.strokeStyle = lit;
    lines.lineWidth = 1 + 0.5 * row.strength;
    lines.shadowColor = rgba(stage.palette.range, 0.8);
    lines.shadowBlur = 12 * row.strength;
    lines.stroke();
    lines.restore();
  };

  /** The near ground dissolves under the page and the title side stays quiet. */
  const recede = (context: CanvasRenderingContext2D, stage: SceneStage): void => {
    context.save();
    context.globalCompositeOperation = 'destination-out';
    const top = stage.ground + 6;
    const down = context.createLinearGradient(0, top, 0, stage.ground + DISSOLVE_REACH);
    down.addColorStop(0, 'rgba(0,0,0,0)');
    down.addColorStop(1, 'rgba(0,0,0,1)');
    context.fillStyle = down;
    context.fillRect(0, top, stage.width, stage.height);
    if (stage.span) {
      const side = context.createLinearGradient(stage.span.left - 220, 0, stage.span.left + 20, 0);
      side.addColorStop(0, 'rgba(0,0,0,0.66)');
      side.addColorStop(1, 'rgba(0,0,0,0)');
      context.fillStyle = side;
      context.fillRect(0, 0, stage.span.left + 20, stage.height);
    } else {
      context.fillStyle = 'rgba(0,0,0,0.5)';
      context.fillRect(0, 0, stage.width, stage.height);
    }
    context.restore();
  };

  /** Bare text and controls keep a clearing: the lines give way around them instead of crossing. */
  const clear = (lines: CanvasRenderingContext2D, stage: SceneStage): void => {
    if (stage.clearings.length === 0) {
      return;
    }
    lines.save();
    lines.globalCompositeOperation = 'destination-out';
    lines.filter = `blur(${(11 * stage.ratio).toFixed(1)}px)`;
    lines.fillStyle = 'rgba(0,0,0,0.88)';
    lines.beginPath();
    for (const box of stage.clearings) {
      lines.roundRect(box.left, box.top, box.width, box.height, 9);
    }
    lines.fill();
    lines.restore();
  };

  /** A 2D context sized to the stage, its drawing units in CSS pixels. */
  const sized = (target: HTMLCanvasElement, stage: SceneStage): CanvasRenderingContext2D | null => {
    target.width = Math.round(stage.width * stage.ratio);
    target.height = Math.round(stage.height * stage.ratio);
    const context = target.getContext('2d');
    context?.setTransform(stage.ratio, 0, 0, stage.ratio, 0, 0);
    return context;
  };

  const paintTerrain = (
    context: CanvasRenderingContext2D,
    lines: CanvasRenderingContext2D,
    stage: SceneStage,
    land: Terrain,
  ): void => {
    for (const row of land.rows) {
      paintGround(context, lines, stage, land.xs, row);
      strokeRow(lines, stage, land.xs, row);
      lightRange(lines, stage, land.xs, row);
    }
  };

  /**
   * One complete paint. The lines live on their own sheet: each row's ground hides the lines behind
   * it, and the clearings cut lines only, never the night or the light behind them. Resizing and
   * painting happen in the same task, so no blank canvas is ever presented between two states.
   */
  const paint = (element: HTMLElement, target: HTMLCanvasElement, stage: SceneStage): void => {
    sheet ??= document.createElement('canvas');
    const lines = sized(sheet, stage);
    element.style.height = `${stage.height}px`;
    const context = sized(target, stage);
    if (!(context && lines)) {
      throw new Error('The ridgeline scene has no 2D canvas context.');
    }
    const land = terrain(stage);
    const eye = land.view.eye;
    halo(
      context,
      { radius: Math.max(420, stage.width * 0.46), squash: 0.4, x: stage.vpx, y: eye },
      stage.palette.glow,
      0.3,
    );
    paintTerrain(context, lines, stage, land);
    if (land.halo) {
      halo(context, { ...land.halo, squash: 0.2 }, stage.palette.range, 0.075);
    }
    recede(context, stage);
    recede(lines, stage);
    clear(lines, stage);
    context.drawImage(sheet, 0, 0, stage.width, stage.height);
  };

  /** Fine grain over the night, so its gradients do not band. Repainted only when the viewport changes. */
  const sow = (target: HTMLCanvasElement): void => {
    const size = `${window.innerWidth}x${window.innerHeight}`;
    if (size === grainSize) {
      return;
    }
    const tile = document.createElement('canvas');
    tile.width = GRAIN_TILE;
    tile.height = GRAIN_TILE;
    const ink = tile.getContext('2d');
    const context = target.getContext('2d');
    if (!(ink && context)) {
      throw new Error('The ridgeline scene has no 2D canvas context for its grain.');
    }
    ink.putImageData(new ImageData(grainTile(GRAIN_TILE, GRAIN_SEED), GRAIN_TILE, GRAIN_TILE), 0, 0);
    target.width = window.innerWidth;
    target.height = window.innerHeight;
    const pattern = context.createPattern(tile, 'repeat');
    if (pattern) {
      context.fillStyle = pattern;
      context.fillRect(0, 0, target.width, target.height);
    }
    grainSize = size;
  };

  const forget = (element: HTMLElement): void => {
    delete element.dataset.scenePainted;
    delete element.dataset.sceneRange;
  };

  /**
   * Bare text that changes in place (the top bar's status, the head's freshness line) moves the
   * clearings without resizing anything: the top bar and the measured head are watched for it.
   */
  const inkWatch = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(() => schedule());
  let watched: readonly Element[] = [];
  const watchInk = (targets: readonly Element[]): void => {
    if (
      !inkWatch ||
      (targets.length === watched.length && targets.every((target, index) => target === watched[index]))
    ) {
      return;
    }
    inkWatch.disconnect();
    for (const target of targets) {
      inkWatch.observe(target, { characterData: true, childList: true, subtree: true });
    }
    watched = targets;
  };

  const run = (): void => {
    frame = 0;
    if (destroyed || !(host && canvas && grain && content)) {
      return;
    }
    // Light, print, forced colours, or a scene no longer in the document (its page was replaced
    // without unmounting the shell): nothing is shown, so nothing is measured or painted.
    if (
      !sceneIsDisplayed({ connected: host.isConnected && content.isConnected, display: getComputedStyle(host).display })
    ) {
      forget(host);
      return;
    }
    const headElement = findHead(content);
    const topbar = content.querySelector('[data-workspace-topbar]');
    watchInk([topbar, headElement].filter((element): element is Element => element !== null && element !== undefined));
    const stage = sceneStage(measure(host, content, headElement));
    const key = scenePaintKey(stage);
    if (key !== paintedKey) {
      const started = performance.now();
      paint(host, canvas, stage);
      performance.clearMeasures('ridgeline-scene-paint');
      performance.measure('ridgeline-scene-paint', { end: performance.now(), start: started });
      paintedKey = key;
    }
    sow(grain);
    host.dataset.scenePainted = key;
    host.dataset.sceneRange = stage.span ? String(stage.shares.length) : 'none';
  };

  /** At most one measure and paint per frame, however many changes asked for it. */
  const schedule = (): void => {
    if (frame === 0 && !destroyed) {
      frame = requestAnimationFrame(run);
    }
  };

  // A new activity is a new paint input; the frame reads the latest one.
  $effect(() => {
    latestShares = shares;
    schedule();
  });

  // The page head moves when a region loads or a tab changes: measure again whenever the content resizes.
  $effect(() => {
    if (!content) {
      return;
    }
    const resized = new ResizeObserver(schedule);
    resized.observe(content);
    return () => resized.disconnect();
  });

  onMount(() => {
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'], attributes: true });
    const media = ['(prefers-color-scheme: dark)', '(forced-colors: active)'].map((query) => window.matchMedia(query));
    for (const query of media) {
      query.addEventListener('change', schedule);
    }
    window.addEventListener('resize', schedule);
    document.fonts.ready.then(schedule, schedule);
    schedule();
    return () => {
      destroyed = true;
      cancelAnimationFrame(frame);
      frame = 0;
      inkWatch?.disconnect();
      theme.disconnect();
      for (const query of media) {
        query.removeEventListener('change', schedule);
      }
      window.removeEventListener('resize', schedule);
    };
  });
  afterNavigate(schedule);
</script>

<div aria-hidden="true" class={ambient} data-scene-ambient>
  <div class={glow}></div>
  <canvas class={grainLayer} bind:this={grain}></canvas>
</div>
<div aria-hidden="true" class={scene} data-ridgeline-scene bind:this={host}>
  <canvas class={sceneCanvas} bind:this={canvas}></canvas>
</div>

<style>
  /*
   * The scene sits under the content at a negative z-index. The body becomes the stacking context it
   * is painted in, so it lands above the body's own background instead of under it; nothing else
   * changes, since every layer of the page already lives inside the body.
   */
  :global(body) {
    isolation: isolate;
  }
</style>
