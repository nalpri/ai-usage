# Plan 144: Delete what production never reaches, merge the copies, prune entry points

> **Executor instructions**: This plan is a program of nine packets (A–H, with
> F split in F1 and F2). One packet per agent, in the order and parallelism
> given in "Packet status". Stay inside the packet's write scope. Run every
> verification command and confirm its expected result before the next step.
> If a STOP condition occurs, stop and report; do not improvise. Write a short
> execution note per packet (what was deleted or kept, and why) where your
> brief tells you; do not edit `plans/README.md` unless your brief tells you to.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- apps/web/src apps/cli/src packages/report-core/src packages/report-data/src packages/usage-store/src packages/web-contract/src packages/local-collectors/src/datasets.ts packages/local-collectors/src/index.ts packages/local-machine/package.json packages/usage-engine-runtime/src/provider-quota.ts packages/usage-engine-runtime/package.json packages/report-core/package.json packages/local-collectors/package.json packages/web-contract/package.json tools/check-public-package-exports.ts tools/package-boundary-reviewed-rules.ts biome.json docs/public-package-interfaces.md docs/architecture.md`
> This scope is wide on purpose and other plans of the same batch (129–143)
> edit some of these files. A change is not a STOP by itself. Before each
> packet, re-locate every symbol the packet cites by name and compare the
> excerpts below with the live code. A symbol that no longer exists, or an
> excerpt whose logic changed, is a STOP for that step only; the unreachable
> sets in packets A and B are re-derived at execution time by the procedure
> given, never taken from the frozen lists alone.

## Status

- **Priority**: P3
- **Effort**: M–L overall (A: M, B: M, C: S, D: S, E: M, F1: M, F2: S–M, G: S, H: S)
- **Risk**: LOW for A, B, C, D, G, H (deletions and moves proven by the type
  checker and byte-stable outputs); MED for E (one read changes its answer to
  a missing table) and F (server operations restructured under the Playwright
  stack)
- **Depends on**: none to start. F2 waits for plan 137 packet D (same Work
  server files). Plan 143 packet E (fast FNV-1a) depends on this plan's
  packet C.
- **Category**: tech-debt
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

Tests keep code alive that production no longer calls: 86 exported names have
no reference outside their own declaration and about 130 more are reached only
by tests, among them half of `overview-model.ts` (490 of 934 lines) and eleven
`…ForServer` wrappers. Plans 127 and 128 moved and re-split that code instead
of deleting it, and it counts against the 1,000-line file cap. Next to it,
helpers that fingerprints and cursors depend on exist in two to five copies
whose agreement nothing checks, package entry points list hundreds of names
nobody imports, `report-core` reads the host name while its documentation calls
it pure, and the same "which implementation runs in e2e" or "Claude else Codex"
decision is restated at every call site. After this plan, each concern has one
owner, a third executor harness or a new server operation is a compile error
until declared, and the export checker fails in both directions.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what I confirmed at `bd020477` |
|---|---|---|---|
| DEBT-01 + SF | Exports and modules only tests reach | A | re-read. Reproduced with the procedure in A: 86 exports never referenced outside their declaration, 173 referenced only by tests (133 after excluding names that say test/fixture). Confirmed zero importers for `provider-quota-rail.server.ts`, `source-freshness.svelte`, `skill-diagnostics.svelte`; test-only modules include `skill-input-validation.ts`, `session-neighbor-request-controller.ts`, `skill-markdown-editor-model.ts`, `skills-query-operations.ts`, `highlighted-text.svelte`, `local-collectors/src/datasets.ts` |
| A5 | `build*` in overview-model and dashboard-model have no production importer | A | re-read. Confirmed: 8 `build*` in `overview-model.ts` and 9 test-only plus 3 unreferenced functions in `dashboard/dashboard-model.ts` |
| K27 | `safeTokenEqual` possibly unused | B | re-read (audit: unverified). Confirmed unused: only `packages/report-core/src/auth.ts:6` mentions it; the engine compares its token itself at `apps/usage-engine/src/control-server.ts:97` |
| DEBT-04 | Copies of hash, cursor and canonical-JSON helpers; five `isAbortError` | C | re-read. Confirmed `fnv1a64` ×4, the `sq1.` cursor codec ×2, `isAbortError` ×5 in `apps/web/src/lib/server/rpc/`, `booleanColumn`/`booleanFromColumn` ×3. Corrected: canonical JSON exists five times in two behaviours, not three (see "Findings re-checked") |
| DEBT-05 | Prune package entry points; check exports in both directions | B | re-read. Confirmed: `usage-store` `writer.ts` + `reader.ts` list 424 names (78 in both), 235 of them imported by no file that imports that entry; `report-core/src/index.ts` has one importer (`apps/web/e2e/production-report.spec.ts:7`); six `src` subpaths have no importer at all (a seventh, `local-collectors/codex-history`, is named only by checker fixtures and stays); `tools/check-public-package-exports.ts` checks import → export only |
| DEBT-06 | Make "report-core is pure" true | D | re-read. Confirmed `snapshot.ts:79` (`process.platform`) and `:110` (`os.hostname()`); the only other Node imports are `node:crypto` (4 modules, one is `auth.ts`) and `node:path` (2 modules) |
| DEBT-07 | Share the "does this table exist" probe and its answer | E | re-read. Confirmed hand-written probes in 9 non-migration files plus 8 in `migration.ts`; `tableMissing` exported twice. Corrected: only one of the "silent" answers is a fallback (see "Findings re-checked") |
| DEBT-08 | Choose the e2e or demo implementation once per module | F1, F2 | re-read. Confirmed 14 `mode === 'e2e'` branches in 5 server operation modules (`delegation.server.ts` 7, `work-attempts.server.ts` 4, `work-routing-context.server.ts`, `work-attention.server.ts`, `sync-upload.server.ts`); `work-threads.server.ts:95-106` already chooses once |
| K43 + SF | 17 binary "Claude else Codex" ternaries; harness lists not type-forced | G | re-read. Confirmed 17 harness → value mappings; 16 are handled in G, and `nativeHarnessKey` (`work-attempts.server.ts:168-169`) belongs to plan 152; three lists without a type constraint |
| K39 (second half) | `locals.runtimeMode ?? 'live'` restated at 10 sites | H | re-read. Confirmed 10 sites under `apps/web/src/routes`; the hook always sets it (`apps/web/src/hooks.server.ts:71-75`). The first half (`requestId`) is plan 131 |

## Packet status

| Packet | What | Chain | Status |
|---|---|---|---|
| A | Delete exports and modules production never reaches | 1 | MERGED to main, with step 3b (the `delegation.job` route), as #236 (`4e739ecb`, 2026-12-11); the 2026-12-13 note resolves the candidates left on 2026-12-11 |
| B | Prune package entry points; export checker in both directions; delete `auth.ts` | 1 (after A) | MERGED to main, without step B3, as #184 (`48d0e5e8`, 2026-12-07); step B3 as #236 (`4e739ecb`, 2026-12-11) |
| D | `report-core` reads no host state; Biome enforces it | 1 (after A) | MERGED to main as #148 (`aae2afbb`, 2026-12-07) |
| C | One copy of fnv1a64, the session cursor codec, canonical JSON, `isAbortError`, boolean columns | 2 | MERGED to main as #148 (`aae2afbb`, 2026-12-07), without its `isAbortError` step; that step (one `isRequestAbort` in `request-abort.ts`) as #238 (execution note of 2026-12-11) |
| E | One table/column probe in usage-store; every missing table has a stated answer | 2 (after C) | MERGED to main as #170 (`b9546b58`, 2026-12-07) |
| G | One executor harness table; harness lists type-forced | 3 | MERGED to main as #209 (`5e357629`, 2026-12-09) |
| F1 | Delegation and sync upload choose demo/e2e/live once | 3 (after G) | MERGED to main as #195 (`22b06c0d`, 2026-12-09) |
| F2 | Work attempts, routing qualification and Work attention choose once | after plan 137 D | MERGED to main as #206 (`bd5a251e`, 2026-12-09) |
| H | `Locals.runtimeMode` required, no fallback | 4 | MERGED to main as #164 (`d1008b3f`, 2026-12-07) |

Chains 1–4 may run in parallel in separate worktrees. Shared files across
chains, so the second branch to merge rebases:
`apps/web/src/lib/features/work/attempts/work-attempts-model.ts` (A may delete
`START_REVIEW_LABEL`, G rewrites `startReviewLabel`), `apps/web/src/server/delegation.server.ts`
(G then F1, same chain on purpose),
`packages/usage-store/src/sqlite-database.ts` (C then E, same chain).
Shared with other plans: `apps/web/src/lib/server/rpc/work*.ts` and the Work
server modules (plan 137 D), `packages/report-core/src/session-query.ts` (plan
143 E, which needs C first), `packages/report-core/src/snapshot.ts` (plan 136
K24 may drop the host name; D only moves where it is read), `biome.json`
(plan 136 adds a `bun:sqlite` rule), `packages/usage-store/src/work-thread-session-evidence.ts`
(plan 137 A). `apps/web/src/server/work-attempts.server.ts`: plan 152's packet
A moves `nativeHarnessKey` out of it into a new module, and this plan's F2
restructures the rest of the file. Plans 137 D, 152 A and 144 F2 change the
file in that order. G does not touch the file.

## Current state

### Repository rules that bind every packet

- Two planes (ADR 0009): only `apps/usage-engine` opens the usage store
  read-write; web and CLI read through `query_only` connections. No packet
  here changes that; E touches only reader-side probes.
- Contract-first browser boundary (ADR 0076): browser code imports only the
  oRPC contract. Nothing here adds a browser import of a server module.
- Store safety: no packet changes a schema, `USAGE_STORE_SCHEMA_VERSION`, or
  the SQL a migration runs. Tests use temporary stores only. Never open a store
  under `$HOME/.config/ai-usage`.
- "Extend before adding" (`.claude/CLAUDE.md`): each new module below states
  why no existing one fits. Biome caps cognitive complexity at 20 and non-test
  files at 1,000 lines; add no `legacy, plan 127` suppression, and delete one
  when the code it marks is deleted.
- Tests assert through a model, store, HTTP or browser seam, never by reading
  a source file and matching its text. No `.only`/`.skip`.
- `CONTEXT.md` vocabulary: **Harness** ("An installed AI coding tool whose
  local history can be collected"); avoid "source", "tool" or "integration" for
  it. **Route**: "machine, executor harness, account, quota pool, model and
  effort".

### A — dead exports (state at `bd020477`)

- `apps/web/src/lib/foundation/overview-model.ts` (934 lines): test-only
  `buildOverviewHeroData` (`:38`), `buildCalendarHeatmapData` (`:93`),
  `buildModelMigrationData` (`:265`), `buildTimelineData` (`:436`),
  `buildOverviewSessionItems` (`:620`), `buildSessionShapeData` (`:676`),
  `buildPunchcardData` (`:802`), `buildAdvancedAnalysisSummary` (`:829`),
  `buildOverviewRecords` (`:863`), `buildTopSessions` (`:930`). Still used by
  production: `nextHeatmapFocusIndex`, `punchcardSessionMark`,
  `SESSION_SHAPE_POINT_RADIUS`, `DURATION_TICKS`, `COST_TICKS`, `PUNCH_DAYS`,
  the `Timeline*`/`MigrationGranularity` types.
- `apps/web/src/lib/foundation/dashboard/dashboard-model.ts` (741 lines):
  never referenced `buildHarnessGroups`, `buildProviderGroups`,
  `hiddenSessionCount`; test-only `buildDashboardMetrics`,
  `buildHarnessProviderGroups`, `buildModelGroups`,
  `buildPreviousPeriodSummary`, `buildProjectGroupRows`, `createFilterSnapshot`,
  `filterRowsByDateBounds`, `filterTimelineRows`, `machineFilterOptionsForRows`.
- `apps/web/src/server/skills.server.ts:541-554` — eleven wrappers with no
  reference anywhere:

  ```ts
  // apps/web/src/server/skills.server.ts:541
  export const readSkillManagementSnapshotForServer = () => productionSkillsServerAdapter.readSnapshot();
  export const readKnownSkillProjectPathsForServer = () => productionSkillsServerAdapter.readKnownProjectPaths();
  ```

  and test-only `skillConfigInputFrom`, `skillToggleInputFrom`,
  `skillNameInputFrom`, `skillTargetDirectoryInputFrom`,
  `skillMarkdownWriteInputFrom` (`:95-117`), `projectSkillMarkdownInputFrom`,
  `readProjectSkillMarkdownForServer`. Production builds the adapter itself
  (`apps/web/src/lib/server/rpc/context.server.ts:189-190`).
- `apps/web/src/server/usage-read-model.server.ts:187-199` —
  `readLatestProviderQuota`, a method of the `UsageReadModel` interface
  (`:73`) whose only production caller is `provider-quota-rail.server.ts:19`.
  The rail module is dead (below), so the method dies with it. The A1 scan
  does not see it, because it is an interface member and not a top-level
  export. Implementations and stubs that go with it:
  `apps/web/src/server/e2e/sync-fixture.server.ts:148`,
  `sync.server.test.ts:20`, `report-payload.server.test.ts:55`; its test is
  `usage-read-model.server.test.ts:503-508`. Plan 138 found it as well and
  leaves it to this plan.
- Modules with no importer: `apps/web/src/server/provider-quota-rail.server.ts`,
  `apps/web/src/lib/features/report/overview/source-freshness.svelte`,
  `apps/web/src/lib/features/skills/management/skill-diagnostics.svelte`.
- Modules imported only by their test: `apps/web/src/server/skill-input-validation.ts`,
  `apps/web/src/lib/features/sessions/session-neighbor-request-controller.ts`,
  `apps/web/src/lib/features/skills/skill-markdown-editor-model.ts`,
  `apps/web/src/lib/features/skills/skills-query-operations.ts`,
  `apps/web/src/lib/features/sessions/detail/highlighted-text.svelte`
  (`components.ssr.test.ts`), `packages/local-collectors/src/datasets.ts`
  (re-exported by `packages/local-collectors/src/index.ts:8`, called only by
  `datasets.test.ts`). None of these is work in progress: git history shows
  them created 2026-07 to 2026-08 and only moved since (plan 127).
- Other confirmed never-referenced names: `packages/web-contract/src/delegation.ts:872-886`
  ten `…Wire` types (`DelegationScopeRequestWire`, `DelegationConfigWire`,
  `DelegationModelEntryWire`, `DelegationRuleWire`,
  `DelegationRouteAnnotationWire`, `DelegationQualifiedRouteWire`,
  `DelegationResultViewWire`, `DelegationFindingWire`,
  `DelegationGuaranteeWire`, plus `DelegationSaveSection`);
  `packages/usage-engine-runtime/src/provider-quota.ts:100` `queryLatestLocalProviderQuotas`
  and `parseProviderQuotaRefreshResult`; `packages/report-core/src/snapshot.ts`
  `localRowsToSnapshot`, `rowActiveTime`; `packages/report-core/src/provider-status.ts`
  `providerStatusWorstState`, `ProviderStatusFacet`.
- Test-only exports that are deliberate seams and must stay (examples):
  `apps/web/src/lib/server/rpc/request-policy.frozen.ts` (`frozenRequestPolicyBehaviour`),
  `requestPolicyMatrix`, `apps/web/src/lib/query/test-harness.ts`,
  `apps/web/src/lib/foundation/presentation/atomic-class-conflicts.ts` (a test
  utility), `apps/cli/src/test-support/run-cli.ts`,
  `defineUsageEngineRuntimeFactory`, `defineUsageEngineComposition`,
  `REPORT_AUDIT_FIXTURE_SEED`, everything under `test-fixtures/` or a
  `testing` entry, and SvelteKit route conventions (`load`, `GET`, `OPTIONS`,
  `trailingSlash`, `prerender`, `entries`, `actions`).

### B — entry points

- `packages/usage-store/package.json` exports `./reader`, `./writer`,
  `./testing`, `./performance-testing`. `src/writer.ts` (266 lines) and
  `src/reader.ts` (232 lines) re-export 232 and 192 names by hand; 127 and 108
  of them are imported by no file that imports that entry. In-package tests
  import `./writer` and `./reader` relatively (for example
  `packages/usage-store/src/claude-desktop-session-store.test.ts:22`, `:30`).
  Commit `3ed63b5b` already trimmed unused writer names once.
- `packages/report-core/src/index.ts` — 28 `export *` lines including
  `./auth` and `./quota-window-duration`; its only importer is
  `apps/web/e2e/production-report.spec.ts:7`
  (`import { collectionSourceDefinitions } from '@ai-usage/report-core';`).
  `docs/public-package-interfaces.md:30` calls it the "stable pure-domain
  facade"; no ADR records that.
- Export keys with no importer at all (files importing that specifier,
  excluding the target itself): `@ai-usage/report-core/auth`,
  `@ai-usage/report-core/quota-window-duration`,
  `@ai-usage/local-collectors/datasets`, `@ai-usage/usage-engine-runtime/recovery`,
  `@ai-usage/usage-engine-runtime/source-control`,
  `@ai-usage/web-contract/rpc-procedure`. Their modules stay where siblings
  import them relatively (`live.ts:65`, `:87`; `web-contract/src/*.ts` import
  `./rpc-procedure`; `report-core/src/provider-status.ts:9` imports
  `./quota-window-duration`). Two keys look unused but stay:
  - `@ai-usage/local-machine/session-label`: its own test imports it through
    the specifier, so it stays under design decision 6.
  - `@ai-usage/local-collectors/codex-history`: only the fixture strings in
    `tools/check-package-boundaries.test.ts:555`, `:599` and `:722` name it.
    The forward checker scans `tools/` with the import regex at
    `tools/check-public-package-exports.ts:18-19`, so removing the key would
    turn those strings into "not declared" violations and fail
    `bun run lint`. The same fixture strings count as importers under B4.
- `packages/local-collectors/src/index.ts` — `export *` from nine modules;
  production imports five names from it (`createClaudeAgentSdkBatchSource`,
  `createOpenCodeUsageLimitsBatchSource`, `collectCodexRolloutQuotaBatch`,
  `createCodexAppServerBatchSource`, types `ProviderQuotaBatch`,
  `ProviderQuotaBatchSource`), all in `packages/usage-engine-runtime/src/`.
- `tools/package-boundary-reviewed-rules.ts:329-362` freezes the export maps
  of `usage-engine-control`, `usage-engine-runtime`, `usage-store` and
  `usage-engine` ("a new, removed or retargeted subpath is a decision, not a
  drift"): removing `./recovery` and `./source-control` means editing that map.
- `tools/check-public-package-exports.ts` (166 lines) collects every
  `@ai-usage/*` specifier and fails when it is not a declared export key
  (`:140-149`). It never fails on a key nobody imports. It runs in
  `bun run lint` (root `package.json:23`) and has no test. The design-system
  export check `tools/check-design-export-consumers.ts` is the repository's
  precedent for the reverse direction.

### C — copies

- `fnv1a64`, byte-identical, four times:
  `packages/report-core/src/session-query.ts:598`,
  `packages/report-core/src/focused-report-query.ts:506`,
  `packages/report-core/src/session-detail-request.ts:32`,
  `packages/usage-store/src/session-query-sqlite.ts:200`.

  ```ts
  // packages/report-core/src/session-query.ts:598
  const fnv1a64 = (value: string): string => {
    let hash = 0xcbf29ce484222325n;
    for (const character of value) {
      // biome-ignore lint/suspicious/noBitwiseOperators: The bitwise operation is intrinsic to this hash.
      hash ^= BigInt(character.codePointAt(0) ?? 0);
      hash = BigInt.asUintN(64, hash * 0x100000001b3n);
    }
    return hash.toString(16).padStart(16, '0');
  };
  ```

  `session-detail-request.ts` is deliberately light ("without loading response
  validation", `docs/public-package-interfaces.md`) and imports only
  `./served-revision`; it must not import `session-query.ts`.
- Session cursor codec: `report-core` already exports `sessionQueryPageOffset`
  (`session-query.ts:1617`) and `sessionQueryNextCursor` (`:1626`), which throw
  `SessionQueryCursorError`. `packages/usage-store/src/session-query-sqlite.ts:64`
  (`CURSOR_PATTERN`), `:211-241` re-implement `cursorScopeHash`,
  `createPageCursor`, `offsetFromCursor` and `assertSessionQueryCursorScope`,
  throwing plain `Error`. Callers: `session-query-sqlite.ts:848`, `:894`;
  `served-query-catalog.ts:69`, `:74`; `reader.ts:156` re-exports it;
  `packages/report-data/src/served-revision-query.ts:90`, `:95`.
- Canonical JSON, five copies in two behaviours:
  - keys sorted with `localeCompare`, `undefined` members dropped, returns a
    value: `packages/report-core/src/report-capture-fingerprint.ts:4`
    (`canonicalReportJson`, exported) and `packages/report-data/src/report-assembly.ts:37`
    (`canonicalJson`, identical; feeds the persisted capture fingerprint at
    `:53-76`);
  - keys sorted with `.sort()`, `undefined` dropped: `packages/report-core/src/delegation-request.ts:337-355`
    (`canonicalJson`, exported, returns a string) and
    `packages/report-data/src/index.ts:163` (`canonicalJsonValue`, identical
    value form; feeds `fingerprintConfig` at `:182`);
  - `packages/usage-store/src/peer-merge.ts:43` sorts with `localeCompare` but
    keeps `undefined` members (`JSON.stringify(undefined)` yields `undefined`,
    so the text differs) and feeds the bundle digests compared across machines
    (`:118`, `:155`, `:174`).
- `isAbortError (error, signal) => signal?.aborted === true || (error instanceof DOMException && error.name === 'AbortError')`,
  identical in `apps/web/src/lib/server/rpc/sync.ts:59`, `work-attempts.ts:29`,
  `work.ts:15`, `work-routing.ts:18`, `delegation.ts:88`. The copy in
  `packages/usage-engine-control/src/client.ts:88` has another signature and
  semantics; it stays.
- `booleanColumn` / `booleanFromColumn`, identical, in
  `packages/usage-store/src/work-fact-store.ts:313-325`,
  `skill-observation-store.ts:223-235`, `claude-desktop-session-store.ts:236-248`.
  `packages/usage-store/src/sqlite-database.ts` (58 lines) owns the SQLite
  connection interface and is the natural home for column codecs and schema
  probes.

### D — report-core purity

```ts
// packages/report-core/src/snapshot.ts:78
export const snapshotPlatform = (): UsageSnapshotSource['platform'] => {
  switch (process.platform) {
// packages/report-core/src/snapshot.ts:107-111
    source: {
      appVersion: input.appVersion ?? null,
      platform: snapshotPlatform(),
      hostname: os.hostname(),
    },
```

Production callers of `createUsageSnapshot`: `apps/cli/src/usage-read-model.ts:193`
and `packages/report-data/src/index.ts:386` (`createStoredUsageSnapshot`, which
only an integration test calls). The docs say "`report-core` is pure: no
filesystem, SQLite, Effect runtime, browser, or app state"
(`docs/public-package-interfaces.md:76-77`) and "It reads no filesystem, SQLite
database, browser global, or app runtime state" (`docs/architecture.md:391-393`).
`biome.json:101-130` already has a `packages/report-core/src/**/*.ts` override
restricting workspace imports; `tools/check-package-boundaries.ts:64-69` does
the same at package level. After D, the remaining built-ins are
`node:crypto` `createHash` (deterministic), `node:path` (string operations),
Web Crypto (`globalThis.crypto.subtle`, `crypto.randomUUID`) and clock
defaults (`Date.now()` default parameters, `new Date()` in
`createUsageSnapshot`).

### E — table and column probes in usage-store

Hand-written `sqlite_schema`/`sqlite_master` table probes outside migrations:
`executor-observation-schema.ts:115-116` and `delegation-schema.ts:121-122`
(both export `tableMissing`), `claude-desktop-session-store.ts:770`,
`work-thread-session-evidence.ts:48`, `review-reservations.ts:115-123`
(`hasTable`, `columnsOf`), `codex-work-store.ts:180`, `:222`,
`work-thread-rows.ts:308`, `review-attempt-schema.ts:150` (index probe), plus
eight in `migration.ts` (`:58`, `:87`, `:114-131`). `PRAGMA table_info` column
reads in 9 files. ADR 0075 rule 2 makes probes necessary: additive tables keep
`user_version`, so a query-only reader may meet a store the engine has not
reopened since. The answers to "absent":

| Site | Answer today | Verdict |
|---|---|---|
| `codex-work-store.ts:180`, `claude-desktop-session-store.ts:770`, `work-thread-rows.ts:308`, `delegation-store.ts:545` | typed `schema-too-old` | keep |
| `executor-observation-store.ts:224-229` (`fingerprintColumn`) | column read as `NULL` | keep: documented widening read ("a store the engine has not reopened since then has recorded no fingerprint, which reads as exactly that") |
| `executor-observation-store.ts:337` (account changes table) | `{ changes: [], persisted: false, … }` | keep: the absence is stated in the result |
| `codex-work-store.ts:222` (coverage table) | no session counted complete | keep: conservative, every session reads as incomplete |
| `work-thread-session-evidence.ts:46-50` (`work_session_branches`) | `{ links: [], truncated: false }`, indistinguishable from "no branch evidence" | change to typed `schema-too-old`, like the other Work-thread tables (`work_session_branches` is in `WORK_THREAD_TABLES`, `work-thread-schema.ts:4-14`) |

### F — runtime mode branches in server operations

The exemplar that already chooses once:

```ts
// apps/web/src/server/work-threads.server.ts:95
const portsFor = async (options: WorkThreadServerOptions): Promise<WorkThreadServerPorts> => {
  if (options.ports) {
    return options.ports;
  }
  const mode = options.mode ?? getServerRuntimeMode();
  if (mode === 'live') {
    return bindLiveWorkThreadPorts();
  }
  const fixture = await import('./work-threads-e2e-fixture.server');
  return fixture.getSyntheticWorkThreadPorts(mode);
};
```

Every other operation restates the triple, for example:

```ts
// apps/web/src/server/delegation.server.ts:473-481
  const mode = options.mode ?? getServerRuntimeMode();
  options.signal?.throwIfAborted();
  if (mode === 'demo') {
    return demoFailure();
  }
  if (mode === 'e2e') {
    const fixture = await import('./delegation-e2e-fixture.server');
    return delegationOk(await fixture.e2eDelegationSettings());
  }
