# Architecture Decision Records

One decision per file, numbered in acceptance order. A superseded ADR is never
deleted or rewritten beyond its status header; the superseding record names the
exact clauses it replaces.

`Accepted` means the architecture decision is settled. It does not mean the
corresponding runtime implementation is available on `main`; implementation
status is tracked independently in [`plans/README.md`](../../plans/README.md).

On 2026-08-25 two number collisions were resolved: the direct-Rhythm ADR
(formerly 0009) became 0013 and the effect-runtime ADR (formerly 0002) became
0014. Historical plans reference the old numbers; each renumbered file carries
a **Formerly** note.

ADR 0022 belongs to the concurrent Skill observation decision work. The
platform series therefore begins at 0023, preserving both accepted decisions
without a numbering collision.

ADR 0047 belongs to the concurrent Codex compressed-rollout discovery work. The
publication settle window therefore takes 0048.

ADRs 0049–0069 are left to the concurrent work-resume and work-continuity
branches, which held 0049–0062 on 2026-10-24. The dependency upgrade of plan 119
therefore takes 0070–0073, and the follow-up local-only programme starts at 0074.
References to ADRs 0049–0059 in this table and in the records mean those that
were on `feat/work-resume-cockpit` and landed on `main` with PR #67
(`4088634a`, 2026-10-25).

ADR 0096 is unused: plan 131 recorded its decision as a dated amendment to 0014
instead of a new record. ADR 0099 is reserved for plan 157 (counting each Claude
call once), which names it in its body; its file lands with that plan.

ADRs 0116 and 0118 belong to concurrent branches (project groups; sessions
without token counters) and 0117 is left to them. The floating dock and
ridgeline scene therefore take 0119. Plan 150's Work task volume took 0117.

