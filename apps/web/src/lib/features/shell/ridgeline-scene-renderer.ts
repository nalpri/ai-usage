/**
 * The ridgeline scene's WebGL2 renderer. One static strip of points is drawn once per ridgeline and
 * per pass; the vertex shader places each point with the projection of `ridgeline-scene.ts`
 * (`traceRow` is its twin), reading the relief from two textures (the previous and the next selection)
 * it blends row by row. Rows are drawn far to near, each as a night curtain then its line, so painter's
 * order hides the lines behind: no depth buffer. Everything is premultiplied; a fragment with no alpha
 * adds light.
 */
import { RELIEF_COLUMNS, RELIEF_ROWS, type SceneRelief } from './ridgeline-relief';
import {
  APRON_DROP,
  DISSOLVE_REACH,
  EYE_HEIGHT,
  FOCAL,
  type RowLight,
  SAMPLE_OVERSCAN,
  SAMPLE_STEP,
  type SceneColour,
  type SceneProjection,
  type SceneRow,
  type SceneSpan,
  type SceneStage,
  WALL_STACK,
} from './ridgeline-scene';

/** One frame: the layout, how each row is lit and how far each has moved towards the next relief. */
export interface SceneFrame {
  /** The one ridge a light runs along, if any: its row, where the light is and how strong. */
  readonly glint: { readonly row: number; readonly strength: number; readonly x: number } | null;
  readonly inspection: SceneSpan | null;
  readonly lights: readonly RowLight[];
  readonly projection: SceneProjection;
  /** Per row, the share of the way from the previous relief to the next. */
  readonly shares: readonly number[];
  readonly stage: SceneStage;
  /** Seconds: the breath of the ground swell. */
  readonly time: number;
}

export interface SceneRenderer {
  readonly dispose: () => void;
  readonly draw: (frame: SceneFrame) => void;
  /** Sizes the drawing buffer and the strip of points to a stage. */
  readonly resize: (stage: SceneStage) => void;
  /** The clearings around bare text: the alpha of this canvas is how much of a line they remove. */
  readonly setMask: (mask: HTMLCanvasElement) => void;
  /** The relief the rows move from and the one they move to. */
  readonly setReliefs: (from: Pick<SceneRelief, 'heights' | 'wall'>, to: Pick<SceneRelief, 'heights' | 'wall'>) => void;
  /** True on a software rasteriser: the scene then paints on change only. */
  readonly software: boolean;
}

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software/iu;
/** A lit crest glows over this many pixels of blur at full strength (a Gaussian of half that). */
const GLOW_BLUR = 12;
const GLOW_REACH = 2.5;
const GLINT_REACH = 60;
const GLINT_LIGHT: SceneColour = [238, 233, 255];
const PASS_CURTAIN = 0;
const PASS_LINE = 1;
const PASS_CREST = 2;
const PASS_GLOW = 3;

const ROW_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPoint;
uniform sampler2D uPrev;
uniform sampler2D uNext;
uniform vec4 uStage;
uniform vec4 uCamera;
uniform vec4 uView;
uniform vec4 uRowA;
uniform vec4 uRowB;
uniform vec4 uRowC;
uniform vec4 uFrontA;
uniform vec4 uFrontB;
uniform vec2 uFront;
uniform highp int uPass;
out vec4 vTrace;
const float FOCAL = ${FOCAL.toFixed(1)};
const float EYE = ${EYE_HEIGHT.toFixed(1)};
const float STACK = ${WALL_STACK.toFixed(1)};
const float APRON = ${APRON_DROP.toFixed(1)};
const vec2 GRID = vec2(${RELIEF_COLUMNS.toFixed(1)}, ${RELIEF_ROWS.toFixed(1)});
// How far a curtain goes under the line of the row in front, so no seam shows between the two.
const float CURTAIN_OVERLAP = 4.0;