```

Branches: `delegation.server.ts:478`, `:540`, `:573`, `:658`, `:722`, `:761`,
`:792` (reads, save, simulate, and `runtimeFailure()` for cancel and record);
`sync-upload.server.ts:20`; `work-attempts.server.ts:257`, `:353`, `:433`,
`:502`; `work-routing-context.server.ts:193`; `work-attention.server.ts:89`.
The resolver modules (`usage-read-model-resolver.server.ts`,
`usage-engine-control-resolver.server.ts`, `provider-quota-resolver.server.ts`)
already choose once and are out of scope, as are the client branches in
`synthetic-report-destination.svelte` (plan 138, ARCH-04).

### G — executor harness mappings

`packages/report-core/src/work-executors.ts:28-29` defines
`EXECUTOR_HARNESSES = ['claude-code', 'codex'] as const` and
`ExecutorHarness`; `delegation-vocabulary.ts:170` defines the identical
`DelegationExecutorHarness`. `harness-metadata.ts:6-45` owns harness labels
(`HARNESS_METADATA.claude.label = 'Claude Code'`, `codex.label = 'Codex'`),
keyed by the family names `claude`/`codex`. The 16 mappings this plan owns (the audit counted 17; the 17th, `nativeHarnessKey` at `apps/web/src/server/work-attempts.server.ts:168-169`, belongs to plan 152, see design decision 12):

| # | Site | Maps to |
|---|---|---|
| 1 | `packages/report-core/src/work-executors.ts:217-218` `executorHarnessFamily` | family |
| 2 | `packages/report-core/src/work-routing.ts:248` `harnessCommand` | CLI command |
| 3 | `work-routing.ts:249` `harnessName` | label |
| 4 | `work-routing.ts:416` | `auth status` / `login status` |
| 5 | `work-routing.ts:1002` | family |
| 6 | `packages/report-core/src/delegation-qualification.ts:180-181` `providerOf` | provider |
| 8 | `apps/web/src/server/delegation.server.ts:284` | provider |
| 9 | `apps/web/src/lib/features/work/routing/work-routing-model.ts:32` `harnessLabel` | label |
| 10 | `work-routing-model.ts:33` `harnessCommand` | CLI command |
| 11 | `apps/web/src/lib/features/work/routing/work-routing.svelte:326-327` | label |
| 12 | `work-routing.svelte:511` | label |
| 13 | `apps/web/src/lib/features/work/attempts/work-attempts-model.ts:26-27` `startReviewLabel` | label |
| 14 | `apps/web/src/lib/features/work/attempts/work-attempts.svelte:87` | label |
| 15 | `apps/web/src/lib/features/work/routing/work-demo.ts:36` | family |
| 16 | `work-demo.ts:37` | label |
| 17 | `apps/web/src/lib/features/work/delegations/work-delegations-model.ts:53-58` `delegationHarnessLabel` | label |

Lists without a type constraint: `packages/report-core/src/session-detail.ts:37`
(`sessionDetailHarnessKeys = ['claude', 'codex', 'opencode'] as const`),
`packages/usage-engine-runtime/src/source-adapters.ts:2355`
(`sourceId.split('.')[0] as 'claude' | 'codex' | 'opencode'`),
`apps/web/src/lib/features/work/work-thread-model.ts:448` (`harnessHasMark`).

### H — runtime mode fallback

```ts
// apps/web/src/app.d.ts:4-9
    interface Locals {
      quotaE2eFailure?: boolean;
      readonly requestId?: string;
      runtimeMode?: import('./lib/foundation/runtime-mode').RuntimeMode;
      shellE2eError?: boolean;
    }
