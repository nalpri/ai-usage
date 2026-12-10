# ADR 0014: `@ai-usage/effect-runtime` owns wide-event primitives

- **Status**: Accepted
- **Date**: 2026-07-21; amended 2026-11-18 (the file circuit recovers) and
  2026-12-05 (failure causes, command and Web boundaries) and 2026-12-07
  (log settings refused outside their vocabulary)
- **Formerly**: numbered ADR 0002; renumbered 2026-08-25 to resolve the
  collision with the immutable-focused-report-revisions ADR. References to
  "ADR 0002" in ADR 0008 and plans 036/037 mean this record.
- **Amended by**: [ADR 0009](0009-sole-writer-usage-engine-and-direct-sqlite-readers.md)
- **Superseded in part by**: [ADR 0008](0008-wide-event-presentation-provenance-and-delivery.md)
  (TTY presentation, producer resource context, delivery diagnostics,
  tagged-error policy ownership)
- **Consolidates**: ADR 0008, the surface clause of ADR 0009 and the carrier
  change of [ADR 0071](0071-effect-4.md) in the current statement below
  (2026-10-24)

## Current statement (consolidated 2026-10-24)

This section is the one current rule for wide events. The sections after it
keep this record's 2026-07-21 text, and ADR 0008 keeps its rationale.

- **Package.** `@ai-usage/effect-runtime` is domain-free and imports no other
  `@ai-usage/*` package. It owns the event model, boundary runner, hop
  measurement, sanitization, the sink interface and the Node file and console
  sinks, exposed separately from the runtime-neutral model.
- **Boundaries.** One canonical event per real unit of work, emitted exactly
  once per configured sink by a boundary-private controller; the public
  `WideEventService` annotates and opens child hops but cannot emit. Every
  execution owns fresh state (ADR 0001); the current-hop carrier is a
  fiber-local `Context.Reference` (ADR 0071). The engine's `observe`
  boundaries, `source.run` and `publication` classify failures through the
  engine cause rules; `engine.command` carries `commandId` and, for a
  confirmed merge, its counters as a diagnostic trace, not an audit log. Web
  adds `web.rpc` (one per procedure call, on the `/rpc` handler and on the
  in-process client of server loads) and `web.unexpected-error` (2026-12-05
  amendment below).
- **Records.** Schema v2 with a required, sanitized process resource
  (instance id, runtime mode, service name and version, surface). Source,
  publication, enrichment, migration, retention and engine-command events use
  surface `engine`; Web keeps HTTP, SSR and direct-read events; CLI keeps
  command and render events (ADR 0009). Schema-v1 files are not rewritten.
- **Presentation.** NDJSON and JSON console records are one compact object per
  line; a TTY gets a projected multi-line summary from application-owned
  projectors, with a generic total fallback for unknown boundaries; outcomes
  pick the level and `LOG_LEVEL` filters only the console (ADR 0008).
- **Errors.** Tagged errors are projected only through an application-owned
  policy and expose text only through `publicMessage`, bounded and scrubbed of
  credential-shaped values; there is no generic `.message` fallback, and
  domain boundaries prefer stable reason and warning codes (ADR 0008). A
  failure the allowlist does not name is projected through the application's
  `FailureCauseRules` into the error slot's `tag`, `code` (the reason) and
  `operation`, each checked against a closed pattern; the projection never
  produces a message. Projected causes, never raw ones, may live in control
  state (2026-12-05 amendment below).
