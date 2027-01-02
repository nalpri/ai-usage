# Public package interfaces

The `exports` map in each workspace package's `package.json` is the complete
list of its entry points. The guide below describes selected entry points and
their intended consumers.
Cross-package imports must use declared package exports, never private `src`
paths or relative workspace paths.

## `@ai-usage/effect-runtime`

- `.`: domain-free schema-v2 wide-event model, process resource service,
  boundary runner, hop measurement, sanitization, tagged-error policy, and
  capture/no-op/test sinks.
- `./node`: Node console projection, bounded private NDJSON sinks, delivery
  diagnostics, log-directory resolution, cooperative locking, rotation, and
  retention.

This package imports no other `@ai-usage/*` package.

## `@ai-usage/api-client`

The client of the Rust web API. The static pages call it. The application in use
still calls `@ai-usage/web-contract` procedures. It is
[generated](generated-tooling-ownership.md) from the description of that API.

- `./campaign`, `./quota`, `./report`, `./session` and `./sync`: one function per
  operation of the namespace. Each gives the answer, a refusal of the server, or
  a failure of the call. No part of an answer that the description does not
  allow is given.
- `./schemas`: the types of the requests, answers and refusals, and their checks.

This package imports no other package.

## `@ai-usage/report-core`

- `./analytics`: analytics summary and grouping.
- `./csv`: usage-row CSV serialization.
- `./codex-work-observation`: bounded local native request, acknowledgement,
  exact-answer and provenance contracts; never portable usage-row content.
- `./datasets`: typed report datasets.
- `./focused-report-query`: strict bounded support, Overview, and Breakdown
  contracts.
- `./harness-metadata`: harness keys, labels, and metadata.
- `./merge-bundle`: portable merge-bundle contracts.
- `./perf-flag`: the one typed reader of the `AI_USAGE_PERF` benchmark flag,
  over an environment its caller passes in.
- `./portable-usage`: portable usage helpers.
- `./pricing`: pricing and cost approximation.
- `./project-alias`: legacy project-alias configuration.
- `./project-group`: project-group configuration and selector matching.
- `./provenance`: usage-row provenance.
- `./work-thread-view`: task readings and volume. The report assembler and the
  Work contract use `workThreadVolumeCoverage` to classify missing or partial
  counters separately from gaps in pricing.
- `./work-thread`: task and command contracts. `decideWorkThreadCombination`
  selects the task to keep and evaluates the reasons a combination is
  blocked. Preview and confirmation use the same decision. Confirmation
  checks the participants and revisions again and reads current membership
  and link facts inside its transaction.
- `./provider-quota`: provider-neutral quota observations/history.
- `./provider-status`: provider status windows and reset helpers.
- `./report-activity-range`: the shell's activity range contract (sessions per
  local day over the 30 days ending on the local day of a report's
  `generatedAt`, dense): window arithmetic, assembly from day counts, and the
  strict wire parser.
- `./report-budgets`: frozen row/byte/query/import budgets.
- `./report-capture-fingerprint`: semantic capture fingerprinting, and the one
  definition of what a fingerprint leaves out (the publication clocks).
- `./report-data`: serialized report payloads and preparation.
- `./schema-boundary`: the one boundary decoding policy: owned and
  foreign parse options, issue paths, the Standard Schema adapter, the
  stored-fact guard, the UTF-8 byte bound and the exact empty object.
- `./session-detail-request`: lightweight canonical detail request parsing,
  fingerprint, and shared validation error, without loading response validation.
  These exports remain available through `./session-detail`.
- `./session-detail`: strict detail request, anchor, comparison, and local
  projection contracts.
- `./session-lineage`: parent/root session normalization.
- `./session-query` owns Session request and response identity. Campaigns
  resolve their roots across the full revision before filtering. Each page
  item carries the full campaign's observed chronology. Page cursors bind
  the revision and request fingerprint. Neighbors follow individual Sessions
  across the full filtered order, independent of page boundaries.
- `./session-launch-query`: request, answer and bounds of the recorded launches
  of a group of parent sessions. A parent whose capture was never stored is
  absent from the answer, which differs from a captured parent with no launch.
- `./campaign-map`: pure temporal hierarchy and bounded-member metrics for a canonical served campaign.
- `./session-vcs`: bounded credential-free repository/branch/commit/PR facts.
- `./skill-observation`: the persisted skill-observation fact, parser, producer
  completeness, and storage bounds.