float ease(float from, float to, float value) {
  float amount = clamp((value - from) / (to - from), 0.0, 1.0);
  return amount * amount * (3.0 - 2.0 * amount);
}
vec2 relief(float u, float v, float share) {
  vec2 at = (vec2(clamp(u, 0.0, 1.0), v) * (GRID - 1.0) + 0.5) / GRID;
  return mix(textureLod(uPrev, at, 0.0).rg, textureLod(uNext, at, 0.0).rg, share);
}
float swell(float x, float z, float time) {
  return 9.0 * sin(x * 0.0126 + z * 0.021 + time * 0.21)
    + 6.0 * sin(x * 0.027 - z * 0.034 + 1.3 - time * 0.13)
    + 3.0 * sin(x * 0.058 + z * 0.047 + 4.2 + time * 0.09);
}
float grain(float x, float row) {
  return 1.1 * sin(x * 0.034 + row * 1.7) + 0.5 * sin(x * 0.081 - row * 2.9);
}
float elevation(float height, float z) {
  return tan(max(-1.35, atan(height - EYE, z) - uCamera.x));
}
// (x, y, lift) of a row's ridgeline at 0..1 along the strip, before the roll. The row's own figures
// come as a and b (uRowA and uRowB), and share is how far it has moved towards the next relief.
vec3 traceRow(float along, vec4 a, vec4 b, float share) {
  float x = mix(-uView.x, uStage.x + uView.x, along);
  float across = (x - uStage.z) * b.z / FOCAL;
  float wobble = swell(across, b.z, uRowC.w) + grain(across, b.w);
  float u = (x - (uStage.z - a.w)) / (2.0 * a.w);
  float shoulder = ease(-0.24, 0.06, u) * ease(1.24, 0.94, u) * uCamera.w;
  vec2 data = relief(u, a.x, share);
  float depth = a.x - b.y * 0.4;
  float ridge = cos((u - 0.5) * 17.0 + (1.0 - depth) * 5.0);
  float height = shoulder * (a.z * (0.63 + 0.37 * ridge) + STACK * data.y) + wobble * 0.3;
  float offset = x - uStage.z;
  float wave = sin(0.017 * offset + 8.0 * depth);
  float folds = swell(offset * 0.48, depth * 260.0, uRowC.w);
  float ripple = (1.0 - a.x) * (folds + 11.0 * wave + (1.0 - shoulder) * (25.0 + 10.0 * wave));
  float base = uStage.w + (elevation(height, a.y) - uCamera.y) * uCamera.z + b.y * APRON;
  float lift = 0.0;
  if (b.x > 0.0 && u > 0.0 && u < 1.0) {
    lift = data.x * min(1.0, min(u * 14.0, (1.0 - u) * 14.0)) * b.x;
  }
  return vec3(x, base - lift - ripple, lift);
}
vec3 trace(float along) {
  return traceRow(along, uRowA, uRowB, uRowC.x);
}
vec2 rolled(vec2 point) {
  vec2 pivot = vec2(uStage.z, uStage.w);
  vec2 offset = point - pivot;
  return pivot + vec2(offset.x * uView.z - offset.y * uView.w, offset.x * uView.w + offset.y * uView.z);
}
void main() {
  vec3 here = trace(aPoint.x);
  vec2 point = rolled(here.xy);
  float across = 0.0;
  float flatY = here.y;
  if (uPass == ${PASS_CURTAIN}) {
    if (aPoint.y > 0.0) {
      // Only the nearest row is filled down to the floor. Any other stops just under the line of the
      // row in front, which fills the night under its own: lower, every row in front paints it over.
      flatY = uView.y;
      if (uFront.y > 0.5) {
        flatY = min(uView.y, max(here.y, traceRow(aPoint.x, uFrontA, uFrontB, uFront.x).y) + CURTAIN_OVERLAP);
      }
      point = rolled(vec2(here.x, flatY));
    }
  } else {
    vec2 tangent = normalize(rolled(trace(aPoint.x + uRowC.z).xy) - rolled(trace(aPoint.x - uRowC.z).xy));
    across = aPoint.y * uRowC.y;
    point += vec2(-tangent.y, tangent.x) * across;
  }
  vTrace = vec4(across, here.z, flatY, here.x);
  gl_Position = vec4(point.x / uStage.x * 2.0 - 1.0, 1.0 - point.y / uStage.y * 2.0, 0.0, 1.0);
}`;

const ROW_FRAGMENT = `#version 300 es
precision highp float;
in vec4 vTrace;
uniform sampler2D uMask;
uniform highp int uPass;
uniform vec4 uDevice;
uniform vec4 uLight;
uniform vec4 uInk;
uniform vec4 uGlint;
uniform vec3 uBase;
uniform vec3 uLine;
uniform vec3 uCrest;
uniform vec3 uRange;
uniform vec3 uGlintLight;
uniform vec3 uInspection;
out vec4 outColour;