```

`apps/web/src/hooks.server.ts:71-75` sets `event.locals.runtimeMode` for every
request that reaches routes (`handle = sequence(handleResponseCompression,
handleTrustedLocalRequest, handleApplicationRequest)`, `:130`). The ten
fallbacks: `routes/(report)/+layout.server.ts:24`, `routes/+layout.server.ts:11`,
`routes/observatory/+page.server.ts:10`, `routes/campaigns/+page.server.ts:9`,
`routes/api/manual-merge/upload/+server.ts:5`,
`routes/api/manual-merge/download/+server.ts:5`,
`routes/api/source-control/command/+server.ts:15`,
`routes/work/sessions/+page.server.ts:6`, `routes/api/source-control/+server.ts:15`,
`routes/work/+page.server.ts:6`. `routes/route-load-dependencies.test.ts`
builds load events with `locals: {}` (`:275`, `:300`, `:333`, `:354`).

## Design decisions (binding on the executor)

1. **Unreachable means "no production importer", and a deletion is proven by
   the type checker.** A name or module is deleted only when (a) the procedure
   in A finds no production reference, (b) it is production logic, not a test
   seam, fixture, test utility, framework convention or frozen contract value,
   and (c) `bun run typecheck` passes after the deletion. Exported names used
   only inside their own module (about 1,100) keep their `export`: dropping
   the keyword buys nothing measurable.
2. **Coverage of live behaviour is never dropped.** A test that only exercises
   a deleted export is deleted with it. When the deleted test was the only
   coverage of a live function it reached through the dead wrapper (for
   example a `@ai-usage/skills` parser behind a `…InputFrom` wrapper), move
   that assertion to the live function's own test file. When a test-only
   composition (for example `createStoredUsageSnapshot`) is used by a test
   that checks a pipeline production runs through another function, re-point
   the test to the production function if that is a call swap; otherwise keep
   the export and list it in the execution note.
3. **Files other plans rewrite are not edited in A or B**, even when they hold
   dead names: `packages/local-collectors/src/collectors/**`,
   `collector-cache.ts`, `codex-history.ts`, `rtk-enrichment.ts` (plans 129,
   130, 146), `packages/usage-engine-runtime/src/source-adapters.ts`,
   `source-control.ts`, `live.ts` (plans 132, 145), `packages/web-contract/src/work*.ts`,
   `apps/web/src/lib/server/rpc/work*.ts`, `apps/web/src/lib/rpc/work-*.ts`,
   `apps/web/src/server/work-*.server.ts`, `packages/report-core/src/work-attention*.ts`,
   `work-thread*.ts` (plan 137). List the candidates found there in the
   execution note for the owning plan.
   Named ownership exceptions, wherever they live:
   - **Plan 146 packet D owns the unused multi-harness collection.** That
     covers the orchestrator (`collectSelectedHarnessResults`,
     `collectSelectedHarnessRows`, `SelectedHarnessCollectionResult` in
     `packages/local-collectors/src/collectors/index.ts`),
     `HarnessAdapter.collect`, the rows-only collectors (for example
     `collectCursorCsvTurns`, `ClaudeCollectionResult`), the row-level RTK join
     (`enrichCollectorRowsWithRtkSavings*` in `rtk-enrichment.ts`), and the
     tests that enter through them. Packet A excludes them while plan 146 D
     has not landed. Once it has, they are already gone and A skips them.
     Either way A never deletes them.
   - **`querySessionLaunchEdges` (usage-store), if plan 154 option A landed.**
     It has no production caller until plan 116 phase 2, by a recorded
     decision. Check for it with
     `rg -l "querySessionLaunchEdges" docs/adr`. If an ADR names it, the
     function and its tests are kept and listed as "kept: plan 154 ADR". If
     no ADR names it and it has no production caller, STOP for that name and
     ask; do not delete it.
4. **The report-core facade is deleted, not kept.** `src/index.ts` and its
   `.` key go; the one e2e importer imports
   `@ai-usage/report-core/source-control`. No ADR records the facade, it has
   no production importer, and every consumer already uses subpaths.
5. **Removing a reviewed engine seam is decided here**: `./recovery` and
   `./source-control` leave `@ai-usage/usage-engine-runtime` and the
   `reviewedPackageExports` map in the same commit; the commit message gives
   the reason (no importer). The modules stay.
6. **The export checker fails in both directions at key level**, not at name
   level. A key whose target is under `./src/` must be imported by at least
   one file other than its target (tests count). Keys whose target is outside
   `src` (the design-system `styled-system` output, generated by Panda, see
   `docs/generated-tooling-ownership.md`) are not checked. Name-level pruning of
   `writer.ts`/`reader.ts` is a one-time step, not a gate.
7. **Byte-stable merges only (C).** Copies merge only when their outputs are
   identical for every input. `fnv1a64` moves to one internal module
   `packages/report-core/src/fnv1a64.ts`, not exported from the package and
   not added to `exports`: no existing module owns hashing, and the light
   `session-detail-request.ts` must not import `session-query.ts`.
   `usage-store` keeps its own call sites by using the existing
   `sessionQueryPageOffset`/`sessionQueryNextCursor` exports, so it needs no
   hash at all. `report-assembly.ts` uses `canonicalReportJson`;
   `report-data/src/index.ts` uses `canonicalJson` from
   `@ai-usage/report-core/delegation-request`. `peer-merge.ts` keeps its own
   function (renamed `canonicalBundleJson`, with a comment saying it keeps
   `undefined` members on purpose because peers on other versions compare its
   digests) and gets a golden test. The cursor error becomes
   `SessionQueryCursorError` (a subclass of `Error`) in usage-store too; no
   caller branches on the class (only its definition mentions it).
8. **`isRequestAbort` lives in a new module
   `apps/web/src/lib/server/rpc/request-abort.ts`.** Five RPC handlers need it
   and no RPC module is a neutral owner (`context.server.ts` composes
   dependencies and would pull its imports into every handler).
9. **Column codecs and schema probes extend `packages/usage-store/src/sqlite-database.ts`**:
   `booleanColumn`, `booleanFromColumn`, `tableExists(db, table)`,
   `missingTables(db, tables)`, `tableColumns(db, table)`. `tableColumns` returns
   `readonly string[]` in declaration order, because the table rebuilds
   (`work-fact-schema.ts:172`, `review-attempt-schema.ts:106`) join the names
   in that order. It reads
   `SELECT name FROM pragma_table_info(?) ORDER BY cid` with a bound parameter
   instead of interpolating the table name. Name-only callers build a `Set`
   from it. Probes that compare more than names stay hand-written:
   `connections.ts:123-140` (`assertUsageLocalMachineSchema` checks name,
   type, notnull, pk and order). Each site keeps raising its own error message;
   only the probe is shared. `migration.ts` switches to the same helpers
   mechanically, with no change to the SQL it executes.
10. **report-core receives host facts, it does not read them (D).**
    `createUsageSnapshot` takes `source: { platform, hostname }` from its
    caller; `snapshotPlatform(nodePlatform: string)` stays in report-core as a
    pure mapping. The CLI reads `process.platform` and `os.hostname()`. The
    host name stays in the snapshot (whether it should is plan 136, K24).
    Biome enforces it in the existing report-core override: `node:os`, `os`,
    `node:fs`, `node:fs/promises`, `fs`, `node:child_process`, `node:process`
    in `noRestrictedImports`, and `process` in `noRestrictedGlobals`
    (`deniedGlobals`, Biome 2.5.15). `effect` and `bun:sqlite` are not added
    here (plan 148 brings Effect Schema to report-core; plan 136 owns the
    `bun:sqlite` rule). Clocks, Web Crypto, `node:crypto` hashing and
    `node:path` string operations stay allowed and the docs say so.
11. **Operation-level ports (F).** Each module gets one `…PortsFor(options)`
    that returns a bundle with one method per exported operation, chosen once:
    demo ports return the module's existing demo failure, e2e ports load the
    fixture module lazily (dynamic `import()` inside `…PortsFor`, so live
    paths never load fixture code), live ports hold today's live bodies. The
    exported `…ForServer` signatures and every value they return stay
    identical, so existing unit tests and Playwright specs pass unchanged.
    Injection points that exist today (`options.readers`, `options.now`,
    `options.ports`, `options.mode`) keep working.
12. **One executor harness table (G)** in `packages/report-core/src/work-executors.ts`:

    ```ts
    export interface ExecutorHarnessProfile {
      /** The provider family: the first segment of its quota key and the harness key its sessions are collected under. */
      readonly family: 'claude' | 'codex';
      readonly provider: DelegationProvider; // type-only import from './delegation-vocabulary'
      readonly command: string;
      readonly authStatusCommand: string;
    }
    export const EXECUTOR_HARNESS_PROFILES: Readonly<Record<ExecutorHarness, ExecutorHarnessProfile>> = {
      'claude-code': { family: 'claude', provider: 'anthropic', command: 'claude', authStatusCommand: 'auth status' },
      codex: { family: 'codex', provider: 'openai', command: 'codex', authStatusCommand: 'login status' },
    };
    export const executorHarnessLabel = (harness: ExecutorHarness): string =>
      HARNESS_METADATA[EXECUTOR_HARNESS_PROFILES[harness].family].label;
    ```

    Labels come from `HARNESS_METADATA`, so they read "Claude Code" and
    "Codex" exactly as today; plan 134 (DEBT-10) owns any later label change.
    `nativeHarnessKey` (`apps/web/src/server/work-attempts.server.ts:168-169`)
    is not touched here. It belongs to plan 152, whose decision 3 moves it into
    its own web server module and keeps it apart from the billing family on
    purpose: it is a different concept that happens to share values.
    Capability checks that are not harness → value mappings stay as they are:
    `packages/usage-engine-runtime/src/delegation.ts:850` (output schema for
    Codex), `:1049` (pinned Claude account re-probe), `review-attempts.ts:274`,
    and the demo numbers in `work-demo.ts:50-52`.
13. **`runtimeMode` is required in `App.Locals` (H)** and read without a
    fallback. Tests that build load events set `runtimeMode: 'live'`
    explicitly. `requestId` is left alone (plan 131).

## Findings re-checked and dropped

- Canonical JSON "three copies with different sorts" (DEBT-04): corrected to
  five copies in two byte-identical pairs plus `peer-merge.ts`
  (`report-capture-fingerprint.ts:4` = `report-assembly.ts:37`;
  `delegation-request.ts:337-355` = `report-data/src/index.ts:163`). Merging
  across the pairs would change persisted capture fingerprints and
  cross-machine bundle digests; not done.
- A new cursor codec export (DEBT-04 fix sketch): not needed;
  `sessionQueryPageOffset` and `sessionQueryNextCursor` are already exported
  (`session-query.ts:1617`, `:1626`).
- Three "answers" to a missing table (DEBT-07): only
  `work-thread-session-evidence.ts:46-50` is a silent fallback. The `NULL`
  fingerprint column is a documented widening read
  (`executor-observation-store.ts:220-229`, ADR 0075 rule 2 amendment); the
  account-changes read says `persisted: false`; the coverage read treats every
  session as incomplete.
- "At least 11 optional parameters nobody passes" (DEBT-01 evidence): dropped.
  They are injection seams for tests (for example `live.ts:513-516`,
  `delegationPrivateRoot`, documented default); the audit itself did not
  inspect the 71 such fields.
- Design-system export keys with no importer (`./helpers`, `./patterns`,
  `./patterns/*`, `./tokens`, `./types`, `./panda/*`): dropped. They expose
  Panda's generated `styled-system` tree; pruning them belongs to the Panda
  pipeline, not to hand edits.
- `@ai-usage/local-machine/test-fixtures/skill-observation-transcripts`: kept;
  its only importer is a local-machine test, which is still an importer.
- Codex model placeholders `=== 'codex'` in `packages/local-machine/src/internal/codex-history.ts:1862`,
  `:1868`, `:2024`: not executor-harness mappings (K43); untouched.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Format and autofix before committing | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0 |
| Lint gates (includes the export checker) | `bun run lint` | exit 0 |
| Type check (packages, svelte-check, tools) | `bun run typecheck` | exit 0 |
| All package and tool tests | `bun run test` | exit 0 |
| Build | `bun run build` | exit 0 |
| Full gate | `bun run verify` | exit 0 |
| One report-core test file | `cd packages/report-core && bun test src/snapshot.test.ts` | pass |
| One usage-store test file | `cd packages/usage-store && bun test src/work-thread-store.test.ts` | pass |
| One report-data test file | `cd packages/report-data && bun test src/reporting.test.ts` | pass |
| One CLI test file | `cd apps/cli && bun test src/snapshot-file.test.ts` | pass |
| One tools test file | `bun test tools/check-public-package-exports.test.ts` | pass |
| One web unit test file | `cd apps/web && bun --filter @ai-usage/design-system build && bun run dev:prepare && bun test src/lib/foundation/overview-model.test.ts` (the two prepare steps once per session) | pass |
| Default e2e | `bun run test:e2e` | pass |
| Demo e2e | `bun run test:e2e-demo` | pass |
| Production e2e | `bun run test:e2e-production` | pass |
| Client bundle and manifest (after `bun run build`) | `bun run test:web-bundle` then `bun run test:web-client-manifest` | pass |

Tooling pitfalls:

- Inside `.claude/worktrees/*`, `bun run check` inspects 0 files and reports
  success (until plan 140 lands). Run gates from the main checkout or a
  worktree outside `.claude/`.
- The e2e stack uses fixed ports shared by every worktree: never run two e2e
  suites at once.
- Agent shells may lack `node`; the repository expects Bun. Put a `node` shim
  that runs Bun first on `PATH` rather than skipping hooks.
- A web unit test that fails with a `node:module` resolve error needs
  `bun run dev:prepare` in `apps/web` first (`.svelte-kit` missing).

## Git workflow

- One branch per chain: `refactor/delete-unreached-code` (A, B, D),
  `refactor/share-copied-helpers` (C, E), `refactor/executor-harness-table`
  (G, F1), `refactor/require-runtime-mode` (H), `refactor/work-server-ports`
  (F2).
- One commit per packet, conventional style as in the log, for example
  `refactor(web): delete overview builders production no longer reaches`,
  `refactor(usage-store): share table probes and boolean column codecs`,
  `test(tools): fail on a package export nobody imports`.
- Stage explicit paths only, never `git add -A` (parallel sessions share the
  worktree). Commit only when the operator asked; never push or open a PR. No
  AI or agent attribution in commits, branches or messages.

## Packet A — Delete exports and modules production never reaches

**Files in scope**: production and test files under `apps/web/src`,
`apps/cli/src`, `packages/*/src` that hold candidates, except the files listed
in design decision 3; `packages/local-collectors/src/index.ts` (drop the
`./datasets` re-export only).

**Step A1 — Re-derive the candidates.** Run, from the repository root, writing
only outside the repository:

```sh
OUT="$(mktemp -d)"; echo "$OUT"   # outside the repository; reuse this path in B3
GLOBS=(--glob '!**/node_modules/**' --glob '!**/.svelte-kit/**' --glob '!**/.output-build/**' --glob '!**/styled-system/**' --glob '!**/.turbo/**')
rg "${GLOBS[@]}" -g '*.{ts,svelte,js,mjs}' --no-heading -N -o -e '[A-Za-z_$][A-Za-z0-9_$]*' apps packages tools | sort -u > "$OUT/tokens.txt"
rg "${GLOBS[@]}" -g '*.ts' -g '!*.test.ts' -g '!*.spec.ts' -g '!*.d.ts' -g '!**/e2e/**' -g '!**/routes/**' --no-heading -N -o \
  -e '^export (declare )?(async )?(const|let|function\*?|class|interface|type|enum|abstract class) [A-Za-z_$][A-Za-z0-9_$]*' apps packages \
  | sed -E 's/^([^:]+):.* ([A-Za-z_$][A-Za-z0-9_$]*)$/\1 \2/' | sort -u > "$OUT/exports.txt"