- `./skill-observation-evidence`: the pure evidence policy for tier capability,
  observable harnesses, categorized loss, response clamps, and whether an
  invocation-absence claim is supportable.
- `./skill-observation-summary`: the pure fold from observations into the
  presented per-tier, per-harness dataset, preserving the nullable end-to-end
  producer-proof deadline supplied by its reader.
- `./snapshot`: portable usage snapshots. `mergeUsageSnapshotsWithProvenance`
  pairs each winning row with its input index so `report-data` can apply the
  caller's source authority. The index stays out of portable files and the
  `mergeUsageSnapshots` result.
- `./source-control`: canonical source identifiers, policies, status, command,
  and event contracts. `sessionSourceDefinitions` lists the session sources
  in refresh order. Each `SessionSourceDefinition` pairs a `SessionSourceId`
  with its harness and label. The engine uses this roster for registration,
  report refresh and RTK scheduling. Machine policy and detection remain
  separate from membership in the roster.
- `./types`: usage-row and provenance types.
- `./usage-row`: usage-row derivations and shared model identity checks for
  stored rows and collector caches.

The Session and focused report request parsers return normalized search text.
Their `prepareSessionQuery`, `prepareSessionCampaignChildren`,
`prepareSessionNeighbor`, `prepareFocusedOverview` and `prepareFocusedBreakdown`
counterparts also bind a fingerprint and result validator to the decoded
request. Web and SQLite use `request` for matching and `transport` when
crossing another raw request boundary. Both snapshots are frozen after decoding.
The caller retains ownership of its original input. There is no wire format
for a prepared value.

`report-core` is pure: no filesystem, SQLite, host identity, process
environment, Effect runtime, browser, or app state; it may use the validation
modules `effect/Schema`, `effect/SchemaIssue`, `effect/SchemaAST`, `effect/Exit`
and `effect/Result`. Its callers read host facts and pass them in
(the snapshot's platform and host name come from the CLI). It may hash
(`node:crypto` `createHash`, Web Crypto), manipulate paths as strings
(`node:path`), generate identifiers, default a clock that callers can pass, and
default the report time zone to the host's (`systemReportTimeZone`, which reads
`Intl` and so follows `TZ`). A Biome override for the package guards against
an accidental host read. It is a deny list, and `biome.json` (the report-core
override) is the list. It rejects host modules: every `node:` and `bun:`
specifier, subpaths such as `node:dns/promises` or `node:path/posix` included,
except exactly `node:crypto`, `node:path` and `bun:test` (`bun run lint`
reports imports, re-exports and literal `import()` of these; a bare built-in
name such as `net` fails `bun run check` through `useNodejsImportProtocol`),
and it denies
host, network, worker and browser globals, with `Function`, which can rebuild
them from a string (`bun run check` reports these). Because `require`,
`globalThis` and `global` are denied, a `require` or a read through
`globalThis` or `global` is rejected. The package boundary check separately
keeps `bun:sqlite` to the storage packages (`sqliteDriverPackages` in
`tools/package-boundary-reviewed-rules.ts`). A deny list is not a proof:
anything it does not name passes lint and is kept out by review. Forms it does
not catch include, for example, `import.meta`, an `import()` whose specifier is
not a string literal, an expression that reaches a denied global without
naming it (`(() => 0).constructor` is `Function`), and a global the list does
not name, such as `Intl`, which `systemReportTimeZone` reads on purpose,
`performance`, left allowed as a clock like `Date`, or a browser global such as
`screen`.

## `@ai-usage/local-machine`

- `./campaign-label-config`: read-only campaign-label overrides for Web
  presentation after engine-owned mutations.
- `./claude-session-analysis`: bounded exact-session Claude reader.
- `./claude-session-facts`: pure Claude semantic facts.
- `./codex-session-analysis`: bounded exact-session Codex reader.
- `./codex-session-reading`: the Codex session reading shared by collection
  and the exact reader: one rollout read, the copy rule, the state-database
  metadata and the usage ownership decision.
- `./codex-skill-observation`: pure Codex catalogue and `SKILL.md` read
  observation extractors.
- `./errors`: local-history error/warning contracts.
- `./history-budgets`: shared local-history budgets.
- `./local-git`: bounded local Git metadata helpers.
- `./local-history`: injected hardened local-history storage.
- `./machine-config`: shared machine/config read and serialized transaction
  primitives.