// How much of a line a clearing leaves: 1 away from bare text.
float kept() {
  return 1.0 - texture(uMask, vec2(gl_FragCoord.x / uDevice.x, 1.0 - gl_FragCoord.y / uDevice.y)).a;
}
// A lit crest: bright at the height of the row's summit, gone one ridge lower on screen, absent where
// nothing rises. Where the wall stands lower than under the summit, the row stays in the dark.
vec4 crest() {
  float fall = clamp((vTrace.z - uLight.z) / max(uLight.w, 0.001), 0.0, 1.0);
  float alpha = fall < 0.6 ? mix(1.0, 0.5, fall / 0.6) : mix(0.5, 0.0, (fall - 0.6) / 0.4);
  vec3 colour = fall < 0.6 ? mix(mix(uRange, vec3(1.0), 0.6), uRange, fall / 0.6) : uRange;
  return vec4(colour, alpha * uInk.z * smoothstep(0.4, 0.8, vTrace.y));
}
void main() {
  if (uPass == ${PASS_CURTAIN}) {
    // Night under the row: it hides the lines behind, and one curtain is all a pixel gets, so it is
    // opaque. Under a lit crest, a veil of its colour.
    float veil = 0.0;
    if (uInk.z > 0.02 && uLight.w > 1.2) {
      veil = mix(0.2, 0.08, uInk.w) * uInk.z * clamp(1.0 - (vTrace.z - uLight.z) / uLight.w, 0.0, 1.0)
        * step(uLight.z, vTrace.z) * kept();
    }
    outColour = vec4(uRange * veil, veil) + vec4(uBase, 1.0) * (1.0 - veil);
    return;
  }
  float away = abs(vTrace.x) * uDevice.z;
  if (uPass == ${PASS_GLOW}) {
    vec4 lit = crest();
    float sigma = uInk.x * uDevice.z / ${GLOW_REACH.toFixed(1)};
    float glow = 0.8 * lit.a * uInk.y * exp(-0.5 * away * away / (sigma * sigma)) * kept();
    outColour = vec4(uRange * glow, 0.0);
    return;
  }
  // The share of the pixel a line of this width covers: anti-aliasing without a wider line.
  float width = uInk.x * uDevice.z;
  float cover = max(0.0, min(away + 0.5, width) - max(away - 0.5, -width)) * kept();
  if (uPass == ${PASS_CREST}) {
    vec4 lit = crest();
    outColour = vec4(lit.rgb * lit.a * cover, lit.a * cover);
    return;
  }
  // The line: lighter towards the row's highest point, in shade towards its lowest.
  float shade = clamp((vTrace.z - uLight.x) / max(1.0, uLight.y - uLight.x), 0.0, 1.0);
  float alpha = clamp(mix(uInk.y * 1.55, uInk.y * 0.55, shade), 0.0, 1.0) * cover;
  float glint = uGlint.z * max(0.0, 1.0 - abs(vTrace.w - uGlint.x) / uGlint.y);
  // Illuminate the contours themselves under the pointer. No displacement: the heights remain data.
  float x = gl_FragCoord.x / uDevice.z;
  float distanceToSelection = max(0.0, max(uInspection.x-x, x-uInspection.y));
  float focus = uInspection.z * (1.0-smoothstep(0.0, 48.0, distanceToSelection));
  float rim = 1.0-smoothstep(0.0, 9.0, min(abs(x-uInspection.x),abs(x-uInspection.y)));
  vec3 stroke = mix(mix(uLine, uCrest, 0.62), uLine, shade);
  stroke = mix(stroke, uRange, focus * 0.76);
  alpha = mix(alpha, cover, focus * 0.5);
  outColour = vec4((stroke + uGlintLight * (glint * 1.6 + rim * focus * 0.62)) * alpha, alpha);
}`;

const SCREEN_VERTEX = `#version 300 es
void main() {
  gl_Position = vec4(vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0, 0.0, 1.0);
}`;

const SCREEN_FRAGMENT = `#version 300 es
precision highp float;
uniform int uMode;
uniform vec4 uDevice;
uniform vec4 uHalo;
uniform vec4 uTint;
uniform vec4 uFade;
uniform float uSide;
out vec4 outColour;
void main() {
  vec2 at = vec2(gl_FragCoord.x, uDevice.y - gl_FragCoord.y) / uDevice.z;
  if (uMode == 0) {
    // A halo: light added around a point, flattened into an ellipse.
    float reach = length((at - uHalo.xy) / vec2(uHalo.z, uHalo.z * uHalo.w));
    float light = reach < 0.36 ? mix(1.0, 0.42, reach / 0.36) : mix(0.42, 0.0, clamp((reach - 0.36) / 0.64, 0.0, 1.0));
    outColour = vec4(uTint.rgb * uTint.a * light, 0.0);
    return;
  }
  // What is left of the picture: the near ground dissolves under the page, the title side stays quiet.
  float down = clamp((at.y - uFade.x) / (uFade.y - uFade.x), 0.0, 1.0);
  float side = uSide * clamp(1.0 - (at.x - uFade.z) / (uFade.w - uFade.z), 0.0, 1.0);
  outColour = vec4(0.0, 0.0, 0.0, (1.0 - down) * (1.0 - side));
}`;

const compile = (gl: WebGL2RenderingContext, type: number, source: string): WebGLShader => {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('The ridgeline scene could not create a shader.');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(`The ridgeline scene's shader did not compile: ${gl.getShaderInfoLog(shader) ?? 'no log'}`);
  }
  return shader;
};