awk 'NR==FNR{want[$2]=1;next}{i=index($0,":");f=substr($0,1,i-1);t=substr($0,i+1);if(t in want)print t" "f}' "$OUT/exports.txt" "$OUT/tokens.txt" > "$OUT/uses.txt"
awk 'NR==FNR{u[$1]=u[$1]" "$2;next}{n=split(u[$2],a," ");p=0;t=0;for(k=1;k<=n;k++){g=a[k];if(g==""||g==$1)continue;if(g~/\.test\.|\.spec\.|\/e2e\/|test-fixture|\/testing\.ts|\/testing\//)t++;else p++}if(p==0)print (t==0?"NONE":"TESTONLY")" "$1" "$2}' "$OUT/uses.txt" "$OUT/exports.txt" > "$OUT/class.txt"
while read -r kind file name; do c=$(rg -c -w -F -- "$name" "$file"); [ "$c" = 1 ] && echo "$kind $file $name"; done < "$OUT/class.txt" > "$OUT/candidates.txt"
awk '{print $1}' "$OUT/candidates.txt" | sort | uniq -c
```

At `bd020477` this prints `86 NONE` and `173 TESTONLY`. For modules, check
each file named in "Current state — A" and any new suspect with
`rg -l -F '<basename-without-extension>' apps packages tools` (a module whose
only hits are itself and its own tests is test-only).

The scan is a token match: a name that collides with an unrelated identifier
elsewhere looks used (false negative, harmless), and a name reached only
through `export *` and used under the same name is still found. It does not
see `.svelte` component props (not scanned as exports on purpose).

**Verify**: `wc -l < "$OUT/candidates.txt"` → about 260 (± drift); every name
listed in "Current state — A" appears in it or is explained in the note.

**Step A2 — Classify.** For each candidate outside design decision 3's files,
decide delete or keep with decision 1. Keep test seams and the examples listed
in "Current state — A". Write the keep list with a one-word reason in the
execution note.

**Step A3 — Delete, package by package**, in this order: `packages/web-contract`,
`packages/report-core`, `packages/report-data`, `packages/usage-engine-runtime`
(`provider-quota.ts` only), `packages/local-collectors` (`datasets.ts`,
`datasets.test.ts`, the `./datasets` line of `src/index.ts`; leave the
`package.json` key to B), `packages/local-machine`, `apps/cli`, `apps/web`.
Delete each module with no production importer together with its test.
Delete each test-only export with the test cases that exercise only it (design
decision 2). After each deletion wave (at least once per package), re-run
all of step A1, including the commands that rebuild `tokens.txt` and
`exports.txt`. The use index must be rebuilt from the edited tree: a deletion
can make an export it called unreachable, and an index built earlier would
still count the deleted caller. Examples: `productionSkillsServerAdapter`
after the `…ForServer` wrappers, and `parseKnownProjectPathsResult`
(`apps/web/src/lib/features/skills/skills-client-contracts.ts:447`), whose
only caller is `skills-query-operations.ts:75`. Repeat until the package has
no new candidate. In `apps/web`, delete
`provider-quota-rail.server.ts` first. Then remove `readLatestProviderQuota`
from the `UsageReadModel` interface, from `createSqliteUsageReadModel`, and
from every implementation or stub the type checker names (see "Current
state — A"). Remove its test at `usage-read-model.server.test.ts:503-508`,
and `MAXIMUM_RAIL_QUOTA_OBSERVATIONS` if nothing else uses it.

**A5 builders and plan 138 packet J.** Plan 138 J (one report destination
over two adapters) leaves more report builders unused once it lands. The
builders are deleted by whichever plan lands second. If 138 J has not landed
when A runs, delete the `build*` set that is already test-only now. After
138 J merges, re-run A1–A3 on `apps/web/src/lib/foundation/overview-model.ts`,
`dashboard/dashboard-model.ts` and the report feature folder, and delete what
became unreachable. If 138 J landed first, A's normal sweep covers them.

**Verify after each package**: `bun run typecheck` → exit 0, and that
package's tests (`cd packages/<name> && bun test`, or the web unit command
over `src`) → pass. If a `legacy, plan 127` suppression marked deleted code,
it is gone with it.

**Step A4 — Whole-repository gates.**

**Verify**: `bun run check`, `bun run lint`, `bun run typecheck`,
`bun run test`, `bun run build`, `bun run test:web-bundle`,
`bun run test:web-client-manifest`, `bun run test:e2e` → all exit 0;
`wc -l apps/web/src/lib/foundation/overview-model.ts` → under 500.

**Done criteria (A)**:
- `rg -n "buildOverviewHeroData|buildCalendarHeatmapData|readSkillManagementSnapshotForServer|collectHarnessDatasets|queryLatestLocalProviderQuotas" apps packages` → no match.
- `ls apps/web/src/server/provider-quota-rail.server.ts apps/web/src/lib/features/report/overview/source-freshness.svelte apps/web/src/lib/features/skills/management/skill-diagnostics.svelte packages/local-collectors/src/datasets.ts` → all "No such file".
- Re-running step A1 lists only names in the keep list or in decision 3's files.

## Packet B — Prune entry points; check exports in both directions

**Files in scope**: `packages/report-core/package.json`,
`packages/report-core/src/index.ts` (delete), `packages/report-core/src/auth.ts`
(delete), `packages/local-collectors/package.json`,
`packages/local-collectors/src/index.ts`, `packages/local-machine/package.json`,
`packages/usage-engine-runtime/package.json`, `packages/web-contract/package.json`,
`packages/usage-store/src/writer.ts`, `packages/usage-store/src/reader.ts`,
usage-store tests that import `./writer` or `./reader`,
`apps/web/e2e/production-report.spec.ts` (import line only),
`tools/package-boundary-reviewed-rules.ts` (the `usage-engine-runtime` entry
only), `tools/check-public-package-exports.ts`,
`tools/check-public-package-exports.test.ts` (create),
`docs/public-package-interfaces.md`.

**Step B0 — Pre-check before deleting `auth.ts` (K27).** Plan 135 leaves an
operator decision on the web trust model open. Its options 2 and 3 add a
per-start launch secret that would be compared with `safeTokenEqual`. Check
two things:
1. Plan 135's row and execution notes in `plans/README.md`, and its
   "Operator decisions" record: which trust-model option was chosen.
2. `rg -n -w "safeTokenEqual" apps packages tools -g '!packages/report-core/src/auth.ts'`:
   whether any importer exists.

If option 1 was chosen and step 2 finds nothing, delete `auth.ts` in B1 as
planned. If option 2 or 3 was chosen, if the decision is still open, or if
step 2 finds an importer, skip both the `auth.ts` deletion and the removal of
the `./auth` key. Keep `./auth` out of B1's removals, record "K27 skipped:
plan 135 trust model <state>" in the note, and continue with the rest of B.
If B4's reverse export rule then flags a kept `./auth` that still has no
importer, STOP and report. Do not add an exception to the rule.

**Step B1 — Delete the dead keys and the facade.** Re-derive the keys with no
importer:

```sh
for pj in packages/*/package.json apps/*/package.json; do
  name=$(jq -r .name "$pj"); dir=$(dirname "$pj")
  for key in $(jq -r 'if (.exports|type)=="object" then .exports|keys[] elif .exports then "." else empty end' "$pj"); do
    target=$(jq -r --arg k "$key" 'if (.exports|type)=="object" then (.exports[$k]|if type=="object" then (.import // .default // .types) else . end) else .exports end' "$pj")
    case "$target" in ./src/*) ;; *) continue;; esac
    if [ "$key" = "." ]; then spec="$name"; else spec="$name/${key#./}"; fi
    n=$(rg -l -e "['\"]$spec['\"]" apps packages tools -g '*.{ts,svelte,js,mjs}' --glob '!**/node_modules/**' | grep -v -F "$dir/${target#./}" | grep -v '^tools/check-package-boundaries' | grep -c .)
    [ "$n" = 0 ] && echo "$spec"
  done
done
```

At `bd020477` (with `report-core`'s `.` counted by its one e2e importer) it
prints seven keys. Six are the keys listed in "Current state — B". The
seventh, `@ai-usage/local-collectors/codex-history`, stays: its fixture
strings in `tools/check-package-boundaries.test.ts` would fail the forward
checker. Then:
1. Remove the six keys from their `package.json` and from
   `docs/public-package-interfaces.md`; remove `./recovery` and
   `./source-control` from `reviewedPackageExports`
   (`tools/package-boundary-reviewed-rules.ts:343-352`).
2. Delete `packages/report-core/src/auth.ts` (K27), unless step B0 said to
   skip it.
3. Delete `packages/report-core/src/index.ts` and its `.` key; change
   `apps/web/e2e/production-report.spec.ts:7` to import from
   `@ai-usage/report-core/source-control`; delete the "stable pure-domain
   facade" line from the doc.

**Verify**: `bun run lint` → exit 0; `bun run typecheck` → exit 0;
`bun test tools/check-package-boundaries.test.ts` → pass.

**Step B2 — Narrow the local-collectors root.** Replace the `export *` lines of
`packages/local-collectors/src/index.ts` with named re-exports of exactly what
other packages import from `'@ai-usage/local-collectors'` (re-derive with
`rg -n "from '@ai-usage/local-collectors'" apps packages tools`).

**Verify**: `bun run typecheck` → exit 0.

**Step B3 — Trim `writer.ts` and `reader.ts`.** For each name re-exported by
an entry, keep it only if a file outside `packages/usage-store` that imports
that entry uses it:

```sh
OUT="${OUT:-$(mktemp -d)}"
for e in writer reader; do
  tr '\n' ' ' < "packages/usage-store/src/$e.ts" | grep -oE 'export (type )?\{[^}]*\}' \
    | sed -E 's/export (type )?\{//; s/\}//' | tr ',' '\n' | sed -E 's/^\s+//; s/\s+$//; s/^type //; s/.* as //' \
    | grep -E '^[A-Za-z_]' | sort -u > "$OUT/$e-names.txt"
  mapfile -t files < <(rg -l "@ai-usage/usage-store/$e['\"]" apps packages tools --glob '!**/node_modules/**')
  while read -r n; do rg -q -w -F -- "$n" "${files[@]}" || echo "$n"; done < "$OUT/$e-names.txt" > "$OUT/$e-unused.txt"
  wc -l < "$OUT/$e-unused.txt"
done
```

At `bd020477` it prints 127 and 108. Remove those names from the entry. Point
usage-store's own tests that imported them through `./writer` or `./reader`
at the defining module instead (for example `./claude-desktop-session-store`).
A name that becomes unused everywhere is then a packet A candidate: delete it
if production logic.

**Verify**: `cd packages/usage-store && bun test` → pass; `bun run typecheck`
→ exit 0; re-running the loop prints `0` twice.

**Step B4 — The checker fails on an export nobody imports.** Refactor
`tools/check-public-package-exports.ts` to export
`collectPublicExportViolations(root: string)` (guard the CLI part with
`if (import.meta.main)`, as `tools/check-design-export-consumers.ts:115` does)
and add the reverse rule of design decision 6, with the message
`Export <key> of <package> is imported by no file; remove it or import it.`
Create `tools/check-public-package-exports.test.ts`, modelled on
`tools/check-package-boundaries.test.ts` (temporary workspace from `mkdtemp`,
`afterEach` cleanup). Cases:
- an import of an undeclared key is a violation (existing behaviour, now
  tested);
- a declared `./src/` key with no importer is a violation;
- a key imported only by a test file is not a violation;
- a key imported only by its own target file is a violation;
- a key whose target is outside `./src/` (for example `./styled-system/x.js`)
  is not checked;
- the real repository has no violation (`collectPublicExportViolations(repositoryRoot)`
  returns `[]`).

**Verify**: `bun test tools/check-public-package-exports.test.ts` → 6 pass;
`bun run lint` → exit 0. Never add a key to a real `package.json` to try the
rule; the fixtures cover it.

**Done criteria (B)**:
- `ls packages/report-core/src/index.ts` → "No such file". `auth.ts` is also gone unless B0 recorded a skip.
- `rg -n "safeTokenEqual|report-core/auth|report-core'" apps packages tools -g '*.ts'` → only the boundary tools' own literal strings, if any.
- `bun run lint`, `bun run typecheck`, `bun run test`, `bun run test:e2e-production` → exit 0.

## Packet D — report-core reads no host state

**Files in scope**: `packages/report-core/src/snapshot.ts`,
`packages/report-core/src/snapshot.test.ts`, `apps/cli/src/usage-read-model.ts`,
`apps/cli/src/snapshot-file.test.ts`, `packages/report-data/src/reporting.test.ts`
(always: it calls `createUsageSnapshot` directly at `:487-617`),
`packages/report-data/src/index.ts` and
`packages/usage-engine-runtime/src/session-report-pipeline.integration.test.ts`
(only if `createStoredUsageSnapshot` survived packet A), `biome.json` (the report-core override only),
`docs/public-package-interfaces.md`, `docs/architecture.md` (the report-core
paragraph only).

**Step D1** — Change `createUsageSnapshot`'s input to require
`source: { platform: UsageSnapshotSource['platform']; hostname: string }` and
copy it into the snapshot with `appVersion`; make `snapshotPlatform` take the
Node platform string as a parameter; remove `import os from 'node:os'` and every
`process` reference. In `apps/cli/src/usage-read-model.ts:193`, pass
`{ platform: snapshotPlatform(process.platform), hostname: os.hostname() }`.
Update every test caller to pass an explicit `source`.

Test (`packages/report-core/src/snapshot.test.ts`): a snapshot created with
`source: { platform: 'macos', hostname: 'host-a' }` carries exactly those
values; `snapshotPlatform('darwin')` → `'macos'`, `('win32')` → `'windows'`,
`('linux')` and `('freebsd')` → `'linux'`.

**Verify**: `cd packages/report-core && bun test src/snapshot.test.ts` → pass;
`cd apps/cli && bun test src/snapshot-file.test.ts` → pass.

**Step D2** — Extend the existing `packages/report-core/src/**/*.ts` override
in `biome.json` (`:101-130`). Add the import patterns as a new group in its
`noRestrictedImports` `patterns` array, next to the workspace group. Add the
`noRestrictedGlobals` entry of design decision 10. Each gets a message saying
report-core receives host facts from its caller. Do not create a second
override for report-core: this repository's config repeats the root patterns
inside the override (`biome.json:52` and `:106-123`), which suggests that
override options replace earlier ones instead of merging with them.

Plan 148 step A1 also adds a restriction to this override. Whichever of the
two plans lands second re-runs both proofs below.

**Verify**: create `packages/report-core/src/zz-purity-probe.ts` containing
`import os from 'node:os'; import '@ai-usage/usage-store/reader'; export const h = os.hostname() + process.platform;`.
Run `bun run check` (and `bun run lint` for the import rule): it must fail on
the `node:os` import, the workspace import and the `process` global, naming
each rule. If plan 148's restriction has landed, a scratch `effect`-family
import that plan 148 forbids must still fail too. Delete the file; then
`bun run check` and `bun run lint` → exit 0.

**Step D3** — Make both docs precise: report-core reads no filesystem, SQLite,
host identity, environment or app state; it may hash (`node:crypto`
`createHash`, Web Crypto), manipulate paths as strings (`node:path`), generate
identifiers, and default a clock that callers can pass. Plan 148 step A1.4
rewrites the same sentence (`docs/public-package-interfaces.md:76`). Whichever
plan lands second merges both wordings and drops neither plan's content.

**Done criteria (D)**: `rg -n "node:os|process\.|os\.hostname" packages/report-core/src`
→ no match; `bun run check`, `bun run typecheck`, `bun run test` → exit 0.

## Packet C — One copy of each shared helper

**Files in scope**: `packages/report-core/src/fnv1a64.ts` (create),
`packages/report-core/src/fnv1a64.test.ts` (create),
`packages/report-core/src/session-query.ts`, `focused-report-query.ts`,
`session-detail-request.ts`, `packages/usage-store/src/session-query-sqlite.ts`,
`served-query-catalog.ts`, `reader.ts`, `packages/report-data/src/served-revision-query.ts`,
`packages/report-data/src/report-assembly.ts`,
`packages/report-data/src/index.ts`, `packages/usage-store/src/peer-merge.ts`,
their test files, `apps/web/src/lib/server/rpc/request-abort.ts` (create),
`apps/web/src/lib/server/rpc/{sync,work-attempts,work,work-routing,delegation}.ts`,
`packages/usage-store/src/sqlite-database.ts`, `work-fact-store.ts`,
`skill-observation-store.ts`, `claude-desktop-session-store.ts`.

**Step C1 — Pin outputs before moving.** Before editing, compute with the
current code and hard-code in new tests:
- Fingerprints through public seams, since `fnv1a64` is private today
  (`session-query.ts:598`). On fixed requests (one containing a non-BMP
  character in a filter value, for example `'é😀'`), hard-code the outputs
  of:
  - `sessionLookupFingerprint` (`session-query.ts:643`) and
    `sessionQueryFingerprint` (`:628`), in the existing
    `packages/report-core/src/session-query.test.ts`;
  - `sessionDetailRequestFingerprint` (`session-detail-request.ts:42`);
  - `focusedOverviewFingerprint` (`focused-report-query.ts:519`), in their
    existing test files.
  Also record outside the repository, for C2, the raw hash of `''`, `'a'`,
  `'session-1\nrev'` and `'é😀'`. Compute them by copying the current private
  implementation into a scratch script outside the repository and running it
  with `bun`.
- A cursor round trip through usage-store: a session query page with
  `pageSize` smaller than the row count returns a `nextCursor` whose text is
  hard-coded from the current run, and passing a cursor issued for another
  revision fails. Model after `packages/usage-store/src/session-query-sqlite.test.ts`.
- `peer-merge.ts`: the digest of a fixed bundle with one `undefined` member,
  hard-coded from the current run, in its existing test file.
- If an existing test already pins `reportCaptureFingerprint` or
  `fingerprintConfig` outputs on fixed input, name it in the note; otherwise
  add one hard-coded vector each in `packages/report-data/src/reporting.test.ts`.

**Verify**: the new tests pass on unchanged code.

**Step C2 — Move.** Create `packages/report-core/src/fnv1a64.ts` with the one
implementation (keep the `biome-ignore` comment) and import it from the three
report-core modules. Create `packages/report-core/src/fnv1a64.test.ts` with
the four raw vectors recorded in C1 (values copied, not recomputed). In usage-store, delete `fnv1a64`, `CURSOR_PATTERN`,
`cursorScopeHash`, `createPageCursor` and `offsetFromCursor`; issue cursors
with `sessionQueryNextCursor` and validate with `sessionQueryPageOffset`;
keep `assertSessionQueryCursorScope` as a one-line wrapper over
`sessionQueryPageOffset` only if `reader.ts`, `served-query-catalog.ts` and
`report-data/src/served-revision-query.ts` cannot call the report-core
function directly; prefer the direct call and delete the wrapper. Replace the
two canonical-JSON copies (design decision 7) and rename peer-merge's.

**Step C3 — Abort and boolean helpers.** Create
`apps/web/src/lib/server/rpc/request-abort.ts` exporting
`isRequestAbort(error: unknown, signal: AbortSignal | undefined): boolean`
with the body quoted in "Current state — C"; import it in the five RPC
modules (if plan 137 D already removed some copies, convert the rest). Move
`booleanColumn`/`booleanFromColumn` into `sqlite-database.ts` and import them
in the three stores.

**Verify**: `bun run typecheck` → exit 0; `bun run test` → exit 0 (C1's
pinned vectors unchanged); `bun run test:web-bundle` → pass.

**Done criteria (C)**:
- `rg -n "const fnv1a64" packages` → exactly one match (`packages/report-core/src/fnv1a64.ts`).
- `rg -n "sq1\\." packages/usage-store/src -g '!*.test.ts'` → no match.
- `rg -n "const isAbortError" apps/web/src/lib/server/rpc` → no match.
- `rg -n "const booleanColumn" packages/usage-store/src` → one match (`sqlite-database.ts`).
- `rg -n "const canonicalJson =" packages/report-data/src` → no match.

## Packet E — One probe for tables and columns

**Files in scope**: `packages/usage-store/src/sqlite-database.ts`,
`packages/usage-store/src/sqlite-database.test.ts` (create), every usage-store
file listed in "Current state — E", `work-fact-schema.ts`, `connections.ts`,
`review-attempt-store.ts`, `review-attempt-schema.ts` (column reads), their
tests. Not `served-revision.ts` (plan 143).

**Step E1** — Add `tableExists`, `missingTables` and `tableColumns` to
`sqlite-database.ts` (design decision 9) with unit tests on an in-memory
`bun:sqlite` database (present table, absent table, view with the same name
is not a table, the columns of a created table in declaration order, absent
table → empty list).

**Verify**: `cd packages/usage-store && bun test src/sqlite-database.test.ts` → pass.

**Step E2** — Replace every hand-written probe (both `tableMissing` exports,
`review-reservations.ts` `hasTable`/`columnsOf`, the `sqlite_master` queries in
`codex-work-store.ts`, the inline queries in `claude-desktop-session-store.ts`,
`work-thread-rows.ts`, `work-thread-session-evidence.ts`, `migration.ts`, the
`PRAGMA table_info` reads) with the helpers. These stay as they are because
they read more than existence: the index probe `review-attempt-schema.ts:150`,
the `SELECT sql FROM sqlite_schema` reads that compare stored DDL
(`migration.ts:58`, `work-fact-schema.ts:165`, `review-attempt-schema.ts:98`)
the whole-schema read in `peer-merge.ts:124-131`, and the typed column
comparison in `connections.ts:123-140`.
`served-revision.ts:790-815` (`assertServedReportSchema`) is left to plan 143
(K15, reader-open schema assertions). Add a one-line comment at each
kept non-throwing answer in the table of "Current state — E" naming it.

**Step E3** — Change `branchSessionLinks`
(`work-thread-session-evidence.ts:35-50`): an absent `work_session_branches`
table raises `usageStoreError(…, 'schema-too-old')` with the same message the
Work thread rows use (`work-thread-rows.ts:313-318`) instead of returning no
links. The early return when there are no branch keys stays.

Test (in `packages/usage-store/src/work-thread-store.test.ts` or the session
evidence test that exists at execution time): create a store, drop
`work_session_branches` through a separate writable connection (pattern:
`packages/usage-store/src/executor-observation-store.test.ts:268`), read the
session evidence of a thread holding an active branch link → the Effect fails
with `reason === 'schema-too-old'`. A thread without branch links on the same
store still reads.

**Verify**: `cd packages/usage-store && bun test` → pass; `bun run typecheck`
→ exit 0.

**Done criteria (E)**:
- `rg -n "SELECT (1|name) FROM sqlite_(schema|master) WHERE type = 'table'" packages/usage-store/src -g '!*.test.ts'` → matches only in `sqlite-database.ts` and `served-revision.ts`.
- `rg -n "PRAGMA table_info" packages/usage-store/src -g '!*.test.ts'` → matches only in `served-revision.ts` and `connections.ts` (`assertUsageLocalMachineSchema`).
- `rg -n "export const tableMissing" packages/usage-store/src` → no match.
- `git diff bd020477 -- packages/usage-store/src/migration.ts | rg "^[+-].*(CREATE|ALTER|DROP|INSERT|UPDATE)"` → no match (no SQL changed).

## Packet G — One executor harness table

**Files in scope**: `packages/report-core/src/work-executors.ts`,
`work-executors.test.ts`, `work-routing.ts`, `delegation-qualification.ts`,
`session-detail.ts`, `packages/usage-engine-runtime/src/source-adapters.ts`
(line 2355 only), `apps/web/src/server/delegation.server.ts` (line 284 only),
`apps/web/src/lib/features/work/routing/{work-routing-model.ts,work-routing.svelte,work-demo.ts}`,
`apps/web/src/lib/features/work/attempts/{work-attempts-model.ts,work-attempts.svelte}`,
`apps/web/src/lib/features/work/delegations/work-delegations-model.ts`,
`apps/web/src/lib/features/work/work-thread-model.ts` (`harnessHasMark` only;
`harnessName` is plan 134's), and the tests of these files.

**Step G1** — Add `ExecutorHarnessProfile`, `EXECUTOR_HARNESS_PROFILES` and
`executorHarnessLabel` (design decision 12). Re-express
`executorHarnessFamily` as `EXECUTOR_HARNESS_PROFILES[harness].family` and
`executorHarnessForFamily` as a lookup over the table. If importing
`DelegationProvider` or `HARNESS_METADATA` creates a runtime import cycle,
use a type-only import for the former and STOP for the latter.

Test (`work-executors.test.ts`): for every entry of `EXECUTOR_HARNESSES`, the
profile exists; `executorHarnessLabel('claude-code')` → `'Claude Code'`,
`('codex')` → `'Codex'`; `executorHarnessForFamily(EXECUTOR_HARNESS_PROFILES[h].family)`
→ `h` for both.

**Step G2** — Replace the 16 mappings of "Current state — G" with table reads
(`work-routing-model.ts` re-exports nothing of its own: its `harnessLabel` and
`harnessCommand` become imports or one-line delegations; Svelte files call
`executorHarnessLabel`). `delegationHarnessLabel` keeps its `null` →
`'unknown harness'` case. Type the three lists: `sessionDetailHarnessKeys`
with `satisfies readonly HarnessKey[]`; the `source-adapters.ts:2355` cast
replaced by a `const` record from session source id to `HarnessKey`;
`harnessHasMark`'s list with `satisfies readonly (HarnessKey | ExecutorHarness)[]`.

**Verify**: `bun run typecheck` → exit 0; `bun run test` → exit 0 with no
existing assertion changed; `bun run build && bun run test:web-bundle` → pass;
`bun run test:e2e` → pass.

**Done criteria (G)**:
- `rg -n "=== 'claude-code' \\?|=== 'codex' \\? 'Codex'" packages apps -g '!*.test.ts' -g '!**/e2e/**'` → only `packages/usage-engine-runtime/src/delegation.ts:1049` and `work-demo.ts` numeric lines (design decision 12).
- Adding a third member to `EXECUTOR_HARNESSES` in a scratch edit makes `bun run typecheck` fail at `EXECUTOR_HARNESS_PROFILES` (check, then revert the scratch edit).

## Packet F1 — Delegation and sync upload choose once

**Files in scope**: `apps/web/src/server/delegation.server.ts`,
`apps/web/src/server/delegation-e2e-fixture.server.ts`,
`apps/web/src/server/sync-upload.server.ts`, their unit tests (imports only).

**Step F1.1** — In `delegation.server.ts`, define `DelegationServerPorts`
(one method per exported operation: settings, jobs, job, save, simulate,
cancel, record) and `delegationPortsFor(options)` returning demo, e2e or live
ports (design decision 11). The demo ports return `demoFailure()`; the e2e
ports wrap the fixture's current functions and return `runtimeFailure()` for
cancel and record, exactly as today; the live ports hold today's live bodies.
Each exported `…ForServer` keeps its signature, calls
`options.signal?.throwIfAborted()` where it does today, then delegates. The
`…FromRequestForServer` functions are unchanged. If a body exceeds the
cognitive complexity cap once moved, split it into named steps; never add a
suppression.

**Step F1.2** — In `sync-upload.server.ts`, choose `stageHandoff` through the
same pattern only if it reads clearer than the current single ternary at
`:19-28`; one choice point already exists there, so leaving it is acceptable
and is recorded in the note.

**Verify**: `cd apps/web && bun test src/server/delegation.server.test.ts` →
pass with no assertion changed; `rg -n "mode === 'e2e'" apps/web/src/server/delegation.server.ts`
→ one match at most (inside `delegationPortsFor`); `bun run typecheck`,
`bun run test:e2e`, `bun run test:e2e-demo`, `bun run test:e2e-production` →
pass.

## Packet F2 — Work server operations choose once

Start only after plan 137 packet D has merged (it changes the failure outputs
of these operations). If plan 152 packet A is in flight, also wait for it,
since it moves `nativeHarnessKey` out of `work-attempts.server.ts`. Leave
`nativeHarnessKey` unchanged wherever it lives. **Files in scope**: `apps/web/src/server/work-attempts.server.ts`,
`work-routing-context.server.ts`, `work-attention.server.ts`, their unit
tests (imports only).

Apply F1.1's pattern: `workAttemptsPortsFor` (list, start, release, stop),
and a single choice point in each of the other two modules. Return values
identical to the code as it stands after plan 137 D.

**Verify**: `cd apps/web && bun test src/server/work-attempts.server.test.ts src/server/work-routing-context.server.test.ts src/server/work-attention.server.test.ts`
→ pass; `rg -n "mode === 'e2e'" apps/web/src/server/work-attempts.server.ts`
→ at most one match; `bun run test:e2e`, `bun run test:e2e-demo` → pass;
`cd apps/web && bun --bun playwright test --config playwright.work-pagination.config.ts`
→ pass.

## Packet H — `runtimeMode` is required

**Files in scope**: `apps/web/src/app.d.ts`, the ten route files of
"Current state — H", `apps/web/src/routes/route-load-dependencies.test.ts`
and any other test the type checker names.

Make `runtimeMode` required (`runtimeMode: RuntimeMode`) and delete the ten
`?? 'live'`. Where a test builds `locals`, pass `runtimeMode: 'live'` (or the
mode the test is about).

Test: in `route-load-dependencies.test.ts`, the root layout load called with
`locals: { runtimeMode: 'demo' }` returns `runtimeMode: 'demo'` and the empty
quota state, and with `'live'` attempts the quota read (both asserted through
the load function's return value).

**Verify**: `rg -n "runtimeMode \\?\\?" apps/web/src/routes` → no match;
`bun run typecheck` → exit 0; web unit tests → pass; `bun run test:e2e`,
`bun run test:e2e-demo` → pass.

## Test plan (summary)

| Packet | New or changed tests | Pattern to follow |
|---|---|---|
| A | Tests of deleted code deleted; live assertions moved to the live function's test | existing test of that function |
| B | `tools/check-public-package-exports.test.ts` (6 cases) | `tools/check-package-boundaries.test.ts` |
| C | fnv1a64 vectors, cursor round trip, peer-merge digest, capture/config fingerprint vectors | `packages/usage-store/src/session-query-sqlite.test.ts` |
| D | snapshot source and platform mapping | `packages/report-core/src/snapshot.test.ts` |
| E | probe helpers; missing `work_session_branches` → `schema-too-old` | `packages/usage-store/src/executor-observation-store.test.ts:268` |
| G | profile table and label derivation | `packages/report-core/src/work-executors.test.ts` |
| F1, F2 | none new; existing unit and Playwright tests must pass unchanged | `apps/web/src/server/work-threads.server.ts` for the code shape |
| H | layout load per mode | `apps/web/src/routes/route-load-dependencies.test.ts` |

## Done criteria (whole plan)

- [ ] Every packet's own done criteria hold.
- [ ] `bun run verify` exits 0 on each chain's branch.
- [ ] `bun run test:e2e`, `bun run test:e2e-demo`, `bun run test:e2e-production`,
      `bun run test:web-bundle`, `bun run test:web-client-manifest` pass after the
      packets that touch `apps/web` or browser-reachable report-core modules
      (A, B, C, F1, F2, G, H).
- [ ] `git status` shows no file outside the packets' scopes.
- [ ] No new `legacy, plan 127` suppression: `git diff bd020477 | rg "^\+.*legacy, plan 127"` → no match.
- [ ] Execution notes list every kept candidate (A), every narrowed entry (B)
      and every kept non-throwing probe answer (E).

## STOP conditions

- A deletion makes `bun run typecheck` fail in a way that shows a production
  path used the name (dynamic `import()`, a string-built specifier, a SvelteKit
  convention): restore it, add it to the keep list, continue; STOP only if the
  same file produces three such surprises (the scan is not reliable there).
- A pinned vector in C1 changes after C2: STOP; a fingerprint, row id or
  cursor would change for stored data or open URLs.
- Merging a copy would require changing what a persisted value or a
  cross-machine digest contains: STOP.
- Packet E would need to change SQL that `migration.ts` executes, or a
  schema version: STOP.
- Any packet needs an existing Playwright assertion or an existing unit
  assertion (other than imports, deleted tests and H's explicit `locals`) to
  change: STOP and report which and why.
- The e2e fixture cannot be wrapped as ports without changing a value it
  returns (F): STOP for that module.
- `HARNESS_METADATA` cannot be imported by `work-executors.ts` without a
  runtime cycle (G): STOP.
- Plan 135's trust-model decision is option 2 or 3 or still open, and B4
  would flag a kept `./auth` (step B0).
- `querySessionLaunchEdges` has no production caller and no ADR names it
  (design decision 3).
- The client bundle test fails after A, B, C or G: STOP and report the delta;
  do not move the ceiling (plan 147 owns the guard).
- Any step would open a store under `$HOME/.config/ai-usage` or another real
  harness history: STOP.

## Maintenance notes

- The reverse export rule (B) makes a new package entry fail lint until
  something imports it: add the importer in the same change.
- Plan 143 packet E replaces the FNV-1a implementation: after C it changes one
  file, `packages/report-core/src/fnv1a64.ts`, and C1's vectors are its golden
  test. Plan 142's frozen identities may absorb those vectors later.
- Plan 148 step A1 adds a `./schema-boundary` export to report-core. B4's
  reverse rule would flag it until a file imports it by specifier; plan 148
  imports it by specifier in the same step, so nothing changes here.
- Plan 148 moves validation to Effect Schema: the Biome rule of D does not
  forbid `effect` in report-core on purpose.
- Plan 136 may remove the host name from snapshots (K24); after D that is a
  change in `apps/cli/src/usage-read-model.ts` and the snapshot type only.
- Plan 134 (DEBT-10) converges harness labels; after G, executor labels
  follow `HARNESS_METADATA` automatically.
- A new delegation or Work server operation adds a method to its ports
  interface; the compiler then requires a demo, e2e and live implementation.
- Deferred: the dead candidates inside files owned by plans 129, 130, 132,
  137, 145 and 146 (decision 3), listed in A's note for those plans; the
  client-side `runtimeMode === 'e2e'` branches in report composition (plan
  138); the `requestId` local (plan 131).
- Reviewers should check A's keep list for seams deleted by mistake and B's
  `reviewedPackageExports` change, which is the one deliberate public-surface
  decision of this plan.

## Execution note — packet C (2026-12-07)

Scope ran without the `isAbortError` step, which waits for plan 148 B4 and
plan 137 D (they rewrite the five `apps/web/src/lib/server/rpc/*` files).
Corrections against the tree at `7f0918ea`:

- `packages/report-core/src/fnv1a64.ts` already existed (plan 143 E, with
  its vectors), so C did not create it. `focused-report-query.ts` and
  `session-detail-request.ts` now import it; `fnv1a64.ts` has no imports, so
  the light module stays light.
- usage-store's `fnv1a64`, `CURSOR_PATTERN`, `cursorScopeHash`,
  `createPageCursor`, `offsetFromCursor` and `assertSessionQueryCursorScope`
  are deleted. The store issues cursors with `sessionQueryNextCursor`, and the
  store, `served-query-catalog.ts` and report-data `served-revision-query.ts`
  check them with `sessionQueryPageOffset` directly (no wrapper kept). A
  refused cursor now throws `SessionQueryCursorError` with the same message;
  no caller branches on the class.
- Proof that nothing moved: plan 142's literals (`report-fingerprints.test.ts`,
  the `sq1.83cc64a7ad3e96cc.2` cursor in `session-query-sqlite.test.ts`) plus
  new literals recorded before the move: the campaign-children cursor, the
  report-data capture and assembly-input fingerprints, the config fingerprint,
  the provider-quota fingerprint input and the peer-merge canonical text and
  digest.
- `report-assembly.ts` uses `canonicalReportJson`; `report-data/src/index.ts`
  uses `canonicalJson` from `delegation-request`. `peer-merge.ts` keeps its
  function as `canonicalBundleJson`, exported for its golden test only.
- A sixth canonical JSON helper, `canonicalize` in
  `report-core/src/provider-quota.ts`, feeds the stored sha256 dedup key of
  quota observations, and the browser imports that module: it stays, with a
  comment and a golden vector. A seventh, `stableJson` in
  `apps/web/src/lib/features/delegation/delegation-rebase.ts`, is in memory
  only and stays as it is.
- `booleanColumn`/`booleanFromColumn` live in `sqlite-database.ts`, imported
  by the three stores.

## Execution notes

### Packet D (2026-12-07)

- `createUsageSnapshot` requires `source: { platform, hostname }`;
  `snapshotPlatform(nodePlatform)` is a pure mapping. The CLI reads the host in
  `hostSnapshotSource()` (`apps/cli/src/usage-read-model.ts`), passed by
  `readServedLocalUsageSnapshot`; `createServedUsageSnapshot` takes `source`.
- `createStoredUsageSnapshot` survived (packet A has not run), so
  `StoredUsageSnapshotRequest` gained a required `source`; its integration test
  passes a fixed one.
- Deleted `localRowsToSnapshot` (snapshot.ts): no caller anywhere, already on
  A's never-referenced list, and it would otherwise have needed a host-facts
  parameter nobody passes. Packet A skips it.
- Biome: the report-core override now restricts `node:os`, `os`, `node:fs`,
  `node:fs/promises`, `fs`, `fs/promises`, `node:child_process`,
  `child_process`, `node:process`, `process` (as `paths`, next to plan 148
  phase A's Effect paths) and denies the `process` global. It also adds
  `@ai-usage/*/**` to the workspace group: `@ai-usage/*` did not match a
  subpath such as `@ai-usage/usage-store/reader`, which only
  `noUndeclaredDependencies` and the package-boundary checker caught.
- Both proofs re-run on one probe file: `node:os`, `node:fs`, a workspace
  subpath, the `process` global and a bare `effect` import each fail with their
  rule; `effect/Schema`, `node:crypto`, `node:path` and `Date.now()` pass.
- Docs: phase A's Effect clause kept in `docs/public-package-interfaces.md`.
- Review round 1: the override also denies the `Bun` global. Two gaps stay
  open and are written in the docs: lint does not catch `globalThis.process`
  (no GritQL plugin exists in the repository), and `systemReportTimeZone`
  (`packages/report-core/src/time-zone.ts`) still reads the host zone through
  `Intl`, falling back to `UTC` without saying so. A follow-up can make its
  callers (CLI `report.ts`, report-data) pass the zone in.
- Integration (2026-12-07): one probe per form established the gaps. The
  override now also rejects `bun` and every `bun:` module except `bun:test`.
  Lint still cannot catch a read through `globalThis` (`globalThis.process`,
  `globalThis.Bun`), `import.meta.env`, or an `import()` whose specifier is
  not a string literal; `docs/public-package-interfaces.md` and
  `docs/architecture.md` list exactly these.
- Integration review round 1 (2026-12-07): more probes showed that `global`,
  `module.require`, a `require` of a `bun:` module or with a variable
  specifier, `createRequire` from `node:module`, other `node:` modules
  (`node:worker_threads`, `node:tty`, `node:v8`, `node:dns`, `node:inspector`,
  `node:net`) and browser globals also passed, and that Biome can reject
  `globalThis`. The override now rejects every `node:` module except
  `node:crypto` and `node:path`, and denies `globalThis`, `global`, `module`,
  `require`, `exports` and the browser globals `window`, `self`, `document`,
  `navigator`, `location`, `localStorage`, `sessionStorage` and `indexedDB`;
  the two `globalThis.crypto` reads became `crypto`. Lint still does not catch
  `import.meta`, an `import()` whose specifier is not a string literal, or a
  global the override does not name; both documents list exactly these.
- Integration review round 2 (2026-12-07): probes showed that more globals
  that reach the host still passed, `fetch` among them (under Bun it reads the
  filesystem through `file:` URLs). The override now also denies `Function`,
  `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `Worker`,
  `SharedWorker`, `BroadcastChannel`, `importScripts` and the browser globals
  `top`, `parent`, `opener`, `frames`, `origin`, `history` and `caches`.
  `performance` stays allowed as a clock. Both documents name `Intl` and
  `performance` as examples of globals the override leaves out.
- Integration review round 3 (2026-12-07): browser globals such as `screen`
  and `matchMedia` still passed. The documents now describe the override as a
  deny list whose list is `biome.json`, name unlisted globals only as examples,
  and leave what it does not name to review; the remainders the bullets above
  give as exact were not complete.
- Integration review round 3, second part (2026-12-07): the `node:*` and
  `bun:*` patterns did not cover subpaths, because a Biome glob `*` does not
  match across `/`; `node:fs/promises` was rejected only because it was listed
  by name, and `node:dns/promises`, `node:stream/web`, `node:util/types` or
  `node:path/posix` passed. Until this commit the claim above that every
  `node:` module except `node:crypto` and `node:path` is rejected was false
  for subpaths. The override now adds `node:*/**` and `bun:*/**`, so every
  `node:` and `bun:` specifier at any depth is rejected except exactly
  `node:crypto`, `node:path` and `bun:test`.

### Packet H (2026-12-07)

- `App.Locals.runtimeMode` is required (`apps/web/src/app.d.ts`). The hook
  (`handleApplicationRequest` in `apps/web/src/hooks.server.ts`) sets it before
  any `resolve`, and the earlier handles of the `sequence` reach a route only
  through it, so the ten route fallbacks (`?? 'live'`) were deleted: the report
  layout compares `locals.runtimeMode !== 'live'`, the other nine read
  `locals.runtimeMode` directly.
- `route-load-dependencies.test.ts`: the probe's `locals` is typed as
  `App.Locals`, the five server probes pass `runtimeMode: 'live'` (no
  expectation changed), a `@ts-expect-error` on an `App.Locals` without a mode
  fails the type check while the field is optional, and the root layout
  document load is asserted per mode (demo: demo mode, empty quota state, no
  in-process client; live: one quota read).
- Behaviour is unchanged: the per-mode cases pass with the fallbacks too,
  because `?? 'live'` kept a given mode; only the type check tells the two
  trees apart.

### Packet E (2026-12-07)

- Helpers in `packages/usage-store/src/sqlite-database.ts`: `tableExists(db,
  table)` (`sqlite_schema`, `type = 'table'`, bound name), `missingTables(db,
  tables)` (absent names in the order given) and `tableColumns(db, table)`
  (`SELECT name FROM pragma_table_info(?) ORDER BY cid`, bound name, empty
  list for an absent table). Their parameter is the narrowest shape a caller
  satisfies: a `query` whose statement offers `get` (existence) or `all`
  (columns), so the migration-local database interfaces of
  `delegation-schema.ts`, `review-attempt-schema.ts` and
  `source-turn-schema.ts` fit unchanged. `sqlite-database.test.ts` covers a
  table, an absent name, a view of the same name, the order of
  `missingTables`, declaration order after an `ALTER TABLE ADD COLUMN`, an
  absent table, and a table name that needs quoting.
- Switched, table existence: both `tableMissing` exports
  (`delegation-schema.ts`, `executor-observation-schema.ts`) and
  `review-reservations.ts` `hasTable` are deleted; their callers
  (`migrateDelegationSchema`, `assertDelegationTables`,
  `migrateExecutorAccountChangeSchema`, `queryExecutorAccountChanges`,
  `readReviewReservationHolders`) use the helpers. Also
  `codex-work-store.ts` (observations and coverage tables),
  `claude-desktop-session-store.ts` (turn declarations),
  `work-thread-rows.ts` `read`, `work-thread-session-evidence.ts`
  `branchSessionLinks`, `source-turn-schema.ts`,
  `session-launch-edge-store.ts`, `connections.ts` `migrationDataState`, and
  in `migration.ts` `familyTablesMissing` and the six probes of `probeStore`.
- Switched, column names: `review-reservations.ts` `columnsOf` is deleted
  (its interpolated table name is gone with it); `review-attempt-store.ts`
  `missingReviewAttemptColumns`, `review-attempt-schema.ts` (the rebuild and
  the added-column check), `work-fact-schema.ts` (the loop over tables and
  the rebuild), `executor-observation-store.ts` `fingerprintColumn`, and in
  `migration.ts` `migrateExecutorObservations`, `addClaudeDesktopMessageTime`
  and `addUsageRowColumns`. Callers that ask for several names build a `Set`;
  `fingerprintColumn` asks for one and uses `includes`. The two rebuilds join
  the names in declaration order, as before.
- Kept as they are, because they read more than existence or names:
  `migration.ts` `storeHasTables` (whether any table exists at all, `LIMIT
  1`), the stored-DDL reads (`migration.ts` `usage_local_machine`,
  `review-attempt-schema.ts` `rebuildForReleaseEvidence`, `work-fact-schema.ts`
  `rebuildWorkFactRunStateForOutcomeCode`), the index probe
  `review-attempt-schema.ts` `hasIndex`, the whole-schema reads of
  `peer-merge.ts` and `backup.ts`, the typed column comparison
  `connections.ts` `assertUsageLocalMachineSchema`, and `served-revision.ts`
  (plan 143, K15).
- Kept non-throwing answers, each with a comment at the call:
  `codex-work-store.ts` (coverage table absent: every session reads
  incomplete), `executor-observation-store.ts` `fingerprintColumn` (column
  absent: `NULL`) and `queryExecutorAccountChanges` (table absent:
  `persisted: false`). `review-reservations.ts` keeps its documented
  widen-only reads (columns absent read as `NULL`, an absent
  `delegation_jobs` holds no job). Every typed `schema-too-old` site keeps
  its message.
- The one changed answer: `branchSessionLinks` on a store without
  `work_session_branches` now throws `schema-too-old` with the Work thread
  rows' message ("The engine must migrate the work thread tables before they
  can be read"), after the early return for a scope without branch links. It
  needs the store path, so `withBranchSessions` and its two call sites pass
  `input.dbPath`. Test: `work-thread-store.test.ts`, "a store without the
  session branch table reads branch-linked evidence as schema-too-old"; on
  the tree before the change its first assertion failed (`Success` instead of
  `Failure`). A thread without branch links on the same store still reads.
- One test hooked the old probe text: the barrier of `index.test.ts`
  "serializes concurrent legacy fleet metadata upgrades before inspecting
  columns" matched `PRAGMA table_info(usage_rows)`; it now matches
  `pragma_table_info(?)` with the bound name `usage_rows`. Its assertions are
  unchanged.
- No SQL `migration.ts` executes changed:
  `git diff 7df7484b -- packages/usage-store/src/migration.ts | rg
  "^[+-].*(CREATE|ALTER|DROP|INSERT|UPDATE)"` finds nothing.

### Packet B without B3 (2026-12-07)

- Scope: steps B0, B1, B2 and B4. Step B3 (trimming `usage-store`
  `writer.ts` and `reader.ts`) moved to a later item that runs after the rest
  of this plan.
- B0: plan 135's trust model is option 1 (ADR 0102, "the web listener trusts
  every local process"), and `safeTokenEqual` had no importer, so
  `packages/report-core/src/auth.ts` is deleted with its `./auth` key (it had
  no test).
- B1, on `b9546b58`: the loop printed five specifiers, not seven. Removed
  keys: `@ai-usage/local-collectors/datasets`, `@ai-usage/report-core/auth`,
  `@ai-usage/report-core/quota-window-duration`,
  `@ai-usage/web-contract/rpc-procedure`, each from its `package.json` and
  from `docs/public-package-interfaces.md` where it was listed. The modules
  behind them stay where siblings import them relatively (`datasets.ts` is
  reached only by its own test now; packet A deletes it).
  `@ai-usage/local-collectors/codex-history` stays: the fixture strings of
  `tools/check-package-boundaries.test.ts` import it. Design decision 5 had
  nothing to do: `@ai-usage/usage-engine-runtime/recovery` and
  `/source-control` gained importers since the plan was written
  (`apps/usage-engine/src/main.ts`, `process.ts`, `process-backup.ts`), so
  they stay and `tools/package-boundary-reviewed-rules.ts` is unchanged.
- The report-core facade (`src/index.ts`, its `.` key and the "stable
  pure-domain facade" line of the doc) is deleted (decision 4). Its one
  importer, `apps/web/e2e/production-report.spec.ts`, imports
  `collectionSourceDefinitions` from `@ai-usage/report-core/source-control`.
- B2: `packages/local-collectors/src/index.ts` re-exports by name exactly
  what other packages import from `@ai-usage/local-collectors`, all in
  `packages/usage-engine-runtime/src/`: `createClaudeAgentSdkBatchSource`,
  `ClaudeQuotaCollectionError`, type `ClaudeAgentSdkSourceOptions`,
  `createCodexAppServerBatchSource`, `collectCodexRolloutQuotaBatch`,
  `createOpenCodeUsageLimitsBatchSource`, `OpenCodeQuotaCollectionError`,
  types `ProviderQuotaBatch` and `ProviderQuotaBatchSource`.
- B4: `tools/check-public-package-exports.ts` stays a script (run by
  `bun run lint`) and now also fails on an export key whose target is a file
  under `./src/` and that no file other than its target imports (tests
  count): `Export <key> of <package> is imported by no file; remove it or
  import it.` Targets outside `./src/` and wildcard keys are not checked. The
  importer scan reads the same files with the same exclusions as the import
  scan (Stryker sandboxes and worktrees under `.claude` included). One
  addition the plan did not foresee: a `Bun.resolveSync('@ai-usage/…')`
  counts as an importer, because `tools/check-theme-token-references.ts`
  locates `@ai-usage/design-system/preset` that way and nothing imports that
  key; it is not held to the declared-key rule, because
  `packages/design-system/src/design-entrypoints.test.ts` resolves an
  undeclared key on purpose to assert that it fails. No exception list.
  `tools/check-public-package-exports.test.ts` (fixture workspaces, run as a
  script) gained eight cases: an unimported source key, a key imported only
  by a test, a key imported only by its own target, a key outside `./src/`,
  importers in a sandbox or nested worktree not counting, a `Bun.resolveSync`
  importer, a `Bun.resolveSync` of an undeclared key, and the real
  repository. On the base tree with the new rule, the real repository failed
  on the four removed keys (plus `./preset` before the resolution form was
  counted).

### Packet F1 (2026-12-07)

- `apps/web/src/server/delegation.server.ts` has one module-private
  `DelegationServerPorts` (`settings`, `jobs`, `job`, `save`, `simulate`,
  `cancel`, `record`), typed through two aliases (`ReadPort`, `CommandPort`),
  and one `delegationPortsFor(options)` that resolves the mode, calls
  `options.signal?.throwIfAborted()`, then returns `demoPorts` (each method
  answers `demoFailure()`), `e2ePorts(fixture)` or `livePorts`. Each exported
  `…ForServer` keeps its signature and default `execute` and only delegates.
  `modeGate` is gone; the order "mode resolved, abort checked, demo refused"
  holds for all seven operations.
- All three bundles live in `delegation.server.ts`. The e2e bundle is built
  from the module loaded by `await import('./delegation-e2e-fixture.server')`
  inside `delegationPortsFor` (the static import is `import type` only), so a
  live path still never loads fixture code. It answers what each branch
  answered: `delegationOk` around the fixture reads and the simulation,
  `jobNotFound()` for a missing job, the fixture's own outcome for save,
  `runtimeFailure()` for cancel and record. The live bodies are unchanged.
- `mode === 'e2e'` and `mode === 'demo'` each appear once in the module, in
  `delegationPortsFor`. Line count 961 before, 995 after (cap 1,000, no
  suppression).
- Tests: no assertion changed. One test added, because no test covered the
  abort check that sits between the mode and the demo refusal: an aborted
  request in demo mode is thrown as an `AbortError` by all seven operations
  (13 tests before, 14 after).
- F1.2: `sync-upload.server.ts` is left as it is. It already chooses once, in
  `loadSyncUploadHandler`, for a single port (`stageHandoff`); a ports bundle
  for one function would add a type without removing a branch.
- F2 still waits for plan 137 packet D2.

### Packet F2 (2026-12-09)

- `apps/web/src/server/work-attempts.server.ts` has one module-private
  `WorkAttemptsServerPorts` (`list`, `start`, `release`, `stop`), typed
  through two aliases (`ReadPort<I, T>`, `CommandPort<I, E, T>`, where `E`
  is the operation's own injected `execute` type), and one
  `workAttemptsPortsFor(options)` that resolves the mode, calls
  `options.signal?.throwIfAborted()`, then returns `demoPorts` (the list
  rejects with `WorkAttemptsReadError('ForbiddenDemo')`, each command with
  `WorkEngineCommandError('ForbiddenDemo')`), `e2ePorts` (the list answers
  empty with `generatedAt` from the injected clock, each command rejects with
  `EngineUnavailable` "Execution is not available in this runtime.") or
  `livePorts`. Each exported `…ForServer` keeps its signature and default
  `execute` and only delegates; the `…FromRequestForServer` wrappers are
  unchanged. The order "mode resolved, abort checked, demo refused" holds for
  all four operations.
- Same shape as F1, with one difference: the e2e answers were inline values,
  not a fixture module, so `workAttemptsPortsFor` is synchronous and loads
  nothing (no dynamic import added).
- The live command bodies are unchanged. The live list is split into named
  steps (`readLiveWorkAttempts`, `resolveListTarget`, `classifyListFailure`),
  which removed its `legacy, plan 127` complexity suppression; none added.
- `mode === 'e2e'` and `mode === 'demo'` each appear once in the module, in
  `workAttemptsPortsFor`.
- `work-routing-context.server.ts` and `work-attention.server.ts` are left as
  they are: each already reads the mode in one place for its one moded
  operation (`qualifyWorkRoutingForServer`, `readWorkAttentionForServer`). A
  ports bundle for one operation would add a type without removing a branch,
  the reasoning F1 applied to `sync-upload.server.ts`. "One moded operation"
  means "in this module": each of the two checks the mode once in its module;
  for routing, the e2e choice of the other operation
  (`getWorkRoutingContextForServer`) is made in
  `apps/web/src/lib/server/rpc/context.server.ts`, not in the module.
- Tests: no existing assertion changed. Added, for kept behaviours no test
  covered: an aborted request is thrown as an `AbortError` by all four
  operations in demo, e2e and live, before any port runs and with no engine
  command; the e2e list answers the full empty value dated by the injected
  clock; a live list whose signal is aborted while a reader is pending
  rejects with an `AbortError`, not a `WorkAttemptsReadError`; a live list
  aborted while any of its four readers is pending rejects with an
  `AbortError` even when that reader then resolves, and no store read starts
  after the abort; a live start, release or stop aborted while its engine
  command runs rejects with an `AbortError`, not a `WorkEngineCommandError`.
  Twelve tests added in all (7 before the packet, 19 after), none changed.
- The browser suites ran on the refactor commit `25c6740f` only (521 passed,
  1 failed: the known local-Chrome `flow-end` assertion), not after the two
  test-only commits.
- Packet C's leftover (`isRequestAbort`) is not taken here: plan 148 B4b-B5
  was not on the base.
- Follow-up recorded (gaps that exist on main too, found by the closing
  confirm review): no test checks that live start and release forward the
  signal to `execute` (stop has one); the rethrow branch for an `execute`
  that rejects with an `AbortError` while the request's own signal is not
  aborted is untested (whether a timeout abort should count as
  engine-unavailable is a product question, `usage-engine-command.server.ts`
  has a `timeoutMs` option); the three `...FromRequestForServer` wrappers
  passing `request.signal` are untested.

### Packet G (2026-12-07)

- The table: `EXECUTOR_HARNESS_PROFILES` in
  `packages/report-core/src/work-executors.ts`, typed
  `Readonly<Record<ExecutorHarness, ExecutorHarnessProfile>>`, holds `family`,
  `provider` (type-only import of `DelegationProvider`), `command` and
  `authStatusCommand` per executor harness: `claude-code` → `claude`,
  `anthropic`, `claude`, `auth status`; `codex` → `codex`, `openai`, `codex`,
  `login status`. `executorHarnessLabel` reads `HARNESS_METADATA[family].label`
  (`harness-metadata.ts` imports nothing: no cycle). `executorHarnessFamily`
  reads the table; `executorHarnessForFamily` searches it.
- The sixteen sites of the plan, numbered 1 to 6 and 8 to 17 (the plan has no
  7; positions at `dbdcb0d5`), plus one mapping found by the review (below),
  seventeen conversions in all: 1 `executorHarnessFamily` and
  `executorHarnessForFamily` → table; 2 `work-routing.ts` `harnessCommand` →
  `EXECUTOR_HARNESS_PROFILES[h].command`; 3 `harnessName` → deleted, its two
  calls read `executorHarnessLabel`; 4 the sign-in hint →
  `EXECUTOR_HARNESS_PROFILES[h].authStatusCommand`; 5 the quota family check
  in `checkQuota` → `executorHarnessFamily`, guarded by `isExecutorHarness`
  (an unsupported harness, which `evaluateCandidate` already excludes, has no
  family and matches no quota; before, it was compared with `codex`, and the
  bare table read would have thrown: new test in `work-routing.test.ts`,
  "unsupported candidate harness", failed with a `TypeError` before the
  guard); 6 `delegation-qualification.ts` `providerOf` → `.provider` (its
  candidates are filtered by `isDelegationHarness` first); 8
  `delegation.server.ts` route provider (`routeStatusOf`, the web server's
  delegation settings read) → `.provider`; 9 and 10
  `work-routing-model.ts` → `harnessLabel` deleted (no caller outside the
  file), calls read `executorHarnessLabel`, `harnessCommand` reads `.command`;
  11 the local `harnessLabel` of `work-routing.svelte` deleted, five calls read
  `executorHarnessLabel`; 12 `work-routing.svelte` engine candidate heading →
  `executorHarnessLabel`; 13 `startReviewLabel` → `executorHarnessLabel`; 14
  `work-attempts.svelte` attempt line → `executorHarnessLabel`; 15 and 16
  `work-demo.ts` quota key → `.family`, quota label →
  `` `${executorHarnessLabel(harness)} demo` ``; 17 `delegationHarnessLabel`
  → `null` → `'unknown harness'`, otherwise `executorHarnessLabel`.
- Lists typed: `sessionDetailHarnessKeys` `as const satisfies readonly
  HarnessKey[]` (plus its type-only import); `harnessHasMark`'s list hoisted to
  `HARNESSES_WITH_MARK: readonly string[] = [...] satisfies readonly
  (HarnessKey | ExecutorHarness)[]` (an inline `satisfies` would narrow the
  array and refuse `includes(string)`); `source-adapters.ts` `harnessAdapter`
  reads `SESSION_SOURCE_HARNESS`, a `const` record `satisfies
  Partial<Record<CollectionSourceId, HarnessKey>>`, instead of the cast
  (plan 145 packet B merged as #174, so the function sits at the top of the slimmed
  file). The usage engine runtime's session sources are not one of the
  sixteen sites and do not read the table: `source-adapters.ts` uses its own
  typed record of `HarnessKey` (a type constraint this packet added).
- Left as capability checks (decision 12): `usage-engine-runtime`
  `delegation.ts` output schema (`:913`) and pinned Claude re-probe
  (`:1114`), `review-attempts.ts:187` and `:569`, the demo numbers in
  `work-demo.ts:51-53`, `local-collectors` `executor-observations.ts:333`
  (per-harness probe), and `nativeHarnessKey` (plan 152). Also left as they
  are: `delegation.ts:1129` and `review-attempts.ts:404` (Codex sign-in and
  pinned-account checks before a launch) and `work-attempts-model.ts:285`
  (`canRequestStop`: only Codex supports a stop request). No harness check
  about forking exists. (Line numbers at the squash commit on main.)
- Seen and left, outside the write scope of G: `work-routing.ts` `:759` and
  `:866` map a quota family back to a harness with
  `stream.family === 'claude' ? 'claude-code' : 'codex'` (the family is
  already narrowed to `claude | codex` at `:327`); the done-criterion `rg`
  does not see the reversed form. `executorHarnessForFamily` fits them in a
  later change.
- Scratch check: `EXECUTOR_HARNESSES = ['claude-code', 'codex',
  'scratch-harness']` made `tsc --noEmit -p packages/report-core` fail with
  TS2741 at `EXECUTOR_HARNESS_PROFILES` (`work-executors.ts:236`) and TS2322
  in `work-routing.ts`; reverted, `git diff` empty.

### Packet G, review fixes (2026-12-09)

- One mapping found by the review, beyond the sixteen sites of the plan
  (the seventeenth conversion), missed above because its `?` sits on the next line:
  the logged-out sign-in hint in `work-routing.ts` `assessAvailability`. The
  table gains `loginCommand` (`auth login`, `login`) and the hint reads
  `` `Sign in the ${executorHarnessLabel(h)} CLI (${command} ${loginCommand})` ``;
  both hints stay byte-identical (`work-routing.test.ts`, "a signed-out or
  absent CLI").
- `evaluateCandidate` decided "supported" with a hand-written
  `'claude-code'`/`'codex'` pair; it now reads `isExecutorHarness`, like the
  quota guard beside it.
- A multi-line search, `rg -nU "=== 'claude-code'\s*\?|=== 'codex'\s*\?"
  packages apps -g '!*.test.ts' -g '!**/e2e/**'`, now finds only capability
  checks and non-executor code: the decision-12 sites above, plus two
  per-harness execution descriptions left as capability text
  (`work-routing-model.ts` `execution`: the Codex credit-policy recheck;
  `work-routing.svelte` launch note: Codex app-server sandbox versus Claude
  Code plan mode), the e2e fixture, `report-data` session-family code and
  `local-machine` model fallbacks.
- Still left outside the write scope of G: `ReviewCandidate.harness` in
  `work-routing.ts` (`:118`) is typed with the literal pair
  `'claude-code' | 'codex'`: it repeats the table's keys instead of using
  `ExecutorHarness`; it is not wider than the table. It sits next to the
  `:759` and `:866` family-to-harness ternaries named above.
- Public names added: `@ai-usage/report-core/work-executors` gains three public
  names, `ExecutorHarnessProfile`, `EXECUTOR_HARNESS_PROFILES` and
  `executorHarnessLabel`, under the existing export path (no new
  `package.json` key). The table extends the module that already owned
  `executorHarnessFamily` and `executorHarnessForFamily`; no existing export
  held the provider, the commands or the label per executor harness. The
  web-internal `harnessLabel` of `work-routing-model.ts` was removed (not a
  package export).
- A harness outside the type: before, an out-of-type harness value fell back to
  "Claude Code" or "Codex" at some sites; now a table read would throw. Every
  input path checked decides the value with a contract or stored-row schema
  first: the work-attempts, delegation and work-routing contracts
  (`web-contract/src/work-attempts.ts`, `delegation.ts`, `work-routing.ts`) and
  the stored attempt rows (the stored-row parser of
  `report-core/src/work-attempts.ts`), so no such value reaches the table.
- Closing step (tests only, `d9285ac9`): two tests pin the unreadable sign-in
  hint for both harnesses and the Codex route's `openai` provider. Two mutants
  are equivalent today because family and command are the same strings
  (`harnessCommand` reading `.family`; the demo quota key reading `.command`).

### Execution note: Work attempt request cancellation pinned (follow-up of packet F2), 2026-12-09

Rule: a Work attempt command whose HTTP request is cancelled forwards that cancellation to the
engine command it is waiting on, through every layer the web server owns (request-bound entry
point, live port, engine command helper). Reason: it is the only thing that keeps an abandoned,
still-queued Start from launching a CLI on the operator's account later; the shared completion
helper already implements the engine side for every command, and the web layers must not cut it.

Tests (`apps/web/src/server/work-attempts.server.test.ts`, one `test.each`, "cancels the engine
$operation command it was waiting on when the request is cancelled"): Start, Release and Stop each
run through their `...FromRequestForServer` entry point in live mode with a trusted loopback
`Request` carrying an `AbortController` signal. The injected executor calls the real
`executeUsageEngineCommandToCompletion` on an in-memory engine client (ready status at the web's
store schema version) with the options the port gave it, unchanged. The fake engine records the
command id, accepts the command and never completes it. After admission the test aborts the
request and asserts, within two seconds: the call rejects with an `AbortError` that is not a
`WorkEngineCommandError`; the engine received exactly the one expected command; and the engine
received exactly one cancellation, for the admitted command id.

Mutants (applied by hand, never committed), each failing on `expect(outcome.kind).toBe('rejected')`
with `Received: "pending"` at the two-second bound, the other cases passing:
`liveStart` passing `{}` to its executor (Start fails); `liveRelease` passing `{}` (Release
fails); each entry point dropping `signal: request.signal` (its own case fails); and, beyond the
assignment, the web engine command helper dropping the signal (all three fail).

Engine behaviour relied on: the completion helper links the caller's signal to its command and,
on an abort after admission and before a terminal event, sends `cancelCommand` for the command id
(`packages/usage-engine-control/src/completion.ts`); the engine removes a queued command and
completes it as aborted, so it never runs, remembers a not-yet-admitted id as pre-cancelled, and
answers an active one `finishing` because the three review commands are not interruptible
(`packages/usage-engine-runtime/src/runtime-command-coordinator.ts`, `runtime-command-policy.ts`).

Not covered: the rethrow of a bare `AbortError` from the executor while the request is not
cancelled (the real executor never produces one); the entry points' own trusted-request check
(every `/rpc` request passes the request policy first); whether an abandoned Start should be
dropped at all (today's design of the shared helper, an open operator question; these tests pin
what happens today); `workAttempts.list` (already pinned by packet F2).

### Packet A, step 3b and step B3 (2026-12-11)

| | Commit |
|---|---|
| Base | `044680389d5e3dac9015bc76af2fd24a5fdee123` |
| Merged main | `045d0c65` (the #235 squash; its tree equals the base, so the merge changes no file) |
| Head | `dd78e340` |

This branch covers packet A (steps A1 to A5), step 3b (the `delegation.job` chain) and step B3. Steps B0, B1, B2 and
B4 landed earlier ("Packet B without B3", 2026-12-07); this branch completes B3.

#### Counts (final head against main `045d0c65`)

| Measure | Base | Head |
|---|---|---|
| A1 candidates, NONE | 81 | 13 |
| A1 candidates, TESTONLY | 235 | 145 |
| B3 loop, `writer.ts` / `reader.ts` unused names | 132 / 107 (after the packet A deletions: 132 / 108) | 0 / 0 |
| `writer.ts` + `reader.ts` lines | 293 + 258 = 551 | 127 + 117 = 244 |
| `apps/web/src/lib/foundation/overview-model.ts` lines | 934 | 56 |
| `apps/web/src/lib/foundation/dashboard/dashboard-model.ts` lines | 743 | 508 |
| Diff | | 188 files, +303 / −7,027 |

The plan text says the B3 loop printed 127 for the writer at `bd020477`.

Per package (`git diff --numstat` against main):

| Path | Files | + | − |
|---|---|---|---|
| apps/web | 114 | 176 | 5,516 |
| packages/report-core | 28 | 34 | 385 |
| packages/usage-store | 14 | 47 | 392 |
| packages/skills | 10 | 20 | 257 |
| packages/web-contract | 8 | 8 | 160 |
| packages/usage-engine-runtime | 2 | 3 | 155 |
| packages/local-collectors | 2 | 0 | 110 |
| packages/design-system | 2 | 0 | 24 |
| packages/report-data | 4 | 13 | 17 |
| packages/local-machine | 3 | 1 | 9 |
| docs/public-package-interfaces.md | 1 | 1 | 2 |

#### Deleted modules

- `apps/web/src/server/provider-quota-rail.server.ts`
- `apps/web/src/lib/features/report/overview/source-freshness.svelte`
- `apps/web/src/lib/features/skills/management/skill-diagnostics.svelte`
- `apps/web/src/lib/features/sessions/detail/highlighted-text.svelte`
- `apps/web/src/server/skill-input-validation.ts` (+ its test)
- `apps/web/src/lib/features/sessions/session-neighbor-request-controller.ts` (+ its test)
- `apps/web/src/lib/features/skills/skill-markdown-editor-model.ts` (+ its test)
- `apps/web/src/lib/features/skills/skills-query-operations.ts` (+ its test)
- `packages/local-collectors/src/datasets.ts` (+ its test)

`packages/report-core/src/project-alias.test.ts` was also deleted. It tested a function that was deleted; it is not a
module.

Other names the deletions left unused and that were then removed:

- **The `./model-identity` export key.** The first verify run failed in lint on it, the only failure that log shows.
  The module stays; report-core uses it internally.
- **The design-system `microTag` and `microTagAccent` recipes.** The second lint run found them; the skill
  diagnostics panel was their only consumer.
- **`parseDelegationJobView` and the delegation job detail scope** (see 3b).
- **`checkpointUsageStore`**, with its input and result types. Nothing in the repository called it at the base or at
  head. The writer entry re-exported it, and the A1 scan could not see it because its name also appears in an error
  label of the same file. Plans 127 and 145 cite it as an example; plans are history and were not changed.
- **Four skills parsers whose only production callers were the web wrappers deleted here:** `parseSkillToggleInput`,
  `parseSkillTargetDirectoryInput`, `parseSkillMarkdownWriteInput` and `parseTargetId`. Their schemas, the
  `index.ts` re-exports, their tests and their characterization rows went with them; so did the three assertions
  `71afd4c8` had added for them. The live markdown write still validates its input itself (`writeSkillMarkdown`).

#### A blind spot in the A1 scan

The scan counts an entry's re-export as a use. A name whose only production "use" is a re-export from `index.ts` (or
from another re-export entry) therefore never shows as a candidate; that is how the four skills parsers hid.

Every re-export entry was checked for this. A script listed each re-exported name whose only non-test mention outside
its defining file is the re-export itself. It covered every file under `apps` and `packages` with an
`export { … } from` statement, including every `packages/*/src/index.ts`.

It flagged six names, and all six are false positives: the entry file uses the name itself.

- `registerDelegationTools`, `DelegationMcpToolName` (mcp-adapter `index.ts`)
- `listCodexSessionFiles` (local-machine `codex-session-reading.ts`, local-collectors `codex-history.ts`)
- `unwrapSkillsQueryResult` (web `query/options/skills.ts`)
- `CAMPAIGN_PAGE_SIZE` (web `campaigns-query.ts`)

The same files mention each name at the base, so none of them was orphaned by this branch.

Package export keys are covered by the lint check, which fails on a key no file imports; it passes at head.

#### Step 3b: the `delegation.job` chain

`GET /delegation/job` had no caller. The browser client's `job` method and query options had no caller outside tests.
The CLI and the MCP server read one job from the store directly.

The branch removes:
- the contract procedure, `delegationJobInputSchema` and `DelegationJobInput`;
- the RPC handler and its `readJob` dependency;
- the server port, `getDelegationJobForServer` and the e2e fixture reader;
- the browser client method, `delegationJobQueryOptions` and `delegationJobIsLive`;
- then `parseDelegationJobView`;
- then `delegationJobScopeKey` and its invalidation.

A cancel or an acceptance now invalidates only the jobs lists, and the mutation test still pins that, with four keys.

`rpc-get-paths.generated.ts` was regenerated. The frozen request policy loses the path from its GET list and from its
behaviour table; no numeric count is pinned.

These stay:
- the CLI `readDelegationJob`, the usage-store job reader and the MCP job read (`readDelegationJobView`,
  `apps/mcp/src/main.ts`);
- `delegationJobViewSchema` (the jobs list);
- `DELEGATION_JOB_NOT_FOUND_REASON` (the cancel path).

The near-limit byte-bound check now runs through the jobs list.

#### Deviations from the plan, with reasons

- **(a) Assertions changed in kept tests.**
  - Skills: the schema rejection test now pins the router's real `BAD_REQUEST`. The `InvalidInput` mapping
    (`skillsValidationErrorFor`) was never wired into the router (since #27). This is a pre-existing gap, not fixed
    here: schema-invalid Skills requests reach the browser as `BAD_REQUEST`.
  - Delegation client: the untyped-failure case now goes through `cancel` and expects "The cancellation could not be
    recorded."
  - `rpc/control.test.ts`: `expect(controlRpcRouter).toEqual({})` was removed because `controlRpcRouter`, an empty
    object nothing composed, was deleted. The invariant it stated ("source control never becomes RPC") stays pinned by
    `packages/web-contract/src/control.test.ts`, which asserts `controlContract` is `{}`.
- **(b) Export key removed outside the write scope.** The `./model-identity` key was removed from
  `packages/report-core/package.json`, although export maps were outside the write scope: lint fails on an export key
  no file imports. `docs/public-package-interfaces.md` is updated.
- **(c) Excluded file edited, then restored.** `16a5c3c9` edited a file excluded as one of the plan 146 collection
  files (merged as #222): `skill-observation-extractors.test.ts`, along with `decodeCodexCommand`. `93c4baea` restores
  both byte for byte, and the decoder is left to that owner.
- **(d) Test-local copies of the compositions of nine deleted wrappers, copied in eleven places.** Decision 2 does not name this third way. Each copy composes the same live parts, so the expected values are unchanged:
  - `breakdownRows` (`report/breakdown/model.test.ts`)
  - `storedReportPayload` (report-data `reporting.test.ts`)
  - `authorizeRows` (report-data `project-projection.test.ts`)
  - `observedCandidates` (report-core `work-routing.test.ts`; inline in web `work-demo.test.ts`)
  - `skillObservationRow` (`skills/observations/model.test.ts`)
  - `createControlExplicitHttpAdapters` (`rpc/control.test.ts`)
  - `createManualMergeExplicitHandlers` (`rpc/sync.test.ts`)
  - `readProjectMarkdownWithConfig` (`server/skills.server.test.ts`)
  - `parseDelegationJobView` (web `delegation.server.test.ts`, web-contract `delegation.test.ts`)
- **(e) Test-only store reads.** `queryUsageStoreGeneration` and `queryServedReportRevisionRows` lose their entry but
  stay exported from their own modules. `queryUsageStoreGeneration` is used by 8 usage-store test files;
  `queryServedReportRevisionRows` by 1 (the served-revision isolation test).

#### Done criteria

**Packet A:**

| Criterion | Result |
|---|---|
| `rg` for the overview, skill-management and quota-builder names | no match |
| `ls` of the four named files | "No such file" each |
| `wc -l overview-model.ts` under 500 | 56 |
| A5: the `build*` set deleted | yes; `dashboard-model.ts` 743 → 508 |
| A5: `readLatestProviderQuota` and `MAXIMUM_RAIL_QUOTA_OBSERVATIONS` gone | yes |
| A1 re-run lists only keep-list or excluded names | yes (13 / 145) |
| A4 "all exit 0" | not met: `test:e2e` 595 passed, 1 failed (`dashboard-presentation.spec.ts:433`, local Chrome returns `flow-end` for `flex-end`; failed again on its one re-run); Work pagination 3 passed; demo 9 passed; production every group passed |
| `bun run verify` | exit 0 at `dd78e340` |
| `test:web-bundle`, `test:web-client-manifest` | exit 0 (inside verify) |

**3b:** `rg "delegationJobQueryOptions|delegationJobIsLive|getDelegationJobForServer|delegation/job['\"]"` finds
nothing; `delegationJobScopeKey` is gone.

**B3:** the loop prints `0` twice at head. `cd packages/usage-store && bun test` passes: 1,268 pass inside verify. The
typecheck is clean (exit 0 inside verify).

#### Keep list (one-word reason)

| Name(s) | Reason |
|---|---|
| `buildSkillsMatrixView` | composition |
| `reportManifestQueryOptions`, `reportSupportQueryOptions` | coverage (the report query tests; follow-up with the support/manifest RPC) |
| `webQueryOwnership` | registry |
| `countDehydratedSessionPagePayloads`, session-window stats functions | probe |
| `createMemoryNavigationPort` | seam |
| `createE2ESkillsCapability` | fixture |
| `buildVisibleSummary` | coverage (period-comparison tests build summaries with it) |
| `requestPolicyMatrix`, `frozenRequestPolicyBehaviour`, `createQueryTestHarness`, `conflictingAtoms` | seam |
| `*.fixture*`, `*characterization.test-fixture*`, `SYNTHETIC_DELEGATION_*`, `e2eUnmanagedObservedSkillNames`, `campaignMapFixtureRootKey`, local-machine `test-fixtures/` and `testing/`, usage-engine-control fixtures and `testing`, `source-test-fixtures`, `REPORT_AUDIT_FIXTURE_SEED`, `createStoredUsageSnapshot` | fixture |
| `withCliSandbox`, `defineUsageEngineComposition`, `defineUsageEngineRuntimeFactory` | seam |
| `parseSerializedMergeRow`, `parseReviewHarnessGuarantee`, usage-engine-control parse seams, `usageEngineMaxReviewMessageBytes` | seam |
| `workMcpToolNames`, `connectInMemoryMcpClient` | seam |
| `set…ForTesting` seams (usage-store, local-machine) | seam |
| `controlContract`, `skillsProcedureIntents`, `standardOutcome` | contract |
| `queryUsageStoreGeneration`, `queryServedReportRevisionRows` | test-only store reads (8 and 1 test files) |
| `apps/web/bundle/*` | tooling |

#### Candidates left to their owners

These are candidates in files that other plans own (design decision 3), and in the plan 146 collection files (merged
as #222), which this packet excluded as written.

- **Plan 146 collection files:**
  - local-collectors `codex-history.ts`: `createMemoryCodexSessionCacheStore`, `findLatestCodexQuotaSnapshot`, `readCodexUsageSessions`
  - local-collectors `collector-cache.ts`: `createMemoryCollectionCacheStore`, `reviveCollectorRows`
  - `collectors/claude.ts`: `ClaudeCollectionResult`
  - `collectors/cursor-csv.ts`: `clusterTurns`, `collectCursorCsvTurns`
  - `collectors/opencode.ts`: `setOpenCodeSkillPartLimitForTesting`
  - local-machine `claude-session-facts.ts`: `parseClaudeSessionFacts`, `setClaudeSkillObservationCeilingForTesting`
  - local-machine `local-history.ts`: `LocalHistoryStorageLive`
  - local-machine `codex-skill-observation.ts`: `decodeCodexCommand`
- **Plans 132/145:** usage-engine-runtime `noSourceProgress`, `sourceControlLayer`.
- **Plan 137:**
  - report-core `Remainder`
  - web-contract `WorkContractClient`, `WorkAttentionDatasetWire`, `WorkFactWire`, `WorkRootWire` and the `work-threads-values` fixture
  - web `WorkRpcRouter`, `WorkAttemptsRpcRouter`, `WorkRoutingRpcRouter`
  - `syntheticWorkThreadSeed`

Left for a later sweep (found in review): `parseSkillMutationInput` (`packages/skills/src/config.ts`) and the type
`SkillTokenDiagnosticCode` (`packages/skills/src/shared.ts`), reached only through the `index.ts` re-export and tests,
already so before this change.

### Packet C, the `isAbortError` step (2026-12-11)

Cut from main at `e2257b72`. Plan 148 B4 and plan 137 D had merged, so the step ran on the files as they are.

- The five copies were still the same expression, at `sync.ts:59`, `work-attempts.ts:62`, `work.ts:30`,
  `work-routing.ts:18` and `delegation.ts:91` under `apps/web/src/lib/server/rpc/`.
- Step C3 names the place: `apps/web/src/lib/server/rpc/request-abort.ts` exports `isRequestAbort` with that
  expression, and the five modules import it. The copies in `apps/web/src/lib/rpc/delegation-client.ts`,
  `apps/web/src/lib/features/delegation/delegation-load.ts` and `packages/usage-engine-control/src/client.ts` have
  another signature and stay.
- `request-abort.test.ts` pins the four cases: an aborted signal is an abort whatever the error; a `DOMException`
  named `AbortError` is one without a signal; another error under a signal that is not aborted is not; a plain `Error`
  named `AbortError` is not. The suites of the five modules pass unchanged (`bun test src/lib/server/rpc/` in
  `apps/web`: 161 pass, 0 fail).
- Done criterion: `rg -n "const isAbortError" apps/web/src/lib/server/rpc` finds no match.

### Packet A, remaining candidates (2026-12-13)

Rechecked the list from 2026-12-11 on `3427686e` after the affected plans landed.

- Removed five unused type aliases. The Work contract had no consumer of
  `WorkContractClient`. The server uses the three router factories directly,
  so `WorkRpcRouter`, `WorkAttemptsRpcRouter` and `WorkRoutingRpcRouter` had
  no callers. The alias `Remainder` had no references to distinguish it from
  `WorkThreadRemainder`.
- Already removed by #243 were `findLatestCodexQuotaSnapshot`,
  `readCodexUsageSessions`, `reviveCollectorRows`, `clusterTurns`,
  `collectCursorCsvTurns`, `LocalHistoryStorageLive`, `noSourceProgress`
  and `sourceControlLayer`.
- The in-memory cache stores (`createMemoryCodexSessionCacheStore`,
  `createMemoryCollectionCacheStore`) and the two limit overrides
  (`setOpenCodeSkillPartLimitForTesting`, `setClaudeSkillObservationCeilingForTesting`)
  support isolated tests. Tests exercise the active parsers through
  `parseClaudeSessionFacts` and `decodeCodexCommand`.
- `WorkAttentionDatasetWire`, `WorkRootWire`, `WorkFactWire`,
  `work-threads-values` and `syntheticWorkThreadSeed` support typed fixtures.
  `parseSkillMutationInput` and `SkillTokenDiagnosticCode` remain part of
  the tested Skills contracts documented under `./config` and `./shared`
  in [the package guide](../docs/public-package-interfaces.md).
- Decision 3 assigns `ClaudeCollectionResult` to plan 146 D. This sweep
  leaves that name alone.
