# Plan 148: Validate Every Boundary With Effect Schema

> **Executor instructions**: This plan is a program of six phases. Each phase
> is split into packets; every packet is mergeable alone and leaves the
> repository green. Execute one packet per branch, in the order of "Packet
> status" unless the dependency notes allow parallel work. Run every
> verification command and confirm the expected result before moving on. If a
> STOP condition occurs, stop and report; do not improvise. When a packet is
> done, update this plan's status row in `plans/README.md`, unless a reviewer
> dispatched you and told you they maintain the index.
>
> **Drift check (run first, every packet)**:
> `git diff --stat bd020477..HEAD -- packages/usage-engine-control packages/web-contract packages/report-core packages/skills/src packages/usage-store/src packages/local-machine/src/machine-config.ts packages/local-collectors/src/github-pull-requests.ts packages/local-collectors/src/github-pull-request-discovery.ts packages/local-collectors/src/jira-issues.ts packages/local-collectors/src/jira-issue-discovery.ts apps/web/src/lib/rpc apps/web/src/lib/server/rpc apps/web/src/lib/features/sync apps/web/src/lib/features/report/project-group-control.ts apps/web/src/server/session-vcs.server.ts apps/web/e2e/work-lenses.spec.ts apps/web/e2e/work-pagination.spec.ts apps/web/bundle tools/package-boundary-reviewed-rules.ts tools/check-package-boundaries.test.ts biome.json docs/public-package-interfaces.md docs/adr`
> Re-locate every cited symbol by name before changing it. A changed file is
> not a STOP by itself; a symbol or behaviour that no longer matches the
> "Current state" excerpts is.

## Status

- **Priority**: P2
- **Effort**: L overall (phase 0: S; A: M; B: L; C: L; D: M; E: M–L)
- **Risk**: MED (phases 0–D are like-for-like translations behind tests written first); HIGH for phase E (stored facts: a guard that is stricter than today hides history)
- **Depends on**: phase E needs plan 133 (JSON column decoder seam and frozen corpus of persisted payloads) and plan 142 packet "frozen identities"; packet D3 runs after plan 135 packet C (135 keeps the perf route guard and the private e2e override pin; D3 owns consolidating the `AI_USAGE_PERF` parsers); phases B and C start after plan 147 has merged (it replaces the hand-moved bundle ceiling, an arbitrary number that is not a criterion for this migration); A1 coordinates with plan 144 packets B (reverse export check) and D (report-core import rule, purity sentence). Plan 149 depends on this plan's phase A.
- **Category**: migration
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477); operator decision of 2026-12-03: "everything in Effect", and validate what is not validated today

## Why this matters

Validation is spread over three vocabularies: ~68 control-plane hand parsers
with 77 hand exact-key checks, valibot in the oRPC contract and web app, zod in
the MCP tools (plan 149); report-core adds ~206 hand `parse*` and 138 guards.
Each re-invents exact keys, byte bounds and error mapping, and some boundaries
are not validated (persisted `row_json` cast to `SessionPresentationRow`, four
envelope-only oRPC outputs, half-checked JSON columns). One library with one
set of parse options closes the gaps and gives every boundary the same failure
behaviour. The risk sits in three places this plan fences: Effect's defaults
differ from today's, browser bundles gain Effect, and stored rows must never be
validated more strictly than today.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
|---|---|---|---|
| K29 | Three validation vocabularies (hand parsers, valibot, zod), no Effect Schema | whole plan (zod: plan 149) | re-read; confirmed: `git grep -l "from 'valibot'"` lists 37 files, zod is imported only by `packages/mcp-adapter/src/{index,delegation}.ts`, no `effect` import in report-core, skills, web-contract, usage-engine-control, mcp-adapter |
| ES-01 | Inventory: valibot contract (238 `strictObject`, 0 loose objects), 59 `parse*` in `contracts.ts`, report-core parsers in 40 of 62 source files | phases A–C | re-read; confirmed counts with the inventory commands below |
| ES-02 | Persisted `row_json` cast without a check (`focused-report-query-sqlite.ts:187`, `:1380`, `session-query-sqlite.ts:540`) | D2 | re-read; confirmed |
| ES-03 | Half-checked JSON columns: `support_json` (object check then cast, `focused-report-query-sqlite.ts:94-98`), `qualification_json` (version and id only, `delegation-store.ts:1092-1100`) | D2 (`support_json`), E2 (`qualification_json`) | re-read; confirmed |
| ES-04 | 119 `.all()/.get() as T` and 27 `executeAll/Get<T>` in the store, 25 typed reads in harness readers | Operator decision 1 | re-read; confirmed counts (single-line pattern) |
| ES-05 | Four oRPC outputs validate the envelope only (`packages/web-contract/src/session.ts:73-106`) | D1 | re-read; confirmed; no ADR or plan records why |
| ES-06 | Environment read in many places without one parser | D3 (narrowed, see "Findings re-checked") | re-read; path variables are already validated, see dropped list |
| ES-07 | Client bundle cost of Effect Schema unknown | phase 0 | not measured; this plan measures it, for information |
| ES-08 | oRPC accepts any Standard Schema; Effect exposes `Schema.toStandardSchemaV1` | phase 0, B | re-read `node_modules/@orpc/contract/dist/shared/contract.TuRtB1Ca.d.mts:5-6` (`AnySchema = StandardSchemaV1<any, any>`) and `node_modules/effect/dist/Schema.d.ts:1091` |
| ES-09 | Effect defaults differ: unknown keys stripped, first error only | design decisions 2–4 | re-read `node_modules/effect/dist/SchemaAST.d.ts:399-447`; also found: `Struct({})` accepts any non-nullish value even in strict mode, and `toStandardSchemaV1` mutates its argument (first call wins) |
| ES-10 | Stored rows are guarded, not decoded; a decoder that rebuilds the object changes what is hashed | phase E, design decision 6 | re-read `packages/report-core/src/merge-bundle.ts:196-227`; corrected: `Schema.is` is NOT a safe replacement (it ignores excess keys) |
| ES-11 | Closed error vocabularies (`'invalid-contract' \| 'protocol-mismatch'`, rendezvous reasons, report-core validation error classes) | A, C, design decision 5 | re-read `contracts.ts:133`, `rendezvous.ts:52`, `client.ts:103,258,332` |
| ES-12 | Three dependency-free packages gain `effect`; boundary allow-list names valibot | A, B5 | re-read `tools/package-boundary-reviewed-rules.ts:180,201`, `packages/web-contract/README.md:4`, `docs/public-package-interfaces.md:76` |
| ES-13 | Tests pin literal error messages | design decision 7 | re-read; `toThrow('…')` literal counts: report-core 94, apps/web 94, usage-engine-control 80, skills 18, local-machine 15, usage-store 8, web-contract 4 |
| ES-14 | valibot was chosen by default, no ADR (`plans/068-migrate-web-to-sveltekit-orpc.md:95`) | phase 0 (new ADR) | re-read; confirmed |
| ES-15 | What should not move: harness extractors, skills front matter, `isJsonWireValue`, MCP tool shapes | Scope "Out of scope" | re-read; MCP is plan 149 |

## Packet status

| Phase | Packet | What | Status |
|---|---|---|---|
| 0 | 0 | Spike and measurement (thrown away), ADR | TODO |
| A | A1 | Shared boundary helper in report-core; `effect` dependency; import rules | TODO |
| A | A2 | Control plane: acceptance corpus written first, then `rendezvous.ts` | TODO |
| A | A3 | Control plane: `contracts.ts` commands and requests | TODO |
| A | A4 | Control plane: `contracts.ts` outputs, completion, status, events, errors | TODO |
| B | B0 | web-contract tests go through the Standard Schema seam (still valibot) | TODO |
| B | B1 | Effect twins of the shared contract conventions and error map | TODO |
| B | B2–B4 | Contract families in three groups (table in phase B) | TODO |
| B | B5 | Remove valibot from the workspace | TODO |
| C | C1–C6 | report-core wire vocabularies, one family per packet | TODO |
| D | D1 | Server-side structure of the four session query outputs | TODO |
| D | D2 | Served-revision JSON (`row_json`, `support_json`) | TODO |
| D | D3 | Environment values that are parsed but not validated | TODO |
| D | D4 | Foreign tool outputs (`gh`, `acli`) with foreign parse options | Executed on 2026-12-06 on `refactor/effect-schema-foreign-tool-outputs` (wave pull request not yet opened), on top of `e9918dcd`: commits `fb896ede`, `22b9a7d4`, `eca06c3f`, `5d085248`, `3d442ca1`, `6e22be09` and `79769747`, with main merged in by `f55de6d5`: corpus recorded first and unedited; `gh` and `acli` parsers with `decodeForeign`; the session VCS `gh pr list --json number,url` parser with `decodeOwned`, since the resolver requests exactly these two fields and the hand parser refused any other key |
| E | E1 | Stored usage rows (merge-row guard) on the plan 133 seam | TODO |
| E | E2 | Other stored facts, one table family per commit | TODO |
| E | E3 | Merge bundles, snapshots, machine config | TODO |

**Order and parallelism.** 0 → A1 → A2 → A3 → A4 → B0 → B1 → (B2, B3, B4 in
any order, one at a time: they share `apps/web/src/lib/server/rpc/router.ts`
tests and the bundle measurement) → B5 → C1…C6 (one at a time, in the order
given) → D1, D2 (after C2). D3 and D4 depend only on A1 and may run in parallel
with B or C. E1 → E2 → E3 after C and after plans 133 and 142 have landed.
Branch for each packet: `refactor/effect-schema-<packet-slug>` (for example
`refactor/effect-schema-control-commands`).

## Current state

### Vocabularies today

- `packages/usage-engine-control/src/contracts.ts` (2,439 lines, top line
  `// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127`,
  three `noExcessiveCognitiveComplexity: legacy, plan 127` suppressions at
  `:533`, `:740`, `:2006`). Hand helpers `:144-189` (`fail`, `hasExactKeys`,
  `hasOnlyKeys`, `isOneOf`, `assertSerializedBound`, `isBoundedString`; byte
  bounds are UTF-8). Closed vocabulary `:133`:
  `UsageEngineContractErrorReason = 'invalid-contract' | 'protocol-mismatch'`.
  Envelopes check the version **last**: `parseUsageEngineStatus`
  (`:2214-2289`) checks keys and fields, then
  `parseUsageEngineProtocolVersion(value.protocolVersion)` (`:2276`). Nested
  fields go to report-core parsers (`parseSourceControlSnapshot`,
  `parseServedRevision`, `parseMergePreviewProof`, …; imports `:1-60`).
  Messages never reach the wire: `client.ts:98-107` maps every contract failure
  to `stableUsageEngineErrorMessages`, and the engine answers a fixed
  `'Usage engine command is invalid.'` (`apps/usage-engine/src/control-server.ts:374-378`).