interface Program<Name extends string> {
  readonly at: Readonly<Record<Name, WebGLUniformLocation | null>>;
  readonly program: WebGLProgram;
}

const link = <Name extends string>(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
  names: readonly Name[],
): Program<Name> => {
  const program = gl.createProgram();
  if (!program) {
    throw new Error('The ridgeline scene could not create a program.');
  }
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`The ridgeline scene's program did not link: ${gl.getProgramInfoLog(program) ?? 'no log'}`);
  }
  const at = Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)])) as Record<
    Name,
    WebGLUniformLocation | null
  >;
  return { at, program };
};

const ROW_UNIFORMS = [
  'uPrev',
  'uNext',
  'uMask',
  'uStage',
  'uCamera',
  'uView',
  'uRowA',
  'uRowB',
  'uRowC',
  'uFrontA',
  'uFrontB',
  'uFront',
  'uPass',
  'uDevice',
  'uLight',
  'uInk',
  'uGlint',
  'uBase',
  'uLine',
  'uCrest',
  'uRange',
  'uGlintLight',
  'uInspection',
] as const;
const SCREEN_UNIFORMS = ['uMode', 'uDevice', 'uHalo', 'uTint', 'uFade', 'uSide'] as const;

/**
 * A WebGL2 context for the scene, and whether it is a software rasteriser: one the browser itself
 * flags as a major performance caveat, or one that names itself as such (a headless browser hands out
 * SwiftShader without the caveat).
 */
const sceneContext = (
  canvas: HTMLCanvasElement,
): { readonly gl: WebGL2RenderingContext; readonly software: boolean } | null => {
  const attributes: WebGLContextAttributes = {
    alpha: true,
    // Lines are anti-aliased in the fragment shader; multisampling would only multiply the fill of the curtains.
    antialias: false,
    depth: false,
    premultipliedAlpha: true,
    // A scene painted on change only is read back long after its paint: the browser suite measures
    // the painted pixels, which a context that discards its buffer on presentation hands out blank.
    preserveDrawingBuffer: true,
    stencil: false,
  };
  const fast = canvas.getContext('webgl2', { ...attributes, failIfMajorPerformanceCaveat: true });
  if (fast) {
    const info = fast.getExtension('WEBGL_debug_renderer_info');
    const name = String(fast.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : fast.RENDERER));
    return { gl: fast, software: SOFTWARE_RENDERER.test(name) };
  }
  const slow = canvas.getContext('webgl2', attributes);
  return slow ? { gl: slow, software: true } : null;
};

const texture = (gl: WebGL2RenderingContext): WebGLTexture => {
  const created = gl.createTexture();
  if (!created) {
    throw new Error('The ridgeline scene could not create a texture.');
  }
  gl.bindTexture(gl.TEXTURE_2D, created);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return created;
};

/** Heights and wall shares side by side: the two channels of one relief texture. */
const reliefTexels = (relief: Pick<SceneRelief, 'heights' | 'wall'>): Float32Array => {
  const texels = new Float32Array(RELIEF_ROWS * RELIEF_COLUMNS * 2);
  for (let index = 0; index < RELIEF_ROWS * RELIEF_COLUMNS; index += 1) {
    texels[index * 2] = relief.heights[index] ?? 0;
    texels[index * 2 + 1] = relief.wall[index] ?? 0;
  }
  return texels;
};