- **Delivery.** Engine and Web each own one process-scoped sink and drain it at
  shutdown: the engine during its own shutdown, Web on the adapter's
  `sveltekit:shutdown` event (`apps/web/src/hooks.server.ts`). The CLI composes
  only the file sink and prints nothing. Files live in the workspace `logs/`
  directory or `AI_USAGE_LOG_DIR` (no resolvable directory disables the file
  sink without failing the product; Engine and Web say so once with a
  `directory-unresolved` console warning), `0700` directory and `0600` single-link
  files, under one interprocess lock; `wide-events-YYYY-MM-DD[.N].ndjson`
  rotates before 50 MiB and the 30 newest files are kept. Delivery is bounded
  and best-effort: queue, lock, filesystem and serialization failures drop
  records and never fail business work. An append timeout opens the circuit
  while the stuck append and its lock settle on their own; the circuit recovers
  (2026-11-18 amendment below). Retention sweeps run on the first successful
  append and on rotation, not on steady-state appends. File warnings use typed,
  bounded, rate-limited kinds on the console only, and shutdown prints a loss
  summary (ADR 0008).
- **Never**: raw causes, payloads, prompts or credentials in a record, OTLP, or
  a remote exporter.

### 2026-11-18 amendment (plan 126)

An open circuit used to stay open for the life of the process: one append that
missed its one-second deadline silenced the engine's file log until restart. It
now recovers. While open, the sink drops and counts every record. Once the
cool-down has passed (30 s by default) and the blocked append has released the
worker and the lock, the next record is tried as a probe (half-open). The first
append that succeeds closes the circuit and later records are written. A probe
that misses its deadline reopens the circuit and doubles the cool-down, up to
ten minutes; any other probe failure is counted and leaves the circuit
half-open. There is no timer: recovery is decided when a record arrives. The
cool-down is measured on a monotonic clock, so a stepped wall clock neither
stretches nor cuts it.

Limitation, accepted: an append that never settles. Recovery waits for the
blocked append to release the worker and the lock. An append that never returns
(a hung write or close, for example on a stuck mount) therefore keeps the
circuit open for the life of the process, and other processes writing to the
same directory time out on the lock. The stuck append is not abandoned, because
a second append beside one that may still write could interleave or tear lines
in the file. The loss stays counted and reported as below; recovery needs a
restart.

The state is reported where sink health already is: the `append-timeout` and
`circuit-open` warnings, a new `circuit-closed` warning carrying the dropped
and failed counters, the `circuit` field of the file transport's diagnostics
(`closed`, `half-open`, `open`), and `circuit=` in the shutdown loss summary.

### 2026-12-05 amendment (plan 131)

Engine failures used to reach the log as `error: null` because the engine
classifiers passed no policy, and Web procedures emitted no event at all. The
rule for causes is now:

- **Failure-cause rules.** `classifyExit` accepts optional `causeRules` in its
  policy. When the allowlisted-tag path yields nothing, the typed failure, or
  else the defect, is projected by `projectFailureCause(value, rules)`. Each
  application owns its table: the engine in
  `packages/usage-engine-runtime/src/runtime-errors.ts`, Web in
  `apps/web/src/server/web-read-observability.server.ts`. Without
  `causeRules` nothing changes, so the CLI keeps its exact output.
- **Closed vocabulary.** A rule is keyed by own `_tag`, else `name`; any
  other value projects to `{ tag: 'unclassified' }`, which is visible, not
  silent. The operation is read only from the field the rule names and must
  match `^[A-Za-z][A-Za-z0-9]*(?:[.-][A-Za-z0-9]+)*$` (at most 64 characters);
  the reason, likewise, must match `^[A-Za-z][A-Za-z0-9_-]{0,63}$` and goes in
  `code`; only when the rule yields no reason, the own `code` of the error's
  own `cause` is used if it matches `^(?:E[A-Z0-9]{2,15}|SQLITE_[A-Z_]{1,40})$`
  (Node errno and SQLite codes). A value that fails its pattern is omitted, not
  truncated, and `sanitizeError` re-checks `operation`. The projection never
  reads `message`, `stack`, `path`, `sql` or an accessor, and never produces a
  message. A wrapper rule (`wrapsCause`) follows own `cause` up to four hops,
  cycle-safe, and keeps only its own tag when the chain ends unclassified.
