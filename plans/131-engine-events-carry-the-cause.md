# Plan 131: Engine and web events carry the failure cause; commands, retention and merges leave a trace

> **Executor instructions**: Follow this plan packet by packet, step by step.
> Run every verification command and confirm the expected result before moving
> to the next step. If anything in the "STOP conditions" section occurs, stop
> and report — do not improvise. When done, update the status row for this
> plan in `plans/README.md` — unless a reviewer dispatched you and told you
> they maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/effect-runtime/src packages/usage-engine-runtime/src/source-control.ts packages/usage-engine-runtime/src/source-control-state.ts packages/usage-engine-runtime/src/runtime-errors.ts packages/usage-engine-runtime/src/live.ts packages/usage-engine-runtime/src/runtime.ts packages/usage-engine-runtime/src/runtime-command-executor.ts packages/usage-engine-runtime/src/runtime-command-coordinator.ts packages/usage-engine-runtime/src/runtime-lifecycle.ts packages/usage-store/src/served-report-store.ts apps/usage-engine/src/main.ts apps/usage-engine/src/process-child.test.ts apps/usage-engine/src/process-child-stores.test.ts apps/web/src/hooks.server.ts apps/web/src/app.d.ts apps/web/src/lib/server/rpc/handler.server.ts apps/web/src/lib/server/rpc/in-process-client.server.ts apps/web/src/lib/server/rpc/report.ts apps/web/src/lib/server/observability apps/web/src/server/web-read-observability.server.ts docs/adr/0014-effect-runtime-package-for-wide-events.md docs/architecture.md`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition. Plans 132 (source-control retry),
> 133 (served revision store) and 135 (`hooks.server.ts`) edit some of the same
> files: if one of them landed first, rebase your edits onto it; that alone is
> not a STOP.

> **Note 2026-12-05 (#111).** PR #111 merged to `main` as `7fb0a9f1`, after
> this plan was written and before it was executed. Two of its changes bear on
> this plan.
> - `apps/web/src/hooks.client.ts` now exists, outside the drift-check list. It
>   holds a client `handleError` that, for `kind === 'unknown'`, logs the error
>   and returns a bounded message from `clientErrorMessage`
>   (`apps/web/src/lib/features/shell/report-render-error.ts`) for the error
>   route to show. Read K40 as "no server `handleError`; the client one only
>   logs and names the error on the page". Nothing reaches the wide-event
>   file, so packet D and decision D2 are unchanged. Packet F, if chosen,
>   extends that existing `handleError` instead of creating the file. D4 must
>   still return nothing: the error route's `routeErrorMessage` (same module)
>   relies on SvelteKit's kept-back `'Internal Error'` message to show its "the
>   server failed to build this page" sentence.
> - `apps/web/src/lib/server/rpc/handler.server.ts`, which the drift check
>   lists, changed. This known change is not a STOP. The handler is now
>   `:50-73`. Its `catch` (`:68-72`, cited as `:50-53` in the current state, in
>   D3 and in the maintenance notes) still answers a 500 `Unavailable` without
>   an event, but logs the cause with `console.error` first. The `RPCHandler`
>   options (`:59-62`, cited as `:41-43` in D3) already carry
>   `clientInterceptors: [onError(...)]`, which logs procedure failures that
>   oRPC answers with `INTERNAL_SERVER_ERROR`. D3 appends
>   `observeRpcProcedure('http')` to that array and keeps the logger.
>   `enforceRpcResponseBound` now takes an `operation` argument and logs its
>   502. `handler.server.test.ts` and `in-process-client.server.test.ts` now
>   also assert these server logs; packet D keeps those assertions, and the
>   STOP on a changed response body or status still applies. The router stubs
>   at `handler.server.test.ts:24-40` did not move.

## Status

- **Priority**: P1
- **Effort**: L (five packets: A M, B M, C S, D M, E S; F only if the operator chooses it)
- **Risk**: MED — the change sits on every engine boundary and on the privacy rule of the logs; a projection that leaks a path or a prompt would be a regression worse than the gap it closes.
- **Depends on**: none. Plan 145 depends on this plan (same files); plan 132 runs after it (fixed order: it builds on the `PublicationAttempt` union of Packet A5).
- **Category**: observability (bug-class gap in diagnostics)
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

When a source or a publication fails, the wide event says `failure` and
nothing else: the error object is dropped before the event is classified, so
every engine event carries `error: null`. The operator once had to reproduce a
collector failure by hand to learn why it failed. The same holds for engine
commands (the event carries only the command name), startup (stderr prints
only `startupFailureKind=startup-failure`), retention (deletion counts are
computed and thrown away), confirmed merges (no record of what was merged)
and the web server (one instrumented read for 49 RPC procedures; an
unexpected server error reaches the console as a stack trace but never the
event log).

After this plan, each failure event carries a closed-vocabulary cause — the
error's tag, the operation it names and a stable reason code — and never a
message, path, SQL text or prompt. Commands carry their `commandId`, a
confirmed merge leaves its counters in its command event, retention and
publication events carry counts and a revision-to-revision delta, startup
failures name their phase, and every RPC procedure call emits one event.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| P02 | Put the error into engine events with a closed vocabulary (tag, operation, reason). | A | re-read. Confirmed at `source-control.ts:408`, `:535`, `boundary.ts:53`. |
| K01 | Engine wide events drop the failure cause; only the CLI has a tagged-error policy. | A | re-read. Confirmed; corrected detail: a failed publication event already carries `failureKind: 'publication-failed'` (`source-control.ts:508-517`); what is lost is the cause, discarded at `:535`. |
| K10 (second half) | No revision-to-revision delta on the publication event. | B | re-read. Confirmed: the publication annotations are `changed`, generations, `publishedAt`, `revision` only (`source-control.ts:539-547`). |
| K11 | `engine.command` events carry only the command name; retention deletion counts are discarded; confirmed merges leave no record. | B | re-read. Confirmed at `live.ts:1134`, `live.ts:970-982` and `:1163-1176` (counts discarded), `live.ts:726-746` (merge result discarded). |
| SF "keep a trace of each confirmed merge" | Same as the third K11 item. | B (+ operator decision D1) | re-read. Confirmed: `usage-merge/src/index.ts:142-148` returns `machine`, `result`, `rows`; `live.ts:735-742` drops it. |
| K12 | Startup failure prints only `startup-failure`; unreadable source policy kills startup through `Effect.orDie`; the file sink disables itself silently. | C | re-read. Confirmed at `apps/usage-engine/src/main.ts:126-141`, `source-control.ts:184`, `effect-runtime/src/node/index.ts:80-89`. |
| K40 | One instrumented boundary in `apps/web` for 49 RPC procedures; no `handleError`, no `hooks.client.ts`. | D (+ D2, F) | re-read. 49 `rpcProcedure(` declarations counted in `packages/web-contract/src`; the only web boundary is `web.sessions.read` (`apps/web/src/server/revision-query-runner.server.ts:272-275`). Corrected detail: SvelteKit's default `handleError` prints unknown errors' stack chain to the console (`node_modules/@sveltejs/kit/src/runtime/server/instance.js:58-81`); nothing reaches the wide-event file. |
| K39 (first half) | `App.Locals.requestId` is declared and never used. | D | re-read. Confirmed: `apps/web/src/app.d.ts:6` is the only occurrence in `apps/web/src`. The second half (`runtimeMode ?? 'live'`) is owned by plan 144. |

## Packet status

| Packet | Content | Findings | Status |
|---|---|---|---|
| A | Closed-vocabulary failure cause in `effect-runtime`; engine source, publication and `observe` events carry it | P02, K01 | TODO |
| B | `commandId` and merge counters on `engine.command`; retention counts; publication delta | K10b, K11, SF | TODO |
| C | Startup phase and reason; typed policy-load failure; visible disabled file sink | K12 | TODO |
| D | One event per RPC procedure call; server `handleError`; drop `Locals.requestId` | K40, K39a | TODO |
| E | ADR 0014 amendment and the `jq` recipes in `docs/architecture.md` | all | TODO |
| F | Browser error reporting (only if D2 = B) | K40 (client half) | TODO (gated) |

Order and parallelism: **A first** (it adds the shared projection). Then
**B and C run one after the other** (both edit `source-control.ts` and
`runtime-errors.ts`; B then C is the suggested order). **D may run in
parallel with B and C** once A is merged: it touches only `apps/web` files.
**E last**, once the event fields are final. F only after D and only if D2 = B.

## Current state

### Wide-event model and the existing tagged-error policy (`packages/effect-runtime`)

- `src/model.ts:7-11` — the error slot of every event:
  ```ts
  export interface SanitizedTaggedError {
    readonly code?: string;
    readonly message?: string;
    readonly tag: string;
  }
  ```
- `src/classifier.ts:5-8` — `TaggedErrorPolicy { allowedTags; interruptedTags? }`;
  `:21-39` `sanitizeAllowedTaggedError` reads own `_tag`, `code`,
  `publicMessage`; `:41-67` `classifyExit(exit, policy?)` returns
  `error: null` for every failure when no policy is passed, and for every
  defect.
- `src/boundary.ts:47-53` — the boundary writes `error: classification.error ?? null`.
- `src/sanitize.ts:203-227` — `sanitizeError` truncates `tag`, `code`,
  `message`; `src/node/console-sink.ts:88-95` — `renderError` prints
  `error Tag/code: message`.
- Only the CLI passes a policy (`apps/cli/src/app.ts:81-84`,
  `allowedTags: new Set(['CliArgumentError'])`).

### The rule this plan must keep (ADR 0014, current statement, inlined)

> **Errors.** Tagged errors are projected only through an application-owned
> policy and expose text only through `publicMessage`, bounded and scrubbed of
> credential-shaped values; there is no generic `.message` fallback, and
> domain boundaries prefer stable reason and warning codes (ADR 0008).
>
> **Never**: raw causes, payloads, prompts or credentials in a record, OTLP, or
> a remote exporter.

`effect-runtime` is domain-free: it imports no other `@ai-usage/*` package
(ADR 0014; enforced by `tools/check-package-boundaries.ts`). The tag tables
therefore live in the applications, not in `effect-runtime`.

Plan 037 (`plans/037-make-wide-events-actionable.md:633-634`) said "Do not
attach the publication port's unknown failure value." This plan still never
attaches the value; it attaches a projection whose every field is checked
against a closed pattern or a code-owned table. Packet E records that as an
ADR 0014 amendment.

### Engine source and publication boundaries (`packages/usage-engine-runtime/src/source-control.ts`, 825 lines)

- `:405-414` — the source failure is turned into a value and the error dropped:
  ```ts
  Effect.match({
    onFailure: (): SourceExecutionCompletion => ({ _tag: 'failed', failureKind: 'source-run-error' }),
  ```
- `:363-372` — `classifySourceRunOutcome` maps `failed` to
  `{ outcome: 'failure', annotations: { failureKind } }`, no `error`.
- `:508-517` — `classifyPublicationOutcome` maps `undefined` to
  `failureKind: 'publication-failed'`.
- `:530-537` — the publication failure is dropped: `onFailure: () => undefined`.
- `:539-547` — publication success annotations (no counts, no delta).
- `:184` — `const policies = yield* options.policyStore.load.pipe(Effect.orDie);`
- `source-control-state.ts:72-75` — the completion union:
  ```ts
  export type SourceExecutionCompletion =
    | { readonly _tag: 'failed'; readonly failureKind: 'source-run-error' }
    | { readonly _tag: 'success'; readonly result: SourceRunResult }
    | { readonly _tag: 'timed-out'; readonly failureKind: 'source-timeout' };
  ```
- `source-adapters.ts:131-135` — `SourceRunError { cause: unknown; message; sourceId }`
  wraps every source failure (about 40 `sourceFailure(...)` call sites). The
  wrapped causes are mostly code-owned tagged errors:
  - `LocalHistoryError { operation: string; path?; sql?; cause }` (`local-machine/src/errors.ts:3-8`); operations are code constants such as `'readLines'`, `'readText'`, `'sqlite.all'`, `'openDatabase'`; the `cause` is often a Node error with an errno `code` (`ENOENT`, see `isMissingHistoryFileError` at `:28-31`).
  - `UsageStoreError { operation; message; reason: UsageStoreErrorReason; cause? }` (`usage-store/src/errors.ts:35-40`), `reason` from the closed list at `:4-19`. Its `message` embeds the database path (`:42-48`): never project `message`.
  - `BoundedProcessError { kind; failure?; message }` (`local-machine/src/bounded-process.ts:28-33`).
  - `CodexQuotaCollectionError`, `ClaudeQuotaCollectionError`, `OpenCodeQuotaCollectionError`, each with a closed `reason`.
  - `UsageMergeError { operation; reason; cause? }` (`usage-merge/src/index.ts:38-43`).
- `Effect.runPromise` rejects with the squashed error itself
  (`node_modules/effect/dist/internal/effect.js:2535-2543`), so a
  `UsageStoreError` thrown from the Promise-based publisher arrives at the
  publication port as that object.

### Engine `observe` boundaries (`packages/usage-engine-runtime/src/live.ts`, 1330 lines, carries a `legacy, plan 127` file-size suppression)

- `:908-928` — every non-source engine boundary goes through:
  ```ts
  const observe = async <Value>(boundary, operation, annotations?) => {
    const outcome = await eventRuntime.runPromise(
      runBoundaryEffect(
        { boundary, ...(annotations === undefined ? {} : { annotations }) },
        Effect.tryPromise({ catch: (cause) => cause, try: operation }),
  ```
  No `classify`, so `classifyExit` without policy: `error: null`.
- Used by `engine.command` (`:1134`), `migration` (`:1125`), startup
  `publication` (`:1137`), `retention` (`:971`, `:1165`), `work.branches`
  (`:955`), `handoff.cleanup` (`:930`).
- `:1134` — `observeCommand: async (command, operation) => await observe('engine.command', operation, { command }),`
- `:970-982` and `:1163-1176` — retention results are awaited and discarded;
  `retainRevisions` is typed `Promise<void>` at `:484` and `:526`, and the
  default at `:1226-1230`. The store already returns counts:
  `RetainServedReportRevisionsResult { deletedBytes; deletedRevisions; deletedRows; expiredRevisions }`
  (`usage-store/src/served-report-store.ts:210-215`),
  `RetainProviderQuotaObservationsResult { deleted }` (`provider-quota-store.ts:50-52`),
  `RetainSkillObservationsResult { deleted }` (`skill-observation-store.ts:150-152`).
- `:726-746` — `confirmMerge` runs `mergeService.confirmManualMergeBundle(...)`
  and drops its `ManualMergeConfirmResult` (`usage-merge/src/index.ts:29-34`:
  `generatedAt`, `machine`, `result: ImportResult`, `rows`, `warnings`;
  `ImportResult` at `usage-store/src/local-rows.ts:29-37`). The mutation port
  type is `confirmMerge: (...) => Promise<void>` (`runtime.ts:106`).
- `runtime.ts:223-226` — `observeCommand?: <Result>(command: UsageEngineCommandName, operation) => Promise<Result>`;
  `runtime-command-executor.ts:234-237` calls it with `command.command` only;
  `runtime-command-coordinator.ts:67` `runCommand(command, signal)` and `:270`
  calls it while `job.commandId` is in scope.
- `served-report-store.ts:97-101` — `PublishServedReportRevisionResult { changed; manifest; renewed }`;
  the transaction already reads the current revision record at `:1299`
  (`readCurrentServedRevisionRecord`), whose manifest has `rowCount` and
  `rowsBytes` (`:46-58`). The publisher drops `renewed` and returns only
  `{ changed, publishedAt, revision }` (`live.ts:1320-1324`).

### Startup (`packages/usage-engine-runtime/src/runtime-lifecycle.ts`, `apps/usage-engine/src/main.ts`)

- `runtime-lifecycle.ts:143-160` — six phases in order: `acquireWriterLease`,
  `initializeStore`, `validateConfig`, `recover`, `publishInitialRevision`,
  `startSourceControl`; any rejection propagates unchanged (wrapped in an
  `AggregateError` only when cleanup also fails, `:163-168`).
- `main.ts:126-141`:
  ```ts
  // Startup diagnostics are a closed public vocabulary. Never derive them from an error tag, class
  // name, or message: those values are not stable and may carry private local details.
  export const usageEngineStartupFailureKind = (error: unknown): UsageEngineStartupFailureKind =>
    error instanceof UsageEngineWriterLockContendedError ? 'writer-lock-contended' : 'startup-failure';
  ```
  Keep that comment's rule: stderr gets only values from closed enums.
- `validateConfig` (`live.ts:1203-1216`) reads the same home config as the
  policy store (`readMergedAiUsageConfigFrom` → `readAiUsageConfig`,
  `local-machine/src/machine-config.ts:562-611`) one phase earlier, so the
  `Effect.orDie` at `source-control.ts:184` is reached only when the config
  changes between phases or the read throws a defect (`JSON.parse` inside
  `Effect.gen`, `machine-config.ts:570`). No other plan owns that defect;
  Packet C names it at both places it can surface (C1, C2).
- `effect-runtime/src/node/index.ts:76-89` — the engine/web process sink uses
  `noopWideEventSink` when the directory is `null`, with no warning. ADR 0014
  decided "no resolvable directory disables the file sink without failing the
  product"; it did not decide silence. `FileWideEventWarningKind` lives at
  `src/node/file-sink.ts:81-88` with messages at `:99-107`.

### Web (`apps/web`)

- `src/lib/server/rpc/handler.server.ts:33-54` — the `/rpc` handler builds an
  `RPCHandler` per request and swallows every throw into a 500 `Unavailable`
  (`catch { ... }` at `:50-53`).
- `src/lib/server/rpc/in-process-client.server.ts:46-60` — server loads call
  the same router in process through `createRouterClient(..., { interceptors: [...] })`;
  no HTTP request is made, so instrumenting only the HTTP handler would miss
  every SSR read.
- oRPC 1.16.0: `RPCHandler` accepts `clientInterceptors`
  (`node_modules/@orpc/server/dist/shared/server.BqadksTP.d.mts:61`);
  `createRouterClient` accepts `interceptors` (used above). Both wrap one
  procedure call with `({ next, path }) => ...`.
- `src/lib/server/observability/web-read-runtime-registry.server.ts:20-40` —
  the process-wide runtime slot; `runEffect` rejects when no runtime is
  installed. `src/hooks.server.ts` initializes it before `resolve`
  (`await initializeObservability()`), so it is installed for `/rpc` and for
  loads; unit tests run without it; the e2e runtime installs a silent sink
  (`src/server/web-read-observability.server.ts:20-31`).
- `src/hooks.server.ts:129` exports only `handle`; there is no `handleError`.
  SvelteKit 3.1.0 `HandleServerError` receives `{ kind, error, event, status, message }`
  (`node_modules/@sveltejs/kit/types/index.d.ts:1285-1301`); `kind` is
  `'app' | 'framework' | 'validation' | 'unknown'`. Its default prints the
  validation issues or, for `unknown`, every `stack` of the cause chain to
  `console.error` (`node_modules/@sveltejs/kit/src/runtime/server/instance.js:58-81`).
- `src/app.d.ts:6` — `readonly requestId?: string;` unused.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast static checks | `bun run check` | exit 0 |
| Lint and boundary rules | `bun run lint` | exit 0 |
| Type check | `bun run typecheck` | exit 0 |
| All package and tool tests | `bun run test` | exit 0 |
| Build | `bun run build` | exit 0 |
| Full gate | `bun run verify` | exit 0 |
| One engine/runtime test file | `bun test packages/usage-engine-runtime/src/source-control.test.ts` | all pass |
| One effect-runtime test file | `bun test packages/effect-runtime/src/classifier.test.ts` | all pass |
| One engine app test file | `bun test apps/usage-engine/src/main.test.ts` | all pass |
| One store test file | `bun test packages/usage-store/src/served-revision.test.ts` | all pass |
| One web test file | `bun --filter @ai-usage/design-system build && cd apps/web && bun run dev:prepare && bun test src/lib/server/rpc/handler.server.test.ts` | all pass |

Run gates from the main checkout or a worktree outside `.claude/`: inside
`.claude/worktrees/*`, `bun run check` inspects 0 files and reports success
(until plan 140 lands). Agent shells may lack `node`; the repo expects Bun.
`bun test` from the repository root with a file path works for packages; web
tests need the generated `.svelte-kit` tree, hence `dev:prepare`.

## Scope

**In scope** (the only files to modify or create):
- Packet A: `packages/effect-runtime/src/model.ts`, `classifier.ts`,
  `sanitize.ts`, `index.ts`, `node/console-sink.ts`, `classifier.test.ts`
  (create), `sanitize.test.ts`, `node/console-sink.test.ts`;
  `packages/usage-engine-runtime/src/runtime-errors.ts`,
  `runtime-errors.test.ts` (create), `source-control.ts`,
  `source-control-state.ts`, `source-control.test.ts`,
  `source-control-state.test.ts`, `live.ts`, `live.test.ts`;
  `apps/usage-engine/src/engine-events.test.ts`.
- Packet B: `packages/usage-engine-runtime/src/live.ts`, `runtime.ts`,
  `runtime-command-executor.ts`, `runtime-command-coordinator.ts`,
  `source-control.ts`, `runtime.test.ts`, `live.test.ts`,
  `source-control.test.ts`, `work-threads.test.ts` (fake port type only);
  `packages/usage-store/src/served-report-store.ts`,
  `packages/usage-store/src/served-revision.test.ts`;
  `apps/usage-engine/src/engine-events.test.ts`.
- Packet C: `packages/usage-engine-runtime/src/runtime-errors.ts`,
  `runtime.ts` (re-export), `runtime-lifecycle.ts`, `source-control.ts`,
  `live.ts` (layer error type only), `runtime.test.ts`,
  `source-control.test.ts`, `live.test.ts`; `apps/usage-engine/src/main.ts`,
  `main.test.ts`, `process-child.test.ts` and `process-child-stores.test.ts`
  (expected stderr lines only, C3);
  `packages/effect-runtime/src/node/index.ts`, `node/file-sink.ts`,
  `apps/usage-engine/src/engine-events.test.ts`.
- Packet D: `apps/web/src/lib/server/rpc/procedure-observation.server.ts`
  (create), `procedure-observation.server.test.ts` (create),
  `handler.server.ts`, `in-process-client.server.ts`, `report.ts`
  (`throwMappedError` passes `cause` only), `report.test.ts` (only if an
  existing assertion inspects the thrown error's own properties),
  `src/lib/server/observability/web-read-runtime-registry.server.ts`,
  `src/server/web-read-observability.server.ts`,
  `src/server/web-read-observability.server.test.ts`, `src/hooks.server.ts`
  (thin caller only; its behaviour is tested through
  `procedure-observation.server.test.ts`, see D4), `src/app.d.ts`.
- Packet E: `docs/adr/0014-effect-runtime-package-for-wide-events.md`,
  `docs/architecture.md` (section "Wide-event observability"),
  `packages/effect-runtime/README.md` (only if it documents the error policy).

**Out of scope** (do NOT touch, even though they look related):
- `packages/usage-engine-runtime/src/source-adapters.ts` and the collectors —
  per-file degradation and the unknown-record-type counter (K10 first half)
  are plan 130; this plan reads `SourceRunError` but does not change it.
- Publication retry backoff, deadlines, `requestPublication` (plan 132).
- Converting throws inside `Effect.gen`/`Effect.sync` into typed failures at
  their source, and `Effect.runPromise` re-entries (plan 145, K08). Packet A
  projects a defect's name when one reaches a classifier; Packet C maps the
  config-read defect at startup (C1) without changing `machine-config.ts`.
- `served_report_revisions` in-place rewrites (plan 133, K18); this plan only
  adds a read-only summary to the publication result.
- `SourceControlView` reasons shown in the Sources page (still `run-failed`);
  surfacing the cause in the UI is not requested (see Maintenance notes).
- `runtimeMode ?? 'live'` (plan 144), CSP and request trust in
  `hooks.server.ts` (plan 135), web error states and Retry (plan 138), the log
  sanitizer and account fingerprints (plan 136, K24), Effect Schema (plan 148).
- No new durable table, no store schema change (see D1).
- No OpenTelemetry, no metrics, no remote exporter (ADR 0014 "Never").

## Git workflow

- Branch: `feat/engine-events-carry-the-cause` (one branch; one commit per
  packet is the reviewable unit).
- Commit messages in the repository style, for example:
  `feat(effect-runtime): project failure causes through a closed vocabulary`,
  `feat(usage-engine): trace commands, retention, merges and publication deltas`,
  `fix(usage-engine): name the startup phase and type the policy-load failure`,
  `feat(web): emit one event per RPC procedure and per unexpected server error`,
  `docs(adr): amend ADR 0014 for failure causes and new boundaries`.
- Stage explicit paths only (never `git add -A`; parallel sessions share the
  worktree). Run `bun x ultracite fix` before committing. No AI or agent
  attribution. Do not commit unless the operator asked; never push or open a PR.

## Operator decisions

**D1 — Where the trace of a confirmed merge lives.**
- (A) **Recommended.** In the `engine.command` wide event of the
  `confirm-merge` command (Packet B): counters, the document digest and the
  origin machine id. Cost: none beyond Packet B. Limit: wide-event files are
  diagnostics, bounded and lossy (30 files of 50 MiB; queue drops), so an old
  merge can age out.
- (B) Also a durable `usage_merge_confirmations` table written in the same
  transaction as the merge (`peer-merge.ts:279-288`). This is a usage-store
  schema change: schema version bump, migration, compatibility tests and an
  operator backup before the real store upgrades
  (`docs/local-store-upgrade.md`), plus an ADR. It does not belong in this
  plan: if chosen, the orchestrator writes a follow-up plan after plan 133.
- Default if the operator does not answer: (A). Packet B is identical under
  both options.

**D2 — Browser-side errors.**
- (A) **Recommended.** No client reporting. The browser's own console and the
  existing `RecoverableRegion` (focus-preserving retry, covered in e2e) stay
  the client diagnostics; the ADR 0014 amendment (Packet E) records that
  browser errors are out of the event log. Reason: single local operator, and
  a reporting endpoint adds a mutation procedure, a request-policy entry and a
  CSRF path for little diagnostic value so far.
- (B) Packet F: `apps/web/src/hooks.client.ts` with `handleError` sending a
  closed-vocabulary report (route id, `kind`, error name from a fixed list,
  HTTP status) to a new CSRF-guarded mutation procedure that emits a
  `web.client-error` event server-side.
- Default if the operator does not answer: (A); Packet F stays TODO (gated).

## Design decisions (binding on the executor)

1. **One projection mechanism, application-owned tables.** `effect-runtime`
   gains a domain-free `projectFailureCause(value, rules)` in `classifier.ts`
   (extending the existing tagged-error policy, not a new module). The engine
   owns its rule table in `usage-engine-runtime/src/runtime-errors.ts` (the
   module that already owns engine error types); the web owns its table in
   `apps/web/src/server/web-read-observability.server.ts` (the module that
   owns the web observability runtime). ADR 0008 requires application-owned
   policies; this keeps it.
2. **The projected shape is the existing error slot plus one field.**
   `SanitizedTaggedError` gains `operation?: string`. The reason goes in the
   existing `code`. No `message` is ever produced by the projection (only the
   old `publicMessage` path can set it). Reason: one place for the cause, no
   annotation-key sprawl, and the console projector already renders the slot.
3. **Closed vocabulary by construction.** A field enters the projection only
   if it passes a pattern that excludes paths, spaces, quotes and SQL:
   - tag: an exact key of the rule table, matched on own `_tag`, else on the
     error's `name`; anything else projects to `{ tag: 'unclassified' }`.
   - operation (only from the field the rule names): `^[A-Za-z][A-Za-z0-9]*(?:[.-][A-Za-z0-9]+)*$`, at most 64 characters.
   - reason (only from the field the rule names): `^[A-Za-z][A-Za-z0-9_-]{0,63}$`.
   - fallback reason, only when the rule yields none: the own `code` of the
     error's own `cause`, if it matches `^(?:E[A-Z0-9]{2,15}|SQLITE_[A-Z_]{1,40})$`
     (Node errno and SQLite codes).
   A value that fails its pattern is omitted, not truncated. `sanitizeError`
   in `sanitize.ts` re-checks `operation` with the same pattern (defense in
   depth) and drops it on mismatch.
4. **Wrappers unwrap.** A rule may say `wrapsCause: true` (engine:
   `SourceRunError`). The projection then follows own `cause` (at most 4
   levels) and returns the first non-wrapper classification; if the chain
   ends unclassified, it returns the wrapper's own tag. `sourceId` is never
   copied from the wrapper: it is already a `source.run` annotation.
5. **Projected values may live in control state; raw causes may not.** The
   `failed` completion carries the projected `SanitizedTaggedError`, never the
   error object (plan 037's rule on raw causes stands).
6. **`classifyExit` gains an optional `causeRules`.** When the policy carries
   `causeRules` and the allowlisted-tag path yields `null`, the typed failure,
   or else the defect value (`Cause.squash`), is projected. Without
   `causeRules`, behaviour is unchanged (the CLI keeps its exact output).
7. **No `commandId` on `source.run`.** A manual command does not own a source
   job: admission refuses a source already queued or running
   (`source-control.ts:441-444`), so one run can serve several commands.
   Correlate through `trigger: 'manual'`, `sourceId` and time; the
   `engine.command` event carries `commandId`.
8. **Merge trace fields**: `mergeRows`, `mergeInserted`, `mergeUpdated`,
   `mergeDeleted`, `mergeSuperseded`, `mergeUnchanged`, `mergeWarnings`,
   `mergeFleetChanged`, `documentDigest` (already a command field, a SHA-256
   of the file; the command parser enforces lowercase hex,
   `report-core/src/merge-proof.ts:26-31`) and the origin machine id. The id
   comes from the peer's bundle and is untrusted: the bundle validator only
   requires a non-empty string (`report-core/src/serialized-usage-validation.ts:135-144`)
   and the annotation sanitizer only truncates strings
   (`effect-runtime/src/sanitize.ts:103-104`). So: `originMachineId` is
   emitted only when the id matches the UUID pattern
   `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$` (case
   insensitive; locally created ids are `randomUUID()`, `machine-config.ts:333`);
   otherwise the event carries `originMachineIdHash`, the first 16 hex
   characters of the id's SHA-256, and never the id itself.
   Never the machine label: it defaults to the hostname (`machine-config.ts:333`).
9. **Publication delta fields**: `rowCount`, `rowsBytes`, `renewed`, and,
   when a previous complete revision existed, `rowCountDelta` and
   `rowsBytesDelta`. Counts only.
10. **Startup diagnostics stay closed enums on stderr.** A typed
    `UsageEngineStartupError { phase }` wraps the failing phase; stderr adds
    `startupPhase=<phase>` and, only when the cause is a `UsageStoreError`
    with a listed reason or the new `SourceControlStartupError`,
    `startupReason=<reason>`. The full projected cause goes to the wide events
    (the `migration` event already exists for the store phase).
11. **Web: one `web.rpc` event per procedure call**, on both callers
    (`caller: 'http' | 'in-process'`). The existing `web.sessions.read`
    boundary stays; it nests inside a `web.rpc` event and keeps its own record
    (a distinct unit: the revision read). If the registry has no runtime
    (unit tests), the interceptor calls `next()` without an event; it decides
    this from a new `registry.hasRuntime()` check, never by catching a
    rejection (that could be the procedure's own error).
12. **`requestId` is deleted, not wired.** The event id and trace id already
    identify a web event; a per-request id would need a UI to be useful
    (plan 138/139 territory).

## Packet A — Failure causes in engine events (P02, K01)

### Steps

**A1. Extend the model, the sanitizer and the console projector.**
- `model.ts`: add `readonly operation?: string;` to `SanitizedTaggedError`.
- `sanitize.ts` `sanitizeError` (`:203-227`): keep `operation` only if it
  matches the operation pattern of design decision 3 (export nothing new;
  a module-scope `const OPERATION_PATTERN`).
- `node/console-sink.ts` `renderError` (`:88-95`): render
  `error Tag/code@operation: message`, each part only when present.

**Verify**: `bun test packages/effect-runtime/src/sanitize.test.ts packages/effect-runtime/src/node/console-sink.test.ts` → all pass after adding: an `operation` that is a path (`/tmp/x`) is dropped; a valid one survives; the pretty line shows `@readLines`.

**A2. Add `projectFailureCause` and `causeRules` to `classifier.ts`.**
Target shape:
```ts
export interface FailureCauseRule {
  readonly operationField?: string;
  readonly reasonField?: string;
  readonly wrapsCause?: true;
}
/** Keyed by own `_tag`, else by the error's `name`. */
export type FailureCauseRules = ReadonlyMap<string, FailureCauseRule>;

export const projectFailureCause = (value: unknown, rules: FailureCauseRules): SanitizedTaggedError => { ... };

export interface TaggedErrorPolicy {
  readonly allowedTags: ReadonlySet<string>;
  readonly causeRules?: FailureCauseRules;
  readonly interruptedTags?: ReadonlySet<string>;
}
```
Read every property with the existing hostile-proxy-safe `readOwnString`
(own data properties only); read `name` through a guarded `try` (it is a
prototype property on `Error` subclasses). Never read `message`, `stack`,
`path`, `sql`. In `classifyExit`, apply design decision 6. Export
`projectFailureCause`, `FailureCauseRule`, `FailureCauseRules` from
`src/index.ts`. Keep each function under Biome's cognitive complexity 20
(split the chain walk into its own function).

**Verify**: `bun test packages/effect-runtime/src/classifier.test.ts` (create; model it on `packages/effect-runtime/src/model.test.ts:15-75`) → all pass, covering: own `_tag` match; `name` match for a plain `Error` subclass; operation and reason taken only from the named fields; a reason with a space or a slash omitted; errno fallback from `cause.code`; `SQLITE_BUSY` fallback; wrapper unwrap to depth 4 and the wrapper tag when the chain is unclassified; a cycle (`a.cause = a`) terminates; a hostile Proxy that throws on every trap projects to `unclassified`; a `message` containing `Bearer x` or a path never appears in `JSON.stringify(result)`; `classifyExit` without `causeRules` is byte-identical to today for the CLI policy (reuse `model.test.ts` expectations); with `causeRules`, a defect `new SyntaxError('…/private…')` projects to `{ tag: 'SyntaxError' }`.

**A3. Write the engine rule table.** In `runtime-errors.ts` export
`engineFailureCauseRules: FailureCauseRules` and
`projectEngineFailureCause = (value: unknown) => projectFailureCause(value, engineFailureCauseRules)`.
Initial table (keys are exact `_tag` or `name` values; verify each against
its class before writing it):

| Key | Rule |
|---|---|
| `SourceRunError` | `wrapsCause: true` |
| `LocalHistoryError` | `operationField: 'operation'` (reason from errno fallback) |
| `UsageStoreError` | `operationField: 'operation'`, `reasonField: 'reason'` |
| `UsageMergeError` | `operationField: 'operation'`, `reasonField: 'reason'` |
| `BoundedProcessError` | `reasonField: 'kind'` |
| `CodexQuotaCollectionError`, `ClaudeQuotaCollectionError`, `OpenCodeQuotaCollectionError` | `reasonField: 'reason'` |
| `ProviderQuotaRefreshAborted` | `{}` |
| `SourceControlCommandError` | `reasonField: 'reason'` |
| `ServedRevisionQueryError` | `reasonField: 'reason'` |
| `UsageEngineCommandError` | `reasonField: 'code'` |
| `UsageEngineSoftSourceError` | `reasonField: 'reason'` |
| `UsageEngineFatalConsistencyError` | `{}` |
| `Error`, `TypeError`, `RangeError`, `SyntaxError`, `AggregateError`, `AbortError`, `TimeoutError` | `{}` |
| `SQLiteError` | `reasonField: 'code'` |

Confirm the Bun SQLite error's `name` and `code` with a scratch one-liner
outside the repository before relying on the `SQLiteError` row (for example
open an in-memory database and run invalid SQL, print `error.name` and
`error.code`); if they differ, use what Bun reports. Packet C adds
`SourceControlStartupError` and `UsageEngineStartupError` rows.

**Verify**: `bun test packages/usage-engine-runtime/src/runtime-errors.test.ts` (create) → all pass, constructing the real classes (`LocalHistoryError` from `@ai-usage/local-machine/errors`, `UsageStoreError` via `usageStoreError(...)` with a temp-looking path, `UsageMergeError`, `SourceRunError` wrapping each) and asserting the exact projection, e.g. `SourceRunError(LocalHistoryError{operation:'readLines', path:'/x/y.jsonl', cause: Object.assign(new Error('…'), {code:'ENOENT'})})` → `{ tag: 'LocalHistoryError', operation: 'readLines', code: 'ENOENT' }`, and that neither the path nor any message appears in the serialized result.

**A4. Carry the cause through source runs.**
- `source-control-state.ts:72-75`: the `failed` variant becomes
  `{ readonly _tag: 'failed'; readonly failureKind: 'source-run-error'; readonly cause: SanitizedTaggedError }`
  (type import from `@ai-usage/effect-runtime`).
- `source-control.ts:408`: `onFailure: (error): SourceExecutionCompletion => ({ _tag: 'failed', failureKind: 'source-run-error', cause: projectEngineFailureCause(error) })`.
- `classifySourceRunOutcome` (`:363-372`): the `failed` branch returns
  `{ outcome: 'failure', error: completion.cause, annotations: { failureKind } }`;
  its `Exit.isFailure` branch calls `classifyExit(exit, ENGINE_ERROR_POLICY)`
  where `ENGINE_ERROR_POLICY = { allowedTags: new Set<string>(), causeRules: engineFailureCauseRules }`
  is exported from `runtime-errors.ts`.
- Update the one test literal in `source-control-state.test.ts` that builds a
  `failed` completion.

**A5. Carry the cause through publications.**
- Change `runPublicationJobBody` (`:519-560`) to return
  `type PublicationAttempt = { readonly _tag: 'published'; readonly result: ReportPublicationResult } | { readonly _tag: 'failed'; readonly cause: SanitizedTaggedError }`
  (module-local type). The `Effect.match` at `:533-536` builds it; pass
  `attempt._tag === 'published' ? attempt.result : undefined` to
  `finishPublicationJobTransition` (its signature does not change).
- `classifyPublicationOutcome` maps `failed` to
  `{ outcome: 'failure', error: attempt.cause, annotations: { failureKind: 'publication-failed' } }`
  and uses `ENGINE_ERROR_POLICY` for the `Exit.isFailure` branch.
- Adjust `processPublicationJob` to the new return type.

**A6. Classify every `observe` boundary.** In `live.ts:913-916`, pass
`classify: (exit) => classifyExit(exit, ENGINE_ERROR_POLICY)` to
`runBoundaryEffect`. This covers `engine.command`, `migration`, startup
`publication`, `retention`, `work.branches` and `handoff.cleanup`.

**Verify (A4–A6)**:
`bun test packages/usage-engine-runtime/src/source-control.test.ts packages/usage-engine-runtime/src/source-control-state.test.ts packages/usage-engine-runtime/src/live.test.ts apps/usage-engine/src/engine-events.test.ts` → all pass, with these tests extended or added:
- `source-control.test.ts` "retries failures at normal cadence" (`:719-767`):
  the failed event now has `error: { tag: 'Error' }` (its cause is a plain
  `Error`) and still does not contain `private failure`.
- New, beside it: a `SourceRunError` wrapping a `LocalHistoryError` with a
  private path → `error: { tag: 'LocalHistoryError', operation: 'readLines', code: 'ENOENT' }`, path absent.
- "records a bounded publication failure kind without the port cause"
  (`:1560-1581`): now also `error: { tag: 'Error' }`; still not containing
  `private publication cause`. New: a publication failing with
  `usageStoreError('publishServedReportRevision', '/private/db.sqlite', cause, 'busy')`
  → `error: { tag: 'UsageStoreError', operation: 'publishServedReportRevision', code: 'busy' }`, `/private` absent.
- `live.test.ts` "emits a privacy-safe failed retention boundary"
  (`:1608-1655`): the event has `error: { tag: 'Error' }`, root path absent.
- `engine-events.test.ts` first test: the NDJSON line for the failed run has
  `error.tag === 'Error'` and none of the private strings.

### Done criteria (A)
- [ ] The commands above pass; `bun run typecheck` and `bun run lint` exit 0.
- [ ] `rg -n "onFailure: \(\): SourceExecutionCompletion|onFailure: \(\) => undefined" packages/usage-engine-runtime/src/source-control.ts` → no match.
- [ ] No new `legacy, plan 127` suppression: `git diff bd020477 -- packages apps | rg "legacy, plan 127"` shows only removed lines, if any.

## Packet B — Commands, retention, merges and publication deltas (K10b, K11, SF)

### Steps

**B1. Let `observe` summarize a success.** In `live.ts:908`, add an optional
fourth parameter `summarize?: (value: Value) => Readonly<Record<string, LogValue>>`;
inside the boundary, after the `Effect.tryPromise`, `Effect.tap` an
`annotateWideEvent(summarize(value))` when given (import `annotateWideEvent`
the way `source-control.ts` does). A summarizer that throws must not fail the
operation: wrap its call so a throw yields no annotations.

**B2. `commandId` on `engine.command`.**
- `runtime-command-coordinator.ts:67`: `runCommand: (command, signal, commandId: UsageEngineCommandId) => Promise<...>`; `:270` passes `job.commandId`.
- `runtime-command-executor.ts`: the returned function takes `commandId` and
  calls `observeCommand({ command: command.command, commandId }, operation)`.
- `runtime.ts:223-226`: `observeCommand?: <Result>(input: { readonly command: UsageEngineCommandName; readonly commandId: UsageEngineCommandId }, operation: () => Promise<{ readonly result: Result; readonly annotations?: Readonly<Record<string, LogValue>> }>) => Promise<Result>`.
  The executor's operation returns `{ result: output }`, plus `annotations`
  for `confirm-merge` (B3).
- `live.ts:1134`: `observe('engine.command', async () => await operation(), { command, commandId }, ({ annotations }) => annotations ?? {})`, returning `.result`.

**B3. Merge counters.**
- `runtime.ts:106`: `confirmMerge` returns `Promise<UsageEngineMergeConfirmTrace>` where
  `UsageEngineMergeConfirmTrace` (exported beside the port type) holds the
  fields of design decision 8 as numbers, a boolean and two strings.
- `live.ts:726-746`: keep `runMergeEffect`'s `ManualMergeConfirmResult` and
  map it (rows, `result.*`, `warnings`, `result.fleetChanged`,
  `command.documentDigest`, and `machine.id` through the UUID check of design
  decision 8, as a small pure function `originMachineTrace(id)` in
  `runtime-errors.ts` next to the other projection code). Never `machine.label`.
- `runtime-command-executor.ts:219-226`: keep returning `undefined` as the
  command output (the control-plane contract does not change, ADR 0009); put
  the trace in `annotations` with the field names of design decision 8.
- Update the three fake `confirmMerge` ports in `runtime.test.ts`
  (`:185`, `:988`, `:1097`) and the one in `work-threads.test.ts:81` to the
  new return type.

**B4. Retention counts.**
- `retainRevisions` option type (`live.ts:484`, `:526`) and the default at
  `:1226-1230` return `Promise<RetainServedReportRevisionsResult>` (import the
  type from the usage-store writer entry already used by `live.ts`).
- Publication retention (`:970-982`): summarize as `deletedRevisions`,
  `deletedRows`, `deletedBytes`, `expiredRevisions`.
- Startup retention (`:1163-1176`): keep the three results and summarize as
  `servedRevisionsDeleted`, `servedRowsDeleted`, `servedBytesDeleted`,
  `quotaObservationsDeleted`, `skillObservationsDeleted`.
- Update the two `retainRevisions` fakes in `live.test.ts` (`:223`, `:1630`;
  they reject, so only the type changes).

**B5. Publication delta.**
- `served-report-store.ts:97-101`: add
  `readonly previous: { readonly revision: string; readonly rowCount: number; readonly rowsBytes: number } | null`
  to `PublishServedReportRevisionResult`, filled from the record read at
  `:1299` (`null` when there was none or it failed
  `manifestFromServedRevisionRecord`); every return path of the transaction
  sets it. Read-only: no new write, no schema change.
- `live.ts` publisher (`:1320-1324`): return also `renewed`,
  `rowCount: result.manifest.rowCount`, `rowsBytes: result.manifest.rowsBytes`,
  and `previousRowCount`/`previousRowsBytes` when `previous` is not null.
  Extend `DurableReportPublisher` (`:468-474`) accordingly.
- `source-control.ts:73-77` `ReportPublicationResult`: add the same optional
  fields; `:539-547` annotates design decision 9 (`rowCountDelta = rowCount - previousRowCount`, same for bytes).
- `live.ts:1137` startup `publication`: summarize with the same fields
  (`changed`, `revision`, `rowCount`, `rowsBytes`, `renewed`, deltas).

**Verify**:
`bun test packages/usage-store/src/served-revision.test.ts packages/usage-engine-runtime/src/runtime.test.ts packages/usage-engine-runtime/src/live.test.ts packages/usage-engine-runtime/src/source-control.test.ts apps/usage-engine/src/engine-events.test.ts` → all pass, with:
- `served-revision.test.ts`: first publication → `previous: null`; second
  changed publication → `previous.revision` equals the first revision and its
  `rowCount`; unchanged republish → `previous.revision` equals the current one.
- `engine-events.test.ts` "emits engine lifecycle and command boundaries"
  (`:84-148`): the `engine.command` event has
  `annotations: { command: 'publish', commandId: 'observed-command' }`; the
  publication-phase `retention` event has numeric `deletedRevisions`; the
  startup `publication` event has a numeric `rowCount`.
- `live.test.ts` "owns machine config changes and stale-confirmed merge
  persistence" (`:889`) or a new sibling: a confirmed peer merge yields an
  `engine.command` event (capture sink, as in `:1608-1655`) with
  `mergeInserted` equal to the bundle's new rows, `originMachineId` equal to
  the bundle machine id, and no occurrence of the bundle machine label or of
  the temp root in `JSON.stringify(events)`.
- `runtime-errors.test.ts`: `originMachineTrace` returns `{ originMachineId }`
  for a UUID; for `'/home/operator/.ssh/id_ed25519'`, `'Bearer secret-token'`
  and a 10 KiB string it returns only `{ originMachineIdHash }` (16 hex
  characters) and the serialized result contains none of the input text.
  The live merge test above additionally runs one bundle whose `machine.id`
  is a path and asserts the event has `originMachineIdHash` and no path.
- `source-control.test.ts`: a fake publication port returning
  `rowCount: 5, previousRowCount: 3` → event annotations `rowCountDelta: 2`.

### Done criteria (B)
- [ ] The commands above pass; `bun run typecheck` and `bun run lint` exit 0.
- [ ] `rg -n "Promise<void>" packages/usage-engine-runtime/src/live.ts | rg retainRevisions` → no match.
- [ ] `git diff bd020477 -- packages/usage-engine-control` is empty (the control-plane contract is unchanged).

## Packet C — Startup diagnostics (K12)

### Steps

**C1. Typed policy-load failure.** In `source-control.ts`, add
`export class SourceControlStartupError extends Data.TaggedError('SourceControlStartupError')<{ readonly cause: unknown; readonly reason: 'policy-unreadable' }> {}`
beside `SourceControlCommandError` (`:99-104`). Replace `Effect.orDie` at
`:184` with a mapping of **both** the typed failure and a defect: a malformed
`config.json` throws from `JSON.parse` inside `Effect.gen`
(`local-machine/src/machine-config.ts:570`), which is a defect that
`Effect.mapError` never sees. Target shape:
```ts
const policies = yield* options.policyStore.load.pipe(
  Effect.catchCause((cause) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.fail(new SourceControlStartupError({ cause: Cause.squash(cause), reason: 'policy-unreadable' })),
  ),
);
```
(Interruption stays interruption. Use `Effect.interrupt`, not
`Effect.failCause(cause)`: re-failing the original cause would keep the
policy load's `unknown` error type (`source-control.ts:69`) and the result
would no longer be typed `SourceControlStartupError`. Check the Effect 4 names
`Effect.catchCause`, `Effect.interrupt`, `Cause.hasInterruptsOnly`,
`Cause.squash` against
`node_modules/effect/dist/Effect.d.ts` and `Cause.d.ts`; `classifier.ts`
already uses `Cause.hasInterruptsOnly`.)
Propagate the error type through `createSourceControlRuntime`,
`createSourceControl` (`:780-786`), `sourceControlLayer` (`:822-825`) and the
`Layer.effect` in `live.ts:131-149`. Add the `SourceControlStartupError` row
(`reasonField: 'reason'`) to `engineFailureCauseRules`.

**C2. Name the phase.** In `runtime-errors.ts` add:
```ts
export type UsageEngineStartupPhase =
  | 'writer-lease' | 'store-initialization' | 'config-validation'
  | 'recovery' | 'initial-publication' | 'source-control-start';
export class UsageEngineStartupError extends Error {
  override readonly name = 'UsageEngineStartupError';
  readonly phase: UsageEngineStartupPhase;
  constructor(phase: UsageEngineStartupPhase, options: { readonly cause: unknown }) { ... }
}
```
Message: `Usage engine startup failed during ${phase}.` (no cause text).
Re-export both from `runtime.ts:41-47`. Add a rule row
(`reasonField: 'phase'`, `wrapsCause` not set). In `runtime-lifecycle.ts`
`start` (`:143-160`), wrap each of the six dependency calls **and the
callback that consumes its result** (not the `assertStartupActive` checks) so
a rejection or throw becomes `new UsageEngineStartupError(phase, { cause })`:
`initializeStore` + `onStoreInitialized` → `store-initialization`;
`publishInitialRevision` + `onInitialPublication` → `initial-publication`;
`startSourceControl` + `onSourceStarted` → `source-control-start`. The
callbacks can throw: `onSourceStarted` throws "another instance identity"
(`runtime.ts:439-444`, called at `runtime-lifecycle.ts:155`), which is what
`runtime.test.ts:1291` exercises. `onReady` and `watchSourceChanges` are not
phases. The cleanup `AggregateError` at `:163-168` keeps wrapping the (now
typed) error. A malformed `config.json` therefore surfaces as
`config-validation`, because `validateConfig` reads it first (`live.ts:1203-1216`)
and `Effect.runPromise` rejects with the squashed defect.

**C3. Print phase and reason on stderr.** In `main.ts`:
- `usageEngineStartupFailureKind` finds the first `UsageEngineStartupError`
  and the first `UsageEngineWriterLockContendedError` by walking own `cause`
  and `AggregateError.errors` (at most 4 levels, cycle-safe). Writer-lock
  contention is still `writer-lock-contended`.
- New `usageEngineStartupDiagnostic(error): { kind; phase?: UsageEngineStartupPhase; reason?: string }`.
  `reason` only from: `usageStoreErrorReasonFrom(cause)` (`usage-store/src/errors.ts:28-33`,
  closed list) or a `SourceControlStartupError`'s `reason`. Nothing else.
- The `import.meta.main` block (`:134-141`) writes, still as the second and
  last of the two diagnostic lines,
  `usage-engine startupFailureKind=<kind>[ startupPhase=<phase>][ startupReason=<reason>]`.
  Writer-lock contention is thrown inside `acquireWriterLease`
  (`apps/usage-engine/src/engine-lock.ts`, composed at `main.ts:49`), so its
  line becomes `usage-engine startupFailureKind=writer-lock-contended startupPhase=writer-lease`.
- Update the exact-line assertions this changes (both files are in scope for
  this only): `apps/usage-engine/src/process-child.test.ts:175` (contender
  line), and the `startupFailureKindLine` helper with `expectedRefusal` in
  `apps/usage-engine/src/process-child-stores.test.ts:33-34`, `:285-293`,
  which become `(kind, phase?, reason?)`. Expected values: the newer-schema
  refusal (`:616-626`) → `startup-failure`, `store-initialization`,
  `schema-too-new`; the same-database contender (`:687-697`) →
  `writer-lock-contended`, `writer-lease`; the shared-state-directory
  contender (`:660-672`) → read where its refusal is thrown and assert that
  phase (no phase if it is thrown outside `runtime.start()`). Keep every
  `exitCode`, line count, and `privatePathLeaked: false` expectation unchanged.
- Keep the comment at `:126-127` true: no tag, class name or message reaches
  stderr.

**C4. A disabled file sink says so once.** Add `'directory-unresolved'` to
`FileWideEventWarningKind` (`file-sink.ts:81-88`) with the message
`'No log directory could be resolved; wide events are not written to files.'`.
In `makeProcessWideEventSinkLayer` (`node/index.ts:76-89`), when
`directory === null`, write that warning once through `consoleWriter` with
the same `[wide-event:file]` prefix and `dropped=0 failed=0` counters. The
CLI layer (`makeCliWideEventSinkLayer`) stays silent (ADR 0008: CLI warnings
are silent).

**Verify**:
`bun test apps/usage-engine/src/main.test.ts packages/usage-engine-runtime/src/runtime.test.ts packages/usage-engine-runtime/src/source-control.test.ts packages/usage-engine-runtime/src/live.test.ts apps/usage-engine/src/engine-events.test.ts packages/effect-runtime/src/node/file-sink.test.ts apps/usage-engine/src/process-child.test.ts apps/usage-engine/src/process-child-stores.test.ts` → all pass, with:
- `main.test.ts` (extend `:22-29`): a `UsageEngineStartupError('store-initialization', { cause: usageStoreError('initializeUsageStore', '/home/operator/x.sqlite', new Error('…'), 'schema-too-new') })`
  → `{ kind: 'startup-failure', phase: 'store-initialization', reason: 'schema-too-new' }`;
  the same wrapped in `AggregateError([error, cleanupError])` gives the same
  result; a wrapped `UsageEngineWriterLockContendedError` →
  `writer-lock-contended`, phase `writer-lease`; a wrapped plain `Error` with a
  path → phase only, no reason; no output string contains `/`.
- `runtime.test.ts:1277` and `:1291`: change the assertions to
  `rejects.toMatchObject({ name: 'UsageEngineStartupError', phase: 'config-validation' })`
  (and `'source-control-start'`), and assert `cause.message` keeps the
  original text. The abort tests at `:1377` and `:1383` stay unchanged.
- `source-control.test.ts`: a policy store whose `load` fails →
  `createSourceControl` fails with `SourceControlStartupError`
  (`reason: 'policy-unreadable'`) instead of dying; a second case whose `load`
  is `Effect.die(new SyntaxError('Unexpected token'))` (the malformed-config
  defect) → the same typed error, `cause` a `SyntaxError`; an interrupted
  `load` stays an interruption.
- `live.test.ts` (new, beside "starts lock-first against isolated paths",
  `:1657`): write a malformed `config.json` into the isolated home's ai-usage
  config path → `runtime.start()` rejects with `UsageEngineStartupError`,
  `phase: 'config-validation'`, `cause.name === 'SyntaxError'`, and the
  captured `migration`/startup events contain no path from the temp root.
- `engine-events.test.ts` (or a new test in the same file): a process sink
  layer built with `directory: null` and a capturing `consoleWrite` records
  exactly one `directory-unresolved` line.

### Done criteria (C)
- [ ] The commands above pass; `bun run typecheck` and `bun run lint` exit 0.
- [ ] `rg -n "Effect.orDie" packages/usage-engine-runtime/src/source-control.ts` → no match.

## Packet D — Web events (K40, K39 first half)

### Steps

**D1. Registry check.** In `web-read-runtime-registry.server.ts` add
`readonly hasRuntime: () => boolean` to the registry interface and
implementation (`activeRuntime !== undefined`).

**D2. Web rule table.** In `web-read-observability.server.ts` export
`webFailureCauseRules: FailureCauseRules` and `WEB_ERROR_POLICY` (as A4). Rows:
`UsageStoreError` (operation, reason), `ServedRevisionQueryError` (reason),
`UsageEngineControlError` (`reasonField: 'code'`), `UsageEngineContractError`,
`UsageEngineCommandCompletionError`, `UsageEngineRendezvousError`,
`DelegationEngineConnectionError`, `ReportRpcServiceError`
(`reasonField: 'reason'`), `WorkThreadServiceUnavailableError`,
`BoundedStdoutProcessError`, `ORPCError` (`reasonField: 'code'`), and the
builtins of A3. Verify every key against its class (`name` override or class
name) before writing it.

**D3. One event per procedure call.** Create
`apps/web/src/lib/server/rpc/procedure-observation.server.ts` (new module:
no existing module owns per-procedure observation, and both RPC callers need
it). It exports:
```ts
export const observeRpcProcedure = (
  caller: 'http' | 'in-process',
  dependencies?: { readonly registry?: WebReadObservabilityRuntimeRegistry },
) => async <Output>({ next, path }: { next: () => Promise<Output>; path: readonly string[] }) => Output
```
Behaviour:
- `procedure`: `rpcPolicyForPath('/' + path.join('/'))?.path ?? 'unknown'`;
  `transport`: the policy's `transport` or `'unknown'`; `caller`.
- If `!registry.hasRuntime()`, return `await next()` (design decision 11).
- Otherwise `registry.runEffect(runBoundaryEffect({ boundary: 'web.rpc', annotations, classify }, Effect.tryPromise({ try: next, catch: (cause) => cause })))`.
  `catch: (cause) => cause` keeps the original error identity, so oRPC sees
  exactly what it sees today.
- `classify`: success → `success`; a failure that is an `ORPCError` with
  `defined === true` or `status < 500` → `degraded`, annotations
  `{ rpcErrorCode, status }` (`rpcErrorCode` only if it matches the reason
  pattern) plus `rpcErrorReason` from the error's `data.reason` when it is a
  string matching the reason pattern; any other failure → `failure`,
  `status: 500`; interruption → `classifyExit` default.
- The cause in the error slot: procedures do not let service rejections
  through. They catch them and throw a declared `ORPCError` (for example
  `Unavailable`) built from the contract's error factories
  (`apps/web/src/lib/server/rpc/report.ts:115-130`, used at `:230-242` and the
  other report handlers; same pattern in `session.ts`, `sync.ts`,
  `work-routing.ts`, `delegation.ts`). The interceptor therefore mostly sees a
  `degraded` `ORPCError`. So: for an `ORPCError` whose own `cause` is set,
  `error` = `projectFailureCause(error.cause, webFailureCauseRules)`; otherwise
  `error` = `projectFailureCause(error, webFailureCauseRules)` (tag
  `ORPCError`, reason = its code).
- Carry the cause through the report mapping helper: in `report.ts`
  `throwMappedError` (`:115-130`), pass `cause: error` to the factory (oRPC's
  factories forward `cause` to `new ORPCError`,
  `node_modules/@orpc/server/dist/shared/server.DEBcqOjg.mjs:75-84`, and
  `ORPCError.toJSON` does not serialize it,
  `node_modules/@orpc/client/dist/shared/client.-OEKiKmB.mjs:133-141`, so the
  HTTP body is unchanged). Widen `PublicErrorOptions` with an optional
  `cause?: unknown` if the type requires it. The other routers' direct
  `errors.X({...})` calls are left as they are in this plan: their events carry
  `rpcErrorCode` and `rpcErrorReason` but no projected cause (a stated limit,
  listed under Maintenance notes).
Wire it: `handler.server.ts:41-43` adds
`clientInterceptors: [observeRpcProcedure('http')]` to the `RPCHandler`;
`in-process-client.server.ts:52-60` appends `observeRpcProcedure('in-process')`
after the existing policy interceptor (so a refused procedure emits nothing,
as it never ran: oRPC runs `interceptors[0]` outermost and an appended one
only when the previous calls `next`, `node_modules/@orpc/shared/dist/index.mjs:522-534`). Keep the handler's outer `catch` (`:50-53`) as is: it now
only sees failures outside a procedure (dependency construction). Those
return a 500 to the caller, are rare, and stay without an event in this plan
(listed under Maintenance notes).

**D4. `handleError` in `hooks.server.ts`.** Export
`handleError: HandleServerError` that:
- reproduces SvelteKit's default console behaviour exactly
  (`instance.js:58-81`: validation issues logged; for `kind === 'unknown'`,
  each `stack` of the cause chain, then `String(e)` for a non-Error tail), so
  nothing visible today is lost;
- for `kind === 'unknown'` only, emits one `web.unexpected-error` event when
  `registry.hasRuntime()`: `runBoundaryEffect({ boundary: 'web.unexpected-error', annotations: { routeId: event.route.id ?? 'unmatched', method: event.request.method, status }, classify: () => ({ outcome: 'failure', error: projectFailureCause(error, webFailureCauseRules) }) }, Effect.void)`;
  `event.route.id` is the route pattern (no parameter values); never
  `event.url`;
- returns nothing (keeps SvelteKit's `500`/`'Internal Error'` defaults, so no
  UI changes);
- never throws: the emission is awaited inside `try { } catch { }`.
Put the event-emitting part in `procedure-observation.server.ts` as a second
export (`observeUnexpectedServerError`) so it can be tested without the hook
module, and keep `hooks.server.ts` a thin caller.

**D5. Delete `requestId`.** Remove `readonly requestId?: string;` from
`app.d.ts:6`.

**Verify**:
`bun --filter @ai-usage/design-system build && cd apps/web && bun run dev:prepare && bun test src/lib/server/rpc/procedure-observation.server.test.ts src/lib/server/rpc/handler.server.test.ts src/lib/server/rpc/in-process-client.server.test.ts src/server/web-read-observability.server.test.ts src/lib/server/observability/web-read-lifecycle.server.test.ts` → all pass. The new test file (model the capture sink on `apps/web/src/server/revision-query-runner.server.test.ts:70-90`, and the router stubs on `handler.server.test.ts:24-40`) covers:
- a successful procedure through the HTTP handler and through the in-process
  client → one `web.rpc` event each, `outcome: 'success'`, the right
  `procedure`, `transport`, `caller`;
- a report procedure (for example `report.revisionManifest`) whose service
  rejects with `usageStoreError('readServedRevision', '/private/db.sqlite', new Error('Bearer x'), 'busy')`
  → the HTTP response is byte-identical to today's declared `Unavailable`
  error body; one event with `outcome: 'degraded'`, `rpcErrorCode: 'Unavailable'`,
  and `error: { tag: 'UsageStoreError', operation: 'readServedRevision', code: 'busy' }`
  (the projected cause carried through `throwMappedError`); the serialized
  events contain neither `/private` nor `Bearer`;
- a declared `ORPCError` thrown without a cause (a direct `errors.X(...)` call)
  → `outcome: 'degraded'`, `rpcErrorCode`, `rpcErrorReason` when `data.reason`
  is set, `error: { tag: 'ORPCError', code: <code> }`;
- a procedure handler that itself throws `new Error('/private/path')` (an
  undeclared throw, not a service rejection) → today's 500 response
  unchanged, one event with `outcome: 'failure'`, `status: 500`,
  `error: { tag: 'Error' }`, and no `/private` in the serialized events;
- no registry runtime → the procedure still answers, no event, no throw;
- an in-process call to a mutation procedure (refused by the existing
  interceptor) → no `web.rpc` event;
- `observeUnexpectedServerError` with `kind: 'unknown'` → one
  `web.unexpected-error` event with `routeId`, no URL, no message; with
  `kind: 'framework'` → none; a throwing sink → the function still resolves.

### Done criteria (D)
- [ ] The commands above pass; `bun run typecheck`, `bun run lint` and
      `bun run check` exit 0.
- [ ] `rg -n "requestId" apps/web/src/app.d.ts` → no match.
- [ ] `bun run test:e2e` passes (the e2e runtime uses a silent sink, so it
      proves only that the interceptors change no response; run it because
      every RPC call now passes through them). The e2e stack uses fixed ports
      shared by all worktrees: do not run two e2e suites at once.
- [ ] `git diff bd020477 -- packages/web-contract` is empty (no contract
      change, ADR 0076).

## Packet E — Record the decision and make the logs usable

### Steps

**E1. Amend ADR 0014.** Add a dated section `### <execution date> amendment (plan 131)`
after the 2026-11-18 amendment, and update the "Current statement" bullets
**Errors**, **Boundaries** and **Delivery**:
- failure causes: application-owned `FailureCauseRules`, the three patterns
  of design decision 3, `operation` in the error slot, no message ever
  projected; projected (never raw) causes may live in control state;
- the engine `observe` boundaries and `source.run`/`publication` classify
  through the engine rules; `engine.command` carries `commandId` and, for a
  confirmed merge, the counters of design decision 8 (a diagnostic trace, not
  an audit log: D1);
- Web boundaries add `web.rpc` (one per procedure call, both callers) and
  `web.unexpected-error`; browser errors are not in the event log (D2 = A) or
  are, via `web.client-error` (D2 = B);
- a missing log directory still never fails the product, and Engine/Web now
  print one `directory-unresolved` console warning.
Do not create a new ADR number (this amends an accepted decision, as the
2026-11-18 amendment did). Update `docs/adr/README.md` only if its index
lists amendment dates.

**E2. `docs/architecture.md` "Wide-event observability" (`:675-704`).**
Add a short paragraph on the cause vocabulary and a "Reading the logs"
subsection with three `jq` recipes over `logs/wide-events-*.ndjson` (or
`$AI_USAGE_LOG_DIR`), for example:
```sh
jq -c 'select(.outcome != "success") | {emittedAt, boundary, outcome, error, sourceId: .annotations.sourceId, failureKind: .annotations.failureKind}' logs/wide-events-*.ndjson
jq -c 'select(.boundary == "engine.command") | {emittedAt, commandId: .annotations.commandId, command: .annotations.command, outcome, error}' logs/wide-events-*.ndjson
jq -c 'select(.boundary == "publication") | {emittedAt, revision: .annotations.revision, rowCount: .annotations.rowCount, rowCountDelta: .annotations.rowCountDelta}' logs/wide-events-*.ndjson
```
Run each recipe against an NDJSON file produced by a disposable test run (for
example the log directory of `engine-events.test.ts` copied before cleanup,
or a temp `AI_USAGE_LOG_DIR` with `bun run demo`) and confirm valid output;
never against the operator's real `logs/`.

**E3.** If `packages/effect-runtime/README.md` documents the tagged-error
policy, add `causeRules`/`projectFailureCause` there in two sentences.

**Verify**: `rg -n "plan 131" docs/adr/0014-effect-runtime-package-for-wide-events.md` → at least one match; `rg -n "jq -c" docs/architecture.md` → three matches; `git diff --stat bd020477 -- docs` lists only the files above; `bun run check` exits 0.

## Packet F — Browser error reporting (only if D2 = B)

Not specified step by step: if the operator chooses D2 = B, write it as a
follow-up in this branch with these constraints, or stop and ask for a plan.
A new `rpcProcedure` mutation in `packages/web-contract` (strict Valibot
input: `routeId` ≤ 256 chars matching the route-id grammar, `kind`, `name`
from a fixed list, `status`); its request policy is derived from the
contract (since #80) and `request-policy.frozen.ts` needs its hand edit;
CSRF required; the server emits `web.client-error` through the web rules;
`apps/web/src/hooks.client.ts` sends it fire-and-forget, never throws, and
rate-limits to a few reports per minute per page. Tests: contract test,
request-policy test, a handler test, and one Playwright assertion in the
existing stack (ADR 0006) with axe unaffected.

## Test plan (summary)

- New files: `packages/effect-runtime/src/classifier.test.ts`,
  `packages/usage-engine-runtime/src/runtime-errors.test.ts`,
  `apps/web/src/lib/server/rpc/procedure-observation.server.test.ts`.
- Extended: `sanitize.test.ts`, `node/console-sink.test.ts`,
  `node/file-sink.test.ts` or `engine-events.test.ts`, `source-control.test.ts`,
  `source-control-state.test.ts`, `live.test.ts`, `runtime.test.ts`,
  `served-revision.test.ts`, `main.test.ts`, `engine-events.test.ts`.
- Every privacy test asserts on the serialized event (`JSON.stringify` or the
  NDJSON line) that a planted path, credential-shaped string and message are
  absent, and that the expected tag/operation/reason are present. Assert
  through the capture sink, the store or the HTTP handler; never by reading a
  source file. No `.only`/`.skip`.
- Final: `bun run verify` → exit 0; `bun run test:e2e` → exit 0.

## Done criteria (whole plan)

- [ ] Packets A–E done criteria all hold (F only if D2 = B).
- [ ] `bun run verify` exits 0.
- [ ] `bun run test:e2e` exits 0.
- [ ] `git status --porcelain` lists only files from the Scope section.
- [ ] `git diff bd020477 -- packages/usage-store/src/migration.ts` is empty (no schema change).
- [ ] `plans/README.md` status row for 131 updated (unless the orchestrator maintains it).

## STOP conditions

Stop and report (do not improvise) if:

- A projection test shows any path, SQL text, prompt text, error message or
  credential-shaped value in a serialized event, and the fix would require
  reading a free-text field. Never widen a pattern or read `message` to make
  a test pass.
- A cause you need for a useful reason is only available as free text (for
  example a collector that throws `new Error('…')` with the reason in the
  message). Record it; do not parse messages. Converting it to a tagged error
  belongs to the collector's owning plan (130 or 145).
- Changing `observeCommand` or `runCommand` signatures would require a change
  in `packages/usage-engine-control` or `packages/web-contract`.
- `PublishServedReportRevisionResult.previous` cannot be filled without a new
  query outside the existing transaction, or plan 133 has changed the renewal
  path so the current record is no longer read there.
- The oRPC interceptor changes any HTTP response body or status in
  `handler.server.test.ts` or the e2e suite.
- Wrapping startup phases changes a process exit code, the number of
  diagnostic lines, or the kind (`startup-failure` / `writer-lock-contended`)
  in `process*.test.ts`. The added `startupPhase=`/`startupReason=` suffixes of
  C3 are expected and are not a STOP.
- A verification command fails twice after one reasonable fix attempt.
- The fix appears to require touching an out-of-scope file.

## Findings re-checked and dropped

- **`commandId` on manually triggered `source.run` events** (audit "to do"
  list): dropped. Jobs coalesce — admission refuses a source already queued
  or running (`packages/usage-engine-runtime/src/source-control.ts:441-444`) —
  so a `commandId` on the run would be wrong for every coalesced command.
  `engine.command` carries the id (design decision 7).
- **"A failed publication event carries `undefined`"** (K01 wording):
  corrected. The event carries `failureKind: 'publication-failed'`
  (`source-control.ts:508-517`, tested at `source-control.test.ts:1560-1581`);
  only the cause is dropped (`:535`). The fix (Packet A) is unchanged.
- **"Unexpected server errors leave nothing"** (K40 wording): corrected.
  SvelteKit's default hook prints them to the console
  (`node_modules/@sveltejs/kit/src/runtime/server/instance.js:58-81`); they
  are missing from the event log only. Packet D keeps the console output.
- **"Unreadable source policy kills startup"** (K12): partly holds. The same
  home config is read one phase earlier by `validateConfig`
  (`live.ts:1203-1216` → `machine-config.ts:604-611`), so an unreadable
  config already fails there; the `orDie` path is a race or a defect. Packet C
  still types it, the defect included (C1), and C2 names the phase in both
  cases (`config-validation` for the common malformed-file case).

## Maintenance notes

- A new engine error class must get a row in `engineFailureCauseRules` (and a
  `runtime-errors.test.ts` case); otherwise it projects to `unclassified`,
  which is visible, not silent. Same for the web table.
- Reviewers: check every rule row's `operationField`/`reasonField` points to
  a code-owned union or constant, never to a field that can hold a path
  (`LocalHistoryError.path`, `.sql`, any `message`).
- Order with plan 132 is fixed: this plan lands first, then 132. Packet A5
  defines the module-local `PublicationAttempt` union in
  `runPublicationJobBody`; plan 132's packet A6 builds on it and returns
  `{ attempt: PublicationAttempt, finish }`. Keep the union's two variants and
  their names stable so that rebase is mechanical. Plan 132 also adds
  retry/backoff fields to the publication event; they sit beside the delta
  fields of design decision 9.
- Plan 145 (engine seams) should keep `ENGINE_ERROR_POLICY` as the single
  classifier for engine boundaries when it reshapes `observe` and the command
  executor.
- Plan 148 (Effect Schema) does not affect this projection: it reads own
  properties of error objects, not decoded payloads.
- Stated limit of Packet D: only `report.ts`'s `throwMappedError` carries the
  service error as the `ORPCError` cause. Direct `errors.X({...})` calls in
  `session.ts`, `sync.ts`, `work-routing.ts` and `delegation.ts` give
  `web.rpc` events with `rpcErrorCode`/`rpcErrorReason` but no projected
  cause; adding `cause: error` at those sites is a mechanical follow-up.
- Deferred, not requested: showing the projected cause in the Sources page
  (it would cross the control plane as a new field, ADR 0009); failures in
  `createWebRpcRouterDependencies` before any procedure runs still return a
  500 without an event (the handler's `catch` at `handler.server.ts:50-53`);
  sink health while the engine runs (no API exposes it today).
- If D1 = B is chosen later, the durable merge record reuses the trace field
  names of design decision 8 so logs and table agree.