const shade = (colour: SceneColour): [number, number, number] => [colour[0] / 255, colour[1] / 255, colour[2] / 255];

/** The scene's renderer on a canvas, or null when the browser gives it no WebGL2 context. */
export const createSceneRenderer = (canvas: HTMLCanvasElement): SceneRenderer | null => {
  const context = sceneContext(canvas);
  if (!context) {
    return null;
  }
  const { gl } = context;
  const rows = link(gl, ROW_VERTEX, ROW_FRAGMENT, ROW_UNIFORMS);
  const screen = link(gl, SCREEN_VERTEX, SCREEN_FRAGMENT, SCREEN_UNIFORMS);
  const strip = gl.createVertexArray();
  const empty = gl.createVertexArray();
  const points = gl.createBuffer();
  const [previous, next, mask] = [texture(gl), texture(gl), texture(gl)];
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  gl.bindVertexArray(strip);
  gl.bindBuffer(gl.ARRAY_BUFFER, points);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);
  let pointCount = 0;

  const resize = (stage: SceneStage): void => {
    canvas.width = Math.round(stage.width * stage.ratio);
    canvas.height = Math.round(stage.height * stage.ratio);
    const count = Math.max(2, Math.ceil((stage.width + 2 * SAMPLE_OVERSCAN) / SAMPLE_STEP) + 1);
    if (count === pointCount) {
      return;
    }
    const vertices = new Float32Array(count * 4);
    for (let index = 0; index < count; index += 1) {
      const along = index / (count - 1);
      vertices.set([along, -1, along, 1], index * 4);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, points);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    pointCount = count;
  };

  const uploadRelief = (target: WebGLTexture, relief: Pick<SceneRelief, 'heights' | 'wall'>): void => {
    gl.bindTexture(gl.TEXTURE_2D, target);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, RELIEF_COLUMNS, RELIEF_ROWS, 0, gl.RG, gl.FLOAT, reliefTexels(relief));
  };

  const drawScreen = (mode: number): void => {
    gl.uniform1i(screen.at.uMode, mode);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  /**
   * One ridgeline: its night curtain, its line, and under a summit its glow and its lit crest. `front`
   * is the row drawn next, where the curtain stops; the nearest row has none.
   */
  const drawRow = (frame: SceneFrame, row: SceneRow, light: RowLight, front: SceneRow | null): void => {
    const { ratio } = frame.stage;
    const pass = (kind: number, extrude: number, ink: readonly [number, number, number, number]): void => {
      gl.uniform1i(rows.at.uPass, kind);
      gl.uniform4f(rows.at.uRowC, frame.shares[row.index] ?? 1, extrude, 1 / (pointCount - 1), frame.time);
      gl.uniform4f(rows.at.uInk, ...ink);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, pointCount * 2);
    };
    const lit = light.summit > 0.02 && light.peak > 1.2;
    const glint = frame.glint?.row === row.index ? frame.glint : null;
    gl.uniform4f(rows.at.uRowA, row.v, row.z, row.ramp, row.halfWidth);
    gl.uniform4f(rows.at.uRowB, row.reach, row.apron, row.depth, row.index);
    gl.uniform4f(rows.at.uLight, light.highest, light.lowest, light.peakY, light.peak);
    gl.uniform4f(rows.at.uGlint, glint?.x ?? 0, GLINT_REACH, glint?.strength ?? 0, 0);
    const ahead = front ?? row;
    gl.uniform4f(rows.at.uFrontA, ahead.v, ahead.z, ahead.ramp, ahead.halfWidth);
    gl.uniform4f(rows.at.uFrontB, ahead.reach, ahead.apron, ahead.depth, ahead.index);
    gl.uniform2f(rows.at.uFront, frame.shares[ahead.index] ?? 1, front ? 1 : 0);
    pass(PASS_CURTAIN, 0, [0, 0, lit ? light.summit : 0, row.close]);
    if (light.weight > 0.003) {
      pass(PASS_LINE, row.lineWidth / 2 + 1 / ratio, [row.lineWidth / 2, light.weight, light.summit, row.close]);
    }
    if (lit) {
      const width = 1 + 0.5 * light.summit;
      const sigma = (GLOW_BLUR / 2) * light.summit;
      const reach = sigma * GLOW_REACH;
      pass(PASS_GLOW, reach, [reach, Math.min(1, width / (sigma * Math.sqrt(2 * Math.PI))), light.summit, row.close]);
      pass(PASS_CREST, width / 2 + 1 / ratio, [width / 2, 0, light.summit, row.close]);
    }
  };

  /** Far to near: painter's order. Each row is told the row drawn after it. */
  const drawRows = (frame: SceneFrame): void => {
    const drawn = frame.projection.rows.filter((row) => frame.lights[row.index] !== undefined);
    for (const [index, row] of drawn.entries()) {
      const light = frame.lights[row.index];
      if (light) {
        drawRow(frame, row, light, drawn[index + 1] ?? null);
      }
    }
  };

  const draw = (frame: SceneFrame): void => {
    const { stage } = frame;
    const { camera } = frame.projection;
    const device = [canvas.width, canvas.height, stage.ratio, 0] as const;
    const halfSpan = stage.span ? (stage.span.right - stage.span.left) / 2 : 0;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // The night's own light, behind everything.
    gl.useProgram(screen.program);
    gl.bindVertexArray(empty);
    gl.uniform4f(screen.at.uDevice, ...device);
    gl.uniform4f(screen.at.uHalo, stage.vpx, 20, Math.max(420, stage.width * 0.46), 0.55);
    gl.uniform4f(screen.at.uTint, ...shade(stage.palette.glow), 0.13);
    drawScreen(0);

    gl.useProgram(rows.program);
    gl.bindVertexArray(strip);
    for (const [unit, target, name] of [
      [0, previous, 'uPrev'],
      [1, next, 'uNext'],
      [2, mask, 'uMask'],
    ] as const) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, target);
      gl.uniform1i(rows.at[name], unit);
    }
    gl.uniform4f(rows.at.uStage, stage.width, stage.height, stage.vpx, camera.footY);
    gl.uniform4f(rows.at.uCamera, camera.pitch, camera.footElevation, camera.fit, camera.wall);
    gl.uniform4f(rows.at.uView, SAMPLE_OVERSCAN, camera.floor, Math.cos(camera.roll), Math.sin(camera.roll));
    gl.uniform4f(rows.at.uDevice, ...device);
    gl.uniform3f(rows.at.uBase, ...shade(stage.palette.base));
    gl.uniform3f(rows.at.uLine, ...shade(stage.palette.line));
    gl.uniform3f(rows.at.uCrest, ...shade(stage.palette.crest));
    gl.uniform3f(rows.at.uRange, ...shade(stage.palette.range));
    gl.uniform3f(rows.at.uGlintLight, ...shade(GLINT_LIGHT));
    const bounds = frame.inspection;
    gl.uniform3f(rows.at.uInspection, bounds?.left ?? 0, bounds?.right ?? 0, bounds ? 1 : 0);
    drawRows(frame);

    gl.useProgram(screen.program);
    gl.bindVertexArray(empty);
    if (stage.span) {
      // The relief's own light on the ground at its foot.
      gl.uniform4f(screen.at.uHalo, stage.vpx, camera.footY - 6, halfSpan * 1.05, 0.2);
      gl.uniform4f(screen.at.uTint, ...shade(stage.palette.range), 0.06 * camera.wall);
      drawScreen(0);
    }
    const quiet = stage.span ? stage.span.left - 220 : stage.width + 1;
    gl.uniform4f(screen.at.uFade, camera.footY - 44, camera.footY + DISSOLVE_REACH * 0.45, quiet, quiet + 240);
    gl.uniform1f(screen.at.uSide, stage.span ? 0.34 : 0.5);
    gl.blendFunc(gl.ZERO, gl.SRC_ALPHA);
    drawScreen(1);
  };

  return {
    dispose: () => {
      for (const target of [previous, next, mask]) {
        gl.deleteTexture(target);
      }
      gl.deleteBuffer(points);
      gl.deleteVertexArray(strip);
      gl.deleteVertexArray(empty);
      gl.deleteProgram(rows.program);
      gl.deleteProgram(screen.program);
    },
    draw,
    resize,
    setMask: (source) => {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, mask);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    },
    setReliefs: (from, to) => {
      gl.activeTexture(gl.TEXTURE0);
      uploadRelief(previous, from);
      uploadRelief(next, to);
    },
    software: context.software,
  };
};