- `rendezvous.ts` (277 lines): reasons `'invalid-rendezvous' |
  'protocol-mismatch' | 'target-mismatch'` (`:52`); `parseRendezvousDocument`
  (`:97-115`) checks keys, port, then version; returns `Object.freeze({...})`.
- **The control package is not server-only**: the sync page imports two output
  parsers statically (`apps/web/src/lib/features/sync/manual-transfer-client.ts:7-12`),
  and `apps/web/src/lib/features/report/project-group-control.ts:29` imports
  `parseUsageEngineProjectGroupReferenceCommand` through `import()`.
- `packages/web-contract/src/*.ts`: valibot 1.5.0, 12 source files, 238
  `strictObject`, shims that wrap report-core hand parsers
  (`session.ts:19-32` `parserSchema`, also in `control.ts:14`; `work-threads.ts:56-66`
  `frozenSchema`), one trim transform (`skills.ts:63-68`), UTF-8 `maxBytes`
  (`skills.ts:61-62`). Shared conventions (`schema-conventions.ts`):
  `isJsonWireValue` (rejects accessors, class instances, cycles; `:21-68`),
  `jsonWireValueSchema`, `emptyInputSchema = strictObject({})`,
  `publicMessageSchema`, `publicReasonSchema`. Error map: `errors.ts`
  (`publicErrorMap`, every family's `data` is `publicErrorDataSchema`).
  Envelope-only outputs (`session.ts:73-106`): `data` is
  `custom<Output>(isJsonWireValue)`; the browser parses the structure in
  `apps/web/src/lib/rpc/session-client.ts:56-90`.
- valibot outside the contract: six server modules in
  `apps/web/src/lib/server/rpc/` (packets B2–B4), two browser clients
  (`delegation-client.ts:28`, and `work-attention-client.ts:33`, a 783-line
  browser mirror of the `work.attention` envelope), four tests (packet B5).
- Report-core has no dependencies. The UI branches on its error classes, e.g.
  `SessionQueryValidationError` (`apps/web/src/lib/features/shell/prefetch-errors.ts:38`)
  and `SessionDetailValidationError` (`features/sessions/session-analysis-error.ts:6`).
- Stored rows: `isSerializedMergeRow` (`merge-bundle.ts:196-227`) checks the
  closed key set, recomputes identity, and compares `contentHash` with
  `usageContentHash(content)` over every other key. Nine skip-and-count call
  sites: `local-rows.ts:521,538,658,670`, `report-rows.ts:142`,
  `enrichment.ts:135,202`, `machine-fleet-order.ts:30`, `migration.ts:760`.

### Effect 4.0.5 facts (from the installed package, not from memory)

Read `node_modules/effect/CLAUDE.md` and
`node_modules/effect/ai-docs/src/01_effect/02_schema/10_schema-basics.ts`
before writing a schema. Effect 4 is not Effect 3: there is no `@effect/schema`
package, no `ParseError`; failures are `SchemaError { issue }`
(`dist/Schema.d.ts:984`).

| Fact | Where |
|---|---|
| `ParseOptions.errors` defaults to `"first"`; `onExcessProperty` defaults to `"ignore"` (strips unknown keys); "schema annotations do not override them"; key order is not preserved | `dist/SchemaAST.d.ts:388-447` |
| `Schema.Struct({})` (no fields, no index signature) is compiled as "not nullish": it accepts `{ extra: 1 }`, arrays and strings even with `onExcessProperty: "error"` | `dist/SchemaAST.js:1466-1471` |
| `toStandardSchemaV1(self, { parseOptions })` defaults `errors` to `"all"` but leaves `onExcessProperty` at `"ignore"` unless passed; it **assigns `~standard` onto `self`** and, if `self` already has a `validate`, returns it unchanged: the first call's options win silently | `dist/internal/schema/standardSchema.js:20-61`, declaration `dist/Schema.d.ts:1091` |
| `Schema.is(schema)` takes no options and runs with the default options (excess keys ignored) | `dist/SchemaParser.d.ts:98`, `dist/SchemaParser.js:138-158`, `dist/SchemaAST.js:352` (`defaultParseOptions = {}`) |
| Sync decoders: `decodeUnknownExit` `:1274`, `decodeUnknownResult` `:1392`, `decodeUnknownSync` `:1519`; Effect decoder `decodeUnknownEffect` `:1219` | `dist/Schema.d.ts` |
| `toType` `:2124`, `Struct` `:3016`, `Record` `:3338`, `Union` `:4130`, `Literals` `:4171`, `NullOr` `:4193`, `optionalKey` (absent only) `:1964`, `optional` (absent or `undefined`) `:2026`, `Never` `:2471`, `brand` `:4381`, `declare` `:415`, `declareConstructor` `:371`, `decodeTo` `:4657`, `decode` `:4705`, `makeFilter` `:5485` (`FilterOutput` `:5534`, `FilterIssue` `:5506`), `isMaxLength` `:6470`, `isPattern` `:5584`, `Int` `:6148`, `Finite` `:5874` | `dist/Schema.d.ts` |
| Issue formatters: `makeFormatterStandardSchemaV1` (`{ issues: [{ message, path }] }`), `makeFormatterDefault`; inputs appear in messages only when `reportInput: true` | `dist/SchemaIssue.d.ts:784,828`, `dist/SchemaAST.d.ts:406,503` |
| `SchemaIssue.InvalidValue(annotations?, input?, options?)`, annotation `message` | `dist/SchemaIssue.d.ts:489`, `dist/Schema.d.ts:12723-12732` |
| `Exit` values are `Effect` values (`Exit.Proto extends Effect.Effect`) | `dist/Exit.d.ts:84` |
| Subpath imports resolve through `"./*": "./dist/*.js"` (`effect/Schema`, `effect/SchemaIssue`, `effect/SchemaAST`, `effect/Exit`, `effect/Result`) | `node_modules/effect/package.json` `exports` |

### Decisions this plan must stay consistent with

- ADR 0076 (`docs/adr/0076-browser-boundary-orpc-contract-and-tanstack-query.md`):
  "Browser code imports only contract values, runtime schemas, closed public
  errors and its client adapter." and "Every procedure validates input and
  output at runtime. Public errors are a closed, sanitized set". It names no
  library; the new ADR amends it only to record Standard Schema through Effect.
- ADR 0020 (bundle guard) belongs to plan 147; this plan only records cost.
- ADR 0075 rule 3 (`docs/adr/0075-local-store-schema-evolution.md`): "Reads
  only widen. Persisted facts are re-validated when read … a row that fails is
  counted in `skipped`, never silently dropped. A persisted shape, vocabulary or
  bound may therefore only widen." and its last paragraph: served report
  revisions carry their own `projection_schema_version`, checked on every read.
- ADR 0009: only the engine opens the store read-write; no mode changes here.
- `docs/public-package-interfaces.md:76`: "`report-core` is pure: no
  filesystem, SQLite, Effect runtime, browser, or app state." Phase A amends it
  to allow validation-only Effect modules.

## Design decisions (binding on the executor)

1. **One helper module owns decoding policy**: `packages/report-core/src/schema-boundary.ts`,
   exported as `@ai-usage/report-core/schema-boundary`. Report-core is the
   lowest package every consumer (control plane, contract, browser, store)
   already depends on; no existing module owns parse options or issue mapping.
   Exception: skills may import no workspace package and keeps a local copy
   (packet C6). It imports only `effect/Schema`, `effect/SchemaIssue`, `effect/SchemaAST`
   (types), `effect/Exit` and `effect/Result`. Target shape (names are binding,
   bodies are yours):

   ```ts
   /** Formats this repository owns: unknown keys rejected, every issue collected. */
   export const ownedFormat = { errors: 'all', onExcessProperty: 'error' } as const satisfies SchemaAST.ParseOptions;
   /** Formats another tool owns (gh, acli): extra keys are expected drift. */
   export const foreignFormat = { errors: 'all', onExcessProperty: 'ignore' } as const satisfies SchemaAST.ParseOptions;
   export interface BoundaryIssue { readonly path: string; readonly message: string }
   export const boundaryIssues: (issue: SchemaIssue.Issue) => readonly BoundaryIssue[];   // via makeFormatterStandardSchemaV1; path joined with '.', '' for the root
   export const decodeOwned: <S>(schema: S) => (input: unknown) => Result<S['Type'], readonly BoundaryIssue[]>;
   export const decodeForeign: <S>(schema: S) => (input: unknown) => Result<S['Type'], readonly BoundaryIssue[]>;
   export const contractSchema: <S>(schema: S) => StandardSchemaV1<…> & S;  // the ONLY caller of Schema.toStandardSchemaV1, with { parseOptions: ownedFormat }
   export const storedGuard: <S>(schema: S) => (input: unknown) => input is S['Type'];  // see decision 6
   export const utf8MaxBytes: (maximum: number) => SchemaAST.Filter<string>;
   export const EmptyObject;          // Schema.Record(Schema.String, Schema.Never): accepts {} only
   export const handParser: <T>(parse: (input: unknown) => T, message: string) => Schema<T>; // temporary bridge, see decision 9
   ```

   Use the generic constraints the matching Effect functions declare
   (`Schema.ConstraintDecoder<unknown>` for the sync decoders). Never pass
   `reportInput: true` anywhere (formatted messages would carry input values,
   which may be paths or prompt text).
2. **Strict objects everywhere we own the format.** Every decode of a format
   this repository owns goes through `decodeOwned` or `contractSchema`. No call
   site passes its own `ParseOptions`. Exception: a persisted-config reader
   that drops unknown keys today (Skills config, C6; machine config, E3) keeps
   that tolerance with `decodeForeign`. Never build an "empty object" with
   `Schema.Struct({})`; use `EmptyObject` and test it rejects `{ a: 1 }`, `[]`,
   `'x'` and `null`.
3. **All-errors mode** is part of `ownedFormat`; a parser that today stops at
   the first failure may now report several issues. Only the first issue's path
   may be used where a single reason is expected.
4. **Version before structure.** For every versioned envelope (control-plane
   payloads with `protocolVersion`, the rendezvous document, merge bundles and
   snapshots with `version`/schema version, skills config documents), first
   read only the version field with a loose decode
   (`Schema.Struct({ <versionKey>: Schema.Unknown })` under `foreignFormat`),
   map a mismatch to the closed reason (`protocol-mismatch` / the existing
   unsupported-version error), then decode the structure strictly. This
   changes one outcome on purpose: a payload with a wrong version **and** an
   invalid structure now reports the version mismatch instead of
   `invalid-contract`. Each phase adds a test for that combination. Only a
   present, unequal version maps to the mismatch reason; a non-object input or
   a missing version field keeps today's structural reason (`invalid-contract`,
   `invalid-rendezvous`, …; today the key check fails first,
   `rendezvous.ts:101-103`), so the corpus case "key removed: protocolVersion"
   must not change.