On 2026-10-24 the set was reviewed critically for plan 120. A record is
**Superseded** when a newer ADR replaces it, **Retired** when its rule no
longer earns a place and nothing replaces it (the file's header says why), and
**amended** when a clause changes in a dated note. Three records now carry one
current statement for a topic and point at their predecessors: 0013 (compact
visual accessibility), 0014 (wide events) and 0076 (browser boundary). No file
was deleted.

| ADR | Decision | Date | Status |
| --- | --- | --- | --- |
| [0001](0001-boundary-scoped-observability-on-bounded-workers.md) | Bounded workers; observability isolated per execution | 2026-07-21 | Accepted, amended by 0009 and 0071; wide-event rules consolidated in 0014 |
| [0002](0002-immutable-focused-report-revisions.md) | Read immutable focused report revisions | 2026-07-22 | Accepted, amended by 0009 |
| [0003](0003-isolated-synthetic-runtime.md) | Isolate the synthetic (demo) runtime | 2026-07-22 | Accepted, amended 2026-10-24 (unavailable capabilities) |
| [0004](0004-bounded-continuous-session-scrolling.md) | Page data and window continuous session scrolling | 2026-07-22 | Accepted; amended by 0039; paging ownership in 0076 (formerly 0012) |
| [0005](0005-compact-accessible-visualizations.md) | Compact visuals with equivalent controls | 2026-07-22 | Superseded by 0013 (consolidated 2026-10-24) |
| [0006](0006-one-browser-regression-stack.md) | One browser regression stack (Playwright) | 2026-07-22 | Accepted, amended 2026-10-24 (design-system fixture exception) and 2026-12-05 (eight Linux baselines in two specs) |
| [0007](0007-server-render-report-bootstrap.md) | Server-render the report bootstrap and initial destination | 2026-07-22 | Accepted, amended 2026-08-08, 2026-10-24 and by 0009 and 0076 |
| [0008](0008-wide-event-presentation-provenance-and-delivery.md) | Wide-event presentation, provenance, delivery diagnostics | 2026-07-22 | Accepted; supersedes clauses of 0014; consolidated in 0014's current statement |
| [0009](0009-sole-writer-usage-engine-and-direct-sqlite-readers.md) | Sole-writer usage engine, direct SQLite readers | 2026-07-31 | Accepted; amends 0001, 0002, 0007, 0008, 0014; amended by 0024, 2026-10-24, 0094 and 2026-12-07 (one host and one PID namespace per store); extended by 0075 |
| [0010](0010-sveltekit-contract-first-browser-boundary.md) | SvelteKit with a contract-first oRPC browser boundary | 2026-08-02 | Superseded by 0076 (2026-10-24) |
| [0011](0011-sveltekit-bun-runtime.md) | Run SvelteKit with svelte-adapter-bun | 2026-08-09 | Superseded by 0072 (2026-10-24) |
| [0012](0012-tanstack-query-browser-server-state-ownership.md) | TanStack Query owns browser server state | 2026-08-08 | Superseded by 0076 (2026-10-24); network-mode note 2026-12-07, restated in 0076 |
| [0013](0013-direct-rhythm-day-controls.md) | Direct Rhythm day controls and compact-visual accessibility | 2026-08-01 | Accepted (formerly 0009); supersedes 0005 |
| [0014](0014-effect-runtime-package-for-wide-events.md) | `@ai-usage/effect-runtime` owns wide-event primitives | 2026-07-21 | Accepted (formerly 0002); amended by 0008 and 0009, 2026-11-18 (recovering file circuit), 2026-12-05 (failure causes, `web.rpc`) and 2026-12-07 (log settings refused outside their vocabulary); holds the consolidated wide-event statement |
| [0015](0015-api-value-is-a-legibility-proxy.md) | The API value is a legibility proxy, not a money claim | 2026-08-25 | Accepted; extended by 0117, 0118 |
| [0016](0016-collect-everything-present-faithfully.md) | Collect everything, present partial data faithfully | 2026-08-25 | Accepted; extended by 0117, 0118 |
| [0017](0017-absence-is-a-gap-not-a-category.md) | Absence is a gap, not a category; defaults never hide it | 2026-08-25 | Accepted |
| [0018](0018-one-canonical-number-per-concept.md) | One canonical number per concept | 2026-08-25 | Accepted; extended by 0117, 0118 |
| [0019](0019-inclusive-period-semantics-and-readable-range-urls.md) | Inclusive period semantics and readable range URLs | 2026-08-25 | Accepted |
| [0020](0020-bundle-ceiling-and-drift-guard.md) | Bundle ceiling and drift guard, no per-feature ledger | 2026-08-25 | Accepted; guard clauses superseded by 0105 |
| [0021](0021-design-system-promotion-policy.md) | Design-system promotion requires a second consumer | 2026-08-25 | Retired 2026-10-24 |
| [0022](0022-skill-observation-tiers-and-observability.md) | Skill observations carry a tier; an unobservable harness is never a zero | 2026-08-28 | Accepted; amended by 0037 |
| [0023](0023-one-product-local-and-shared-compositions.md) | One product with local and shared compositions | 2026-08-29 | Superseded by 0074 |
| [0024](0024-separate-usage-memory-and-shared-data-authorities.md) | Separate usage, Memory, and shared data authorities | 2026-08-29 | Retired 2026-10-27 by 0084; amended 0009; amended by 0074 |
| [0025](0025-trusted-capabilities-before-public-plugins.md) | Trusted capabilities before public plugins | 2026-08-29 | Retired 2026-10-24; guardrail carried by 0074 |
| [0026](0026-db-native-agent-memory-with-file-adapters.md) | DB-native Agent Memory with file adapters | 2026-08-29 | Retired 2026-10-27 by 0084; amended by 0074 |
| [0027](0027-mcp-is-an-edge-adapter.md) | MCP is an edge adapter | 2026-08-29 | Accepted; amended by 0074 and 0084 (Memory tools removed) |
| [0028](0028-stable-project-identity-and-repository-locators.md) | Stable Project identity and Repository locators | 2026-08-29 | Retired 2026-10-27 by 0084; amended by 0074 |
| [0029](0029-application-owned-authorizer.md) | Application-owned Authorizer | 2026-08-29 | Retired 2026-10-27 by 0084; amended by 0074 |
| [0030](0030-postgresql-domain-authorization-before-openfga.md) | PostgreSQL domain authorization before OpenFGA | 2026-08-29 | Superseded by 0074 |
| [0031](0031-outbound-only-device-replication.md) | Outbound-only Device replication | 2026-08-29 | Superseded by 0074; code removed by 0084 |
| [0032](0032-work-handoffs-before-native-session-conversion.md) | Work handoffs before native session conversion | 2026-08-29 | Retired 2026-10-24 (never built); guardrail carried by 0074 |
| [0033](0033-separate-person-auth-scm-and-device-identities.md) | Separate Person, authentication, SCM, and Device identities | 2026-08-29 | Superseded by 0074 |
| [0034](0034-authorize-complete-search-scope-before-ranking.md) | Authorize the complete search scope before ranking | 2026-08-29 | Superseded by 0074; local ordering rule carried by 0029 until 0084 |
| [0035](0035-opt-in-normalized-session-archives.md) | Opt-in normalized session archives with envelope encryption | 2026-08-29 | Superseded by 0074 (never implemented) |
| [0036](0036-github-authentication-and-hmac-device-credentials.md) | GitHub authentication and HMAC Device credentials | 2026-08-29 | Superseded by 0074 |
| [0037](0037-current-producers-and-durable-skill-invocations.md) | Absence proof requires current producers and durable skill invocations | 2026-08-31 | Accepted; amends 0012 (carried by 0076) and 0022 |
| [0038](0038-local-memory-store-writer-lease-and-startup-coupling.md) | Local Memory store writer lease and fail-closed startup coupling | 2026-09-07 | Retired 2026-10-27 by 0084; extended 0009 and 0024; amended by 0074 |
| [0039](0039-continuous-campaign-exploration.md) | Preserve context during continuous campaign exploration | 2026-10-04 | Accepted; amends 0004 and 0012; amended by 0041 |
| [0040](0040-rounds-are-derived-once-from-native-turns.md) | Rounds are derived once from native turns; child links carry their evidence | 2026-09-09 | Accepted; applies 0017 and 0018 to session detail |
| [0041](0041-exact-detail-selection-with-continuous-exploration.md) | Resolve exact detail identity independently from bounded scroll restoration | 2026-10-04 | Accepted; amends 0039 |
| [0042](0042-local-session-distillation.md) | Keep generated session accounts local and distinct from accepted Memory | 2026-10-04 | Accepted; feature superseded by 0049; preservation rule in 0075; store no longer opened (0084) |
| [0043](0043-memory-library-and-explicit-local-promotion.md) | Browse Session accounts and explicitly promote local knowledge | 2026-10-06 | Accepted; feature superseded by 0049; publication guard moot since 0084; preservation rule in 0075 |
| [0044](0044-local-checkout-observation.md) | Observe local Checkouts and bind them to Projects without review | 2026-10-07 | Retired 2026-10-27 by 0084; amended 0024, 0042; amended 2026-10-24 |
| [0045](0045-desktop-quota-feed-through-the-cli.md) | Desktop consumers read quota through the CLI JSON feed | 2026-10-12 | Accepted; extends 0009 |
| [0046](0046-hourly-fleet-freshness-heartbeat.md) | Row freshness heartbeats are recorded at hour granularity | 2026-10-17 | Accepted; extends 0009 |
| [0047](0047-codex-compressed-rollout-discovery.md) | Discover Codex rollouts in their compressed and archived forms | 2026-10-17 | Accepted; extends 0009, 0016; amended 2026-10-24, 2026-12-05 (0095; quota backfill reads archives) |
| [0048](0048-publication-settle-window.md) | Source-woken publications settle behind the collection burst | 2026-10-20 | Accepted; extends 0009 |
| [0049](0049-retire-session-distillation.md) | Retire Session distillation while preserving Memory and stored evidence | 2026-10-21 | Accepted; supersedes feature clauses of 0042 and 0043; amended by 0084 (Memory and residual lot removed) |
| [0050](0050-work-attention-facts-outside-the-served-revision.md) | Work attention facts stay outside the served revision | 2026-10-21 | Accepted; extends 0009, 0016, 0017; amended by 0056; amended 2026-12-06 (the Desktop title names id-titled Claude Sessions) |
| [0051](0051-engine-read-only-github-and-checkout-observation.md) | Engine-side read-only GitHub and checkout status observation | 2026-10-21 | Accepted; extends 0009, 0044; amended 2026-10-25 by 0077 (stderr classification), 2026-10-27 by 0083 (status history read) |
| [0052](0052-review-routing-qualification.md) | Review routing qualification: declared executors, observed availability, observed quota | 2026-10-21 | Accepted; extends 0009, 0016, 0017, 0045 |
| [0053](0053-first-read-only-review-attempt-launched-by-the-engine.md) | First read-only review attempt launched by the engine | 2026-10-22 | Accepted; extends 0009, 0050, 0052; amended by 0055; amended 2026-12-06 (prompt on stdin) |
| [0054](0054-jira-issue-facts-explicit-keys-read-only.md) | Jira issue facts: explicit keys only, read through the operator's CLI session, never written | 2026-10-22 | Accepted; extends 0009, 0050, 0051 |
| [0055](0055-review-attempt-reservation-scope-and-harness-guarantee.md) | Review attempt reservation, reviewed scope and harness guarantee | 2026-10-22 | Accepted; amends 0053; amended 2026-12-06 (prompt on stdin) |
| [0056](0056-native-records-may-settle-a-derived-wait.md) | A dated native record may settle a derived wait; an inference may not | 2026-10-22 | Accepted; amends 0050; amended by 0082 (2026-12-07: a review request names an action) |
| [0057](0057-observed-account-identity-and-on-demand-routing-qualification.md) | Observed account identity, models of one account, on-demand routing qualification | 2026-10-22 | Accepted; extends 0009, 0052, 0053 |
| [0058](0058-harness-sessions-read-work-context-through-one-bounded-projection.md) | Harness sessions read Work context through one bounded, read-only projection (CLI and local MCP) | 2026-10-22 | Accepted; extends 0009, 0027, 0050, 0056; amended 2026-12-06 (the CLI may also import `report-data/provider-quota-history`); amended by 0108 |
| [0059](0059-work-roots-for-harnesses-that-declare-no-wait.md) | Work shows sessions of a harness that declares no wait, with their attention not observable | 2026-10-22 | Accepted; extends 0016, 0050, 0056 |
| [0060](0060-attribute-work-responses-to-their-requests.md) | Attribute Work responses to their requests | 2026-10-22 | Accepted; amends 0056 |
| [0061](0061-local-codex-request-observations.md) | Keep native Codex request observations local and attributable | 2026-10-22 | Accepted; amends 0059; extends 0050, 0060 |
| [0062](0062-owned-codex-review-through-app-server.md) | Run owned Codex reviews through the subscription app-server | 2026-10-22 | Accepted; amends 0053, 0055; extends 0057; amended 2026-12-06 (no project instruction files) |
| [0063](0063-durable-work-threads-and-personal-follow-up.md) | Durable Work threads carry the operator's follow-up | 2026-10-24 | Accepted; extends 0050, 0051, 0054; amended 2026-12-05 (outbox clause), 2026-12-06 (the CLI and the MCP server read candidate Work threads through the Work context, 0108; the web remains the only reader of the Work thread view); amended by 0117 (a task's volume) |
| [0070](0070-bun-1-4-runtime.md) | Run on the Bun 1.4 line, pinned once in `packageManager` | 2026-10-22 | Accepted; extends 0011; amended 2026-10-24, 2026-10-28 (Bun 1.4.4) |
| [0071](0071-effect-4.md) | Run every Effect surface on Effect 4 | 2026-10-22 | Accepted; amends 0001; amended 2026-10-24 |
| [0072](0072-sveltekit-3-official-bun-adapter.md) | Run SvelteKit 3 on the official `@sveltejs/adapter-bun` | 2026-10-22 | Accepted; amends 0011; amended 2026-10-24 |
| [0073](0073-ultracite-8-rule-policy.md) | Ultracite 8 rule policy: rules that churn style, misread the code or change behaviour stay off | 2026-10-22 | Accepted, amended 2026-10-24 (platform-only text removed; nursery promise and Svelte rules on) and 2026-12-05 (complexity and file-length limits; two unlisted off rules) |
| [0074](0074-local-only-single-operator-product.md) | Local-only, single-operator product; manual transfer bundles are the only cross-machine path | 2026-10-24 | Accepted; supersedes 0023, 0030, 0031, 0033–0036; amends 0024, 0026–0029, 0038; phase B executed by 0084 |
| [0075](0075-local-store-schema-evolution.md) | Local store schema evolution: forward-only, additive where possible, widen-only reads | 2026-10-24 | Accepted; extends 0009; amended 2026-10-25 (nullable columns); rule 4 applied by 0084 |
| [0076](0076-browser-boundary-orpc-contract-and-tanstack-query.md) | Browser boundary: oRPC contract + TanStack Query, derived once | 2026-10-24 | Accepted; supersedes 0010 and 0012; "Derive once" implemented 2026-10-27; amended by 0106 and 2026-12-07 (network mode) |
| [0077](0077-delegation-independent-of-the-calling-harness.md) | Delegation owned by AI Usage, independent of the calling harness (read-only reviews, Claude Code and Codex executors) | 2026-10-25 | Accepted; extends 0009, 0052, 0053, 0055, 0057, 0058, 0074, 0075; amends 0051 (stderr classification); amended 2026-12-06 (no project instruction files) |
| [0078](0078-work-association-evidence-and-activity.md) | Work association evidence and source activity | 2026-10-26 | Accepted; amends 0063 |
| [0079](0079-ticket-routing-and-jira-intake.md) | One delivery task per ticket, and a Jira intake instead of automatic tasks | 2026-10-26 | Accepted; amends 0063, 0078 |
| [0080](0080-combined-work-threads.md) | Combine the tasks of one ticket through a reversible membership | 2026-10-26 | Accepted; amends 0063, 0079 |
| [0081](0081-work-branch-evidence.md) | Sessions join tasks through the branch their harness recorded | 2026-10-27 | Accepted; amends 0063, 0078, 0079 |
| [0082](0082-work-priorities-reports-team-reviews-handed-off-tickets.md) | Reports, team reviews and handed-off tickets do not rank as the operator's move | 2026-10-27 | Accepted; amends 0063, 0078; amends 0056 since 2026-12-07 (plan 137: the Session intake board reads a request the same way) |
| [0083](0083-pull-request-status-history-milestones.md) | A task's timeline shows its pull request milestones, dated by GitHub | 2026-10-27 | Accepted; amends 0051, 0063 |
| [0084](0084-retire-memory-checkout-resolution-and-replication.md) | Retire accepted Memory, Checkout resolution and replication; the engine opens one store | 2026-10-27 | Accepted; executes 0074 phase B; retires 0024, 0026, 0028, 0029, 0038, 0044; amends 0027, 0042, 0043, 0049, 0075 |
| [0085](0085-superseded-unscoped-quota-heads.md) | A superseded unscoped quota head is omitted at the latest read | 2026-10-27 | Accepted; amends 0045; extends 0057, 0062 |
| [0086](0086-retire-cursor-commit-attribution.md) | Retire Cursor commit attribution while preserving stored data and old artifacts | 2026-11-02 | Accepted; extends 0075 |
| [0087](0087-svelte-async-rendering.md) | Defer Svelte async rendering over TanStack Query pending a clean global browser gate | 2026-11-04 | Deferred; preserves 0076 |
| [0088](0088-incremental-jira-synchronization.md) | Incremental Jira synchronization with durable pending reads | 2026-10-28 | Accepted; amends 0054, 0079; extends 0009, 0075 |
| [0089](0089-collector-declared-row-retirement.md) | Usage rows are retired only by explicit collector declaration, never by absence | 2026-11-10 | Accepted; extends 0009, 0016, 0075; amended 2026-12-05 (degraded observations; retirements travel in merge bundles) |
| [0090](0090-cross-harness-usage-ownership.md) | One harness owns a session's usage; OpenCode retires `claude-agent` sessions the Claude collector counts | 2026-11-10 | Accepted; extends 0075 |
| [0091](0091-imported-transcripts-are-not-harness-usage.md) | Transcripts a harness imported from another harness are not its usage; collectors retire them explicitly | 2026-11-10 | Accepted; extends 0009, 0075 |
| [0092](0092-known-facts-rank-a-task-unread-sources-mark-a-milestone.md) | Known facts rank a Work task; an unread source marks a milestone and does not rank | 2026-11-11 | Accepted; amends 0063, 0082; extends 0016, 0078; amended 2026-12-07 (no end suggested without evidence) |
| [0093](0093-typescript-7-native-type-check.md) | Non-Svelte projects are type-checked by native TypeScript 7, once per package; `tsc` always names its package | 2026-11-21 | Accepted |
| [0094](0094-engine-owned-store-backup-and-pre-migration-snapshot.md) | The engine backs up the usage store with `VACUUM INTO`, on demand and before every migration | 2026-12-05 | Accepted; amends 0009; extends 0075 |
| [0095](0095-collection-degrades-per-history-file.md) | A file-based collector degrades per history file: an unreadable file costs itself, never the source | 2026-12-05 | Accepted; extends 0016, 0017, 0047, 0089 |
| [0097](0097-bounded-publication-retry.md) | A failed Source publication retries with bounded exponential backoff; explicit requests are never delayed | 2026-12-05 | Accepted; extends 0048 |
| [0098](0098-reproduced-export-rows-are-superseded.md) | A sessionless export row a newer read reproduces exactly is superseded, never re-keyed; a failed Cursor database read defers the export | 2026-12-05 | Accepted; extends 0075, 0089; amended 2026-12-06 (0100) |
| [0099](0099-replayed-claude-calls-belong-to-their-origin.md) | A model call a Claude session replays from the session it forked or resumed counts only in the session it was replayed from; the proof is the mark on the copy | 2026-12-06 | Accepted; extends 0089, 0090 |
| [0100](0100-source-turn-records-prove-cursor-duplicates.md) | A Cursor row records the export turns it holds, so a stale copy of them is superseded | 2026-12-05 | Accepted 2026-12-06 (plan 158; operator answers 2026-12-06: legacy interval rule, stale session rows superseded, fixed on the collecting machine); extends 0075, 0089, 0094, 0098 |
| [0101](0101-web-responses-nonce-csp-and-baseline-headers.md) | Web pages carry a nonce CSP; every response that passes through `handle` carries `nosniff` and `referrer-policy: same-origin` | 2026-12-06 | Accepted |
| [0102](0102-web-listener-trusts-every-local-process.md) | The web listener authenticates no local caller: every process that can reach its loopback port is trusted | 2026-12-06 | Accepted |
| [0103](0103-cli-config-root-is-the-installation.md) | The CLI's config root is the installation, never the caller's working directory | 2026-12-06 | Accepted; extends 0009, 0077 |
| [0105](0105-client-closure-delta-against-the-base.md) | The client first load is reported against each change's base, with a 10,000 B gzip tripwire; when the job fails is stated in the ADR ("No silent fallback") | 2026-12-06 | Accepted; supersedes the guard clauses of 0020 |
| [0106](0106-effect-schema-one-validation-library.md) | Effect Schema is the one validation library; owned formats are strict, stored rows are guarded and only widen | 2026-12-06 | Accepted (plan 148 phases A–E implement it); amends 0076 |
| [0107](0107-mcp-sdk-v2-effect-schema-tool-inputs.md) | The local MCP server runs on MCP SDK v2 with Effect Schema tool inputs; unknown arguments are refused at every level | 2026-12-07 | Accepted; extends 0027; closes 0106's MCP exception |
| [0108](0108-harness-sessions-see-candidate-work-threads-through-branch-evidence.md) | Harness sessions see candidate Work threads through branch evidence (Work context `schemaVersion` 2) | 2026-12-06 | Accepted; extends 0058, 0063, 0081; cites 0078 |
| [0110](0110-launch-mode-is-each-harness-declaration.md) | Launch mode is each harness's own declaration: Claude maps only the `entrypoint` values whose meaning Claude Code fixes; an exec session creates no Work task | 2026-12-06 | Accepted; extends 0016, 0017, 0081 |
| [0111](0111-lineage-evidence-that-outlives-the-transcript.md) | Claude launch instants are stored at collection and outlive the transcript; declared cross-session lineage is a relation between campaigns, not membership | 2026-12-06 | Accepted; extends 0040, 0050, 0075, 0089 |
| [0114](0114-work-route-stylesheets.md) | The six Work route stylesheets are a bounded exception to Panda styling: they read the theme only through the `--wt-*` aliases, the exception does not grow, and a Work view converges on Panda only when it is reworked | 2026-12-07 | Accepted |
| [0115](0115-design-token-scales.md) | The preset owns closed scales for spacing, type, radii, elevation, stacking and breakpoints; raw authored values are counted by `tools/check-design-token-usage.ts` and migrate to the scales | 2026-12-08 | Accepted, atmosphere narrowed to the light scheme by 0119 |
| [0116](0116-project-groups-replaced-only-from-current-groups.md) | Project groups are replaced by reference only while the config still holds the groups of the revision the save read; otherwise `project-groups-stale`, the browser's probe is deleted | 2026-12-07 | Accepted; extends 0009, 0076 |
| [0117](0117-work-thread-volume-is-read-not-stored.md) | A Work task's volume is the API value of the sessions it counts, read on request from the served revision and never stored or summed across tasks; sessions without token counters are named in words (0118), and "≥" marks a missing price, bounded or unread evidence, or partial counters | 2026-12-11 | Accepted; extends 0015, 0016, 0018; amends 0063 |
| [0118](0118-sessions-without-token-counters-are-named-beside-the-total.md) | A total that includes unmeasured sessions names them beside it ("N of M sessions without token counters"); "≥" on a report total's API value means only tokens without a price | 2026-12-07 | Accepted; extends 0015, 0016, 0018 |
| [0119](0119-floating-dock-and-ridgeline-scene.md) | The desktop navigation is one floating icon dock from `md`; the dark scheme takes a night palette with glass panels over an opaque `surface`, and a static ridgeline scene replaces the contour atmosphere there; the scene's green range is thirty days of sessions from the `report.activityRange` read | 2026-12-10 | Accepted, amended by 0121 (the scene is no longer static; its relief follows the selection) |
| [0120](0120-one-selection-carried-by-every-link.md) | One selection (`range`, `harness`, `origin`, `machine`) is carried by every link through one function; the report filters cross only between the views that read them; the session intake keeps its own `harness` and `machine` filter beside the carried one | 2026-12-11 | Accepted |
| [0121](0121-the-ridgeline-scene-follows-the-selection.md) | The ridgeline scene is the activity by day and hour of the app-wide selection, read by `report.activityRange` for that selection, drawn by one WebGL2 renderer without a library and blended when the selection changes; without WebGL2 the relief is absent, on a software rasteriser it paints on change only, and the Canvas 2D painter is deleted | 2026-12-12 | Accepted; amends 0119 |

ADRs 0015–0021 were recorded on 2026-08-25 by extracting standing decisions
from executed plans (048/049, 053, 064, 088, 089), merged PRs (#41), and the
product guardrails in `docs/future-work.md`. Their **Date** is the recording
date; each names its original decision context.

## Writing a new ADR

Take the next free number. Use the shared header — title `# ADR NNNN: …`, then
a bold list with **Status** and **Date**, plus **Amends**/**Supersedes**/
**Amended by**/**Superseded by** when relationships exist. Keep Context/Decision/Consequences
short, name one rejected alternative, and link Evidence to living code or
plans. Update the table above in the same change.