- **Control state.** A failed source run keeps the projected cause, never the
  error object (plan 037's rule on raw causes stands).
- **Engine boundaries.** The engine `observe` boundaries (startup, retention,
  commands), `source.run` and `publication` classify through the engine
  rules. `engine.command` carries `commandId`; a confirmed merge adds its row
  counters, the document digest and the origin machine id when it is
  UUID-shaped, otherwise the first 16 hex characters of its SHA-256 (the id
  comes from the peer's bundle). This is a diagnostic trace in the event log
  only, not a durable audit record (operator answer D1). Publications add row
  and byte counts and their deltas against the previous complete revision;
  retention events add deletion counts.
- **Web boundaries.** `web.rpc` wraps every procedure call on both callers
  with `procedure`, `transport` and `caller`. A declared error is `degraded`
  with `rpcErrorCode`, `rpcErrorReason` and `status`, and its error slot
  holds the projected `cause` the procedure attached (the report procedures
  attach the service rejection) or else `{ tag: 'ORPCError', code }`; an
  undeclared throw is a `failure` with `status: 500` and its builtin name; a
  call its caller cancelled is `interrupted`. Responses are unchanged. Without
  an installed runtime (unit tests) a procedure runs unobserved. A server
  `handleError` keeps SvelteKit's default console output and `500` answer and
  adds one `web.unexpected-error` event with the route pattern (never the URL)
  for errors of kind `unknown`. Browser errors are not in the event log
  (operator answer D2).
- **Startup.** A failed engine startup names its phase and, for store and
  source-policy failures, a closed reason on stderr (`startupPhase=`,
  `startupReason=`); the full projected cause goes to the wide events.
- **Missing log directory.** It still never fails the product; Engine and Web
  now print one `directory-unresolved` console warning. The CLI stays silent.

### 2026-12-07 amendment (plan 148, packet D3)

The log settings no longer fall back silently. A set `AI_USAGE_LOG_DIR` must
be an absolute path, `LOG_LEVEL` one of `debug`, `info`, `warn`, `error`, and
`LOG_FORMAT` `json` or `pretty`. A set value outside its vocabulary, the empty
string included, is refused with `LogEnvironmentError`, which names the
variable and never the value. The engine refuses to start
(`startupReason=log-dir-invalid`, `log-level-invalid` or `log-format-invalid`).
The CLI exits with code 1, because its file sink layer (it reads only
`AI_USAGE_LOG_DIR`) fails with the error. A CLI command that needs the engine
and finds none running starts a foreground engine with the CLI's whole
environment, so an out-of-vocabulary `LOG_LEVEL` or `LOG_FORMAT` makes that
engine refuse and the command fail with "Usage engine foreground process
failed." (the CLI discards the engine's stderr, so the variable is not named).
The production Web server refuses to start, because its startup hook reads the
three values (the Vite dev server answers every request with the error
instead). The Web server refuses in every runtime mode, including the e2e mode
whose sink is silent, so a value exported in the shell also breaks the e2e dev
server. Only an unset variable keeps its default, so "no resolvable directory
disables the file sink without failing the product" (above and in the
Decision) now covers only an unset `AI_USAGE_LOG_DIR` whose workspace walk
finds nothing. `LOG_FORMAT=pretty` selects pretty output even when the output
is not a terminal.

Note of 2026-12-09 (plan 148, packet D3 follow-ups): the CLI now names the
refused setting in both cases above. A relative or empty `AI_USAGE_LOG_DIR`
refuses every command, `--help` and the store-only reads included, with exit
code 1 and the one line `Error: AI_USAGE_LOG_DIR must be unset or an absolute
path.` instead of the uncaught error and its stack. A command whose foreground
engine fails ends its error with that engine's closed startup fields, for
example "Usage engine foreground process failed
(startupFailureKind=startup-failure startupReason=log-level-invalid)." The
grammar of the engine's line has one owner, `startup-diagnostic.ts` of
`@ai-usage/usage-engine-control` (exported through its own
`./startup-diagnostic` entry), which formats it for the engine and parses it
strictly for the CLI; the CLI relays only the parsed fields and still discards
the rest of the engine's stderr.
Nothing is newly refused, and exit codes are unchanged.

## Context

Wide-event logging is shared infrastructure for control-plane jobs, web
adapters, CLI commands, and later Effect boundaries. Putting it in
`@ai-usage/report-data` would couple generic observability to report
orchestration and encourage separate web and CLI implementations.

The engine, web process, and CLI may write concurrently. Logging must remain
best-effort, bounded, private, and unable to change product results or terminal
output.

## Decision

Create a thin, domain-free `@ai-usage/effect-runtime` package. It owns the event
model, boundary runner, hop measurement, sanitization, sink interface, and Node
sink implementations. It must not import another `@ai-usage/*` package. The
package-boundary checker enforces that inverse dependency rule, while the
existing `report-core` rule continues to keep Effect runtime code out of the
pure domain package.

The public `WideEventService` can annotate the current root or hop and open
measured child hops. It cannot emit. A boundary-private controller owns final
classification, canonical sanitization, and exactly-once submission to sinks.
The returned snapshot is already safe; every sink serializes it defensively
again.

Node-specific file and console composition is exposed separately from the
runtime-neutral model so browser-visible modules cannot accidentally import
filesystem code.

Under ADR 0009, `apps/usage-engine` owns the process-scoped sink/resource for
source and publication work and drains it during engine shutdown. `apps/web`
owns a separate process-scoped read-observability sink/resource for finite
direct SQLite server adapters and drains it on the adapter's
`sveltekit:shutdown` event (Nitro shutdown before ADR 0010). Engine/Web
TTY logging uses compact context-rich projected output; non-TTY output, or
`LOG_FORMAT=json`, uses one-line JSON.

`apps/cli` uses the same boundary and sink primitives but composes only the file
sink. It never prints wide events or file-sink diagnostics to stdout or stderr.
The CLI Effect scope drains the appender before the existing explicit
`process.exit` path can run.

File logs live in the workspace `logs/` directory unless the absolute
`AI_USAGE_LOG_DIR` override is set. Resolution walks upward from the runtime
package location and parses the workspace `package.json`; it never depends on
`process.cwd()`. If no valid directory can be resolved, the file sink is
disabled without failing the product.

The log directory is ai-usage-owned and `0700` on POSIX; files and the
cooperative writer lock are regular, single-link, non-symlink `0600` files.
Selection, append, rotation, and sweep run under a bounded interprocess lock so
engine, web, and CLI cannot race each other. The appender uses a bounded in-memory queue,
an append timeout and circuit breaker, and a scoped drain deadline. Queue-full,
lock, filesystem, and serialization failures drop observability records but
never fail business work.

Files use `wide-events-YYYY-MM-DD[.N].ndjson`, rotate before the next bounded
record would cross 50 MiB, and retain the 30 newest files. Sweep and rotation
ignore unrelated files. No compression is added in v1.

## Consequences

- `apps/usage-engine`, `apps/web`, and `apps/cli` consume one foundation and
  differ only at their composition roots.
- Engine source/publication work and Web direct reads each have one sink
  lifecycle instead of one appender per job or route.
- Tests use injected capture or no-op sinks; production event state is never a
  mutable process global.
- File delivery is explicitly best-effort. "Emit exactly once" means one
  boundary submission to each configured sink, not a durability guarantee.
- `docs/public-package-interfaces.md`, package exports, workspace dependencies,
  and the persistent web-runtime package list must be updated with the package.

## Rejected Alternatives

- A logging package inside `report-data`: rejected because engine, Web, and CLI
  have Effect boundaries outside report orchestration.
- Fire-and-forget `appendFile` without a scoped queue: rejected because CLI
  failures can call `process.exit` before the write settles.
- Per-process files without coordination: rejected because they weaken the
  locked naming and global retention contract.