5. **Closed error vocabularies stay closed.** `SchemaError` never leaves a
   package's public function. Each exported `parse*`/`is*` keeps its name,
   signature, thrown class, `name` and `reason` union; only its body changes.
   `UsageEngineContractError` and `UsageEngineRendezvousError` gain an optional
   last constructor argument `issues: readonly BoundaryIssue[] = []`
   (`readonly issues`) so tests can assert paths. Report-core error classes
   (`SessionQueryValidationError`, …) stay as they are.
6. **Stored rows: guard, never transform, widen only.** A stored-fact guard is
   `storedGuard(schema)`: it runs `Schema.decodeUnknownExit(Schema.toType(schema), { onExcessProperty: 'error' })`
   and returns only whether it succeeded; the caller keeps and hashes **the
   original object**, never the decoded value. Do not use `Schema.is` (it
   ignores excess keys, so it would accept rows `isSerializedMergeRow` rejects
   today). A stored-fact schema may accept exactly what the hand guard accepts
   today, or more; never less. Failure policy (skip-and-count, null, throw) is
   unchanged per table, and lives in plan 133's decoder seam, not in the schema.
7. **Message pins.** Converted parsers build their message as
   `<existing label>: <path> <message>` from the first `BoundaryIssue`, bounded
   to 512 characters. Tests that pin a literal message are rewritten to assert
   the class, `reason` and the first issue path (or the existing label prefix),
   never Effect's own wording. Exception: a message that reaches a user surface
   keeps its exact text. Find those with
   `git grep -n "\.message" -- apps/web/src/lib/features apps/cli/src` before
   changing a parser's message, and list them in the commit body.
