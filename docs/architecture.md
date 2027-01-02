# Architecture

ai-usage turns local coding-tool history into a report for one operator.
The usage engine collects history and publishes immutable revisions. The web
server, CLI and MCP process read the same SQLite store. The browser uses the
web server's oRPC contract.

[Data flow](#data-flow) · [Runtime](#runtime-and-process-ownership) ·
[Packages](#package-ownership) · [Checks](#guardrails) · [Logs](#reading-the-logs)

## Local topology

```text
       ┌────────── one Session, when its panel opens ───────────┐
       │                                                        ▼
Local histories ──► usage engine ──► usage SQLite store ◄── web server ◄── browser
                          ▲                  ▲
                          │                  └──────────── CLI and MCP
                          └── commands from web server, CLI and MCP
```

The web server opens a local history itself for one purpose, the
[panel of a Session](#history-of-a-session).

### Why this design

- **One operator.** A second, connected deployment required its own identity
  model, migrations and synchronization even for changes used only locally.
  [Explicit file transfer](multi-machine.md) lets the operator combine reports
  without running that infrastructure. Shared access would require revisiting
  the [trust model](#web-listener) first.
- **One writer.** Collection, migration, merge and publication can race. One
  engine owns the writer lock and orders mutations. Direct read-only queries
  keep an already published report available when the engine stops.
- **A revision per report.** Collection can publish while someone pages through
  Sessions. Pinning all parts to the same revision keeps the rows and totals
  consistent without copying the database or loading the entire history.
- **Preserved observations.** Harnesses can prune or move files. A missing
  transcript and a transient read failure can look identical. Retiring a
  previously counted Session requires positive evidence of reclassification
  or duplication. Otherwise a routine cleanup could erase months of history.
- **Forward migration.** Older formats can hold the only surviving evidence.
  The engine takes a consistent backup before migrating an existing store.
  Readers keep old facts decodable. Recovery restores the matching backup
  and code together. See [Local store upgrade](local-store-upgrade.md).

## Data flow

1. `local-machine` opens bounded local inputs. Collection and exact Session
   analysis share parsers, file selection and provenance. The collectors
   produce normalized rows, coverage and warnings. Their disposable caches
   remain private to the engine.
2. The engine [imports observations](../packages/usage-engine-runtime/src/session-sources.ts)
   into SQLite. Unchanged rows get hourly freshness updates. Material changes
   go through immediately. The engine commits quota observations with their
   checkpoints, separately from report revisions.
3. Publication validates projections and fingerprints, then advances the
   current pointer atomically. An unchanged capture can renew expiry without
   rewriting content. Retention preserves current and removes abandoned,
   incomplete revisions.
4. `report-data` assembles bounded support, Overview, Breakdown, Campaign
   and Session reads. The web server renders the initial destination and
   hydrates the browser with matching query keys. An expired revision causes
   one coordinated retry. While refreshing, the browser keeps the last
   complete destination.
5. The CLI can render a complete stored report or request a refresh. It uses
   the existing daemon when available or starts a bounded foreground engine.
   MCP requires a running engine for commands. A protocol or target mismatch
   fails explicitly.

### Collection and reporting

A failed history file leaves a gap for the affected Sessions. The next pass
can retry it. Readers bound bytes, files, depth and individual records, reject
symlink traversal and handle SQLite WAL state. Codex plain and compressed
rollouts share a reader. Plain copies take precedence and decompression has
its own size limit. An unreadable archive or directory produces a warning.
Collection never changes permissions on harness-owned files.

The history reader measures each line in UTF-8 bytes after stripping its
line ending. A record exactly at the limit survives even when CR and LF
arrive in different chunks. A longer record is counted once and skipped.
Reading resumes at the next line. A final newline adds no extra record.

Reports count each call once, including replayed calls and imported histories.
Collectors identify duplicates using source evidence and retain retirement
information through merges. Preserve known facts when a classification is
missing. An origin filter retains Sessions whose origin is unknown.
Use [the domain vocabulary](../CONTEXT.md) for metric meanings and
[Reports](reports.md) for filters, inclusive date ranges and totals.
Use the same aggregation for pure and stored reads. Name missing token
counters separately from missing prices.

A stored quota read uses the latest eligible observation per provider and
machine. A scoped head supersedes an unscoped one confirmed no later. History
retains both streams. A fresh read joins the engine's in-flight collection.
A waiting caller can leave independently. Provider clients own authentication
and communication. The engine uses supported local tools and SDKs and avoids
storing credentials and raw provider responses. See [Quota JSON feed](reports.md#quota-json-feed).

## Feature boundaries

- [Work](work.md#background-collection) combines separately collected attention
  facts, durable Work threads and report Sessions. Checkouts, GitHub and Jira
  can update without a publication. Show freshness and missing evidence.
  A candidate in `work.context` creates no durable link. Task volume comes
  from the served revision on read. Adding overlapping tasks would double count.
- [Delegation](delegation.md) and Work reviews share admission and reservations
  for the frozen target and quota pool. A capability probe cannot authorize a
  launch. Workers recheck pinned accounts. A lost connection keeps a reservation
  until release evidence arrives. The engine owns workers and cancellation.
- [Skills](skills-management.md) manages files through the web server.
  The inventory comes from local configuration and locally observed projects.
  Imported paths cannot authorize scans. The server joins inventory to
  [usage evidence](skills-management.md#evidence-behind-a-verdict) independently
  of report revisions. A usage signal alone never authorizes a file change.
- The [web layout](../apps/web/src/routes/+layout.server.ts) requests quota
  and activity concurrently outside demo mode. The dashboard remains usable
  if optional decoration or its data is unavailable.

## Data ownership

| Resource | Who changes it |
| --- | --- |
| Raw local history | The native harness |
| Usage rows, checkpoints and revisions | The engine through the SQLite writer |
| Work facts, threads, reviews and delegation jobs | The engine through the SQLite writer |
| Skills source and projections | The Skills workflows behind the web server |
| Machine and configuration files | Field-scoped transactions under a file lock |

Machine and configuration writers check lock ownership again before replacing
a file. Home configuration governs source policy and provider access. The
installation determines executable configuration independently of the caller's
working directory. Saving project groups checks that the groups read by the
caller still match. A stale save fails without overwriting concurrent edits.
Skills configuration updates preserve unrelated fields.

A portable row carries display facts with `portable-opaque` authority.
On-demand Session Analysis resolves a private `local-observed` anchor from
the exact revision and checks local machine identity before opening history.
The browser supplies revision and row identity only. Matching remote IDs,
paths or repository labels grant no local access. Provider lookups use
explicit, bounded operations and discard stderr and resolved URLs.

## Runtime and process ownership

### Usage engine

`apps/usage-engine` runs as a persistent scheduler (`serve`), a single
foreground operation (`once`) or a diagnostic (`check`). The writer lock
follows the canonical database path even across different state directories.
Recovery validates ownership, file identity, PID liveness and process start
time. Sharing the store across hosts or PID namespaces is unsupported.
See [directory creation and durability](../apps/usage-engine/src/created-store-directories.ts)
for failure and cleanup handling.

A bounded queue coalesces repeated demand. Monotonic generations keep work
that arrives during publication. The scheduler waits for pending RTK savings
when applicable and wakes outstanding publication on completion or release
of that dependency. Failures keep demand and retry with bounded exponential
backoff. A new explicit request can bypass backoff. Cancellation is checked
before subsequent durable phases. Workers stop with a bounded termination
and output-drain window.

### Control plane

The engine publishes an owner-only rendezvous file with target identity,
protocol, port and bearer token. Clients check the target and protocol. The
numeric-loopback listener authenticates requests and checks peer, host,
method, media type, schema, budgets, deadlines and cancellation.

The protocol carries command admission, status, sanitized SSE events and
terminal outcomes. The client waits for the completion of its own command
or the operation it joined, including publication when required. A status
snapshot alone cannot prove success. Report rows, history and SQLite bytes
stay off this channel. Uploads use bounded owner-only inbox files and opaque
IDs. The engine rechecks containment, identity, ownership and size.

### Web listener

The web server binds to `127.0.0.1` and trusts **every process that can
reach that port**, including other local users and agents with loopback access.
They can read reports and the local histories of the Sessions in them, and perform
UI actions, including worker launches.
The engine token protects direct control requests. It does not authenticate
callers of the web server.

Loopback host, origin, Fetch Metadata and CSRF checks limit browser requests
from other sites. Web pages use a nonce Content Security Policy. Responses
through `handle` carry `nosniff` and a same-origin referrer policy. Static
assets and SvelteKit's form-CSRF refusal run before that hook.

### Read path

The store reader requires an existing compatible database and opens it
read-only with `query_only` and a finite busy timeout. Failures distinguish
missing, incompatible, expired, busy and corrupt data. Web, CLI and MCP do
not migrate, checkpoint, repair or back up through a write connection.
For WAL-safe copies and restoration follow [Backup](local-store-upgrade.md#backup).

The browser imports only the oRPC contract. Procedure declarations supply
transport, size, errors and demo policy. SSR calls a read-only in-process
client with request-scoped dependencies. A document-scoped TanStack Query
client owns browser server state. Each identity has a named policy. Exact
keys include revision and request fingerprint. Publication cycles invalidate
current aliases and Skill observations while leaving exact pages alone.
An exact selection resolves independently of the bounded list visible on screen.

The session page, campaign children, neighbor and lookup procedures check
the JSON envelope and the structure of each successful result at the RPC
boundary. The server and browser also check that the result answers the
request, including its revision and fingerprint.

### History of a Session

The page names a row of a revision, never a file or a Session of a harness. The
web server opens a history only when this machine read that row and its harness
keeps a chronology. The result covers that Session. To find it and to tell its
parts apart, the read still opens other files:

- **Codex:** every rollout named after the Session, since copies exist. Then its
  database, for the metadata of the Session, its ancestors and its children. Then
  the rollouts of its ancestors, 32 at most and 128 MiB of them in all.
- **Claude Code:** every transcript with the name of the Session, and the metadata
  files of the subagents beside each. The TypeScript server also reads the Git
  configuration of the last project folder.
- **OpenCode:** the databases that all its Sessions share, one after the other until
  one of them has the Session. The titles of its children come from there too.

This boundary keeps one request to one Session. It does not protect the histories
from another program of the same user, which can read and change them without the
web server. It does not contain a defect that ends the whole process either. A read
that takes all the memory or overflows the stack ends the web server, and with it
the answers to every other page.

### Supervision and build outputs

[Development](development.md) describes the supervised engine and web tasks,
isolated build outputs and production start. Web hot reload leaves collection
and migration alone. Demo runs the web app against synthetic data in a temporary
home without production readers, collectors, control clients or mutations.

## Package ownership

Use [Public package interfaces](public-package-interfaces.md) for import paths.

| Owner | Responsibility |
| --- | --- |
| `report-core` | Domain calculations, evidence, pricing and wire formats. Callers provide host facts. |
| `local-machine`, `local-collectors` | Bounded local access and collection adapters respectively |
| `usage-store`, `usage-merge` | SQLite reader and writer, and the engine's preview and confirmation workflow |
| `usage-engine-runtime`, `usage-engine-control` | Write-side services and the separate operational protocol |
| `report-data` | Stored projections and portable report assembly |
| `web-contract`, `design-system` | Browser-safe types, procedures and shared components |
| `api-client` | Generated client of the web API of the [Rust candidate](#rust-candidate) |
| `skills`, `mcp-adapter` | Local file workflows and the separate [MCP protocol boundary](mcp.md) |
| `effect-runtime` | Execution-scoped measurement, sanitization and event delivery |

### Rust candidate

The crates under `crates/` port the engine, the store, the reports, the web API,
the CLI and the MCP server to Rust ([plan 163](../plans/163-rust-backend-and-static-web.md)).
They stand beside the packages above. No script, launcher or build of the
current application starts or bundles them. The TypeScript application remains the
product and the specification.

The layers follow the ownership above, and a crate depends only on lower ones:

| Layer | Crates |
| --- | --- |
| Programs | `ai-usage-engine`, `ai-usage-web`, `ai-usage-cli`, `ai-usage-mcp`, `ai-usage-seams` |
| Work | `ai-usage-work` |
| Reports, histories and writer | `ai-usage-reports`, `ai-usage-session-detail`, `ai-usage-store-writer` |
| Access | `ai-usage-control`, `ai-usage-sources`, `ai-usage-store` |
| Configuration and API types | `ai-usage-config`, `ai-usage-contract` |
| Skills | `ai-usage-skills` |
| Foundations | `ai-usage-domain`, `ai-usage-platform` |

Only the engine writes, so only `ai-usage-engine` depends on the writer, along
with `ai-usage-seams`, which exists for the [verification harness](verification-harness.md)
and in no production build. The CLI and the MCP server cannot reach the sources,
even through another crate. The web server can through `ai-usage-session-detail`
alone, which has a single read: the chronology of one Session. It refuses a history
that names another Session than the one asked for, and the check holds a list of all
that it makes public. That crate cannot reach the store, so the web server is what
holds a Session against the report before it asks for one. SQLite itself is open to
the store, the writer and the sources, which read the database of a harness.

The check refuses a list of known database, runtime and network crates below the
domain. That is no guarantee: another crate can do the same, and the check does
not see the standard library. That the domain takes its facts as arguments, and
reads no file, clock or environment, is for the review.
Time zone rules come from the host, through `jiff`.

The web server answers `POST /api/v1/<namespace>/<procedure>` with plain JSON
and describes itself at `GET /api/v1/openapi.json`. The types of
`ai-usage-contract` are the only source of that description and of the
[client made from it](generated-tooling-ownership.md). The client checks a whole
answer before a page or a cache gets any of it, so a page that is older than the
server fails with a cause instead of showing a wrong value. The
[crate documentation](../crates/ai-usage-contract/src/lib.rs) says how to add an
operation. Only `ai-usage-web` may open a connection to another machine, for the
public page that `quota.announcements` reads.

The web server also gives the pages, as files. They are the pages of
`apps/web`: [static-app](../apps/web/static-app/shell-adapter.ts) holds routes
that render the current ones without a server load, and a
[client](../apps/web/static-app/rpc-client.ts) that implements the interface of
the current one over the generated client. An operation the server does not have
fails there with a typed error, which each page shows in its own place. Every
page starts from one document, the shell. When an address is opened, its page is
shown together with the answers that the TypeScript server writes into its
document, so that the browser can give back the place where the reader was. Until
then the shell says that it loads, and opens the entry that the reader goes to
with Back or Forward, which the router does not hear yet. An
[opening](../apps/web/static-app/opening.ts) has an end: a page does not wait for
long for what it is whole without, and tells that the server does not answer when
the report does not come. The build names its inline scripts by
their hash in the content security policy, and lists the paths that are pages.
An unknown address is a 404 that the application presents, a file that is not
there a plain 404, and an unknown API its JSON error. No answer carries the date
of a file, because a browser would then keep the shell of another build. The
TypeScript server keeps its own build of the same sources.

The pages follow the engine through the web server, at the address the
TypeScript server has for it, `/api/source-control`. Each page has a stream of
its own, which tells the last state, then what changes, and says why before it
ends. An engine lets 64 clients follow it, so the server follows it once for all
the pages, from the first one that opens to the last one that leaves. A page that
opens in between asks once whether the engine is there, and is then told what the
others know. The four commands of the pages go
through `/api/source-control/command`. A page learns that a command was taken,
not how it ended. Both ends speak the private protocol of the engine, so either
web server works with either engine.

The panel of a Session shows what its harness wrote down of it, which the web server reads
when it is asked, as the TypeScript server does. The anchor and the identity of the machine
come from one snapshot of the store, which is given back before a history is opened. Two
histories at most are read at once, on threads of their own, so that a long one holds up
neither the panel of another page nor any other request, and the engine keeps most of the
disk. Only the databases of OpenCode are read one after the other. A page that leaves gives
its read up, and so does a server that has to stop. What is wrong with a history is told
without a word of it, also where a program would tell its own defects.

The files of the [Skills](skills-management.md) are the ones that the web server changes
itself, as in the TypeScript server. Four requests at most work on them at once, on threads
of their own, because another program may have one of these files for a while. What has begun
is done even when its page leaves, and a server that has to stop waits up to ten seconds
for it.

A file of another machine goes the same way as in the TypeScript server. The web
server leaves it in the inbox of the engine, private to its owner, and sends the
command with its name. The engine takes the file away once it has read it, and the
web server does if the engine did not. A preview gives a proof that holds for this
file and for the store as it is. The import with that proof is one transaction, or
nothing, and the report is published after it. A store that then has more than
50,000 Sessions keeps them, and the report stays the one from before.

An export of Cursor takes that way as well, from `/sync` or from
`ai-usage cursor import`. The engine keeps a copy below the installation, private to
its owner, and then reads the histories of Cursor, unless that source is switched
off. A file that somebody handed over has a turn in the queue of the sources that
read histories: none of them runs and no report is published until it is taken in.
So a run that is asked for afterwards finds the copy, and no database is closed that
a source reads just then.

The command line has the nine commands of the TypeScript one: `report`, `quota`,
`snapshot`, `merge`, `machine`, `projects`, `cursor`, `work` and `delegation`. A line
that begins with none of them is one for `report`. What a command does not know ends it
with status 1 before it touches anything, unless `--help` or
`-h` is in the line as well.
`work context`, `delegation list` and `delegation status` only read the store. The other
commands of `delegation` need an engine that runs already, and start none.
`merge` reads the names and the groups that people gave their projects from the
served revision, when there is one, and never makes a store. `snapshot`, and
`merge` and `projects list` with `--local`, have the engine read the histories
first, then read the Sessions of this machine from the revision that it published.
The file of `snapshot` is written beside its place and moved there when it is
whole, for its owner alone.

A `report --stored` reads the served revision one Session at a time. Of each
it keeps only what orders the Sessions and tells their campaigns. The table is made
whole before it is written, because its widest price decides on the width of a
column. Of JSON and CSV, 2 MB wait for whoever reads the output. A reader that is
slower than that holds the read of the store back for five seconds in all. Then the
rest of the document is kept in memory, so that the engine can clean its journal up.
The engine has every source that Sessions come from. One that keeps running goes by
its last look: a history that came since then is missed until it looks again, as by
the TypeScript engine. When the report
cannot be published, also for Sessions that were stored before, the engine keeps
serving the last one, and a command that asks for a fresh one fails. An engine
that was started for this command tells the reason. With one that keeps running
the message is `Usage engine command failed.`, as for every command that fails
there, and the reason is in its status.

The harness states the time and stops the candidate in the middle of a write.
That code is behind the `verification` feature of `ai-usage-platform`. The build
of a production candidate fails if a program contains it.

### Application services and trusted capabilities

Web, CLI and MCP compose explicit ports. Only the engine composes live
write-side services. Each capability uses the shared migration sequence.
There is no public plugin runtime. Owned inputs use strict Effect Schema
decoding, including nested MCP fields. Foreign formats allow documented
extensions. Stored readers continue accepting earlier valid facts.

## Guardrails

- `bun run lint` checks [package dependencies](../tools/check-package-boundaries.ts),
  workspace imports, declared exports and [browser query ownership](../tools/check-server-state-ownership.ts).
  The query check recognizes direct calls, common destructuring and constructor
  imports. Review indirect calls and new data identities when changing query code.
- `bun run check:rust` checks the [layers of the crates](../tools/check-rust-boundaries.ts),
  what `ai-usage-session-detail` makes public, where the `verification` feature may
  be, and that versions and lints come from the workspace.
- After building, `bun run test:web-client-manifest` checks the
  [actual client modules](../tools/check-web-client-manifest.ts) for server,
  storage and runtime dependencies.
- [Tests](development.md#tests) exercise data and browser behavior. Check
  partial coverage, expired revisions, keyboard access and error paths when
  those behaviors change.

## Wide-event observability

One bounded schema-v2 event records each execution. Identity and trace state
belong to the execution even when a worker is reused. Generations relate
coalesced source changes to a publication. Failure records use a closed set
of tags, codes and operations. Raw messages, paths, prompts and SQL stay out.
Log delivery diagnostics avoid recursion. CLI events stay in files so
structured output remains usable. [Environment variables](development.md#environment-variables)
control presentation and file locations. The Rust engine writes the same
records to the same files for what it does, and the same copy to standard error,
between the lines of its own journal. Nothing in it waits for either. So does the
Rust web server for each operation, with the copy of what went well on standard
output. Of the Rust command line, `quota` writes them, to files only.

### Reading the logs

Records are one JSON object per line in `logs/wide-events-*.ndjson` (or under
`$AI_USAGE_LOG_DIR`). Every unit of work that did not succeed, with its cause
and source:

```sh
jq -c 'select(.outcome != "success") | {emittedAt, boundary, outcome, error, sourceId: .annotations.sourceId, failureKind: .annotations.failureKind}' logs/wide-events-*.ndjson
```

Each engine command, correlated by the `commandId` its client chose:

```sh
jq -c 'select(.boundary == "engine.command") | {emittedAt, commandId: .annotations.commandId, command: .annotations.command, outcome, error}' logs/wide-events-*.ndjson
```

Each publication and how much its row count moved (`null` when no previous
complete revision existed):

```sh
jq -c 'select(.boundary == "publication") | {emittedAt, revision: .annotations.revision, rowCount: .annotations.rowCount, rowCountDelta: .annotations.rowCountDelta}' logs/wide-events-*.ndjson
```
