# Plan 160: One report destination over two adapters

## Scope

Plan 138 J stopped at inventory because the browser suite exercised a
separate report. This plan closes ARCH-04. Its original December 7 design
was checked against `30bd3318`. The later navigation owner resolves routed
details, and the shared toolbar reads linked selections and revision-bound
activity. Both must reach the same browser clients as the report.

## Implementation

| Packet | Outcome |
| --- | --- |
| A | An in-memory oRPC link answers the report and session contracts from synthetic projections. It retains previously served revisions, honors cancellation and refuses missing revisions. |
| B | The report receives a presentation for its runtime. The demo keeps its badge and synthetic status and omits provider status and quota history. |
| C1 | The root constructs the report and session clients once. The bootstrap and destination use the same runtime. Production omits the fixture through the development guard. |
| C2 | The report owner mounts a single destination after bootstrap. The browser resolves the initial demo and test reads. The production document still adopts the server's hydrated state. |
| D | Removed the separate destination, the duplicate read state machine and the redundant payload. Updated the browser tests, bundle guard and [isolation policy](../docs/adr/0003-isolated-synthetic-runtime.md). |

The demo never opens a store or sends report requests to the server.
Browser tests can use the isolated quota fixture. Label changes in a
synthetic report persist across route changes within the browser page and
reset on reload. The data gate acts on
destination reads, leaving bootstrap and filter suggestions independent.

## Decisions and verification

The operator retained the demo identifiers and approved updating Linux visual
references after inspection. The shared freshness line replaces the previous
header text. This shortens the header illustration on Sessions and shifts the
content below the Overview heading. The fixture totals stay the same.
The drawer uses the same navigation as production. Its reference is unchanged.

The integration tests exposed four differences that the old synthetic
component obscured. An edited campaign label must carry into the drawer.
A failed retry must be announced. Moving through the Overview with the
keyboard must preserve the campaign aggregate when returning to it. A
keyboard step outside the current page needs the active query to look up
its neighbors. Direct links to unloaded sessions keep navigation disabled.
The cache and the synthetic transport share a browser lifetime so a return
from another route can use a cached revision.

Verify with `bun run verify`, `bun run test:e2e`, `bun run test:e2e-demo`
and `bun run test:e2e-production`. The report tests exercise both the
in-memory transport and server rendering. The browser cases cover cancellation,
a failed retry, keyboard navigation through sessions outside the current page,
the real export toolbar, and the absence of business requests from the demo.
The dev/build probe verifies the pending report shell served before the
browser loads its fixture. The production probe still requires Overview.