8. **Like-for-like outputs.** For accepted input, a converted parser returns a
   value deep-equal to the hand parser's output, including normalisation
   (`parseCanonicalInstant`, trims) and freezing (`Object.freeze` in
   `rendezvous.ts:107`). Key order may differ (Effect does not preserve it).
   Known dependency: `canonicalQueryScope` (`report-core/src/session-query.ts:609-626`)
   stringifies the parsed `range` and `sort` objects as they come, and that
   text feeds `sessionQueryFingerprint` and its cursors; C2 handles it (see
   there). Any other `JSON.stringify` of a decoded value that feeds a hash,
   fingerprint or cursor must be found (`git grep -n "JSON.stringify" --` the
   packet's files) and pinned the same way. Where a hand type exists, derive it from the schema
   (`type X = typeof XSchema.Type`) only if every consumer still type-checks
   unchanged; a consumer that needs a type change is a STOP. Replace the local
   `Branded` type (`contracts.ts:66`) with `Schema.brand`.
9. **Bridges are temporary.** Until a report-core parser is converted (phase C),
   a schema that needs it uses `handParser(parse, message)`: a
   `Schema.declareConstructor` whose `run` returns `Exit.succeed(parse(u))` or
   `Exit.fail(new SchemaIssue.InvalidValue({ message }))` (no input argument).
   Inside the control plane's own parse functions, prefer the simpler form:
   decode the envelope with the nested field as `Schema.Unknown`, then call the
   report-core parser on it, as the code does today. After phase C only
   phase-E parsers are still bridged; every `handParser` use, and the helper
   itself, is deleted at the end of phase E (done criterion).
10. **Import rules.** Report-core, web-contract, skills and usage-engine-control
    import Effect only through the subpaths listed in decision 1 plus
    `effect/SchemaGetter` and `effect/SchemaTransformation` (transforms such
    as trim) — the seven "validation subpaths" (never the `'effect'` barrel,
    never `Effect`, `Layer`, `Context` or runtime modules).
    Enforce it in Biome `noRestrictedImports` with `paths` (exact specifiers:
    `effect`, `effect/Effect`, `effect/Layer`, `effect/Context`,
    `effect/ManagedRuntime`). Overrides replace rather than merge these
    options (the report-core override at `biome.json:101-130` already repeats
    the root patterns), so: add `paths` **inside the existing** report-core and
    skills overrides, keeping their `patterns`; for web-contract and
    usage-engine-control add one new override that repeats the root `patterns`
    (`biome.json:52-` onward) plus the same `paths`. Plan 144 packet D extends
    the same report-core override; whichever plan lands second re-runs the
    A1 proofs. Also enforce it
    in the web-contract closure check by adding the validation subpaths to
    `webContractAllowedExactSpecifiers` (`tools/package-boundary-reviewed-rules.ts:181`).
11. **Dependency range.** Add `"effect": "^4.0.5"` (the range every other
    package uses) to `dependencies` of each package that starts importing it;
    run `bun install` and commit `bun.lock`. No version bump.
12. **Bundle cost is measured, not gated.** Each packet that changes a
    browser-reached module records the initial-closure gzip bytes before and
    after in its commit body (method in phase 0). Plan 147 owns the guard.

## Operator decisions

1. **SQLite typed-column rows (ES-04).** (A) Decode only JSON payload columns
   and the schema version, not columns typed by the store's own migration
   (recommended: readers refuse a foreign `user_version`, migrations are tested
   on disposable stores, and per-row decoding would tax the hottest reads plan
   143 is optimising). (B) Decode every `.all()/.get()` row (per-row cost on
   every report read; needs a measurement step and a new packet E4). Default:
   A; the packets are written for A.
2. **Real-store comparison for phase E.** The operator runs packet E1 step 4
   on a copy of the store before E1–E3 merge, or waives it in writing.
   Recommended: run it.

## Findings re-checked and dropped

- **"The pilot package is server-only."** Wrong (see Current state: sync page
  and a lazy chunk import it); A still goes first, neither is in the report
  route's first load.
- **"Use `Schema.is` for stored-row guards."** Wrong, see design decision 6.
- **In-process round-trip casts** (usage-store `executor-observation-schema.ts:167`,
  `executor-observation-store.ts:201`; web `features/delegation/delegation-client.ts:16`,
  `server/skills.server.ts:40`; `local-collectors/src/claude-review-worker.ts:61`;
  `effect-runtime/src/sink.ts:85`, `node/console-sink.ts:259`): each parses what
  the same process serialized lines earlier; not a boundary. Not converted.
- **Environment "with no parser"** (part of ES-06): the path variables are
  validated by `resolveUsageRuntimePaths`
  (`packages/usage-engine-control/src/runtime-paths.ts:33-60`, absolute-path
  checks), `AI_USAGE_ENGINE_INSTANCE_ID` by `parseUsageEngineInstanceId`
  (`apps/usage-engine/src/main.ts:29-31`), the demo/e2e flags by
  `apps/web/src/lib/foundation/runtime-mode.ts:11-14`. Plan 135 keeps the
  security part only (the perf route guard, the production pin of
  `AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES`); the five `AI_USAGE_PERF` parsers
  are consolidated here, in packet D3.
- **CLI argv** (`apps/cli/src/cli.ts`): hand-rolled but typed
  (`CliArgumentError`); `effect/cli` would be a CLI redesign, not validation.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install / format | `bun install` (after a manifest change); `bun x ultracite fix` | exit 0 |
| Fast static check | `bun run check` | exit 0 (run from the main checkout or a worktree outside `.claude/`: inside `.claude/worktrees/*` it inspects 0 files until plan 140 lands) |
| Lint (Biome + boundary checkers) | `bun run lint` | exit 0 |
| Type check | `bun run typecheck` | exit 0 |
| All package and tool tests | `bun run test` | exit 0 |
| One test file of a package (script is `bun test`) | `cd packages/<pkg> && bun test src/<file>.test.ts`, e.g. `cd packages/usage-engine-control && bun test src/contracts.test.ts` | all pass |
| Web unit tests (first run prepares) | `bun run --cwd apps/web test` | exit 0; afterwards `cd apps/web && bun test src/lib/rpc/delegation-client.test.ts` runs one file |
| Engine tests | `bun run --cwd apps/usage-engine test` | exit 0 |
| CLI tests | `bun run --cwd apps/cli test` | exit 0 |
| Tool tests | `bun test tools/check-package-boundaries.test.ts tools/usage-engine-public-exports.test.ts` | all pass |
| Build, bundle test, client manifest | `bun run build && bun run test:web-bundle && bun run test:web-client-manifest` | exit 0 |
| Browser regressions | `bun run test:e2e` | exit 0 (fixed ports shared by all worktrees: run one e2e at a time) |
| Full gate | `bun run verify` | exit 0 |

Agent shells may lack `node`; the repository expects Bun (put a `node` shim
pointing at `bun` first on `PATH` if a hook needs it; never skip hooks).

## Scope

**In scope**: the files each packet lists (all within the drift-check paths),
`bun.lock`, manifests that gain `effect`, `docs/adr/README.md`, the new ADR,
`tools/compare-stored-guards.ts` (E1).

**Out of scope** (do NOT touch):
- Harness extractors in `packages/local-collectors` and `packages/local-machine`
  (Claude, Codex, OpenCode, Cursor readers): foreign formats read tolerantly on
  purpose; a schema would turn format drift into lost sessions (plan 130 owns
  per-file degradation).
- `packages/skills/src/skill-markdown.ts` (front matter): a text parser that
  emits diagnostics.
- `isJsonWireValue` (`schema-conventions.ts:21-68`): kept as a custom check,
  wrapped with `Schema.declare`.
- `packages/mcp-adapter`, `apps/mcp`, zod: plan 149.
- The bundle guard numbers in `apps/web/bundle/client-bundle.test.ts`: plan 147.
- Failure policies of stored reads (skip, null, throw) and the JSON column
  decoder itself: plan 133. Work read snapshots: plan 137.
- `USAGE_STORE_SCHEMA_VERSION`, any SQL a migration runs, any connection mode.

## Git workflow

- One branch per packet, `refactor/effect-schema-<packet-slug>`; phase 0's ADR
  on `docs/effect-schema-adr`. The spike branch is local and deleted.
- Conventional commits like the log, for example
  `refactor(usage-engine-control): decode the rendezvous document with Effect Schema`,
  `refactor(web-contract): express the session family in Effect Schema`,
  `docs(adr): adopt Effect Schema as the one validation library`.
- Stage explicit paths only; never `git add -A` (parallel sessions share the
  worktree). Do not commit unless the operator asked; never push or open a PR.
  No AI or agent attribution anywhere.

---

## Phase 0 — Spike, measurement, ADR

**Goal**: settle the Standard Schema interop and record the client cost before
any commitment. Nothing from the spike is merged except the ADR.

### Step 0.1: Baseline measurement

On a throwaway local branch from the current base: `bun run build`. In
`apps/web/bundle/client-bundle.test.ts` set `RECORDED_GZIP_CLOSURE_BYTES = 1`
(the drift failure message then prints the measured total), run
`bun run test:web-bundle`, read `initial gzip closure jumped to <N> B`, revert
the edit. If plan 147 has replaced that test, use the measurement it prints.
**Verify**: you have a number N0 (bytes).

### Step 0.2: Spike

On the same throwaway branch:
1. Add `effect` to `packages/web-contract/package.json`, `bun install`.
2. Convert `packages/web-contract/src/work-routing.ts` (a family the report
   route reaches) to Effect Schema with an inline copy of `ownedFormat` and
   `Schema.toStandardSchemaV1(schema, { parseOptions: ownedFormat })`. In the
   same throwaway patch convert the two valibot `parse(...)` calls on its
   schemas in `apps/web/src/lib/server/rpc/work-routing.ts:9,37,54`, so the
   type check below fails only for the Standard Schema question.
3. `bun run typecheck` (proves Effect's `StandardSchemaV1` declaration,
   `dist/StandardSchema.d.ts:37`, is structurally accepted by oRPC's
   `@standard-schema/spec` type).
4. `cd packages/web-contract && bun test src/work-routing.test.ts`.
5. In a scratch test: `schema['~standard'].validate({ ...valid, extra: 1 })`
   returns `issues`; a second `toStandardSchemaV1` call with
   `onExcessProperty: 'ignore'` does not loosen it (why decision 1 has one caller).
6. `bun run build`, measure as in 0.1 → N1. Also record the gzip size of the
   chunks that contain `manual-transfer-client` and `project-group-control`
   (find them through `apps/web/.svelte-kit/build/output/client/.vite/manifest.json`;
   files under `apps/web/.output-build/sveltekit/client`; `gzip -9 -c <file> | wc -c`)
   before and after converting `parseUsageEngineMergePreviewOutput`.

**Verify**: typecheck exit 0; the work-routing tests pass; the extra-key probe
returns issues; N1 recorded. If typecheck fails on the Standard Schema type,
STOP (the oRPC interop assumption is false).

### Step 0.3: ADR

Delete the spike branch. On `docs/effect-schema-adr`, write
`docs/adr/<n>-effect-schema-one-validation-library.md` (`<n>` = next free
number at execution time; 0093 is the last on main; never 0086–0088). Content:
context (three vocabularies; plan 068 defaulted to valibot without an ADR),
decision (Effect Schema everywhere except MCP until plan 149; design decisions
1–6 and 10 in prose), consequences (N0 → N1, chunk deltas), what does not move.
Add its row to `docs/adr/README.md`. Append to ADR 0076 a dated amendment:
"Runtime schemas are Effect Schema values exposed through
`Schema.toStandardSchemaV1` with strict parse options (ADR <n>); browser code
may import the validation subpaths of `effect` through the contract and
report-core."
**Verify**: `git diff --stat` lists only the new ADR, `docs/adr/README.md`,
the ADR 0076 file; `bun run check` exit 0.

**Done (phase 0)**: ADR merged; N0, N1 and chunk deltas written in it.

---

## Phase A — Pilot: the control plane

### Packet A1: Boundary helper, dependency and import rules

**Files**: `packages/report-core/src/schema-boundary.ts` (create),
`packages/report-core/src/schema-boundary.test.ts` (create),
`packages/report-core/package.json` (dependency and the `./schema-boundary`
export), `packages/usage-engine-control/package.json` (dependency), `bun.lock`,
`biome.json`, `tools/package-boundary-reviewed-rules.ts` (exact specifiers;
no other change yet), `docs/public-package-interfaces.md` (report-core purity
line and the new export).

Steps:
1. Write `schema-boundary.ts` to design decision 1.
2. Tests (model after `packages/report-core/src/campaign-label.test.ts`, but
   import the module by its package specifier
   `@ai-usage/report-core/schema-boundary`, in this same step, so the new
   export has an importer and plan 144 packet B's reverse export check stays
   green): `decodeOwned` rejects an extra key and reports two issues for two bad
   fields; `decodeForeign` drops an extra key; `EmptyObject` accepts `{}` and
   rejects `{ a: 1 }`, `[]`, `'x'`, `null`, `undefined`; `contractSchema(s)`
   rejects an extra key through `~standard.validate`, and a second
   `toStandardSchemaV1` call cannot loosen it; `storedGuard` returns `false`
   for an extra key, `true` for a valid value, and the caller's object is the
   same reference (`toBe`); with `utf8MaxBytes(4)`, `'éé'` passes and `'ééé'`
   (6 bytes, `.length` 3) fails; no `boundaryIssues` message contains the
   rejected input (decode a secret-looking string); `handParser` returns the
   parser's output and maps a throw to one issue.
3. Biome rules per design decision 10. Prove them in a scratch file of each of
   report-core, skills, web-contract and usage-engine-control (delete after):
   (a) `import 'effect'` fails `bun run lint`; (b) an `@ai-usage/*` import still
   fails where it failed before (report-core, skills); (c) a `node:os` import
   still fails wherever plan 144 packet D bans it (skip (c) if 144 D has not
   landed; 144 D re-runs all three if it lands second).
4. Amend `docs/public-package-interfaces.md:76` to allow the validation
   subpaths: "… no Effect runtime; it may use the validation modules
   `effect/Schema`, `effect/SchemaIssue`, `effect/SchemaAST`, `effect/Exit` and
   `effect/Result` (ADR <n>)", and list `./schema-boundary`. Plan 144 packet D3
   rewrites the same sentence (host identity, environment, `node:crypto`,
   `node:path`): if it has landed, keep its wording and add only the Effect
   clause; if 148 lands first, 144 merges the two.

**Verify**: `cd packages/report-core && bun test src/schema-boundary.test.ts`
→ all pass; `bun run lint` exit 0; `bun run typecheck` exit 0.

### Packet A2: Acceptance corpus first, then `rendezvous.ts`

**Files**: `packages/usage-engine-control/src/contracts-acceptance.test.ts`
(create), `packages/usage-engine-control/src/rendezvous.ts`,
`rendezvous.test.ts`.

Steps:
1. **Corpus on the unchanged code.** Write `contracts-acceptance.test.ts`: for
   every exported `parse*` of `contracts.ts` and `rendezvous.ts` (inventory:
   `git grep -n -E "^export const parse" -- packages/usage-engine-control/src/contracts.ts packages/usage-engine-control/src/rendezvous.ts`),
   take one valid payload (reuse `test-fixtures.ts` and the fixtures in
   `contracts.test.ts`) and generate single mutations: each top-level key
   removed, one extra key `zzExtra: 1`, each string field replaced by a number,
   each bounded string one byte over its bound, `protocolVersion` + 1 where the
   payload has one. Assert, per case: accepted with output deep-equal to the
   recorded valid output, or rejected with the recorded class and `reason`.
   Record expectations by running against the current code; commit the test
   passing on unchanged code first (separate commit
   `test(usage-engine-control): pin control-plane acceptance before the schema migration`).
2. Convert `parseRendezvousDocument` and the rendezvous parsers to schemas
   with `decodeOwned`, version first (decision 4), the `Object.freeze` kept,
   errors mapped to the existing `Error`/`UsageEngineRendezvousError` classes
   and reasons (decision 5). Remove the local `hasExactKeys` (`rendezvous.ts:63-67`).
3. Add a test: wrong version plus an extra key → `reason: 'protocol-mismatch'`.
4. Rewrite literal message pins in `rendezvous.test.ts` per decision 7.

**Verify**: `cd packages/usage-engine-control && bun test` → all pass;
`git grep -n "hasExactKeys" -- packages/usage-engine-control/src/rendezvous.ts`
→ no match; `bun run --cwd apps/cli test` → pass.

### Packet A3: `contracts.ts` commands and requests

**Inventory**: the parsers from `parseUsageEngineProtocolVersion` (`:299`)
through `parseUsageEngineCommandCancellationResult` (`:1145`), with their
private helpers.

Steps:
1. Express primitives once (opaque id with pattern and byte bound, bounded
   code, replay cursor, non-negative safe integer with maximum, ISO timestamp
   through `handParser(parseCanonicalInstant, …)` or a filter that calls it)
   and the command union. Exported parse functions keep names and signatures
   and become `decodeOwned(Schema)` plus the error mapping; `fail`,
   `hasExactKeys`, `hasOnlyKeys`, `isOneOf` disappear when their last caller
   does. `assertSerializedBound` stays as a check before decoding (it bounds
   work on hostile input).
2. Nested report-core parsers stay hand parsers (decision 9).
3. Remove each `legacy, plan 127` suppression whose function no longer exceeds
   the limit; never add one. If the file drops under 1,000 lines, remove the
   file-level suppression.
4. Rewrite message pins in `contracts.test.ts` for the converted parsers.

**Verify**: `cd packages/usage-engine-control && bun test` → all pass,
`contracts-acceptance.test.ts` unchanged except the version-first cases
(each changed expectation listed in the commit body); `bun test tools/usage-engine-public-exports.test.ts`
→ pass; `bun run --cwd apps/usage-engine test` → pass.

### Packet A4: outputs, completion, status, events, error response

**Inventory**: `parseUsageEngineMergePreviewOutput` (`:1524`) through
`parseUsageEngineErrorResponse` (`:2386`).

Steps as in A3. Cross-field rules (`parseUsageEngineStatus`: instance identity,
readiness vs degraded reason, publication revision and timestamp, `:2236-2264`)
become one `Schema.makeFilter` on the struct, each returning a
`{ path, issue }`, so they are reported with paths. Measure the web sync chunk
and the lazy project-group chunk (method of step 0.2) and record both deltas in
the commit body.

**Verify**: package tests pass; `bun run --cwd apps/web test` → pass;
`bun run build && bun run test:web-bundle && bun run test:web-client-manifest`
→ pass (the converted modules are outside the report's first load);
`bun run verify` → exit 0.

**Done (phase A)**:
- `git grep -n -E "hasExactKeys|hasOnlyKeys" -- packages/usage-engine-control/src` → no match
- `git grep -n "from 'effect'" -- packages/report-core packages/usage-engine-control` → no match (subpaths only)
- `contracts-acceptance.test.ts` passes; `bun run verify` exit 0.

---

## Phase B — The oRPC contract and the web app

### Packet B0: Tests through the Standard Schema seam (no production change)

**Files**: `packages/web-contract/src/*.test.ts`,
`packages/web-contract/src/test-fixtures/standard-schema.ts` (create; test-only
helper, never imported by production).

`standardValidate(schema, value)` calls `schema['~standard'].validate(value)`,
fails on a Promise result, and returns `{ ok: true, value } | { ok: false, paths }`.
valibot 1.5 schemas implement `~standard`, so the 204 `safeParse(` and 32
`parse(` assertions move to it while valibot is still the implementation
(`.success` → `.ok`, `.output` → `.value`). Inventory:
`git grep -c "safeParse(\|[^e]parse(" -- 'packages/web-contract/src/*.test.ts'`.

**Verify**: `cd packages/web-contract && bun test` → all pass;
`git grep -n "from 'valibot'" -- 'packages/web-contract/src/*.test.ts'` → no
match.

### Packet B1: Effect twins of conventions and errors

**Files**: `packages/web-contract/src/schema-conventions.ts`, `errors.ts`, their
tests, `packages/web-contract/package.json` (add `effect`), `bun.lock`,
`tools/package-boundary-reviewed-rules.ts` (add the validation subpaths to
`webContractAllowedExactSpecifiers`, keep valibot for now).

Add Effect schemas beside the valibot ones, with PascalCase names:
`JsonWireValue = Schema.declare(isJsonWireValue, { message: <existing text> })`,
`EmptyInput = EmptyObject`, `PublicMessage`, `PublicReason` (same bounds:
512 and 128 characters, `^[a-z][a-z0-9-]*$`), `PublicError`, `PublicErrorData`.
Switch `publicErrorMap` entries to `contractSchema(PublicErrorData)` (oRPC
reads error `data` through Standard Schema; families need no change). First,
add a characterization test to `apps/web/src/lib/server/rpc/handler.server.test.ts`
(model: the status table at `:160-193`): a mutation POST with an extra body
key, and an error answer with an extra `data` key; record status and public
body on unchanged code, then keep them equal.
**Verify**: web-contract tests pass; `bun run --cwd apps/web test` → pass;
`bun run lint` → exit 0.

### Packets B2, B3, B4: one family group each

| Packet | Contract files | Server files | Browser files |
|---|---|---|---|
| B2 | `report.ts`, `session.ts`, `sync.ts`, `control.ts` | `apps/web/src/lib/server/rpc/report.ts` | `apps/web/src/lib/rpc/session-client.ts` (no valibot, check only) |
| B3 | `skills.ts`, `delegation.ts` | `context.server.ts`, `delegation.ts` | `apps/web/src/lib/rpc/delegation-client.ts` |
| B4 | `work.ts`, `work-attempts.ts`, `work-routing.ts`, `work-threads.ts` | `work.ts`, `work-attempts.ts`, `work-routing.ts` | `apps/web/src/lib/rpc/work-attention-client.ts` |

Translation table (valibot → Effect): `strictObject(f)` → `Schema.Struct(f)`
(strictness comes from `ownedFormat`); `picklist(xs)` → `Schema.Literals(xs)`;
`literal(x)` → `Schema.Literal(x)`; `nullable(s)` → `Schema.NullOr(s)`;
`optional(s)` → `Schema.optional(s)`; `exactOptional(s)` → `Schema.optionalKey(s)`;
`union`/`variant` → `Schema.Union`; `array(s)` → `Schema.Array(s)`;
`pipe(string(), minLength(a), maxLength(b))` → `Schema.String.check(…)` with
character bounds (same as valibot: UTF-16 length); `maxBytes(n)` →
`utf8MaxBytes(n)`; `regex(r)` → `Schema.isPattern(r)`;
`number(), safeInteger(), minValue(0)` → `Schema.Number.check(...)` with
`Schema.isInt()` (`:6130`), `Schema.isGreaterThanOrEqualTo(0)` (`:6022`) and a
`Schema.makeFilter(Number.isSafeInteger)` (there is no safe-integer filter);
`finite()` → `Schema.isFinite()` (`:5893`); `custom(guard)` →
`Schema.declare(guard)`; `parserSchema`/`frozenSchema` shims →
`handParser(parser, message)`; `transform(trim)` → `Schema.decode` with
`SchemaGetter.trim()` (example at `dist/Schema.d.ts:4690-4700`). Every exported
contract schema constant keeps its name and is wrapped exactly once in
`contractSchema(...)`; nested sub-schemas stay raw. Exported `parse*Output`
helpers keep their names and use `decodeOwned`. Server modules replace
valibot `parse(schema, value)` with the same helper; a failure still throws
inside the procedure (the procedure fails as it does today; the
characterization test of B1 proves the public answer).

For B2 keep the four envelope-only outputs envelope-only (D1 changes them).
For B4, `work-attention-client.ts` keeps its typed `MalformedResponse` failure;
only its valibot call changes (the mirror itself goes in C4).

**Verify (each)**: `cd packages/web-contract && bun test` → pass (tests
unchanged since B0, except added cases); `bun run --cwd apps/web test` → pass;
`bun run build && bun run test:web-bundle && bun run test:web-client-manifest`
→ pass (plan 147 has replaced the hand-moved ceiling by then), bytes
before/after in the commit body;
`bun run test:e2e` → pass; `bun run verify` → exit 0.

### Packet B5: Remove valibot

**Files**: `packages/web-contract/package.json`, `apps/web/package.json`,
`bun.lock`, `packages/web-contract/src/schema-conventions.ts` and `errors.ts`
(delete the valibot twins), `apps/web/src/server/skill-observation-join.test.ts`,
`apps/web/src/server/skills-e2e-fixture.server.test.ts`,
`apps/web/e2e/work-lenses.spec.ts`, `apps/web/e2e/work-pagination.spec.ts`,
`tools/package-boundary-reviewed-rules.ts` (`:180` drop `'valibot'`; `:201`
message names Effect Schema), `tools/check-package-boundaries.test.ts` (the
valibot fixture string), `packages/web-contract/README.md:4`.

**Verify**: `git grep -n -i "valibot" -- . ':!plans' ':!docs/adr'` → no match;
`bun install` leaves no `valibot` entry in `bun.lock`; `bun run verify` → exit
0; `bun run test:e2e` → pass.

**Done (phase B)**: no valibot in the workspace; every contract schema is
`contractSchema(...)`-wrapped
(`git grep -n "toStandardSchemaV1" -- packages apps` → only
`packages/report-core/src/schema-boundary.ts`).

---

## Phase C — Report-core wire vocabularies

**Rule that decides the phase of a parser**: classify by **what the parser
reads**, not by who imports it. A parser applied to stored JSON or a stored
row (a call site passes it the result of `JSON.parse` of a column, or a row
read from SQLite or a persisted file) belongs to phase E; every other parser,
including request parsers that usage-store calls on an incoming request, is
converted here. Find the call sites with
`git grep -n "<parserName>(" -- packages/usage-store/src packages/local-machine/src ':!*.test.ts'`
and read each one. Request parsers called by usage-store are C2 by name:
`parseSessionQueryRequest`, `parseSessionLookupRequest`,
`parseSessionNeighborRequest`, `parseSessionCampaignChildrenRequest`
(`usage-store/src/session-query-sqlite.ts:27-30`), `parseFocusedBreakdownRequest`,
`parseFocusedOverviewRequest`, `parseFocusedRevisionRequest`
(`focused-report-query-sqlite.ts:31-33`), `parseSessionDetailRequest`
(`served-query-catalog.ts:86`, `session-query-sqlite.ts:4`). Every phase-E
parser is named in the C5 commit body and is converted by E1–E3, so none is
left bridged.

**Per packet**: inventory with
`git grep -n -E "^export (const|function) (parse|is)[A-Z]" -- <family files> ':!*.test.ts'`;
convert bodies (names, signatures, thrown classes unchanged, decision 5);
export the schemas consumers need (`XSchema`); replace every
`handParser(parseX, …)` in web-contract and usage-engine-control with
`XSchema`; rewrite literal message pins per decision 7; record bundle bytes.

| Packet | Family | Files |
|---|---|---|
| C1 | Source control | `source-control.ts` (and its use in `contracts.ts`) |
| C2 | Session and focused report queries | `session-query.ts`, `session-detail.ts`, `session-detail-request.ts`, `session-vcs.ts`, `focused-report-query.ts` (wire and request parsers, including those usage-store calls). Fingerprints: before converting, pin `sessionQueryFingerprint` (and the other `*Fingerprint` functions of these files) on fixed request vectors, including requests whose `range`/`sort` keys arrive in a non-canonical order, on unchanged code; then make `canonicalQueryScope` (`session-query.ts:609-626`) build `range` and `sort` with explicit keys so the fingerprint no longer depends on decoded key order; the pinned vectors must not change |
| C3 | Delegation | `delegation-contracts.ts`, `delegation-request.ts`, `delegation-policy.ts`, `delegation-result.ts`, `delegation-qualification.ts` (wire parsers only), `delegation-vocabulary.ts` |
| C4 | Work | `work-routing-vocabulary.ts`, `work-attempts-vocabulary.ts`, `work-attention.ts`, wire parts of `work-thread*.ts`; then replace the hand narrowing in `apps/web/src/lib/rpc/work-attention-client.ts` (24 `isRecord`; one bad list entry fails the whole response, `boundedList` `:126-143`) with the report-core schema, keeping `MalformedResponse`; characterize its outcomes (extra key, missing key, over-long list) on unchanged code first |
| C5 | Remaining wire vocabularies | `campaign-label.ts`, `project-group.ts`, `merge-proof.ts`, `served-revision.ts`, `canonical-instant.ts`, and whatever the inventory of `packages/report-core/src` still lists outside phase E |
| C6 | Skills wire inputs | `packages/skills/src/config.ts` (`parseSkillMutationInput`, `parseSkillToggleInput`, `parseSkillTargetDirectoryInput`, `parseSkillConfigInput`), `shared.ts`, `validation.ts`, `skill-markdown-io.ts:78`; add `effect` to `packages/skills/package.json`. Skills may not import any workspace package (`tools/check-package-boundaries.ts:76-80`), so `validation.ts` holds its own copy of `ownedFormat` and a local decode helper (a deliberate duplicate; say so in a comment). **Exception to decision 2**: `parseSkillConfigInput` (`config.ts:134-145`) copies known fields and silently drops unknown keys, and it also reads the persisted config (`application.ts:114`, `ports.readConfig()`). It is a persisted-config parser with tolerant projection: decode it with `foreignFormat` semantics (unknown keys dropped), never strict. Before converting, characterize on unchanged code a config with an unknown top-level key and an unknown nested key (accepted, keys dropped) and keep those outcomes. Apply the same check to every other config reader in this packet: find which ones read persisted files and which drop unknown keys today |

The delegation settings screen renders issue lists by path
(`apps/web/src/lib/features/delegation/save-notice.svelte:67-69`); in C3 the
issues the delegation policy parser produces must keep their paths and order
for the same invalid config (add a test that compares the issue list of one
invalid config before and after; record it on unchanged code first).

**Verify (each)**: the family's report-core tests pass
(`cd packages/report-core && bun test src/<file>.test.ts`); web-contract,
control-plane, web and engine tests pass; bundle and manifest checks as in B;
`bun run verify` → exit 0.

**Done (phase C)**:
- `git grep -n "handParser(" -- packages apps ':!*.test.ts'` → only
  phase-E parsers (each listed in the C5 commit body) or no match
- `apps/web/src/lib/rpc/work-attention-client.ts` holds no hand narrowing of
  the `work.attention` payload (`git grep -c "isRecord" -- apps/web/src/lib/rpc/work-attention-client.ts` → 0)

---

## Phase D — The gaps (new validation)

New validation must not refuse data that was accepted yesterday without a
named reason. Each packet starts from a characterization of current outputs.

### Packet D1: Server-side structure of the four session query outputs

**Files**: `packages/web-contract/src/session.ts`, `session.test.ts`,
`apps/web/src/lib/server/rpc/session.ts` and test.

Step 0 (measure, threshold): build a synthetic maximum page (largest page size
the session query bounds allow, realistic row fields, from the existing
session-query test fixtures) and time `decodeOwned(SessionPageResultSchema)`
over 20 runs in a scratch test. If the median exceeds 20 ms, STOP and report
the number (the operator decides whether server-side structure is worth it).
Step 1: `data` uses the C2 result schemas instead of
`custom<Output>(isJsonWireValue)`; keep the `JsonWireValue` check on the
envelope. Step 2: tests: a page whose row has an extra key is refused by the
server output schema; a valid page passes unchanged
(`expect(output).toEqual(input)`).
**Verify**: web-contract and web tests pass; `bun run test:e2e` → pass.

### Packet D2: Served-revision JSON

**Files**: `packages/usage-store/src/focused-report-query-sqlite.ts`
(`:94-98`, `:187`, `:1380`), `packages/usage-store/src/session-query-sqlite.ts`
(`:540`), their tests.

These rows live in a served report revision, regenerated each publication and
guarded by `projection_schema_version` (ADR 0075, last paragraph), not durable
facts. Decode `row_json` with the C2 `SessionPresentationRow` schema and
`support_json` with a `FocusedReportSupport` schema, through the plan 133
decoder seam if it has landed (otherwise `decodeOwned` with the existing thrown
error). Failure policy: the read fails with the existing error of that reader
(today a plain `Error` for invalid support context, `:96`); never skip a row
(a page silently missing rows would misreport totals). Step 0: same measurement
rule as D1 for a maximum page of `row_json` (20 ms median threshold). Coordinate
with plan 143 (PERF-02 rewrites session identity in these files): if 143 is in
flight, land after it.
**Verify**: `cd packages/usage-store && bun test src/focused-report-query-sqlite.test.ts src/session-query-sqlite.test.ts`
→ pass, including a new test that inserts one malformed `row_json` into a
disposable revision and asserts the typed failure.

### Packet D3: Environment values that are parsed but not validated

After plan 135 packet C has merged.

**Part 1: one typed `AI_USAGE_PERF` reader.** Today five identical parsers
(`=== '1' || === 'true'`): `packages/usage-store/src/session-query-perf.ts:48-49`,
`packages/report-data/src/perf.ts:6`, `packages/local-collectors/src/perf.ts:6`,
`apps/web/src/server/report-payload.server.ts:22-23`,
`apps/web/src/lib/server/perf/report-hydration-perf.ts:40`. The report-data copy
exists because report-data may not import local-collectors or effect-runtime
(`tools/check-package-boundaries.ts:88-93`), but all four packages and the web
app already depend on report-core, which the boundaries allow everywhere. So:
add one definition to report-core (new module `packages/report-core/src/perf-flag.ts`,
export `./perf-flag`; no existing module owns environment flags): a `PerfFlag`
schema over `string | undefined` (`'1'`/`'true'` → on; absent, `''`, `'0'`,
`'false'` → off; any other value → a typed `PerfFlagError` naming the variable,
never its value) and `perfEnabled(env = process.env): boolean`. Replace the five
bodies with calls to it (keep each module's exported name, so callers do not
change; keep the `typeof process !== 'undefined'` guard of the hydration
site). The invalid-value error is an intended change (today any other value
silently means off): list it in the commit body. Remaining copies: none; if a boundary check refuses one import, keep
that one module as a thin wrapper and say why in the commit body. Tests (new
`packages/report-core/src/perf-flag.test.ts`, env passed as an argument): the
on, off and invalid cases above. Done: `git grep -n "AI_USAGE_PERF ===" -- apps packages`
→ no match.

**Part 2: the other reads.** Inventory:
`git grep -n -E "process\.env|Bun\.env|import\.meta\.env" -- 'apps/*/src/**' 'packages/*/src/**' ':!*.test.ts'`.
Classify each read: (a) presence flag (`!== undefined`) — leave; (b) already
validated by a resolver (runtime paths, engine instance id, runtime mode) —
convert the resolver body to `decodeOwned` only if its package is otherwise
converted; (c) a value parsed with `Number(...)`, `parseInt`, `JSON.parse` or
a string comparison and used without a check — give its owning module one
schema and a typed error. Do not create a workspace-wide env module (each
process owns its reads). List the classification in the commit body.
**Verify**: tests of each touched package pass; a test per (c) site proves an
invalid value fails with the typed error.

### Packet D4: Foreign tool outputs

**Files**: `packages/local-collectors/src/github-pull-requests.ts`,
`github-pull-request-discovery.ts`, `jira-issues.ts`, `jira-issue-discovery.ts`,
`apps/web/src/server/session-vcs.server.ts:78-90`, their tests.

Convert their hand parsers with `decodeForeign` (extra keys ignored: `gh` and
`acli` own these formats). Keep today's outcome for a missing or wrong-typed
required field (the inventory of each parser's `return null` / throw paths is
the oracle; write a table test of current outcomes first, using the fake CLI
fixtures such as `packages/local-collectors/src/test-fixtures/fake-acli.ts`).
**Verify**: `bun run --cwd packages/local-collectors test` → pass; web tests
pass.

---

## Phase E — Stored facts (last; widen only)

Prerequisites (STOP if missing): plan 133's decoder
`decodeStoredJson(column, text, parse)` in `packages/usage-store/src/stored-json.ts`
(where `parse: (value: unknown) => T | null`) and its corpus
`packages/usage-store/src/persisted-json-corpus.test.ts`; plan 142's frozen row
identity and fingerprint tests. The swap touches only the `parse` argument:
`(value) => (guard(value) ? value : null)` for guards, or a `decodeOwned`
result mapped to `null` on failure for parsers; never the policies. Read
`docs/local-store-upgrade.md` first. A schema version change is a STOP.

### Packet E1: Stored usage rows

**Files**: `packages/report-core/src/serialized-usage-validation.ts`,
`merge-bundle.ts` (the row guard only), `snapshot.ts` (`isSnapshotRow`), their tests; no usage-store change
beyond imports.

Steps:
1. Characterize first: a test feeding every corpus row and a set of hostile
   variants (extra key, missing key, wrong type, tampered `contentHash`,
   tampered `rowKey`, legacy v2 row) through `isSerializedMergeRow` and
   `migrateLegacySerializedMergeRow`, recording accept/reject on unchanged
   code.
2. `isSerializedUsageRowWithSource` takes a key set
   (`serialized-usage-validation.ts:411-418`): snapshots use the default
   `SERIALIZED_USAGE_ROW_KEYS` (`snapshot.ts:239`), merge rows pass
   `MERGE_ROW_KEYS` (`merge-bundle.ts:200`). Under strict excess-key handling
   one schema cannot serve both, so build two: `UsageRowSchema` (the default
   key set) and `MergeRowSchema` (`UsageRowSchema` fields plus the merge keys),
   with one `storedGuard` each, and remove the `allowedKeys` parameter once no
   caller passes it. Keep identity recomputation and `usageContentHash(content)`
   on the original object (decision 6). Each schema must accept every row its
   hand guard accepts (step 1 table, run for both snapshot and merge rows).
3. Run the store tests that read rows: `bun run --cwd packages/usage-store test`
   (covers `local-rows-incremental.test.ts`, `migration.test.ts` and the other
   readers of the nine call sites); skipped counts on fixtures unchanged.
4. **Operator step (Operator decision 2), never run by the executor**: the
   executor adds `tools/compare-stored-guards.ts`, which takes `--db <path>`,
   opens the store through `@ai-usage/usage-store/reader` (read-only,
   `query_only`), and prints, per stored family it covers, `{ rows, skipped }`
   (for usage rows: `queryReportRows` returns both). Test it on a disposable
   store built by the existing usage-store test helpers. The operator then
   copies the real store with the backup procedure of
   `docs/local-store-upgrade.md` ("Backup": `VACUUM INTO`) into a scratch
   directory, runs `bun tools/compare-stored-guards.ts --db <copy>` on the
   branch and in a detached worktree of the base commit with the tool file
   copied in (it uses only reader functions that exist there), and compares
   the outputs; they must be identical.

**Verify**: step 1 table identical; store tests pass; `bun run verify` → exit
0; operator comparison identical (or waived in writing).

### Packet E2: Other stored facts

One commit per table family, each with the same three steps (corpus table
first, `storedGuard` or the plan 133 decoder seam with an Effect schema,
`compare-stored-guards.ts` extended to that family). Inventory:
`git grep -n "JSON.parse(" -- 'packages/usage-store/src/*.ts' ':!*.test.ts'`
and the phase-E parsers listed at the end of phase C. Known members:
Work thread events (`work-thread-reads.ts:386-401`, failure policy owned by
plan 133), skill observations (`skill-observation-store.ts`, skip-and-count),
Codex work observations (`codex-work-store.ts`, skip), delegation jobs and
qualifications (`delegation-store.ts`, null; includes `qualification_json`
at `:1092-1100`; typed columns such as `state` at `:706` follow Operator
decision 1), quota
observations, served revision local context (`served-report-store.ts:478-490`,
throw). Do not change any failure policy.
**Verify**: each family's store tests pass; corpus tables identical; operator
comparison identical.

### Packet E3: Merge bundles, snapshots, machine config

**Files**: `packages/report-core/src/merge-bundle.ts`
(`parseUsageMergeBundleValue`, legacy v1/v2 paths), `snapshot.ts`
(`parseUsageSnapshot`, schema versions 1–3), `packages/local-machine/src/machine-config.ts`
(operator-edited file; before converting, characterize unknown top-level and
nested keys on unchanged code, and if today's reader drops them use
`foreignFormat`, as for the Skills config in C6; the same check applies to any
engine config reader the E inventory finds; its error messages reach the operator: keep their text,
decision 7 exception), tests. Version first (decision 4); legacy versions keep
their own schemas; row checks reuse E1's guard. Oracle: plan 133's
`packages/local-machine/src/machine-config-corpus.test.ts` stays green.
**Verify**: report-core, local-machine, usage-merge and report-data tests pass;
a manual merge round trip in `bun run test:e2e` passes; `bun run verify` →
exit 0.

**Done (phase E)**: every stored-fact parser uses `storedGuard` or the plan 133
seam with an Effect schema; corpus tables and operator comparison identical.

---

## Test plan

Oracles committed passing on unchanged code before each conversion (A2, B0,
B1, C3, C4, D4, E1, E2); new tests per packet. Seams only (parser, router,
store, browser); no source-text matching; no `.only`/`.skip`.

## Done criteria (whole plan)

- [ ] `git grep -n -i "valibot" -- . ':!plans' ':!docs/adr'` → no match
- [ ] `git grep -n "toStandardSchemaV1" -- packages apps` → only `packages/report-core/src/schema-boundary.ts`
- [ ] `git grep -n -E "onExcessProperty|errors: 'all'" -- packages apps ':!*.test.ts'` → only `schema-boundary.ts`
- [ ] `git grep -n "Schema.is(" -- packages/report-core packages/usage-store` → no match
- [ ] `git grep -n -E "hasExactKeys|hasOnlyKeys" -- packages/usage-engine-control/src` → no match
- [ ] `git grep -n "AI_USAGE_PERF ===" -- apps packages` → no match (D3)
- [ ] `git grep -n "handParser(" -- packages apps ':!*.test.ts'` → no match after E3 (delete `handParser` from `schema-boundary.ts` then)
- [ ] `git grep -n -E "JSON\.parse\([^)]*\) as SessionPresentationRow" -- packages` → no match
- [ ] `git grep -n "from 'effect'" -- packages/report-core packages/web-contract packages/skills packages/usage-engine-control` → no match
- [ ] `bun run verify` → exit 0; `bun run build && bun run test:web-bundle && bun run test:web-client-manifest` → exit 0; `bun run test:e2e` → exit 0
- [ ] ADR merged; bundle bytes recorded for every browser-reaching packet
- [ ] `git status` shows only in-scope files; `plans/README.md` row updated

## STOP conditions

- oRPC's type check rejects Effect's Standard Schema type (step 0.2).
- A converted parser accepts less than the hand parser on any corpus,
  acceptance or characterization case (except decision 4's combination).
- A consumer must change a type, thrown class, `reason` or public error.
- A stored-fact change needs a schema version, a migration, a row rewrite or
  a different failure policy.
- A step would open `$HOME/.config/ai-usage` or other real harness data.
- D1 or D2 measures over its 20 ms threshold.
- Plan 133's seam or corpus, or plan 142's frozen identities, are absent when
  phase E starts.
- A new `legacy, plan 127` suppression would be needed.

## Maintenance notes

- New procedure: wrap the exported schema once with `contractSchema`; never
  call `toStandardSchemaV1` or pass parse options. New stored fact: start
  permissive (ADR 0075 rule 3), use `storedGuard`, extend
  `tools/compare-stored-guards.ts`.
- Reviewers check: no `Schema.Struct({})`; no decoded value hashed or stored
  in place of the original; version before structure; error classes
  unchanged; bundle bytes in the commit body.
- Plan 149 cannot import `schema-boundary.ts` (mcp-adapter may depend only on
  skills, `tools/check-package-boundaries.ts:185-186`); it reuses the
  conventions, not the module. Deferred: Operator decision 1 option B (E4).

## Execution note (2026-12-07): phase B first-load bytes

The commit bodies of packets B1 (`b9206c08`) and B2 (`cd8507c0`) say their
browser first-load numbers are "in the plan 148 phase B report". That report
is a working note outside the repository; the measured numbers are recorded
here instead. Initial closure, gzip, against base `7f0918ea` at 315,061 B
(`bun bundle/closure-delta.ts`, with `test:web-bundle` and
`test:web-client-manifest` passing at each commit):

| Packet | Commit | First load (gzip) | Against base | Against previous packet |
|---|---|---:|---:|---:|
| B1 | `b9206c08` | 341,830 B | +26,769 B (brotli +23,171 B) | +26,769 B |
| B2 | `cd8507c0` | 341,881 B | +26,820 B | +51 B |
| B3 | `8b5d2616` | 341,737 B | +26,676 B (brotli +23,225 B) | -144 B |

All of the growth is in the `publication` chunk, where Effect Schema's core
enters with the shared error map in B1 (its `Bundle-Growth:` line, ADR 0106).
The B3 commit body carries the same figures.

## Execution note (2026-12-07): packet C1, source control

Packet C1 converted `packages/report-core/src/source-control.ts`. The command, entry, publication,
snapshot, command response and publication event are Effect Schema definitions, and the cross-field
rules are filters on them: the source definition's label and cadence, lifecycle consistency, the
publication generation rules, catalogue completeness, and the running and queue counts. The five
exported parsers keep their names, signatures, thrown classes and messages. Each one checks its
serialized size bound first, then decodes with `decodeOwned`. Decision 7's message exception
covers the whole module, because its messages reach the Sources page. A characterization table of
638 inputs (`source-control-characterization.test.ts`, commit `7b493e22`) was recorded on the hand
parsers and passes unchanged on the converted ones (`a6f2eb22`).

- New exports: `CollectionSourceIdSchema` (the `SourceId` of `contracts.ts`),
  `SourceControlCommandSchema` and `SourceControlCommandResponseSchema`. In
  `packages/web-contract/src/control.ts`, `contractSchema` now wraps a copy of the last two and
  replaces the two `handParserContract` uses.
- `contracts.ts` still calls the nested parsers `parseSourceControlEntryView`,
  `parseSourceControlSnapshot` and `parseReportPublishedEvent` (decision 9, simpler form).
- `isSourcePolicyOverrides` is still hand-written. It reads the persisted home configuration, so
  it belongs to phase E (E3).
- First load, against a build of `f9f963c1`: gzip went from 341,510 B to 341,980 B (+470 B) and
  brotli from 298,319 B to 299,178 B (+859 B). No `Bundle-Growth:` line was needed.

## Execution note (2026-12-07): packet E3, merge bundles, snapshots and the home config

Executed on `plan-148-e3-portable-documents-and-config-schemas`, on top of
`f9f963c1`, as item `r5-148-E3` of the 2026-12-06 campaign.

- **Oracles first, on unchanged code.** `packages/report-core/src/portable-document-corpus.test.ts`
  (new, append-only samples): six frozen document texts (merge bundles
  version 1, 2 and 3, the legacy rows with their genuine pre-VCS hashes;
  snapshots at schema versions 1, 2 and 3) read through `parseUsageMergeBundle`
  and `parseUsageSnapshot` with their parsed results pinned whole, and an
  envelope characterization table per document kind (92 merge bundle cases,
  162 snapshot cases, every pair of non-overlapping faults included), each
  case accepted with a digest of its exact output or refused with its exact
  message. In `packages/local-machine/src/machine-config.test.ts`: unknown
  keys at every tolerant level kept through reads, updates and writes, a
  `machine.json` with an extra key, unknown keys refused in `github`, its
  accounts and `jira`, `null` refused for each optional section, a repository
  module with an unknown key, and the bounds of each section. All passed on
  `f9f963c1` before any conversion.
- **Conversion.** The envelopes are decoded version first (decision 4), then
  strictly, with the row guards of E1 unchanged and the shared hand guards
  embedded through `Schema.declare`; the config reader decodes the document,
  alias entries, `cursor` and `machine.json` tolerantly and `github`, its
  accounts and `jira` strictly inside their own guard. Every schema is used
  as a yes or no: each parser returns new envelopes over the original values,
  and the config readers return and write back the value they were given.
  Messages are byte-identical; the ten characterization rows that changed are
  the decision 4 rows (a present, unsupported version with an unknown key),
  five per document kind, each named in its commit. Two Effect defaults
  differ from the hand guards and were matched explicitly: `Schema.isInt` is
  a safe-integer check (cursor durations use `Number.isInteger`), and
  `Schema.Array` reads holes as `undefined` (config arrays skip holes as
  `Array.prototype.every` did).
- **Store-copy comparison** (operator answer of 2026-12-06):
  `tools/compare-stored-guards.ts` on a `VACUUM INTO` copy of the real store,
  on the branch and on a detached worktree of `f9f963c1`: byte-identical
  outputs. The copy and the worktree were deleted.
- **First load**: 341,510 B gzip on base and head, 0 B change
  (`bun bundle/closure-delta.ts`); the browser imports only a type from
  `snapshot.ts`.
- **Residual hand guards** embedded, not converted: `isUsageMachine`,
  `isStrictIsoTimestamp`, `isUsageReportWarnings`, `isJsonSafeObject`
  (report-core `serialized-usage-validation.ts`), `parseProviderStatusDataset`;
  in the config, `isCampaignLabelOverrides` and `isProjectGroupConfigArray`
  (C5), `isSourcePolicyOverrides` (phase E guard), `isRoutingConfigShape`
  (C4), `isDelegationConfigShape` (C3), `parseSkillConfigInput` (C6).

## Execution note (2026-12-07): packet C6, skills inputs

Packet C6 converted the skills input parsers to Effect Schema on
`plan-148-c6-skills-input-schemas`, on top of `f9f963c1`. The parsers are
`parseSkillConfigInput`, `parseSkillMutationInput`, `parseSkillToggleInput`,
`parseSkillTargetDirectoryInput`, `parseSkillName`, `parseTargetId` and
`parseSkillMarkdownWriteInput`. The commits:

- `a9e134e2` and `f099468a`: a 309-row characterization table
  (`packages/skills/src/input-parsers.characterization.test.ts`), recorded
  on the hand parsers first.
- `b349f4a0`: `effect` added to `packages/skills/package.json`.
- `f7a741ab`: the conversion.

The table passes unchanged after the conversion.

- **Decision 2 does not apply inside skills.** Every skills parser has always
  dropped unknown keys at every level, not only the config reader. So
  `packages/skills/src/validation.ts` keeps its own copy of `foreignFormat`
  only (errors `all`, unknown keys ignored). It is a deliberate duplicate of
  `report-core/src/schema-boundary.ts`, because skills may import no
  workspace package.
- **Decision 7 does not apply.** Messages keep their exact text. Each message
  is built from the first issue, the same way the hand parsers wrote it.
- **Two custom schemas keep acceptance unchanged.** Target- and
  connector-keyed records use `Schema.declareConstructor`: each entry's id
  is checked, then its value, in key order. With unknown keys ignored,
  `Schema.Record` silently drops a key that fails its key schema. String
  arrays use `Schema.declare`: `Schema.Array` refuses a hole that the hand
  parser skipped.
- **Bridge left for phase E.** `web-contract/src/skills.ts:110` keeps
  `handParser(parseBoundedSkillConfig, …)`. `parseSkillConfigInput` reads
  persisted config, so its bridge goes at the end of phase E.
- **First load.** Initial closure, gzip, measured with `closure-delta.ts`
  against a build of `f9f963c1`: 341,510 B before, 341,559 B after, +49 B
  (brotli -95 B). No `Bundle-Growth:` line was needed.

## Execution note (2026-12-07): packet C3, delegation vocabularies

Executed on `plan-148-c3-delegation-schemas`, on top of `7df7484b`, as item
`r8-148-C3` of the 2026-12-06 campaign. Converted: `parseDelegationReviewResult`
and `parseDelegationWorkerOutput` (`delegation-result.ts`),
`parseDelegationRequest` and `parseDelegationSelection` (`delegation-request.ts`),
`parseDelegationQualification` (`delegation-qualification.ts`),
`parseDelegationConfig` and `isDelegationConfigShape` (`delegation-policy.ts`).
`isDelegationUuid` and `isDelegationIdempotencyKey` stay scalar predicates.
`delegation-vocabulary.ts` and `delegation-contracts.ts` hold no parser and
are unchanged. No `handParser(` use names a delegation parser, so no contract
changed.

- **Classification** (phase rule of phase C, by what the parser reads):
  - wire only: `parseDelegationRequest`, `parseDelegationWorkerOutput`;
  - wire with stored reach: `parseDelegationSelection` (the stored
    `selection_json`, through `delegation-job.ts` `parseStoredSelection`),
    `parseDelegationReviewResult` (the stored `result_json`, through
    `parseDelegationJobResult`), `parseDelegationQualification` (the engine
    re-checks a stored qualification read by `readDelegationQualification`);
  - persisted config, not the store: `parseDelegationConfig` and
    `isDelegationConfigShape` (the routing config and the home config
    reader, which embeds the shape guard since E3).
- **Oracles first, on unchanged code.** One characterization table per
  module, recorded on the hand parsers and committed before its conversion:
  `delegation-result` (529 cases, including stored `result_json` through
  `parseDelegationJobResult`), `delegation-request` (1,060 cases, including
  stored selections), `delegation-qualification` (2,959 cases, including
  stored shapes), `delegation-policy` (1,932 cases, each the shape answer,
  a digest of the config and the full issue list with paths, reasons and
  order). The cases cover every key, the step past each bound (the
  qualification's byte bound exactly at it and one byte past it), unknown
  keys at each level, wrong types, holes, integers past `MAX_SAFE_INTEGER`,
  every pair of the listed request, selection and config faults, and every
  pair of faults inside one entry (config defaults, route, rule with its
  match and selector, requirements, preferences and model; the request's
  client, checkout and range scope). Every table passes unchanged after
  every conversion; the cases added after review were recorded on the base
  commit's hand parsers too.
- **How the schemas are used.** Each parser keeps its own flow: field schemas
  (through `acceptedBy`) locate the issue the hand parser reported, and one
  schema decoded with `decodeOwned` decides acceptance. The result is built
  in the same key order from the original values (the qualification keeps
  the stored text lists themselves). The tolerant config parser keeps its
  per-entry issues, kept defaults and first-wins duplicates. Three helpers
  shared by the four modules are exported from `delegation-request.ts`,
  which the other three already import: `acceptedBy`, `BoundedText`,
  `BoundedList` (a length check before any entry is read, as the hand
  parsers did).
- **Store-copy comparison.** `tools/compare-stored-guards.ts` gained a
  `delegation` family (jobs through `queryDelegationJobs`, evaluations
  through `queryDelegationEvaluations`, qualifications through
  `readDelegationQualification` then `parseDelegationQualification`; counts
  and sorted-id digests only). On a `VACUUM INTO` copy of the real store, the
  branch and a detached worktree of `7df7484b` gave byte-identical outputs.
  The copy and the worktree were deleted.
- **Hand guards still embedded** through `Schema.makeFilter` or
  `Schema.declare`: `isPrintableSkillObservationText`,
  `isRenderableMultilineText`, `normalizeCheckoutPath`, `isRoutingId`,
  `isDelegationUuid`, `isCanonicalInstant`, `isExecutorAccountFingerprint`,
  `parseDeclaredAt`, `isRecord`; in the qualification, the serialized byte
  bound and the cross-field invariants (`holdsInvariants`) still run beside
  the schema.
- **Suppressions**: all kept and still reported as needed by Biome: the file
  size suppressions of `delegation-policy.ts` (1,108 to 1,151 lines) and
  `delegation-qualification.ts` (1,305 to 1,238 lines), and the three
  `legacy, plan 127` complexity suppressions (policy one, qualification two).
  None added.
- **Residual difference outside JSON.** The strict decode refuses an object
  with a symbol key, which the hand parsers ignored (they read
  `Object.keys`); the qualification schema may read an inherited key that
  the hand parser refused. Neither shape can come from `JSON.parse`, a
  stored column or a config file.
- **First load** (`bun bundle/closure-delta.ts` against a build of
  `7df7484b`; `parseDelegationConfig` reaches the browser through the
  delegation settings model): gzip 344,228 B to 344,333 B (+105 B), brotli
  300,983 B to 301,152 B (+169 B). No `Bundle-Growth:` line was needed.

## Execution note (2026-12-07): packet E2, review attempts

Executed on `plan-148-e2-review-attempt-stored-rows`, on top of `a4dc942d`,
as item `r8-148-E2-review` of the 2026-12-06 campaign. The review attempt
family is not in the E2 list above; the seam inventory names it
(`review_attempts.*`).

- **Oracle first, on unchanged code** (`51654a28`):
  `packages/report-core/src/work-attempts-characterization.test.ts`, 1,882
  stored shapes fed through `parseReviewAttempt`, `parseReviewAttemptScope`,
  `parseReviewHarnessGuarantee` and `unreadableReviewAttemptFromColumns`, each
  result pinned whole (refused, or the sha256 of the exact output with key
  order, holes and `-0` included): every state, result kind, acceptance and
  release evidence, each optional column absent and present, scope files at
  and over the bound, each file status and coverage, repository prefixes,
  one over each bound, extra keys at each level, array holes, unsafe
  integers, a declaration absent and present. Store cases in
  `review-attempt-store.test.ts` read planted columns through
  `queryReviewAttempts`. All passed on `a4dc942d` before any conversion.
- **Conversion** (`264c383c` scope, `2b329d89` guarantee, `c768078a`
  attempt): each parser checks its input with one `storedGuard` (unknown keys
  refused at every level, the scope and guarantee schemas nested in the
  attempt schema) and builds its result from the original values, with the
  same normalization (instants, checkout path). The leaf checks reuse the
  predicates the hand guards used and the cross-field rules are filters, so
  acceptance is unchanged; the table passes unchanged. The setting source
  and tool lists keep their hand check as a declared guard, because
  `Array.prototype.every` skips holes and an element-wise array schema would
  refuse them. One known difference outside JSON: an own symbol key, which
  `Object.keys` ignored and the schema refuses; no caller can produce one (the
  store builds the attempt as an object literal from columns and
  `JSON.parse` output, the collector builds the scope as a literal). The
  failure policies stay in the store (a JSON column that does not decode
  fails the read as `corrupt`; a refused row is skipped, counted and listed
  by `unreadableReviewAttemptFromColumns`, unchanged).
- **Hand guards still embedded**: `parseExecutorDeclarations` (the store
  re-parses the stored declaration with it first; the attempt schema checks
  only an object or `null`), and `unreadableReviewAttemptFromColumns`, kept as
  it was so the release tuple of a refused row cannot move.
- **Store-copy comparison** (operator answer of 2026-12-05):
  `tools/compare-stored-guards.ts` gained a `reviewAttempts` family
  (`64d00ce5`) that reads every stored attempt through `queryReviewAttempts`,
  one read per (machine, target, state) partition. On a `VACUUM INTO` copy of
  the real store, the outputs of the branch and of a detached worktree of
  `a4dc942d` were byte-identical (no truncated read, no stored row newly
  rejected). The characterization table remains the evidence for shapes a
  store copy does not hold. The copy and the worktree were deleted.
- **First load**: the converted parsers stay out of it. They sit in a lazy
  chunk two route nodes share; the initial closure grew by 120 B gzip (brotli
  +111 B), one more export of the shared Effect Schema chunk and the chunk
  renames it causes (`bun bundle/closure-delta.ts` against a build of
  `a4dc942d`).

## Execution note (2026-12-07): packet E2, collection facts

Executed on `plan-148-e2-collection-fact-stored-rows`, on top of `b9546b58`,
as item `r9-148-E2-collection-facts` of the 2026-12-06 campaign. It covers
four stored fact families that collection keeps beside the usage rows: Codex
work observations, skill observations, session launch edges with their
evidence, and RTK savings enrichments.

- **Oracles first, on unchanged code** (`f3bc39b3`).
  `packages/report-core/src/collection-facts-characterization.test.ts` is a
  table of 1,137 stored shapes fed through `parseCodexWorkObservation`,
  `parseSkillObservation`, `parseSessionLaunchEdge` and
  `parseSessionLaunchEvidence`. Each result is pinned whole: refused, a thrown
  class and message, or the sha256 of the exact output. The RTK guard has its
  own table in `packages/usage-store/src/rtk-savings.test.ts`, with
  `rtkSavingsFromRow` pinned beside it. Store-level cases read tampered rows
  back through `queryCodexWorkObservations`, `querySkillObservations`,
  `querySessionLaunchEdges` and `queryReportRows`, and count the refused rows.
  All of them passed on `b9546b58` before any conversion.
- **Conversion, one family per commit** (`6bcfc587`, `0b7317e1`,
  `2600da3b`, `da69bd3d`). Each guard is now an Effect schema used through
  `storedGuard`, a yes or no answer. Each parser still builds its result from
  the original values: instants are normalized, skill texts are trimmed, and a
  missing nullable skill field reads as `null`. Cross-field rules are filters
  that reuse the old comparisons on normalized instants. The tables pass
  unchanged. Two Effect defaults had to be matched. First, `Schema.Array`
  refuses an array hole, but the hand guard skipped holes in an asynchronous
  Codex request's question list, so that list is a declared array. Second,
  `Schema.optionalKey` refuses an `undefined` value, but the skill
  store passes column values as they come, so nullable skill fields use
  `Schema.optional`. The RTK schema lives in usage-store beside its type and
  uses report-core's `storedGuard`. Failure policies are unchanged: the stores
  skip and count, an import rejects. No query, schema version or migration
  changed.
- **Inputs outside the table.** The parsers receive parsed JSON and object
  literals that stores and collectors build. Symbol keys, accessors and
  inherited properties never reach them, so the tables leave them out. Effect
  answers differently on those inputs: it refuses a symbol key that
  `Object.keys` ignored, and it reads an inherited property.
- **Comparison family** (`59bed969`). `tools/compare-stored-guards.ts` gains
  `collectionFacts`. It reads the three tables back through their store
  queries, partitioned so that no read is truncated. It reports counts, the
  skipped counters (the three skill refusal counters included), failed and
  truncated reads, rows no read reached, and sha256 digests of the returned
  values. The RTK enrichments are read by `queryReportRows`, so the existing
  `usageRows` family covers them.
- **Store-copy comparison** (operator answer of 2026-12-06): the tool ran on a
  `VACUUM INTO` copy of the real store, once on the branch and once on a
  detached worktree of `b9546b58` with the tool file copied in. The two
  outputs were byte-identical, `usageRows` included. No read was truncated,
  failed or left rows unread. The copy and the worktree were deleted.
- **First load**: 347,550 B gzip on the base and 347,610 B on the branch, +60 B
  (brotli +36 B), measured with `bun bundle/closure-delta.ts` against a
  build of `b9546b58`. Browser-side modules import both converted report-core
  modules: the Work attention client takes `CODEX_WORK_BOUNDS` and the skills
  contract takes `isPrintableSkillObservationText`. The growth is in the
  `schema-boundary` chunk. No `Bundle-Growth:` line was needed.
