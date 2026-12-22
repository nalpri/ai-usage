# Plan 162 · Report maintenance

**In review · 14 December 2026 · [Baseline 326e2b7f](https://github.com/nalpri/ai-usage/commit/326e2b7f94efe39b63a487052f342655912dc372)**

Keep valid searches intact from the dashboard to the selected report revision.
Make the reference tests reproducible across time zones. Give each rule for
reading, merging and presenting a report a clear owner while preserving the
checks at each public entry point.

## Pull requests and branch dependencies

| Packet | Scope | PR base | Status |
| --- | --- | --- | --- |
| B | Baseline and overlapping changes | — | Verified at `326e2b7f` |
| R | Focused report rules from plan 161 D | `main` | In review [#254](https://github.com/nalpri/ai-usage/pull/254) |
| U | Search requests and identity | #254 | In review [#264](https://github.com/nalpri/ai-usage/pull/264) |
| C | Served query catalog | #264 | In review [#267](https://github.com/nalpri/ai-usage/pull/267) |
| S | Session projections and paging | #267 | In review [#269](https://github.com/nalpri/ai-usage/pull/269) |
| T | UTC reference and local calendar assertions | `main` for both | In review [#259](https://github.com/nalpri/ai-usage/pull/259) and [#268](https://github.com/nalpri/ai-usage/pull/268) |
| F | Focused report expectations | #259 | In review [#270](https://github.com/nalpri/ai-usage/pull/270) |
| M | Portable snapshot winners | `main` | In review [#258](https://github.com/nalpri/ai-usage/pull/258) |
| L | Local merge inputs | `main` | In review [#261](https://github.com/nalpri/ai-usage/pull/261) |
| E | Typed CLI reads | #261 | In review [#266](https://github.com/nalpri/ai-usage/pull/266) |
| Q | Quota history dispatch | `main` | In review [#262](https://github.com/nalpri/ai-usage/pull/262) |
| H | Report assembly exports | `main` | In review [#263](https://github.com/nalpri/ai-usage/pull/263) |
| W | Work lifecycle and accessible labels | `main` | In review [#265](https://github.com/nalpri/ai-usage/pull/265) |
| V | Product scope | — | Scope verified, all capabilities retained |

**B · Establish the baseline.** The baseline includes the
[shared report destination](160-one-report-destination-over-two-adapters.md).
[Plan 161](https://github.com/nalpri/ai-usage/pull/260) already covers R in
packet D. The PR base column identifies the branch each change builds on.

**Verification order.** Check M, L and H together for portable output and
E with Q for quota behavior. Compare F against the original reference after
applying R through S. Include the independent local calendar fix #268 when
checking search and calendar behavior outside UTC. With #254 and all twelve
changes in this plan applied together, the same 429 synthetic search and
calendar checks passed separately in UTC, Europe/Paris and America/New_York.

## Correctness

**U · Preserve search text.** A direct request accepts 512 UTF-16 code units
before trimming. Lowercasing 257 copies of `İ` produces 514 units. Reapplying
the input limit to that result rejected a valid search. Each entry now
decodes the input into two immutable values. The transport keeps a bounded
spelling and the full lowercase text determines matches, cache keys and
response identity. The browser also uses the server's 16 KiB URL limit so
long activity reads keep their GET method.

Check Sessions, Campaign children, neighbors, Overview and Breakdown with
256, 257, 300 and 512 copies. A direct 513-unit input must fail before any
read. The dashboard still trims links first. Test changing caller-owned
fields after constructing the request, stale cursors and replies with the
wrong revision or fingerprint. Functional and production browser checks
covered long searches, keyboard focus and the HTTP request. A synthetic
Sessions call went from ten lowercase operations to three and kept five
serializations. These counts establish no latency improvement.

**T · Fix the test calendar.** The focused report fixture produced 6,384
cases in UTC and 6,283 in Paris and New York. In #259 an isolated UTC
process evaluates the fixture and the parent compares every name and value
to the recorded reference. Separate in-memory and SQLite projections cover
23-, 24- and 25-hour Paris days, including the repeated hour. Partial days
keep their exact summary and omit full-day totals. In #268 three tests
for search ranges and Overview records now derive the expected boundaries
from the local calendar. Both changes leave the application clock alone.

## Report rules and tests

**R · Separate focused report responsibilities.** Coverage, projections,
successful decoding and ordered error diagnostics formerly shared one
module. Plan 161 D separates those rules behind the existing public entry.
Select campaign roots before filtering and check coverage within each
aggregate. The 252 targeted checks included SQL parity and the 50,000-row
case. Preserve the differences between missing, zero and unpriced counters.

**C · Use one catalog.** The store and report-data previously selected
among eight query kinds independently. The reader now owns one catalog.
`prepareServedRevisionData` validates the request before reading the
revision once and binding the read to it. A trace callback cannot redirect
that read. Report-data enforces response budgets and maps preparation
errors. An `invalid-input` failure during execution retains its storage
cause. Verify `session-lookup` in the dispatcher and query plans. Invalid
requests must leave a missing store absent and fail before revision
resolution on a populated fixture.

**S · Separate Session paging and campaign views.** Three private modules
now own row presentation, campaigns and pagination. The query entry keeps
request and response identity and all 121 exports. Resolve campaign roots
before filtering. Neighbors follow the full filtered order across pages.
The packet passed 710 synthetic checks. Preserve drawer focus, cancellation
and scroll position when testing navigation past page one.

**F · Compact one expectation table.** A helper now names five invalid
variants for each of 211 fields or paths, covering 1,055 cases. It leaves
the expected refusals independent of the decoder. The original and expanded
tables and the actual results agreed on all 6,384 named outcomes, including
5,878 refusals. The change removed 853 lines net. Adding a synthetic field
took one helper call in place of five names, with comparable test duration.
Keep exceptions literal and reject missing, duplicate or changed cases.

## Portable reports, quotas and CLI

**M · Select each winner once.** Both merge and project listing repeated
the choice to recover a row's origin. Carry the winning input index into
projection and derive local authority from the trusted input list. The
eight-row fixture went from two passes and 16 deserializations to one pass
and eight. Six fixed-clock output digests matched. Exercise equal timestamps,
changing winners and duplicate warnings. Only a winning local row may
trigger a filesystem lookup.

**L · Read local inputs together.** `merge --local` previously resolved
the snapshot and configuration separately. One read now keeps the rows,
aliases and groups on revision A while B becomes current and pruning runs.
Without `--local`, configuration remains optional. Verify the serialized
snapshot version and machine provenance. Grouping warnings in the file
keep their reasons and omit private group identifiers and selector paths.

**Q · Validate quota history at each public entry.** A successful live
request went from three decodes after oRPC to two. The Web reader validates
before loading storage. Direct report-data callers retain their own check.
Tests covered the baseline and the [quota change](https://github.com/nalpri/ai-usage/pull/250).
Preserve cancellation, range anchors, point limits and isolation of demo
and browser fixtures.

**E · Keep CLI failures typed.** Six readers previously converted effects
to promises and back. Report, snapshot, portable configuration, machine,
quota head and quota history reads now keep typed Effect failures through
command execution. Cancellation is cooperative during synchronous SQLite
work. Interrupting a pending read produced no output and returned 130 for
`SIGINT` or 143 for `SIGTERM`. Only `machine-unavailable`, `schema-too-old`
or `store-missing` can trigger machine initialization through the engine
and one retry.

**H · Limit assembly exports.** Three assembly helpers had no supported
workspace callers. Remove `captureReport`, `reportAssemblyInputFingerprint`
and `reportCaptureFingerprint` while preserving the publication path. The
stored digest fixture stayed unchanged. Verify that clock-only changes
allow renewal and changes in source authority prevent unsafe reuse.

## Work and product scope

**W · Isolate the eight lifecycle steps.** The Work view previously
combined lifecycle states and labels with list and navigation rules. The
compact row and rail now share the same state ordering and accessible
descriptions. Unread evidence must stay visible. Preserve the four views,
URL behavior and keyboard access. The change passed 406 Work checks,
29 server-rendering checks and 28 Playwright cases.

**V · Retain existing capabilities.** Keep Work, Delegation, Skills and
Sync intact. Future product decisions belong to the product owner. Evaluate
concrete tasks such as resuming work, completing a delegated review,
inspecting or editing a skill and recovering a transfer before changing
those workflows.

## Repeating the checks

Use isolated fixtures and the [development checks](../docs/development.md#tests).
Run `bun run verify` on the combined changes. Run `bun run test:e2e`,
`bun run test:e2e-demo` and `bun run test:e2e-production` for affected
browser flows. Follow the [scroll benchmark](../docs/session-scroll-benchmark.md)
when paging changes. To check the calendar reference and the local day
expectations specifically, run these tests from the repository root.

```sh
for zone in UTC Europe/Paris America/New_York; do
  TZ="$zone" bun --no-env-file test \
    ./packages/report-core/src/focused-report-query.characterization.test.ts \
    ./packages/report-core/src/focused-report-query.test.ts \
    ./packages/usage-store/src/focused-report-query-sqlite.test.ts \
    ./apps/web/src/lib/features/report/composition/report-search.test.ts || exit 1
done
```

Stop the affected change if it weakens a public validation check, changes
stored formats, exceeds existing query or response budgets, or requires
a real store. Keep the failing fixture and compare against the same base
before revising expectations.
