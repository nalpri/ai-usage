# Architecture decisions

Read the entries for the area you are changing. These are the current
constraints. The numbered links explain the reasons and past alternatives.
Implementation details, counts and versions follow the code and its tests.
A historical instruction applies only where the current decision retains it.

## Changing a decision

Update the existing entry when the trade-off changes. Date the reason in its
record and check affected callers. A new ADR earns a number when a plausible
alternative has lasting consequences across boundaries that code alone cannot
explain. Give it a title, status and date. Explain the choice, alternative and
evidence. Link it here. Routine features, styling and tool upgrades can use
the [development guide](../development.md#implementation-choices) or local tests.

## Product and storage

- **[0074](0074-local-only-single-operator-product.md)** Keep the product local to one operator. Transfer reports explicitly. Preserve the `ai-usage-memory` MCP registration name. The connected service, replication and accepted Memory are retired.
- **[0002](0002-immutable-focused-report-revisions.md)** Read all parts of a focused report from one immutable revision. Surface an expired revision so callers can restart coherently.
- **[0003](0003-isolated-synthetic-runtime.md)** Isolate demo inputs, stores and processes from the operator's home. Disable real mutations and unavailable capabilities in the demo.
- **[0009](0009-sole-writer-usage-engine-and-direct-sqlite-readers.md)** Only the engine writes SQLite. Read reports through read-only, query-only connections. Use authenticated numeric-loopback HTTP for control. Reject a stale project-group save atomically against the groups it read.
- **[0075](0075-local-store-schema-evolution.md)** The engine verifies a backup before a forward migration. Preserve historical evidence and readable older formats, including retired Cursor inputs. Leave the unused Memory file untouched. See the [upgrade procedure](../local-store-upgrade.md).
- **[0102](0102-web-listener-trusts-every-local-process.md)** The web app trusts other local processes. Preserve loopback, origin, content and response protections. Resolve executable configuration from the installation, outside the caller's control.

## Collection and reporting

- **[0016](0016-collect-everything-present-faithfully.md)** Keep usable observations and expose gaps. Explain missing classifications through provenance. For example, an origin filter retains sessions with no declared origin.
- **[0089](0089-collector-declared-row-retirement.md)** Require positive evidence for exclusion or retirement and carry that evidence through merges. Count each call once across imports, replayed history and tools. A missing file alone proves nothing.
- **[0095](0095-collection-degrades-per-history-file.md)** Bound reads and isolate failures to the affected source or file. Track incomplete coverage across moves and compressed rollouts. Codex quota history uses the batch collector. Live quota comes from the app-server.
- **[0100](0100-source-turn-records-prove-cursor-duplicates.md)** Replace a Cursor export row only with reproducible evidence for its turns and the identity of the row replaced. Preserve historical matches across imports.
- **[0097](0097-bounded-publication-retry.md)** Coalesce bursts of publication demand. Keep outstanding demand after failure, bound retries and let explicit requests bypass the settle window.
- **[0018](0018-one-canonical-number-per-concept.md)** Keep metric meanings consistent across models, SQLite and views. API value measures volume. Name missing counters separately. On reports, ≥ on API value means missing prices. Work can also have partial counters or incomplete evidence. Compute Work volume on read and never sum overlapping tasks.
- **[0019](0019-inclusive-period-semantics-and-readable-range-urls.md)** Use inclusive day boundaries and shareable date selections. Apply the same range in the model, SQLite and the browser.
- **[0037](0037-current-producers-and-durable-skill-invocations.md)** Distinguish evidence of Skill use from mere availability. A negative verdict needs fresh, complete coverage from producers able to observe that use.
- **[0045](0045-desktop-quota-feed-through-the-cli.md)** Keep the versioned quota feed on stdout and diagnostics on stderr. For the same provider and machine, omit an unscoped head from latest reads when a scoped one was confirmed as recently or later.

## Browser and software boundaries

- **[0076](0076-browser-boundary-orpc-contract-and-tanstack-query.md)** Render the initial destination on the server. Browser code imports the oRPC contract only. Give each server-state identity one TanStack Query policy and reuse it across loads and navigation.
- **[0041](0041-exact-detail-selection-with-continuous-exploration.md)** Pin continuous exploration to the revision. Resolve exact Session and Campaign identities independently of bounded page and scroll recovery. Keep page sizes in code.
- **[0013](0013-direct-rhythm-day-controls.md)** Provide equivalent keyboard and assistive-technology access to visual interactions. Preserve focus, legibility and access to the same information at narrow widths.
- **[0014](0014-effect-runtime-package-for-wide-events.md)** Bound workers and isolate observability per execution. Emit one wide event with approved fields, provenance and delivery diagnostics. Keep presentation separate from collection.
- **[0106](0106-effect-schema-one-validation-library.md)** Use Effect Schema for owned boundaries, including nested MCP inputs. Reject unknown owned fields, tolerate documented foreign ones, preserve stored values and public error contracts. Keep internal diagnostic wording local.

## Work and execution

- **[0050](0050-work-attention-facts-outside-the-served-revision.md)** Keep attention facts separate from report revisions and show freshness. Read external facts through signed-in tools with bounded, resumable reads. Settle a wait only with matching evidence. Distinguish unsupported signals, use native launch evidence and exclude exec sessions from automatic task creation.
- **[0063](0063-durable-work-threads-and-personal-follow-up.md)** Persist personal follow-up. Attach sessions through explicit choices or supported ticket and repository/branch evidence. Keep Jira suggestions separate until acted on. Regroup reversibly without moving events or losing links.
- **[0092](0092-known-facts-rank-a-task-unread-sources-mark-a-milestone.md)** Rank actionable requests and handoffs using known facts first. Name unread evidence, let it decide only in the absence of known facts and check unresolved local work before suggesting completion.
- **[0111](0111-lineage-evidence-that-outlives-the-transcript.md)** Persist launch evidence for parentage and derived rounds beyond transcript lifetime. Cross-campaign lineage establishes a relation without changing campaign membership.
- **[0058](0058-harness-sessions-read-work-context-through-one-bounded-projection.md)** CLI and MCP read one bounded, versioned Work context. A branch candidate creates no durable link. Keep protocol translation and error mapping in the MCP adapter.
- **[0055](0055-review-attempt-reservation-scope-and-harness-guarantee.md)** Freeze the review scope and record the launch guarantees. Reserve the target and quota pool before execution. Keep reservations on lost contact until there is evidence of resolution.
- **[0077](0077-delegation-independent-of-the-calling-harness.md)** Separate caller, selection and execution. Require eligible capabilities, identity evidence and fresh quota. Recheck pinned accounts before launch. For Codex workers, Work uses app-server and delegation uses `codex exec`. Save route declarations only on explicit request.

## Record history

<details>
<summary>All records and where their guidance lives</summary>

The 2026-12-12 consolidation keeps every number and its historical evidence.
Follow the current entry for a consolidated record. Superseded and retired
records explain old behavior. Deferred experiments remain open to new evidence.
Older plans may call 0013 and 0014 by their former numbers 0009 and 0002.
Gaps reflect parallel work and reservations.

| Record | Original subject | Disposition |
| --- | --- | --- |
| [0001](0001-boundary-scoped-observability-on-bounded-workers.md) | Bounded workers; observability isolated per execution | Consolidated under [0014](0014-effect-runtime-package-for-wide-events.md) |
| [0002](0002-immutable-focused-report-revisions.md) | Read immutable focused report revisions | Current |
| [0003](0003-isolated-synthetic-runtime.md) | Isolate the synthetic (demo) runtime | Current |
| [0004](0004-bounded-continuous-session-scrolling.md) | Page data and window continuous session scrolling | Consolidated under [0041](0041-exact-detail-selection-with-continuous-exploration.md) |
| [0005](0005-compact-accessible-visualizations.md) | Compact visuals with equivalent controls | Superseded |
| [0006](0006-one-browser-regression-stack.md) | One browser regression stack (Playwright) | Guidance in [development](../development.md#implementation-choices) |
| [0007](0007-server-render-report-bootstrap.md) | Server-render the report bootstrap and initial destination | Consolidated under [0076](0076-browser-boundary-orpc-contract-and-tanstack-query.md) |
| [0008](0008-wide-event-presentation-provenance-and-delivery.md) | Wide-event presentation, provenance, delivery diagnostics | Consolidated under [0014](0014-effect-runtime-package-for-wide-events.md) |
| [0009](0009-sole-writer-usage-engine-and-direct-sqlite-readers.md) | Sole-writer usage engine, direct SQLite readers | Current |
| [0010](0010-sveltekit-contract-first-browser-boundary.md) | SvelteKit with a contract-first oRPC browser boundary | Superseded |
| [0011](0011-sveltekit-bun-runtime.md) | Run SvelteKit with svelte-adapter-bun | Superseded |
| [0012](0012-tanstack-query-browser-server-state-ownership.md) | TanStack Query owns browser server state | Superseded |
| [0013](0013-direct-rhythm-day-controls.md) | Direct Rhythm day controls and compact-visual accessibility | Current |
| [0014](0014-effect-runtime-package-for-wide-events.md) | `@ai-usage/effect-runtime` owns wide-event primitives | Current |
| [0015](0015-api-value-is-a-legibility-proxy.md) | The API value is a legibility proxy, not a money claim | Consolidated under [0018](0018-one-canonical-number-per-concept.md) |
| [0016](0016-collect-everything-present-faithfully.md) | Collect everything, present partial data faithfully | Current |
| [0017](0017-absence-is-a-gap-not-a-category.md) | Absence is a gap, not a category; defaults never hide it | Consolidated under [0016](0016-collect-everything-present-faithfully.md) |
| [0018](0018-one-canonical-number-per-concept.md) | One canonical number per concept | Current |
| [0019](0019-inclusive-period-semantics-and-readable-range-urls.md) | Inclusive period semantics and readable range URLs | Current |
| [0020](0020-bundle-ceiling-and-drift-guard.md) | Bundle ceiling and drift guard, no per-feature ledger | Superseded by [0105](0105-client-closure-delta-against-the-base.md) and the [CI policy](../development.md#implementation-choices) |
| [0021](0021-design-system-promotion-policy.md) | Design-system promotion requires a second consumer | Retired |
| [0022](0022-skill-observation-tiers-and-observability.md) | Skill observations carry a tier; an unobservable harness is never a zero | Consolidated under [0037](0037-current-producers-and-durable-skill-invocations.md) |
| [0023](0023-one-product-local-and-shared-compositions.md) | One product with local and shared compositions | Superseded |
| [0024](0024-separate-usage-memory-and-shared-data-authorities.md) | Separate usage, Memory, and shared data authorities | Retired |
| [0025](0025-trusted-capabilities-before-public-plugins.md) | Trusted capabilities before public plugins | Retired |
| [0026](0026-db-native-agent-memory-with-file-adapters.md) | DB-native Agent Memory with file adapters | Retired |
| [0027](0027-mcp-is-an-edge-adapter.md) | MCP is an edge adapter | Consolidated under [0058](0058-harness-sessions-read-work-context-through-one-bounded-projection.md) |
| [0028](0028-stable-project-identity-and-repository-locators.md) | Stable Project identity and Repository locators | Retired |
| [0029](0029-application-owned-authorizer.md) | Application-owned Authorizer | Retired |
| [0030](0030-postgresql-domain-authorization-before-openfga.md) | PostgreSQL domain authorization before OpenFGA | Superseded |
| [0031](0031-outbound-only-device-replication.md) | Outbound-only Device replication | Superseded |
| [0032](0032-work-handoffs-before-native-session-conversion.md) | Work handoffs before native session conversion | Retired |
| [0033](0033-separate-person-auth-scm-and-device-identities.md) | Separate Person, authentication, SCM, and Device identities | Superseded |
| [0034](0034-authorize-complete-search-scope-before-ranking.md) | Authorize the complete search scope before ranking | Superseded |
| [0035](0035-opt-in-normalized-session-archives.md) | Opt-in normalized session archives with envelope encryption | Superseded |
| [0036](0036-github-authentication-and-hmac-device-credentials.md) | GitHub authentication and HMAC Device credentials | Superseded |
| [0037](0037-current-producers-and-durable-skill-invocations.md) | Absence proof requires current producers and durable skill invocations | Current |
| [0038](0038-local-memory-store-writer-lease-and-startup-coupling.md) | Local Memory store writer lease and fail-closed startup coupling | Retired |
| [0039](0039-continuous-campaign-exploration.md) | Preserve context during continuous campaign exploration | Consolidated under [0041](0041-exact-detail-selection-with-continuous-exploration.md) |
| [0040](0040-rounds-are-derived-once-from-native-turns.md) | Rounds are derived once from native turns; child links carry their evidence | Consolidated under [0111](0111-lineage-evidence-that-outlives-the-transcript.md) |
| [0041](0041-exact-detail-selection-with-continuous-exploration.md) | Resolve exact detail identity independently from bounded scroll restoration | Current |
| [0042](0042-local-session-distillation.md) | Keep generated session accounts local and distinct from accepted Memory | Retired. Historical data remains protected under [0075](0075-local-store-schema-evolution.md) |
| [0043](0043-memory-library-and-explicit-local-promotion.md) | Browse Session accounts and explicitly promote local knowledge | Retired. Historical data remains protected under [0075](0075-local-store-schema-evolution.md) |
| [0044](0044-local-checkout-observation.md) | Observe local Checkouts and bind them to Projects without review | Retired |
| [0045](0045-desktop-quota-feed-through-the-cli.md) | Desktop consumers read quota through the CLI JSON feed | Current |
| [0046](0046-hourly-fleet-freshness-heartbeat.md) | Row freshness heartbeats are recorded at hour granularity | Guidance in [architecture](../architecture.md#data-flow) |
| [0047](0047-codex-compressed-rollout-discovery.md) | Discover Codex rollouts in their compressed and archived forms | Consolidated under [0095](0095-collection-degrades-per-history-file.md) |
| [0048](0048-publication-settle-window.md) | Source-woken publications settle behind the collection burst | Consolidated under [0097](0097-bounded-publication-retry.md) |
| [0049](0049-retire-session-distillation.md) | Retire Session distillation while preserving Memory and stored evidence | Retired. Historical data remains protected under [0075](0075-local-store-schema-evolution.md) |
| [0050](0050-work-attention-facts-outside-the-served-revision.md) | Work attention facts stay outside the served revision | Current |
| [0051](0051-engine-read-only-github-and-checkout-observation.md) | Engine-side read-only GitHub and checkout status observation | Consolidated under [0050](0050-work-attention-facts-outside-the-served-revision.md) |
| [0052](0052-review-routing-qualification.md) | Review routing qualification: declared executors, observed availability, observed quota | Consolidated under [0077](0077-delegation-independent-of-the-calling-harness.md) |
| [0053](0053-first-read-only-review-attempt-launched-by-the-engine.md) | First read-only review attempt launched by the engine | Consolidated under [0055](0055-review-attempt-reservation-scope-and-harness-guarantee.md) |
| [0054](0054-jira-issue-facts-explicit-keys-read-only.md) | Jira issue facts: explicit keys only, read through the operator's CLI session, never written | Consolidated under [0050](0050-work-attention-facts-outside-the-served-revision.md) |
| [0055](0055-review-attempt-reservation-scope-and-harness-guarantee.md) | Review attempt reservation, reviewed scope and harness guarantee | Current |
| [0056](0056-native-records-may-settle-a-derived-wait.md) | A dated native record may settle a derived wait; an inference may not | Consolidated under [0050](0050-work-attention-facts-outside-the-served-revision.md) |
| [0057](0057-observed-account-identity-and-on-demand-routing-qualification.md) | Observed account identity, models of one account, on-demand routing qualification | Consolidated under [0077](0077-delegation-independent-of-the-calling-harness.md) |
| [0058](0058-harness-sessions-read-work-context-through-one-bounded-projection.md) | Harness sessions read Work context through one bounded, read-only projection (CLI and local MCP) | Current |
| [0059](0059-work-roots-for-harnesses-that-declare-no-wait.md) | Work shows sessions of a harness that declares no wait, with their attention not observable | Consolidated under [0050](0050-work-attention-facts-outside-the-served-revision.md) |
| [0060](0060-attribute-work-responses-to-their-requests.md) | Attribute Work responses to their requests | Consolidated under [0050](0050-work-attention-facts-outside-the-served-revision.md) |
| [0061](0061-local-codex-request-observations.md) | Keep native Codex request observations local and attributable | Consolidated under [0050](0050-work-attention-facts-outside-the-served-revision.md) |
| [0062](0062-owned-codex-review-through-app-server.md) | Run owned Codex reviews through the subscription app-server | Consolidated under [0055](0055-review-attempt-reservation-scope-and-harness-guarantee.md) |
| [0063](0063-durable-work-threads-and-personal-follow-up.md) | Durable Work threads carry the operator's follow-up | Current |
| [0070](0070-bun-1-4-runtime.md) | Run on the Bun 1.4 line, pinned once in `packageManager` | Guidance in [development](../development.md#implementation-choices) |
| [0071](0071-effect-4.md) | Run every Effect surface on Effect 4 | Guidance in [development](../development.md#implementation-choices) |
| [0072](0072-sveltekit-3-official-bun-adapter.md) | Run SvelteKit 3 on the official `@sveltejs/adapter-bun` | Guidance in [development](../development.md#implementation-choices) |
| [0073](0073-ultracite-8-rule-policy.md) | Ultracite 8 rule policy: rules that churn style, misread the code or change behaviour stay off | Guidance in [development](../development.md#implementation-choices) |
| [0074](0074-local-only-single-operator-product.md) | Local-only, single-operator product; manual transfer bundles are the only cross-machine path | Current |
| [0075](0075-local-store-schema-evolution.md) | Local store schema evolution: forward-only, additive where possible, widen-only reads | Current |
| [0076](0076-browser-boundary-orpc-contract-and-tanstack-query.md) | Browser boundary: oRPC contract + TanStack Query, derived once | Current |
| [0077](0077-delegation-independent-of-the-calling-harness.md) | Delegation owned by AI Usage, independent of the calling harness (read-only reviews, Claude Code and Codex executors) | Current |
| [0078](0078-work-association-evidence-and-activity.md) | Work association evidence and source activity | Consolidated under [0063](0063-durable-work-threads-and-personal-follow-up.md) |
| [0079](0079-ticket-routing-and-jira-intake.md) | One delivery task per ticket, and a Jira intake instead of automatic tasks | Consolidated under [0063](0063-durable-work-threads-and-personal-follow-up.md) |
| [0080](0080-combined-work-threads.md) | Combine the tasks of one ticket through a reversible membership | Consolidated under [0063](0063-durable-work-threads-and-personal-follow-up.md) |
| [0081](0081-work-branch-evidence.md) | Sessions join tasks through the branch their harness recorded | Consolidated under [0063](0063-durable-work-threads-and-personal-follow-up.md) |
| [0082](0082-work-priorities-reports-team-reviews-handed-off-tickets.md) | Reports, team reviews and handed-off tickets do not rank as the operator's move | Consolidated under [0092](0092-known-facts-rank-a-task-unread-sources-mark-a-milestone.md) |
| [0083](0083-pull-request-status-history-milestones.md) | A task's timeline shows its pull request milestones, dated by GitHub | Guidance in [work](../work.md#background-collection) |
| [0084](0084-retire-memory-checkout-resolution-and-replication.md) | Retire accepted Memory, Checkout resolution and replication; the engine opens one store | Consolidated under [0074](0074-local-only-single-operator-product.md) |
| [0085](0085-superseded-unscoped-quota-heads.md) | A superseded unscoped quota head is omitted at the latest read | Consolidated under [0045](0045-desktop-quota-feed-through-the-cli.md) |
| [0086](0086-retire-cursor-commit-attribution.md) | Retire Cursor commit attribution while preserving stored data and old artifacts | Consolidated under [0075](0075-local-store-schema-evolution.md) |
| [0087](0087-svelte-async-rendering.md) | Defer Svelte async rendering over TanStack Query pending a clean global browser gate | Deferred |
| [0088](0088-incremental-jira-synchronization.md) | Incremental Jira synchronization with durable pending reads | Consolidated under [0050](0050-work-attention-facts-outside-the-served-revision.md) |
| [0089](0089-collector-declared-row-retirement.md) | Usage rows are retired only by explicit collector declaration, never by absence | Current |
| [0090](0090-cross-harness-usage-ownership.md) | One harness owns a session's usage; OpenCode retires `claude-agent` sessions the Claude collector counts | Consolidated under [0089](0089-collector-declared-row-retirement.md) |
| [0091](0091-imported-transcripts-are-not-harness-usage.md) | Transcripts a harness imported from another harness are not its usage; collectors retire them explicitly | Consolidated under [0089](0089-collector-declared-row-retirement.md) |
| [0092](0092-known-facts-rank-a-task-unread-sources-mark-a-milestone.md) | Known facts rank a Work task; an unread source marks a milestone and does not rank | Current |
| [0093](0093-typescript-7-native-type-check.md) | Non-Svelte projects are type-checked by native TypeScript 7, once per package; `tsc` always names its package | Guidance in [development](../development.md#implementation-choices) |
| [0094](0094-engine-owned-store-backup-and-pre-migration-snapshot.md) | The engine backs up the usage store with `VACUUM INTO`, on demand and before every migration | Consolidated under [0075](0075-local-store-schema-evolution.md) |
| [0095](0095-collection-degrades-per-history-file.md) | A file-based collector degrades per history file: an unreadable file costs itself, never the source | Current |
| [0097](0097-bounded-publication-retry.md) | A failed Source publication retries with bounded exponential backoff; explicit requests are never delayed | Current |
| [0098](0098-reproduced-export-rows-are-superseded.md) | A sessionless export row a newer read reproduces exactly is superseded, never re-keyed; a failed Cursor database read defers the export | Consolidated under [0100](0100-source-turn-records-prove-cursor-duplicates.md) |
| [0099](0099-replayed-claude-calls-belong-to-their-origin.md) | A model call a Claude session replays from the session it forked or resumed counts only in the session it was replayed from; the proof is the mark on the copy | Consolidated under [0089](0089-collector-declared-row-retirement.md) |
| [0100](0100-source-turn-records-prove-cursor-duplicates.md) | A Cursor row records the export turns it holds, so a stale copy of them is superseded | Current |
| [0101](0101-web-responses-nonce-csp-and-baseline-headers.md) | Web pages carry a nonce CSP; every response that passes through `handle` carries `nosniff` and `referrer-policy: same-origin` | Consolidated under [0102](0102-web-listener-trusts-every-local-process.md) |
| [0102](0102-web-listener-trusts-every-local-process.md) | The web listener authenticates no local caller: every process that can reach its loopback port is trusted | Current |
| [0103](0103-cli-config-root-is-the-installation.md) | The CLI's config root is the installation, never the caller's working directory | Consolidated under [0102](0102-web-listener-trusts-every-local-process.md) |
| [0105](0105-client-closure-delta-against-the-base.md) | The client first load is reported against each change's base, with a 10,000 B gzip tripwire; when the job fails is stated in the ADR ("No silent fallback") | Guidance in [development](../development.md#implementation-choices) |
| [0106](0106-effect-schema-one-validation-library.md) | Effect Schema is the one validation library; owned formats are strict, stored rows are guarded and only widen | Current |
| [0107](0107-mcp-sdk-v2-effect-schema-tool-inputs.md) | The local MCP server runs on MCP SDK v2 with Effect Schema tool inputs; unknown arguments are refused at every level | Consolidated under [0106](0106-effect-schema-one-validation-library.md) |
| [0108](0108-harness-sessions-see-candidate-work-threads-through-branch-evidence.md) | Harness sessions see candidate Work threads through branch evidence (Work context `schemaVersion` 2) | Consolidated under [0058](0058-harness-sessions-read-work-context-through-one-bounded-projection.md) |
| [0110](0110-launch-mode-is-each-harness-declaration.md) | Launch mode is each harness's own declaration: Claude maps only the `entrypoint` values whose meaning Claude Code fixes; an exec session creates no Work task | Consolidated under [0050](0050-work-attention-facts-outside-the-served-revision.md) |
| [0111](0111-lineage-evidence-that-outlives-the-transcript.md) | Claude launch instants are stored at collection and outlive the transcript; declared cross-session lineage is a relation between campaigns, not membership | Current |
| [0114](0114-work-route-stylesheets.md) | The six Work route stylesheets are a bounded exception to Panda styling: they read the theme only through the `--wt-*` aliases, the exception does not grow, and a Work view converges on Panda only when it is reworked | Guidance in [development](../development.md#implementation-choices) |
| [0115](0115-design-token-scales.md) | The preset owns closed scales for spacing, type, radii, elevation, stacking and breakpoints; raw authored values are counted by `tools/check-design-token-usage.ts` and migrate to the scales | Guidance in [development](../development.md#implementation-choices) |
| [0116](0116-project-groups-replaced-only-from-current-groups.md) | Project groups are replaced by reference only while the config still holds the groups of the revision the save read; otherwise `project-groups-stale`, the browser's probe is deleted | Consolidated under [0009](0009-sole-writer-usage-engine-and-direct-sqlite-readers.md) |
| [0117](0117-work-thread-volume-is-read-not-stored.md) | A Work task's volume is the API value of the sessions it counts, read on request from the served revision and never stored or summed across tasks; sessions without token counters are named in words (0118), and "≥" marks a missing price, bounded or unread evidence, or partial counters | Consolidated under [0018](0018-one-canonical-number-per-concept.md) |
| [0118](0118-sessions-without-token-counters-are-named-beside-the-total.md) | A total that includes unmeasured sessions names them beside it ("N of M sessions without token counters"); "≥" on a report total's API value means only tokens without a price | Consolidated under [0018](0018-one-canonical-number-per-concept.md) |
| [0119](0119-floating-dock-and-ridgeline-scene.md) | The desktop navigation is one floating icon dock from `md`; the dark scheme takes a night palette with glass panels over an opaque `surface`, and a static ridgeline scene replaces the contour atmosphere there; the scene's green range is thirty days of sessions from the `report.activityRange` read | Guidance in [development](../development.md#implementation-choices) |

</details>
