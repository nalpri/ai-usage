# Reports: CLI, output formats and the interactive report

How to read usage once ai-usage is installed: the command-line report and its
options, the output formats, the provider quota view and its JSON feed, and
the interactive web report. Installation and the first run are in the root
[README](../README.md); merging several machines is in
[multi-machine usage](multi-machine.md).

## Command-line report

Default report (per-session table + analytics):

```sh
bun run cli
```

Limit the displayed session table:

```sh
bun run cli -- --limit 20
```

Filter by recent activity:

```sh
bun run cli -- --since 30d
```

Filter by harness:

```sh
bun run cli -- --harness codex
```

`bun run cli -- --help` prints every subcommand and option.

## Options

- `--since <24h|30d|12w>`: only sessions active since the duration
- `--harness <claude|codex|opencode|cursor>`: filter one source
- `--project <name>`: filter by project directory basename (substring match)
- `--min-tokens <n>`: hide tiny sessions (default 1)
- `--limit <n>`: limit only the displayed table; analytics still cover all filtered rows
- `--sort date|tokens|cost`: choose table sort
- `--wide`: add Machine, duration, turns, tool calls, and line delta columns
- `--no-cursor`: skip Cursor
- `--stored`: read the last compatible published revision without refreshing (see [Fresh and stored reads](#fresh-and-stored-reads))
- `--no-color` / `--color`: control ANSI color output (default: auto)
- `--json` / `--csv` / `--payload-json`: pick an output format (mutually exclusive)

`merge` accepts one or more snapshot file paths plus the same report options.
Add `--local` to include this machine's local history. The CLI reads local rows,
project aliases and project groups together from the revision the engine
published. Without `--local`, the CLI uses the current stored grouping rules
when available and can merge files without a local store. An incompatible
store produces an error. Snapshot exports keep raw project names and omit
the private grouping configuration. The terminal prints detailed grouping
warnings. The file carries their reasons without group IDs or selector paths.

Merged CSV/JSON payloads include row provenance (`source.machineLabel`, `source.machineId`, harness key, and source session ID) when available. The terminal table shows `Machine` in `--wide` mode.

## Output formats

The default output is a terminal table with an analytics summary. The same report can be emitted in other formats:

JSON:

```sh
bun run cli -- --json
```

CSV:

```sh
bun run cli -- --csv
```

`--payload-json` prints the full report payload for compatible consumers.

## Cost columns

- **`$API`** estimates the value at standard API prices from local token counters and the editable pricing table in `packages/report-core/src/pricing.ts`. A `≥` value is the known subtotal when only some model segments have pricing. Wholly unpriced usage remains unknown.
- **Missing counters** are counted separately from missing prices. Overview’s Pricing coverage uses sessions with measured usage. Busiest day, the activity calendar and Punchcard count missing sessions within each day or hour. A fork counted by its root is covered only when that bucket also contains the measured root. An unmeasured total reads `—`, while a measured free model still reads `$0.00`. A session drawer includes the value of a measured automated review even when filters hide that review.
- **`$Actual`** is out-of-pocket spend when a harness reports it. Subscription products bill differently from per-token API rates, so the two columns can diverge.

## Fresh and stored reads

Normal CLI reports are fresh: they ask the usage engine to collect and publish,
then read the committed revision. When no engine is running, the command starts
one bounded foreground engine and reaps it after publication. To read the
latest compatible stored revision without starting an engine, use:

```sh
bun run cli -- --stored
```

If the engine stops after a compatible revision is published, Web and
`--stored` CLI reads continue while fresh and usage-domain mutating actions
fail explicitly. A live protocol mismatch fails closed instead of starting a
competing writer.

When a signal interrupts a pending store read, the CLI exits without printing
a result. Ctrl-C (`SIGINT`) gives exit code 130 and `SIGTERM` gives 143.

## Collection sources

The usage engine runs collection independently from browser visibility.
Collection sources include Claude, Codex, OpenCode, and Cursor sessions; Codex,
experimental Claude and OpenCode usage limits; RTK savings; Claude Desktop
sessions; executor capabilities; checkout status; pull requests; and Jira
issues. Each source has separate policy, detection, lifecycle, outcome, and
cadence state on `/sources`. Sparse policy overrides live only in
`~/.config/ai-usage/config.json`; repository config cannot enable background
work. The CLI reads the repository config (`ai-usage.config.ts`) from the AI
Usage installation, or from `AI_USAGE_ROOT_DIR` when set, never from the
directory it is started in. Disabling a source, missing input, empty output, or
failure never deletes what was collected before.

If RTK (a token-killer CLI proxy) has a local history database at
`~/Library/Application Support/rtk/history.db`, sessions are enriched with the
token savings RTK achieved. Each RTK command is matched to a session by project
path and time window. Savings are persisted as an RTK-owned contribution
separate from the collector-owned base row, so later base re-imports, no-match
runs, disablement, and restarts preserve the last durable enrichment.

How collection, publication, the single writer and the control plane fit
together, and how to back up the SQLite store, is described in
[architecture](architecture.md) (see "Runtime and process ownership" and
"SQLite backup and recovery").

## Provider quota

Request fresh subscription quota observations from the enabled provider sources, then render the newest durable local observation for each provider:

```sh
bun run cli -- quota
```

Codex uses the installed `codex app-server`. Claude uses an experimental Agent SDK API whose shape may change, so an incompatible or unavailable response is recorded as unsupported instead of failing the complete quota view. A Claude Code that is signed out is recorded as `auth-required` instead; the JSON feed (`quota --json`, `quota --stored --json`) and the web report carry that state. The provider clients own communication and authentication; after collection, `ai-usage` reads the newest durable observations. ai-usage never reads provider credentials or stores or logs their raw payloads. The supported sources per provider are detailed in [provider quota data sources](provider-quota-data-sources.md).

If one refresh fails and a durable observation exists, the command renders the available observations while the `cli.quota` diagnostic boundary is degraded. Without a durable observation, it reports `No stored provider usage-limit observation is available.` A paused source is distinct from provider unavailability; the command fails only when every provider quota source is paused and identifies the source IDs to re-enable.

To show the newest stored observation per provider without refreshing, add `--stored`. It never starts or contacts a usage engine and never polls a provider; a machine that has never collected shows the empty state rather than an error:

```sh
bun run cli -- quota --stored
```

`quota --history [24h|7d|30d]` prints a trend from stored observations only (default `7d`).

### Quotas page

Open [Quotas](../apps/web/src/routes/quotas/+page.svelte) from a provider ring
at the bottom of the dock, **View quota history** in Overview, or **Manage →
Quotas** on mobile. Each measured provider shows its current usage and next
known deadlines. Choose a window to inspect its history. **Refresh** rereads
local data without starting collection.

The report toolbar shares period, harness and machine selections across pages.
Select **All time** to include the complete stored history for the selected
source, or choose a preset or custom calendar interval. An explicit click on a
ring includes that harness if a previous selection excluded it. Session-only
criteria stay in the address for the return trip. Provider-wide quotas cannot
be attributed to a session origin, project, model or text match.

**Forecast** compares live windows of the same duration in provider colors.
Selecting a model-specific window replaces that provider's line and labels
the model. The other providers keep their provider-wide comparison lines.
Each other provider contributes one provider-wide window from its most
recently observed matching account. The number beside an ambiguous provider
matches the account number above. Select a meter above the chart to focus another
window or account. The shared period controls the observed portion. The time
scales on either side of **Now** adjust independently to keep the upcoming
deadlines in view. A clock marks a reset and a filled diamond marks an early
drop. An outline diamond indicates uncertain timing. Select a marker to
inspect the two readings that bracket the decrease.

Dashed lines show estimated demand through each provider's next fixed reset.
Demand above 100% indicates how far the current pace would exceed the allowance.
The plot stops at 250% and the summary retains the full estimate. A window
already at 100% stays there because additional demand is unknown. A provider
block below 100% stops the projection and appears in the window summary.
Use the pointer, touch or arrow keys to inspect a time across providers.

The estimate extends net percentage growth over elapsed time in the current
cycle, using up to seven days of the selected history. A drop, change of plan
or duration, missing value, or deadline shift greater than a minute ends the
sample. Gaps over 30 minutes reduce coverage. Longer windows require six
hours of coverage, at least half the sample, and no break longer than 12 hours.
Five-hour windows require 30 minutes of coverage with no such gap over 30
minutes. A fresh matching reading and a fixed deadline are required. The
estimate assumes the same pace continues, including idle periods. Shorter
selections can change the pace or leave too little history to project.

Choose **History** to focus on one series. Historical periods open directly
in this mode. **Peak** shows the highest observed usage in each local calendar day, week,
month or year. A short bar on the baseline represents a measured zero. Empty
periods have no measured value. **Readings** shows individual changes. The
curve stops across an unknown value, a change in allowance, or more than 30
minutes without readings. Hover, touch or use the arrow keys to inspect the
chart. **View readings** opens its observations inline.

The summary separates successive plans, including a return to a previous plan.
A moving estimate during inactivity never counts as a reset. An early drop is
a measured decrease before the previous deadline. A scheduled reset requires
a decrease across the deadline, a later deadline and readings within 15
minutes on both sides. Average unused quota uses the remaining share at the
last reading before each scheduled reset. Unobserved last-minute use can
overstate the estimate. Time at the limit excludes gaps. Readings older than 30
days are thinned to one per hour, so these statistics start 30 days ago and the
page says so when the selected period is longer. Older drops stay listed, often
with uncertain timing, and an older peak can miss usage between two readings.
Truncated, unreadable or replayed history cannot supply these statistics.

For Codex, **Match public resets** asks the web server for the public
[announcement timeline](https://codex-reset.com/) on demand. The request contains
no account data, quota readings or browser credentials. The server caches the
public result in memory for five minutes and flags cached results on failure.
A matching announcement falls between the two local readings. It cannot confirm
eligibility. Saved reset grants are listed separately. The available count and
expiry come only from the [Codex app-server](https://learn.chatgpt.com/docs/app-server)
when collected. Earlier readings have no saved reset data. No action on this
page redeems or purchases a reset.

### Quota JSON feed

Add `--json` to either form to print the same observations as a provider-status dataset on stdout, with nothing else on stdout and diagnostics on stderr:

```sh
bun run cli -- quota --json            # refresh, then emit
bun run cli -- quota --stored --json   # emit what is stored
```

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-10-12T09:00:00.000Z",
  "providers": [
    {
      "generatedAt": "2026-10-12T08:58:00.000Z",
      "key": "codex",
      "label": "Codex",
      "machineId": "…",
      "plan": "pro",
      "source": "live-api",
      "state": "ok",
      "windows": [
        {
          "blocked": false,
          "group": "5h",
          "id": "primary",
          "label": "5h",
          "limitSeconds": 18000,
          "remainingPercent": 80,
          "resetsAt": "2026-10-12T13:00:00.000Z",
          "scope": "global",
          "usedPercent": 20
        }
      ]
    }
  ]
}
```

The shape is `ProviderStatusDataset` from `packages/report-core/src/provider-status.ts`. The top-level `generatedAt` is the time of the read. Each provider's `generatedAt` is the most recent time this reading was observed; identical consecutive readings are merged, so a steady provider keeps advancing it. ai-usage judges freshness before printing, so a consumer never re-derives it: a `live-api` reading, or a `local-history` reading recovered from Codex session logs, whose `generatedAt` is more than 15 minutes old reports `state: "stale"`. Readings already `error`, `auth-required`, `stale` or `unsupported` keep that state. The web report dates readings the same way but never ages session-log readings, so the two can disagree on the state of an old session-log reading. Exit codes match the human view: `quota --json` exits 1 when every provider source is paused and 0 for a degraded refresh. `quota --stored --json` exits 0 with `"providers": []` only when no store exists yet; a store that exists but cannot be read exits 1 with the error on stderr. `--json` and `--stored` cannot be combined with `--history`.

`quota --stored --json` is the supported integration seam for desktop and status-bar consumers: poll it as often as needed, and run `quota --json` (for example from a timer) to refresh. Consumers must check `schemaVersion`; an incompatible change to the dataset increments it. Reading the SQLite store or the engine control plane directly is not supported.

## Interactive report

`bun run dev` (or `bun run start` after a build) serves the web report. It opens on Overview and lets you:

- switch between **Overview, Sessions, and Analysis**; Analysis offers Models, Harnesses & providers, and Projects;
- open **Campaigns** to explore related agent sessions as a temporal hierarchy, collapse descendants, compare recorded overlap, and open any node in the existing session drawer;
- switch Campaigns to **Project timeline** to compare projects and campaigns on one UTC scale, expand one campaign's sessions, or collapse a project;
- filter by date range with presets or a custom range, and read the activity timeline;
- analyze local Claude, Codex, and OpenCode chronology from the unified session drawer, using each harness's recorded, partial, or unavailable timing semantics;
- inspect source-dependent repository, branch-span, commit, and recorded pull-request facts when the harness owns them;
- show/hide columns (input/output/cache tokens, RTK savings, durations, turns, tools, line deltas, …), sort, and filter by field;

All exploration state (active view, filters, range, sorting, visible columns) is persisted in the URL, so a report link reopens exactly where you left off.
Detailed prompt bodies are read only on demand from the source machine's local history and may be truncated by safety budgets; that separate prompt collection is not added to report revisions, snapshots, sync payloads, or exports. Normal session names can still come from source-provided or prompt-derived titles and are portable report fields. Claude fallback names are technical identifiers rather than prompt bodies. Provider pull-request lookup is also local and on demand: it runs only after an explicit action, and its result remains ephemeral. Claude's session span is never presented as complete active time because recorded turn durations may cover only part of a session. See [session analysis data sources](session-analysis-sources.md) for the exact guarantees and limitations of each harness.

The other destinations of the left rail have their own documents: the Work
view in [Work view setup](work.md), Skills in
[skill management](skills-management.md), Sync in
[multi-machine usage](multi-machine.md#import-or-export-stored-usage-in-the-web-app)
and Delegation in [delegation](delegation.md). Sources shows the collection
sources described above.

### Search text

The search field accepts up to 512 UTF-16 code units. A character such as an
emoji can use two units. The dashboard trims surrounding spaces when reading
a link. Direct requests count the spaces toward the limit before trimming.

Sessions, Campaigns, Overview and Analysis use the full lowercase search text,
even when lowercasing makes it longer. For example, each capital `İ` becomes
an `i` and a combining dot. A direct request over the limit fails validation.
It never runs a shortened or unfiltered search.

### Campaigns

Closing a session panel returns keyboard focus to its opener when that session
is still available.

Campaigns are observed root-session groups, including standalone sessions; they
are not durable Work threads. The list is paged, and selecting a campaign loads
its members independently of the list filters. Its Agent Map uses recorded start
and end timestamps in UTC: overlapping session lifetimes do not prove concurrent
active compute. Each lane hangs in a relationship gutter under the session that
launched it. When the harness dated the launch, a connector leaves the parent's
line at that instant and a dotted line runs to the child's first recorded
activity. Without a recorded launch the gutter link is dashed and no launch time
is inferred from the child's start. Launches are read from
`session_launch_edges` through the `session.launches` procedure, by bounded
groups of the loaded members; a machine merged from elsewhere has no edges, so its
campaigns keep the gutter alone. Two or more automated reviews fold into one counted
lane that unfolds in place. The time scale follows the visible rows by default, and
can show all launched sessions or the whole campaign. Missing parents, incomplete timing, unloaded members, and partial
token counters are disclosed beside the affected information. Titles reuse
published session labels and existing local campaign names; generic children
inherit parent context without fetching prompts or calling a model. `bun run
demo` includes an isolated example with nested and parallel agents.

### Project timeline

The Project timeline reuses the same paged discovery filters. Campaign bounds
cover all recorded members; only the expanded campaign loads individual session
rows. The shared scale fits the loaded campaigns within the selected period, and
clipped intervals are marked. Period filters retain the report's recorded-activity
semantics: they do not search for every session whose lifetime overlaps an
arbitrary historical period. Project bands preserve gaps between campaigns and
do not claim continuous work. `campaignView=timeline` preserves this view in the
URL; a selected campaign outside the loaded page can still open in the Agent Map.
