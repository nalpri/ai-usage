# ADR 0121: The ridgeline scene is drawn from the app-wide selection, in WebGL2, and moves when it changes

- **Status**: Accepted
- **Date**: 2026-12-12
- **Amends**: 0119 (floating dock and ridgeline scene): replaces the "It is
  static" clause of its section 3 and the whole of its section 4, and settles
  the motion half of its "Open" section

## Context

ADR 0119 left the scene static and fed its green range with one fixed read:
thirty days of sessions per day. On 2026-12-11 the operator asked for one
selection, the period and then the filters, that crosses every view and lives
in the address, and approved a scene recomputed from that selection and
animated when it changes. ADR 0120, on a concurrent branch, makes every link
carry the selection; this record covers what the scene does with it.

A relief that moves cannot be repainted by the Canvas 2D painter of ADR 0119
on every frame: it rebuilt every ridgeline path on the main thread for each
paint.

## Decision

### 1. `report.activityRange` reads one selection

The GET reads the period in its URL form (ADR 0019), the harness, machine
and origin lists, free text, field filters and the selected hour. It reads
the current publication unless the page requests an inspected revision.

- The server resolves the period against the served revision's `generatedAt`,
  with the day boundaries of SQLite's clock. A rolling period starts on the
  local day of `generatedAt` minus N times 24 hours and has no end, so `30d`
  covers thirty-one local days. An open end is the later of the report's day
  and the last day with activity; an open start is the first day with
  activity. A range is at most 1,830 days.
- The filters are those of a focused report query scope, so an origin filter
  never excludes a session without an origin (ADR 0017).
- The answer is the sessions per local day and hour as sparse cells
  (`[day index, hour, sessions]`), the bounds of the range, and the most
  recent hour with a session and its distance to `generatedAt`.
- For a single day the answer also carries its 25 local hour boundaries as
  instants. The inspector can detect a missing hour and convert a complete
  interval to the report clock independently of the browser's time zone.
- A publication invalidates the current selection queries (ADR 0076).
  Campaigns uses an immutable query for the inspected revision until the
  operator applies new data. A pending selection disables the inspector.

The scene reads the selection from the address of the page on screen through
the dashboard codec. The session intake filters on `harness` and `machine`
parameters of its own; they are not the selection, so on that page only a
list in the codec's own form is read.

### 2. The relief is the selection's activity by day and hour

- The time axis uses days up to 120 days and whole weeks beyond. Long
  periods group enough weeks per column to fit the 120-column grid. The
  inspector and the scene use the same boundaries.
- Depth starts at 05:00. Early hours keep their calendar day's column.
- Height is `(sessions / busiest cell) ^ 0.42`, resampled to 80 rows by 120
  columns.
- Behind the rows stands a wall: the cumulative activity of each column,
  normalised, raised to 0.7 and smoothed along the width.
- A range of one day is drawn as a chain across the hours of that day.
- A selection with no session lies flat: no wall rises, and no range is
  reported on the scene element.
- The green crest lights the rows that carry summits, not the nearest rows.
- A pulse marks the present when the latest session is at most thirty
  minutes older than the report. It is a DOM element, placed by a TypeScript
  twin of the shader's projection.

The measure is still a plain count of sessions, so no price-provenance
qualifier applies (ADR 0015, ADR 0016).

### 3. One WebGL2 renderer, no library

The scene is drawn by one module on a WebGL2 context, without a dependency.
The geometry is static. The heights of the previous and the next selection
are two textures sampled in the vertex shader, where the projection also
lives. Rows are drawn far to near, each as an opaque night curtain and then
its line, so nearer rows hide farther ones without a depth buffer. A curtain
stops just under the line of the row in front, which fills the night under its
own; only the nearest row's reaches the floor. Filled down to the floor, every
curtain shaded the ground once per row, and a software rasteriser paid that in
full: one paint held the page for 1.7 s on two cores, 0.4 s since. Line
anti-aliasing, the glow, the clearings around text (a mask texture), the
bottom dissolve and the fade toward the title are computed in the fragment
shader.

The model (relief, projection, light, clearings) stays pure and unit-tested;
the renderer only uploads and draws.

### 4. Motion

- A change of selection blends the two height textures over 1.1 seconds,
  nearest rows first; the wall rises or lies down with it.
- The relief breathes on a time uniform, at most thirty frames per second.
- A glint lights one ridge at a time.
- The frame loop stops while the document is hidden. Under
  `prefers-reduced-motion: reduce` there is no breath, no glint and no blend:
  a new selection is painted at once.

The canvas remains decorative. A separate inspector lets the operator
hover for counts, click or drag to select a period, and zoom out with
Shift-click. The keyboard and the header also expose these actions.
The scene stays hidden in light mode, print and forced colours. Clearings
keep text legible. The deterministic paint signal names the layout and
the relief, and the element carries `data-scene-moving` while a blend runs.

### 5. Without a GPU

- Where the browser gives no WebGL2 context, the relief is absent. The night
  glow and the grain remain, and no error is shown.
- On a software rasteriser the scene paints on change only, as under reduced
  motion. A context is software when the browser refuses it under
  `failIfMajorPerformanceCaveat`, or when its unmasked renderer name is a
  software rasteriser (SwiftShader, llvmpipe, softpipe). The name is needed
  because headless Chromium grants SwiftShader under that flag.
- The Canvas 2D painter is deleted. There is no fallback to it.

## Consequences

- The browser sends one `GET /rpc/report/activityRange` for each selection it
  has no fresh answer for; the document's own selection is still rendered on
  the server. The per-route request counts of the browser suite change only
  where a test changes the selection.
- CI's Chromium renders on SwiftShader, so the browser suite covers the
  painted scene, its guards and its legibility, not the blend or the breath.
  Those are covered by the unit tests of the model and by captures on a GPU.
- ADR 0119's first-load note still applies; the closure delta rule of ADR
  0105 covers the renderer and its shaders.

## Open

A scene for the light scheme is still not decided.

## Rejected alternatives

- **Three.js or another rendering library.** The scene is one static mesh and
  two shaders; a dependency would have cost more first-load weight than the
  whole scene.
- **Animating the Canvas 2D painter.** Each frame would have rebuilt every
  path on the main thread.
- **Keeping the 2D painter as a fallback.** Two painters would have to stay
  pixel-compatible, for machines where the relief is only decoration.
- **A second procedure for the selection's activity.** The shell would have
  held two reads of the same measure; the existing read took the selection
  as its input instead.

## Evidence

- `packages/report-core/src/report-activity-range.test.ts`,
  `packages/usage-store/src/served-report-activity-range.test.ts`,
  `packages/web-contract/src/report.test.ts`: period forms, filters, bounds
  and the contract.
- `apps/web/src/lib/query/options/activity-range.test.ts`,
  `apps/web/src/lib/features/shell/activity-range-load.test.ts`: the
  selection of an address, its query and its invalidation.
- `apps/web/src/lib/features/shell/ridgeline-relief.test.ts`,
  `ridgeline-scene.test.ts`: the relief, the projection, the light and the
  blend.
- `apps/web/e2e/shell-scene.spec.ts`: the painted scene, its guards and the
  measured legibility.