- `./metric-validation`: finite/non-negative usage metric validation.
- `./opencode-schema`: shared OpenCode schema contracts.
- `./opencode-session-analysis`: bounded exact-session OpenCode reader.
- `./opencode-session-facts`: pure OpenCode semantic facts.
- `./platform-paths`: supported local input locations.
- `./private-storage`: owner-only/no-follow file primitives.
- `./session-detail`: harness-dispatched exact local analysis.
- `./skills-config`: field-scoped Skills config store; reads/writes only the
  `skills` field while preserving unrelated config.
- `./source-policy-config`: read-only current-machine source-policy overrides
  for server-side composition.
- `./text`: bounded text helpers.
- `./testing/codex-review-app-server`: executable fake Codex protocol for isolated
  collector and browser tests; resolve its path without importing it into a production runtime.
- `./testing/harness-home`: deterministic synthetic harness homes and mutation
  helpers for tests/E2E only.
- `./testing/memory-storage`: in-memory local-history test adapter.

This package is collector-independent and must not import local collectors,
report-data, the store, engine/runtime, or apps. Web production imports are
restricted exactly to `@ai-usage/local-machine/campaign-label-config`,
`@ai-usage/local-machine/session-detail`,
`@ai-usage/local-machine/skills-config`, and
`@ai-usage/local-machine/source-policy-config`.

## `@ai-usage/local-collectors`

- `.`: the provider quota batch sources the engine runs (Claude Agent SDK,
  Codex app server and rollouts, OpenCode usage limits), their collection
  errors and batch types; exactly the names other packages import.
- `./codex-app-server-client`: bounded native stdio transport and account identity
  qualification shared by quota observation and owned Codex review.
- `./codex-review-launcher`: one fixed-patch review with explicit account, capacity,
  model and policy qualification; owned interruption and partial-result evidence.
- `./collectors`: per-harness normalized collectors.
- `./rtk-enrichment`: RTK enrichment collection.
- `./perf`: the `AI_USAGE_PERF` span helpers (duration, CPU, resident set and
  JS heap around an effect or a promise; off by default, the wrapped work is
  returned untouched). `usage-engine-runtime` uses them for its source,
  import and publication spans. `report-data` keeps its own copy because it
  may depend on neither this package nor `effect-runtime`.

Only `usage-engine-runtime` may compose these production seams. Exact local
detail, machine config, scheduling, report assembly, and usage-store access do
not belong here.

## `@ai-usage/report-data`

- `.`: stored-only report payload/publication capture, explicit-config project
  projection, and pure report assembly.
- `./portable-report`: pure snapshot merge and project-source assembly.
- `./provider-quota-history`: bounded provider-quota history projection through
  the read-only store.
- `./report-activity-range`: the shell's activity range of the current served
  revision (sessions per local day, 30 dense days ending on the local day of
  its `generatedAt`), counted by the Overview's day aggregate
  through the read-only store; store failures stay typed.
- `./skill-observation-read`: the one bounded read of durable skill
  observations, folded and clamped to the caller's response caps.
- `./served-revision-query`: strict bounded support/focused/Session query
  execution through the read-only store. It maps preparation failures to
  `invalid-request` or `revision-mismatch`, enforces the result byte budgets
  and preserves storage failures, including `invalid-input` during execution.
- `./work-context-read`: the bounded Work context for one checkout or project
  label, a projection of the Work attention read through the
  read-only store, shared by `ai-usage work context` and the `work.context`
  MCP tool; typed, path-free failures.
- `./delegation-read`: delegation job views and lists for one store,
  read-only, projected with `report-core/delegation-job`; used by the MCP
  delegation tools; a missing store is a typed failure, never an empty list.

There are no collection, scheduler, source-adapter, one-shot writer, artifact,
lease, or subprocess exports. Production `report-data` code may import only
`@ai-usage/usage-store/reader` from usage-store; tests may use `./testing`, and
`./writer` is always forbidden.

## `@ai-usage/usage-store`

- `./performance-testing`: benchmark-only, server-only Session query counters
  and resets, active only under `AI_USAGE_PERF=1`. Production Web consumption
  is restricted to `apps/web/src/hooks.server.ts`; it must never enter a client
  chunk or become a general report API.
