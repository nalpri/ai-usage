# Plan 163 · Coverage and migration map

[Migration plan](../163-rust-backend-and-static-web.md) · [Verification harness](verification.md)

**Planning inventory · No parity claimed.** The web inventory below uses
[the #250 tree](https://github.com/nalpri/ai-usage/tree/bb1fe28aa0703dba5076eb1eeaafcfc130725600).
Reconcile it with main at H0. Rebuild the register from the integrated
commit and add new capabilities that land during the port. A changed count
requires explaining the added, removed and renamed identities.

For each behavior record the source entry point, target owner, success and
refusal cases, side effects, resource bounds, evidence and any approved
change. Several old operations may share a new endpoint. Preserve every
observable behavior independently. Require bidirectional coverage between
the operation inventory and scenario register. Count pending rows explicitly.

## Web operations

At the planning revision the [contract table](../../packages/web-contract/src/rpc-procedure-table.ts)
contains 50 procedures, with 31 reads and 19 mutations. Fifteen reads use
POST. Preserve intent and per-operation enforcement from the
[request policy tests](../../apps/web/src/lib/server/rpc/request-policy.test.ts),
including error families, request and response budgets, CSRF, local trust,
transport and demo eligibility. Validate successful replies against the
request as well as their schema.

| Namespace | Procedure names under the namespace | Required evidence beyond shape | Packet |
| --- | --- | --- | --- |
| `quota` | `announcements`, `history` | Time bounds, paging, reset credits, skipped data, announcements and unavailable history | Q |
| `report` | `activityRange`, `focusedBreakdown`, `focusedOverview`, `focusedSupport`, `revisionBootstrap`, `revisionManifest` | Shared filters, expiry coordination, pinned revision and complete or partial coverage | P, C2 |
| `session` | `campaignChildren`, `detail`, `lookup`, `neighbors`, `page`, `vcs` | Stable paging, exact selections outside the visible page, provenance and authorized local analysis | P, C1, C2 |
| `campaign` | `labelOverrides`, `setLabelOverride` | Identity, stale writes and immediate projection of changes | C2 |
| `projectGroup` | `save` | Conflict detection, path authority and preservation of unrelated settings | C2 |
| `runtime` | `reportPerfEnabled` | It stays an operation. The web server says whether `AI_USAGE_PERF` makes it write its timings. The pages do not ask for it. | I |
| `delegation` | `cancel`, `jobs`, `recordAcceptance`, `saveSettings`, `settings`, `simulate` | Distinguish execution, caller verification and operator acceptance. Simulation launches nothing. | C3 |
| `work` | `attention` | Consistent snapshot and action eligibility | C3 |
| `workAttempts` | `list`, `release`, `start`, `stop` | Reservation ownership, idempotence, interruption and terminal state | C3 |
| `workRouting` | `context`, `qualify` | Scope, local policy, stale quota, admissibility and expiry | C3 |
| `workThreads` | `command`, `detail`, `list` | Task identity, combinations, lifecycle and transition refusals | C3 |
| `skills` | `createTargetDirectory`, `knownProjectPaths`, `managedMarkdown`, `observations`, `previewReconcileAll`, `projectInventories`, `projectMarkdown`, `reconcileAll`, `reconcileOne`, `refreshSnapshot`, `saveConfig`, `saveManagedMarkdown`, `snapshot`, `toggleProjection` | Preview has no effects. Recheck paths and ownership on apply. Confirm refusal, conflict and recovery behavior. | C4 |
| `sync` | `fleet`, `setMachineLabel` | Machine identity and propagation of labels without rewriting history | C2 |

The four explicit HTTP routes need separate transport tests.

| Method and path | Exercise |
| --- | --- |
| `POST /api/manual-merge/download` | Download framing, bounded streaming, cancellation, redaction and a round trip into an empty store |
| `POST /api/manual-merge/upload` | Invalid and oversized files, staging ownership, preview, conflict, cleanup and exactly one accepted import |
| `GET /api/source-control` | SSE content type, event shape, ordering, reconnect, slow consumer, cancellation and closed listener |
| `POST /api/source-control/command` | Body limit, refusal, admission, joined work and terminal outcome of the requested command |

## Static web conversion

The nine server loads are three layouts and six pages. Inventory their
client counterparts, hooks, error handling and redirects before deletion.

| Current load | Browser behavior to preserve |
| --- | --- |
| Root layout | Runtime mode, quota and activity. Either optional read can fail without blocking the destination. |
| Report layout | Share the complete report across Overview, campaign detail and Session detail. Prevent double acquisition. |
| Skills layout | Preserve cache and source selection, demo refusal and redirects. |
| Campaigns and Delegation pages | Restore selection, filter, refresh and back navigation for both destinations. |
| Observatory and Sync pages | Restore deep links, empty states, partial availability and recoverable errors. |
| Work and Work Sessions pages | Keep thread and Session navigation, selected items and request identity across refreshes. |

Visit all 14 page templates directly and through client navigation. Use real
synthetic identifiers in place of the bracketed parameters.

- Report and campaigns — `/`, `/campaigns`, `/campaigns/[campaignKey]`,
  `/sessions/[rowId]`.
- Monitoring — `/quotas`, `/observatory`, `/sources`, `/sync`.
- Work — `/work`, `/work/sessions`, `/delegation`.
- Skills — `/skills`, `/skills/global/[skillName]`,
  `/skills/projects/[projectKey]/[skillName]`.

Verify redirects from `/skills/global`, `/skills/matrix` and
`/skills/projects/[projectKey]`. Check query strings, history, reload,
abort, keyboard navigation, focus return, status announcements, accessibility
and the 5,000-Session scroll case. An obsolete asset must fail explicitly.
The application shell and client bundle must contain no provider credentials,
private control tokens, local history or server-only capabilities.

## Source and data coverage

At the main planning revision the [catalogue](../../packages/report-core/src/source-control.ts)
names 13 collection sources. Exercise each with disabled, absent, healthy,
degraded and resumed input where applicable. Persist policy independently of
detection. Pausing future work preserves durable contributions. Re-enable
without duplicating previous observations.

| Source IDs | Distinct checks |
| --- | --- |
| `codex.sessions` | Plain and compressed duplicates, file precedence, split CRLF at the byte limit, rotation, compaction, source turns, launch evidence and Work observations |
| `claude.sessions` | Replayed calls, sidecars, identity, missing fields, launch origin and separate account histories |
| `opencode.sessions` | Consistent SQLite and WAL reads, supported schema variants, changing rows and incomplete inputs |
| `cursor.sessions` | Session records, CSV import, matched and standalone events, duplicate export and superseded rows |
| `codex.usage-limits` | Live tool and history replay, unscoped versus scoped heads, reset credits, partial buckets and resume cursor |
| `claude.usage-limits` | Live idle access, experimental errors, account change, signed out, per-model windows and no invented backfill |
| `opencode.usage-limits` | Standalone command lifetime, malformed output, unavailable provider and unknown history |
| `rtk.savings` | Eligibility, delayed enrichment, dependency release, no replacement of the base fact |
| `claude.desktop-sessions` | Registry ordering and local checkout references before dependent jobs |
| `executors.capabilities` | Cheap detection, freshness and the difference between capability and launch authority |
| `checkouts.status`, `github.pull-requests`, `jira.issues` | Read-only fake checkouts and services, bounded refresh, partial results, incremental cursors, stale evidence and absence of report publication |

For every history reader cover empty, missing, unreadable, malformed, too
large, partial final line and retry. Enforce file, depth, decompression,
record and time budgets. Test unreadable subtrees and symlinks. Do not
change ownership or permissions of harness files. Retain the distinction
between portable display evidence and local authority to open a path.
See [Session Analysis sources](../../docs/session-analysis-sources.md).

## Store and reports

Use [migration outcomes](../../packages/usage-store/src/migration-outcomes.test.ts),
[crash recovery](../../apps/usage-engine/src/process-crash-recovery.test.ts)
and the [served query catalogue](../../packages/usage-store/src/served-query-catalog.ts)
to seed cases. Regenerate the supported store-version matrix at H0.

| Scenario | Required outcome |
| --- | --- |
| Missing, older, newer, busy, corrupt or incompatible store | Distinct typed failures. Readers create, migrate, repair and checkpoint nothing. Writer releases the lease on failure. |
| Old supported databases and optional schema-5 fields | Read all retained formats, apply eligible updates once on isolated copies, reopen unchanged, preserve prior evidence and leave retired stores untouched. |
| Simultaneous admission and stale lease | Contention across state directories, canonical paths and mixed versions. Exactly one winner. A healthy owner stays protected. |
| Crash before checkpoint or between projection and publication | No cursor ahead of evidence, no partial current revision, safe retry and deterministic cleanup. |
| Read during write | One consistent snapshot, exact request and revision, bounded busy behavior and no mixed rows or totals. |
| Expiry or unchanged capture | Preserve exact reads where valid, fail expired reads explicitly, renew only eligible metadata and retry current aliases once. |
| Pricing and attribution | Known counts survive missing classifiers. Handle missing prices, cached counters, replay, currencies, UTC and local calendar boundaries, Unicode search and filters. |
| Merge and portability | Stable winners, duplicate import, retirement, reactivation, machine identity, redacted exports, no private paths granting access and no double charging. |
| Backups | Distinguish manual backup from pre-migration snapshot. Verify manifest, digest, integrity, restore, failure cleanup and post-switch delta recovery. |

For the CLI cover all command families in the
[command surface](../../apps/cli/src/cli.ts). Exercise `report`, `snapshot`,
`merge`, `machine`, `work context`, `delegation`, `projects list`,
`cursor import` and `quota`. Include defaults, invalid arguments, retired
commands, table, CSV and JSON where supported. Assert exit status, stdout,
stderr, filesystem effects and whether a foreground engine is allowed.
Check `serve`, `once`, `check` and `backup` at the engine process boundary.

## Privileged interfaces and integrations

- **Engine control** — Start from the [control acceptance corpus](../../packages/usage-engine-control/src/contracts-acceptance.test.ts).
  Check private discovery permissions, trusted target, identity, token,
  protocol, request size, cancellation, coalescing, deadline and terminal
  result. A status sample alone never proves success. Keep report bytes
  and raw database content off this channel.
- **Work and MCP** — Exercise [Work](../../docs/work.md),
  [MCP](../../docs/mcp.md) and [delegation](../../docs/delegation.md)
  with fake workers. Check `work.context` and `delegation.qualify`,
  `delegation.start`, `delegation.status`, `delegation.list`,
  `delegation.cancel`, `delegation.evaluate`. Cover tool discovery,
  optional registration, bounded stdio, engine absence, policy changes,
  stale qualifications, idempotency keys, recursion refusal, crash recovery
  and separation of verification from operator acceptance.
- **Skills and settings** — Follow [Skills management](../../docs/skills-management.md).
  Prove discovery, preview and apply, target ownership, containment,
  concurrent edits, partial failure, unrelated configuration preservation
  and refusal to derive write authority from observations or imported paths.
- **Operator clients** — Keep the [quota feed](../../docs/reports.md#quota-json-feed)
  version, terminal states, freshness and machine disambiguation.
  Exercise a panel consumer and command-line router with no browser or
  engine running, a separate refresh with the engine running, and an MCP
  launch independent of the source checkout. Keep these tests synthetic.
- **Privacy** — Inject harmless sentinels in fake secrets, paths and
  provider payloads. Check HTML, JS, logs, traces, portable snapshots,
  rejection bodies and CI artifacts. Demo must never open production
  readers or control clients.

## Starting evidence and retirement rule

Reuse the [quota contract corpus](../../packages/web-contract/src/provider-quota-contract.characterization.test.ts),
[reader tests](../../packages/usage-store/src/quota-reader.test.ts),
[history tests](../../packages/report-data/src/provider-quota-history.test.ts)
and [CLI quota tests](../../apps/cli/src/quota.test.ts). At the planning
revision the contract corpus produced 56 cases, 16 accepted and 40 refused.
Separate JavaScript-only inputs from representable wire data. Preserve
their meaning at the relevant adapter. Also use the Quotas branch's
[client query cases](https://github.com/nalpri/ai-usage/blob/bb1fe28aa0703dba5076eb1eeaafcfc130725600/apps/web/src/lib/query/options/quota-page.test.ts)
and [forecast implementation](https://github.com/nalpri/ai-usage/blob/bb1fe28aa0703dba5076eb1eeaafcfc130725600/apps/web/src/lib/features/quotas/projection.ts)
to build expectations for partial history, range splitting, resets,
allowance changes, sparse data and forecast uncertainty.

Run the [browser and production suites](../../docs/development.md#tests)
before replacing their startup paths. Maintain a crosswalk for every removed
assertion to its replacement or approved retirement. A retired implementation
detail such as serialized SSR data can disappear once the observable
behavior has a named successor. A new endpoint, page or command without
a registered test blocks integration just like an omitted old behavior.