- `./reader`: compatible-schema inspection, current/exact served-revision
  queries (including the current revision's activity range),
  stored report/quota/fleet reads, time-anchored skill-observation
  proof expiry, and typed read failures. Opens only an existing database
  read-only and query-only; never creates, migrates, checkpoints, changes
  journal mode, or writes. `prepareServedRevisionData` lets
  `report-data/served-revision-query` validate a raw request and its revision
  synchronously and obtain a read Effect bound to that request. The direct
  `queryServedRevisionData` entry runs the same preparation when its Effect
  executes. Neither entry accepts a prepared request or a database callback.
- `./writer`: migrations, normalized imports, write units, enrichment,
  transfer mutations, source checkpoints/attempts, atomic served-revision
  publication, recovery, and retention. Production use
  is restricted to the deep `usage-engine-runtime` and `usage-merge` owners.
- `./testing`: temporary mixed read/write fixtures for tests and E2E only.

There is deliberately no root export.

## `@ai-usage/mcp-adapter`

- `.`: exact tool names, schemas, annotations, the `work.context` tool, the
  delegation tools behind their ports, and MCP server construction.
- `./registration`: identity-checked/idempotent JSON, Codex and OpenCode stdio
  registration helpers, the registered server name, the OpenCode manual entry
  snippet, and the typed failures `OpenCodeMcpRegistrationError` and
  `TemporaryFileNotRemovedError`.
- `./stdio`: stdio transport connection only.
- `./testing`: in-memory transport helpers for protocol tests.

Only this package imports the MCP SDK. It may consume Skills projection locking,
but no SQLite adapter, engine client or report-core module. Each tool is
registered only when the composition passes its port; the adapter owns the
schemas, the one-scope rule of `work.context`, the response bound and sanitized
errors, never the store ([Local MCP server](mcp.md)).

## `@ai-usage/usage-engine-control`

- `.`: protocol-v4 branded command, result, status, event, and error contracts;
  strict parsers; frozen budgets; retry classification; and the path-free web
  command subset.
- `./client`: injected authenticated numeric-loopback HTTP client with bounded
  JSON, deadlines/abort mapping, and status-first SSE reconnect.
- `./completion`: bounded command completion tracking over status/events.
- `./delegation-operations`: the engine side of the delegation operations shared
  by MCP and CLI: rendezvous lookup and target check without starting an engine,
  and the qualify/start/cancel/evaluate commands mapped to closed, path-free
  result codes.
- `./handoff`: bounded byte staging, fsync, owner-only/no-follow inbox files,
  opaque handoff identifiers, and cleanup. The engine independently revalidates
  and consumes the file; this seam never parses/imports the document.
- `./node`: owner-only/no-follow rendezvous parsing, fixed loopback origin,
  bounded opened-file reads, and the shared engine/Web/CLI runtime-target path
  resolver. Clients load a rendezvous only at the current protocol version;
  `loadStaleUsageEngineRendezvousOwner`, for the engine's stale-lock recovery
  only, returns the owner of a rendezvous of any protocol version and nothing
  a client could connect with.
- `./startup-diagnostic`: the engine's closed startup-failure stderr line, its
  formatter for the engine and its strict, length-bounded parser for the CLI
  that launched it.
- `./testing`: parser-backed in-memory client for tests/fixtures only.

The protocol surface carries commands, status, and bounded events only. It must
never expose report rows, focused/Session results, quota history, SQLite bytes,
staged file contents, or arbitrary operator paths to web clients.

## `@ai-usage/usage-merge`

- `.`: manual merge parsing, raw-byte digest binding, preview, confirmation,
  bounded warning projection, and usage-store error mapping.

This package may import report-core, `usage-store/writer`, and Effect only.
Engine-runtime adapts it to inbox/operator files and control commands; it does
not duplicate merge semantics. No other production package may depend on or
import this writer-capable service.

## `@ai-usage/usage-engine-runtime`

- `.`: scoped `UsageEngineRuntime` lifecycle and injected factory contract.
- `./live`: production collection, configuration, store-writer, publication,
  and transfer composition.
- `./recovery`: bounded scavenging of verified legacy filesystem artifacts.
  SQLite incomplete-revision cleanup belongs to the live writer's
  retention/recovery path.
- `./source-adapters`: the scheduled source registry
  (`createScheduledSourceRegistry`): one engine-owned source per id of the
  collection source catalogue (`collectionSourceIds`).
- `./source-control`: bounded scheduler/state-machine runtime.

This is the sole deep write-side service. It may import collectors,
`report-data`, control contracts, `usage-merge`, and `usage-store/writer`, but
no app. Only `apps/usage-engine` may compose its live implementation.

Provider usage polling is the engine-owned provider-usage group
(`codex.usage-limits`, `claude.usage-limits`, `opencode.usage-limits`) at a
five-minute cadence. Web and CLI display its stored freshness through read-only
facades; an explicit refresh sends `collect-fresh-quota` through the control
client and never starts an app-owned provider timer.

## `@ai-usage/usage-engine`

- `./main`: executable application entrypoint resolved by CLI for the bounded
  foreground `once <command-request-json>` process. It is a terminal process
  boundary, not an in-process API.

## `@ai-usage/mcp`

Executable-only local stdio composition. It imports the MCP adapter,
runtime-path contracts, and, for `work.context`,
`@ai-usage/report-data/work-context-read` with the `usage-store/reader` store
path (read-only `query_only`; it never starts or contacts an engine). The
delegation tools read jobs through `@ai-usage/report-data/delegation-read` and
send commands through `@ai-usage/usage-engine-control/delegation-operations` to
a running engine; it never starts one. It exports no in-process domain or
storage API.

## `@ai-usage/web-contract`

- `.`: the composed browser oRPC contract.
- `./session`: native Session page, detail, VCS, neighbors, campaign children and
  lookup contracts.
- `./report`, `./skills`, `./sync`, `./control`, `./delegation`, `./work`,
  `./work-attempts`, `./work-routing`, `./work-threads`, `./errors`, and
  `./schema-conventions`: the remaining pure browser contracts and shared
  validation/error schemas.
- `./rpc-procedure-table`: the procedure table derived from the contract, for
  the Web request policy, its path table and tests.
- `./rpc-get-paths`: the generated, import-free table of GET procedure paths
  the browser client reads; `bun run generate` rewrites it and a test checks it
  against the contract.
- `./rpc-error-families`: the generated, import-free table of the errors each
  procedure declares, which the static pages read; it is rewritten and checked
  with the other one.

The page, campaign children, neighbors, focused Overview and focused
Breakdown procedures validate the same raw inputs as their domain parsers.
They hand the handler a bounded request. When lowercasing would exceed
512 UTF-16 units, only `filters.query` retains its original spelling. All
other fields and ordinary searches use the canonical form.

There is no Memory, Projects, replication or Session-distillation export or
router branch. Browser imports remain contract-first.

## `@ai-usage/skills`

- `.`: Skills domain facade, scanning, validation, projection, and diagnostics.
- `./application`: application facade and narrow adapter ports.
- `./config`: browser-safe Skills config/mutation validation.
- `./shared`: browser-safe skill/target/token contracts.

## `@ai-usage/design-system`

- `.`: framework-neutral Panda preset entry.
- `./svelte`: tested Svelte components and helpers.
- `./preset`: Panda preset.
- `./css`: generated Panda CSS runtime.
- `./styles.css`: generated stylesheet.
- `./panda/*`: the `panda lib` design-system manifest (`lib.json`, its preset,
  and extracted build info) that `apps/web` loads through Panda's
  `designSystem` option.
- `./css/*`, `./patterns`, `./patterns/*`, `./tokens`, `./helpers`, `./types`:
  generated Panda subpaths that `panda lib` writes into `package.json` on every
  design-system build; they are not hand-edited.

## Application dependency rules

- `apps/usage-engine` is the only production app that imports
  `usage-engine-runtime` or composes `usage-store/writer` transitively. It
  opens no store other than the usage store.
- `apps/web` may import design-system, effect-runtime,
  report-core/report-data,
  skills, usage-engine-control, web-contract, `usage-store/reader`,
  `local-machine/campaign-label-config`, `local-machine/session-detail`, and
  `local-machine/skills-config`. Browser code imports only the oRPC contract.
  Web must not reach a storage writer, collectors, or engine-runtime directly
  or transitively.
- `apps/cli` may import effect-runtime, report-core,
  `@ai-usage/report-data/portable-report`,
  `@ai-usage/report-data/work-context-read`,
  `@ai-usage/report-data/provider-quota-history`, usage-engine-control,
  `usage-store/reader`, and `@ai-usage/usage-engine/main` for a bounded
  foreground process. The executable is a terminal process boundary, not an
  in-process runtime dependency. CLI must not import collectors,
  engine-runtime, or the usage writer.

## Guardrails

- Biome blocks private `@ai-usage/*/src/**` and relative workspace imports.
- `tools/check-workspace-relative-paths.ts` catches non-import path bypasses.
- `tools/check-public-package-exports.ts` verifies every static workspace import
  resolves through a declared export.
- `tools/check-package-boundaries.ts` checks direct ownership plus the full
  production dependency closure of Web and CLI, including synthetic side-door
  regressions.
