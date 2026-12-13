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
| 0 | 0 | Spike and measurement (thrown away), ADR | DONE on 2026-12-06: ADR 0106; the spike was measured and not merged |
| A | A1 | Shared boundary helper in report-core; `effect` dependency; import rules | MERGED to main as #131 (`e9918dcd`, 2026-12-06) |
| A | A2 | Control plane: acceptance corpus written first, then `rendezvous.ts` | MERGED to main as #131 (`e9918dcd`, 2026-12-06) |
| A | A3 | Control plane: `contracts.ts` commands and requests | MERGED to main as #131 (`e9918dcd`, 2026-12-06) |
| A | A4 | Control plane: `contracts.ts` outputs, completion, status, events, errors | MERGED to main as #131 (`e9918dcd`, 2026-12-06) |
| B | B0 | web-contract tests go through the Standard Schema seam (still valibot) | MERGED to main as #144 (`f78d377b`, 2026-12-07) |
| B | B1 | Effect twins of the shared contract conventions and error map | MERGED to main as #144 (`f78d377b`, 2026-12-07) |
| B | B2–B4 | Contract families in three groups (table in phase B) | MERGED to main (B2, B3) as #144 (`f78d377b`, 2026-12-07), (B4) as #190 (`4fb56a0e`, 2026-12-09) and (B4, Work attempts) as #211 (`ab54c995`, 2026-12-09) |
| B | B5 | Remove valibot from the workspace | MERGED to main as #211 (`ab54c995`, 2026-12-09) |
| C | C1–C6 | report-core wire vocabularies, one family per packet | MERGED to main (C1) as #156 (`076ae0b7`, 2026-12-07), (C2) as #210 (`0025c356`, 2026-12-09), (C3) as #177 (`7c32de02`, 2026-12-07), (C4) as #214 (`e5bb4928`, 2026-12-09), (C5) as #192 (`521d9b17`, 2026-12-09) and (C6) as #160 (`5b719997`, 2026-12-07) |
| D | D1 | Server-side structure of the four session query outputs | The four output contracts use the C2 result schemas in this change (2026-12-13) |
| D | D2 | Served-revision JSON (`row_json`, `support_json`) | MERGED to main as #223 (`eae63df8`, 2026-12-10) |
| D | D3 | Environment values that are parsed but not validated | MERGED to main as #148 (`aae2afbb`, 2026-12-07), #208 (`2aa6b21e`, 2026-12-09) and #221 (`6096c9ab`, 2026-12-10) |
| D | D4 | Foreign tool outputs (`gh`, `acli`) with foreign parse options | MERGED to main as #137 (`3dae8e5d`, 2026-12-06) |
| E | E1 | Stored usage rows (merge-row guard) on the plan 133 seam | MERGED to main as #145 (`a5e08f82`, 2026-12-07) |
| E | E2 | Other stored facts, one table family per commit | MERGED to main as #183 (`ebe0f38c`, 2026-12-07), #194 (`cc60b30e`, 2026-12-09), #197 (`60957bcd`, 2026-12-09), #201 (`dff71913`, 2026-12-09), #219 (`c0ee0085`, 2026-12-10) and #233 (`9b954ed8`, 2026-12-11); the 2026-12-13 follow-up covers the nested `parseApiPriceMeasurement` and corrects the classification of the C2 result readers |
| E | E3 | Merge bundles, snapshots, machine config | MERGED to main as #157 (`582083bc`, 2026-12-07) |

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

## Execution note (2026-12-07): packet B4, Work attention and Work threads

Executed on `plan-148-b4-work-contract-schemas`, on top of `7df7484b`.

- **Split.** This half converts `packages/web-contract/src/work.ts` and
  `work-threads.ts` and their consumers. The Work attempts family
  (`work-attempts.ts` and `apps/web/src/lib/server/rpc/work-attempts.ts`) moves to
  the next item, after plan 137 packet D step 5 rewrites its availability
  envelopes. `work-routing.ts` was already converted by B3.
- **Oracles first** (`4a7e3dcd`, on unchanged code): `work.test.ts` and
  `work-threads.test.ts` validate through `standardValidate`, and rows, episodes
  and detail data are read through the procedure outputs that embed them. A
  characterization table per procedure records the whole decoded value of each
  accepted case and the faulty paths of each refused one. Accepted list, detail
  and command answers pin the normalization of the frozen parsers (missing
  optional keys become `null`, timestamps become canonical, unknown observation
  keys are dropped).
- **Conversion** (`4cdea41a`). Each procedure input and output is wrapped
  once with `contractSchema`; nested schemas stay raw; outputs read plain finite
  JSON first (`jsonWire`). The `parse*Output` helpers keep their names and use
  `ownedParser`. The exported types derive from the schemas, and every consumer
  type-checks unchanged. `rpc/work.ts` decodes inside its existing `try`, so a
  refusal and a throwing decode are both `Unavailable`. The attention client
  checks its input with `ownedParser` and still throws before any request.
- **New helper `taggedUnion(tag, members)`** in `schema-conventions.ts`. It
  reads the tag first, the way valibot `variant` did, so an unknown or missing
  tag is refused at the tag's path. `Schema.Union` reports it at the union's
  path, which would have moved recorded paths (fact kind, scope kind, resume
  kind, command `ok`).
- **Bridges kept for phase E** (decision 9). `frozenSchema` is a local adapter
  over `handParser` that refuses a parser's `null` and keeps its normalized
  value. It wraps `parseWorkThread`, `parseWorkThreadLink`,
  `parseWorkThreadEvent`, `parseCheckoutStatusObservation`,
  `parsePullRequestObservation`, `parseJiraIssueObservation`, the local
  `apiValue` over `parseApiPriceMeasurement`, and `parseWorkThreadCommand`
  (packet C4 converts that one).
- **Malformed input refused differently.** Each of these cases is marked
  "Effect Schema" in the tables. Unknown keys are all reported, where valibot
  stopped at the first. An array is refused at the root, where valibot read it
  as an object; the attention input even accepted `[]` as `{}`. A domain parser
  that throws, instead of answering `null`, is now one issue rather than an
  exception. No other recorded case changed.
- **First load** (`bun bundle/closure-delta.ts` against a build of
  `7df7484b`): gzip went from 344,228 B to 344,280 B (+52 B) and brotli
  from 300,983 B to 301,045 B (+62 B). No `Bundle-Growth:` line was needed.

## Execution note (2026-12-07): packet C5, campaign labels and the merge preview proof

Executed on `plan-148-c5-campaign-label-and-merge-proof-schemas`, on top of `a4dc942d`, as item
`r8-148-C5` of the 2026-12-06 campaign. The item was cut so that it changes no stored-row verdict:
it converts the two report-core modules that read requests and the home config file, never the
store, and lists the rest.

- **Oracle first.** `packages/report-core/src/campaign-label-and-merge-proof-characterization.test.ts`
  (`7a198e10`, 177 cases), recorded on the hand parsers: `parseCampaignLabelOverrideMutation`,
  `parseCampaignLabelOverrides`, `isCampaignLabelOverrides` (true exactly when the parser accepts)
  and `parseMergePreviewProof`, each case accepted with its exact output or refused with its exact
  message. It covers missing, extra, symbol-keyed and non-enumerable keys, class instances, empty
  and over-long keys and labels in bytes and in characters, untrimmed labels in both modes, the
  entry and byte bounds and one over, holes, and which failure wins when several apply. It passes
  unchanged after the conversion.
- **Converted.** `campaign-label.ts` (`b8dca144`): the key, the operator's label (trimmed, then
  bounded) and the stored label (bounded on its trimmed text, then refused unless trimmed) are
  string schemas with their checks; the rename and the stored list are declared schemas that read
  the fields in the hand parser's order (shape, key, then in the list whether an earlier entry holds
  the key, then label; the entry bound before the entries, the 2 MiB bound after). The shape is
  counted with `Object.keys` and `Object.hasOwn`, as before: a struct schema would also refuse an
  extra symbol key, or an extra key beside a non-enumerable declared one, which these formats
  accept. `merge-proof.ts` (`552b113e`): `parseMergePreviewProof` decodes a declared schema of the
  same shape over the two scalar guards and still freezes its result. Every message is
  byte-identical (decision 7 exception: the campaign messages reach the Report page and the control
  plane); names, signatures and thrown classes are unchanged.
- **Bridges removed.** `web-contract/src/report.ts` (`2e8f2d2b`): the campaign rename input is
  `contractSchema` over a copy of `CampaignLabelOverrideMutationSchema`, the override list result is
  `contractSchema` over a JSON-checked struct around `CampaignLabelOverridesSchema`, bounded at
  the served bootstrap budget as before. The public answer is unchanged: a refused rename is still
  one issue at the root (the rename schema reports its first failing check at the root rather than at
  the field, for that reason), the B1 characterization in `handler.server.test.ts` passes unchanged,
  and a refused result is still oRPC's internal output failure. Only the wording of a refused
  rename's issue changes, from `Invalid campaign label mutation.` to the parser's own message
  (which carries no input value); the B1 answer abstracts issue wording.
- **Stays hand-written, and why.** The merge scalar brands (`isMergeDocumentDigest`,
  `isMergeConfirmationToken`, `parseMergeDocumentDigest`, `parseMergeConfirmationToken`),
  `served-revision.ts` and `canonical-instant.ts`: a predicate over one string is the filter
  itself, and no consumer needs a schema. `project-group.ts`: `parseProjectGroupConfigs` re-reads
  the stored served local context (`usage-store/src/served-report-store.ts`, a failed read throws)
  and `isProjectGroupConfigArray` is part of `parseUsageReportPayload`, which the focused report
  applies to stored served support; they belong with the served revision family of phase E (with
  D2, after C2), where a store-copy comparison covers served revisions.
- **Inventory of `packages/report-core/src` after C5.** Every `export (const|function) (parse|is)[A-Z]`
  not yet Effect-backed, classified by what it reads (the phase rule):

  | Kind | Owner | Parsers and guards |
  |---|---|---|
  | Wire | C2 | `session-query.ts` (requests and their server envelopes; the presentation row and the page, lookup, neighbour and campaign children results are shared with stored, see the served revision row below), `session-detail.ts` (`parseSessionDetailAnchorResult` is shared with stored, see the served revision row below), `session-detail-request.ts`, `session-vcs.ts` (resolve request and response; `parseSessionVcsContext` is shared with stored and with the collectors, see the served revision row below; `isSessionVcsContext` is also embedded in the stored row guard of E1 and is the collector cache reviver's check of a cached row's `vcs`, `local-collectors/src/collector-cache.ts`), `focused-report-query.ts` requests and scope (`parseFocusedReportQueryResult` is shared with stored, see the served revision row below); the nested `parseTokenFlow` (`observatory.ts`) and `parseApiPriceMeasurement` (`provenance.ts`, also read by `web-contract/src/work-threads.ts`) go with the results they are nested in, so they are shared as well |
  | Wire | C3 | `delegation-request.ts` (`parseDelegationSelection` is shared with stored, see the row below), `delegation-policy.ts` (`parseDelegationConfig` and its guard `isDelegationConfigShape`, both of which also read the home config: `local-machine/src/routing-config.ts`; `isDelegationConfigShape` is also used directly by `local-machine/src/machine-config.ts`), `delegation-result.ts` (`parseDelegationReviewResult` is shared with stored, see the row below), `delegation-vocabulary.ts` (its vocabularies, used by the parsers above; its only exported predicate `isLiveDelegationState` is a scalar, see below); `parseDelegationEvaluationInput` (`delegation-job.ts`, MCP and engine command input). `delegation-qualification.ts` is shared with stored, see the row below |
  | Wire | C4 | `work-routing-vocabulary.ts`, `work-thread.ts` commands (`parseWorkThreadLink` is shared with stored, see the row below), `work-executors.ts` (`isRoutingConfigShape`, which also guards the home config; `parseExecutorDeclarations` is shared with stored, see the row below), `work-attempts.ts` (`parseReviewTargetDeclarations`, home config and settings input) |
  | Wire **and** stored (shared) | C3 or C4 for the wire side, **E2 for the stored side**: whichever comes first runs the store-copy comparison phase E requires before it changes what the parser accepts | `delegation-qualification.ts` `parseDelegationQualification`: wire (CLI, MCP, web server) and the stored `delegation_qualifications.qualification_json`, re-read by `usage-engine-runtime/src/delegation.ts` through `usage-store/src/delegation-store.ts`. `delegation-request.ts` `parseDelegationSelection`: wire (engine command) and the stored delegation job's selection (`parseStoredSelection` in `delegation-job.ts`, inside `parseDelegationJob`). `delegation-result.ts` `parseDelegationReviewResult`: wire (the worker's final message, through `parseDelegationWorkerOutput`) and the stored delegation job's result (`parseDelegationJobResult` in `delegation-job.ts`, inside `parseDelegationJob`, read through `usage-store/src/delegation-store.ts`); a stored review it stops accepting makes the job fail re-validation. `work-executors.ts` `parseExecutorDeclarations`: wire (web, engine command), the home config (`local-machine/src/routing-config.ts`) and the stored `review_attempts.declaration_json` (`usage-store/src/review-attempt-store.ts` `declarationFromJson`) and legacy reservation rows (`usage-store/src/review-reservations.ts` `legacyPoolOf`); an entry it stops accepting reads as a `null` declaration or pool, silently. `work-thread.ts` `parseWorkThreadLink`: wire (commands) and the stored `work_thread_links` rows (`usage-store/src/work-thread-rows.ts` `linkFromRecord`, a refused row fails the read), and the session links `usage-store/src/work-thread-session-evidence.ts` derives from stored `work_session_branches` rows (it also checks a scope's links with it) |
  | Wire **and** stored (shared, served revision family) | C2 for the wire side, **phase E served revision family (with D2) for the stored side**: the phase E store-copy comparison of the served revision family is required before a packet narrows any of them | `session-query.ts` `parseSessionPageResult`, `parseSessionCampaignChildrenResult`, `parseSessionNeighborResult` and `parseSessionLookupResult`, `session-detail.ts` `parseSessionDetailAnchorResult`, `focused-report-query.ts` `parseFocusedReportQueryResult`: wire (web server, `apps/web/src/server/revision-query-runner.server.ts`; the focused result also in `web-contract/src/report.ts`) and every query result `usage-store` computes from a stored served revision (`usage-store/src/served-query-catalog.ts` `executeServedRevisionQuery`, called by `usage-store/src/served-report-store.ts` on every served revision query read and bootstrap support read, and through `validateServedRevisionQueryCatalog` when the current served revision is validated); a result it stops accepting fails the read. Nested in those results, and so shared too: `parseSessionPresentationRow` (also in `parseFocusedReportSupport`, stored), `parseApiPriceMeasurement`, `parseTokenFlow`. `session-vcs.ts` `parseSessionVcsContext`: wire (session detail, `apps/web/src/lib/features/sessions/detail/session-vcs-summary.svelte`), stored (`usage-store/src/session-query-sqlite.ts` on a served revision's `source_row_json`, and inside `parseSessionDetailAnchorResult`), the last check on values the collectors build from harness history (`local-machine/src/claude-session-facts.ts`, `local-machine/src/internal/codex-history.ts`, `local-collectors/src/collectors/opencode.ts` from the session directory's git repository, `local-collectors/src/codex-history.ts`) and the reviver of the Codex session cache (`local-collectors/src/codex-history.ts` `reviveCachedSession`, a refused value is a cache miss); a packet that narrows it must also check it against a collector corpus first. `isSessionVcsContext` is a try/catch wrapper of this parser, so it is also the `vcs` check of E1's stored row guard (`serialized-usage-validation.ts`, every served row read in `served-report-store.ts`), of E3's merge bundle and snapshot row schema (`serialized-usage-row-schema.ts`) and of the collector row cache reviver (`local-collectors/src/collector-cache.ts`). A packet that narrows it needs the E1 store-copy comparison as well as the served-family one and the collector corpus |
  | Wire | **none** | `provider-quota.ts`: `parseProviderQuotaHistoryRequest` and `parseProviderQuotaHistoryResult` (web Query identities and options, web server, and two `parsedSchema` bridges in `web-contract/src/report.ts`). No phase C row names `provider-quota.ts` |
  | Stored (phase E served family, with D2) | E | `project-group.ts` (`parseProjectGroupConfigs`, `isProjectGroupConfigArray`, `isProjectGroupConfig`, `isProjectSourceSelector`; `isProjectGroupConfigArray` is also the guard of the home config's `projectGroups` section, `local-machine/src/machine-config.ts`, persisted config, so a packet that narrows these must also check the home config corpus; `parseProjectGroupConfigs` also reads the control plane's project group command, `usage-engine-control/src/contracts.ts` and `usage-engine-runtime/src/live.ts`, wire; `parseProjectGroupConfigs` is also nested in the focused breakdown result (`context.projectGroupConfigs`), so it is shared with the served revision family row like `parseTokenFlow`), `report-data.ts` `parseUsageReportPayload`, `datasets.ts` `parseReportDatasets`, `focused-report-query.ts` `parseFocusedReportSupport`, `provider-status.ts` (`parseProviderStatusDataset`, `isProviderStatusDataset`, `parseProviderLimitWindow`) |
  | Stored | E1 | `serialized-usage-validation.ts` (`isSerializedUsageRow`, `isSerializedUsageRowShape`, `isSerializedUsageRowSource`, `isUsageMachine`, `isUsageReportWarnings`, `isStrictIsoTimestamp`, `isJsonSafeValue`, `isJsonSafeObject`), embedded by E1 and E3 |
  | Stored | E2 | `delegation-job.ts` (`parseDelegationJob`, its scope, executed scope, guarantee and result parsers, `parseDelegationEvaluation`), `work-attempts.ts` (`parseReviewAttempt`, `parseReviewAttemptScope`, `parseReviewHarnessGuarantee`), `work-thread.ts` (`parseWorkThread`, `parseWorkThreadEvent`), `work-attention.ts` (`parseClaudeDesktopSessionObservation`, `parseClaudeDesktopTurnDeclaration`, `parsePullRequestObservation`, `parseCheckoutStatusObservation`, `parseJiraIssueObservation`), `work-executors.ts` `parseExecutorObservation`, `provider-quota.ts` `parseProviderQuotaObservation`, `codex-work-observation.ts` `parseCodexWorkObservation`, `skill-observation.ts` `parseSkillObservation`, `session-lineage.ts` (`parseSessionLaunchEdge`, `parseSessionLaunchEvidence`); each is also the collectors' constructor check and some the collector caches' reader |
  | Persisted config | E3 (embedded), phase E guard | `source-control.ts` `isSourcePolicyOverrides` |
  | Foreign tool output (D4 kind) | none named | `work-attempts.ts` `parseClaudeStreamJsonLine` (Claude Code `stream-json`), `work-attention-native.ts` `parseClaudeDesktopSessionFile` (the Claude Desktop registry). D4 lists only the `gh`, `acli` and session VCS readers |
  | Scalar predicate (stays) | — | `canonical-instant.ts`, `served-revision.ts`, `merge-proof.ts` brands, `harness-metadata.ts` `isHarnessKey`, `time-zone.ts`, `types.ts` (`isOriginProvenanceKind`, `isSessionOrigin`), `datasets.ts` `isRecord`, `model-identity.ts` `parseModelIdentity` (a string normaliser, not a validator), `skill-observation.ts` `isPrintableSkillObservationText`, `skill-observation-evidence.ts` `isSkillObservationTier`, `source-control.ts` `isCollectionSourceId`, `delegation-request.ts` (`isDelegationUuid`, `isDelegationIdempotencyKey`), `delegation-vocabulary.ts` `isLiveDelegationState`, `delegation-job.ts` `isDelegationVerdictForKind`, `focused-report-query.ts` `isFocusedTimelineDimension`, `session-query.ts` (`isSessionSortField`, `isSessionFieldFilterKey`, `isLocalTimeHour`, `isLocalTimeWeekday`), `provider-quota.ts` `isCodexQuotaAvailabilityWindow`, `work-attempts.ts` (`isLiveReviewAttemptState`, `isCheckoutPathAdmitted`), `work-attention.ts` `isCheckoutReadFailure`, `work-attention-interpretation.ts` `isWorkRequestDeclaration`, `work-thread-situation.ts` `isUnreadRemainder`, `work-thread.ts` (`isBranchRefName`, `isWorkThreadId`, `parseWorkThreadLinkKey`), `work-routing-vocabulary.ts` (`isExecutorAccountFingerprint`, `isRoutingId`), `work-executors.ts` `isExecutorHarness` |

  Already Effect-backed: `source-control.ts` (C1), `merge-bundle.ts` and `snapshot.ts` (E3, with E1's
  row guards embedded), `serialized-usage-row-schema.ts`, `perf-flag.ts`, and now `campaign-label.ts`
  and `parseMergePreviewProof`. Bridges still in `web-contract`: `session.ts` (C2), `report.ts`
  focused requests (C2), provider quota request and result (no owner), project group command and
  revision bootstrap and manifest results (web-contract's own hand parsers), `work-threads.ts` (C4,
  and E2 for the stored observations it reads), `skills.ts` (phase E, C6 note).

  This inventory describes `a4dc942d`; only its served revision family, `project-group.ts` and `parseWorkThreadLink`
  entries were rechecked after main was merged (`7c266c61`). By then main had already moved the delegation vocabulary
  parsers (`parseDelegationRequest`, `parseDelegationSelection`, `parseDelegationQualification`,
  `parseDelegationReviewResult`, `parseDelegationWorkerOutput`, `parseDelegationConfig`, `isDelegationConfigShape`;
  C3, #177) and the stored review attempt parsers (`parseReviewAttempt`, `parseReviewAttemptScope`,
  `parseReviewHarnessGuarantee`; E2, #183) to Effect Schema, each after a store-copy comparison, so those entries are
  done; `delegation-job.ts` remains hand-written.
- **First load** (`bun bundle/closure-delta.ts` against a build of `a4dc942d`; `test:web-bundle`
  and `test:web-client-manifest` pass): gzip 344,231 B to 344,618 B (+387 B), brotli 300,983 B to
  301,419 B (+436 B), almost all of it in the `publication` chunk (+399 B), where the campaign
  label schemas reach the report's Query options. No `Bundle-Growth:` line was needed.

## Execution note (2026-12-07): packet E2, stored work facts

Executed on `plan-148-e2-work-fact-stored-rows`, on top of `d147103e`, as item
`r9-148-E2-work-facts` of the 2026-12-06 campaign.

- **Oracles first, on unchanged code** (`076fcb3c`).
  `packages/report-core/src/work-attention-characterization.test.ts`: 4,256
  stored shapes fed through the five parsers, each result pinned whole
  (refused, or the sha256 of the exact output with key order, holes and `-0`).
  In usage-store, the Jira synchronization checkpoint through
  `queryJiraSyncState` (58 test states) and `recordJiraSyncState` (66
  test states, including the holes only an in-process caller can pass), and rows
  the guards refuse read back through the five readers, counted in `skipped`.
  All recorded on `d147103e`; all pass unchanged on the converted code.
- **Conversion**, one commit per family: pull requests (`39bb3557`), checkout
  status (`d9e75cb9`), Jira issues and the sync checkpoint (`f99b0bb3`),
  Claude Desktop sessions and turn declarations (`dad5ac38`). Each parser
  checks the stored value with one `storedGuard` and builds its result from
  the original values, with the normalization it always applied. These facts
  have always tolerated unknown keys at every level, so each object is a
  `StructWithRest` with a `Record(String, Unknown)` rest: `storedGuard` would
  refuse unknown keys otherwise (decision 6, widen only). Instants are
  `Schema.Unknown` filtered by `normalizeIsoTimestamp`, which reads numbers
  and `Date` values as before. `validJiraSyncState` stays in usage-store (the
  type is store-local) as a `storedGuard` over a local schema; its key lists
  are a `Schema.declare` because the hand guard's `every` skipped an array
  hole that `Schema.Array` would refuse. Names, signatures and failure
  policies are unchanged; these parsers still return `null` for a refused value.
- **Hand guard still embedded**: the Jira sync key list predicate inside its
  `Schema.declare`. No `handParser` use was added.
- **Store-copy comparison** (operator answer of 2026-12-05):
  `tools/compare-stored-guards.ts` gained a `workFacts` family (`333c1c9b`),
  run on a `VACUUM INTO` copy of the real store, on the branch and on a
  detached worktree of `d147103e`: byte-identical outputs, no truncated read.
  The copy and the worktree were deleted.
- **First load**, measured with `closure-delta.ts` against a build of
  `d147103e`: gzip 347,550 B before, 347,608 B after, +58 B (brotli +36 B): the
  `schema-boundary` chunk grows by 68 B, other chunks move by a few bytes. No
  `Bundle-Growth:` line was needed.
- `work-attention.ts` is still above the 1,000-line cap, so its legacy
  suppression stays.

## Execution note (2026-12-07): packet E2, stored delegation jobs and evaluations

Executed on `plan-148-e2-delegation-stored-rows`, on top of `190282c6`, as
item `r8-148-E2-delegation` of the 2026-12-06 campaign. Plan 133's seam is
in place: the delegation store decodes each JSON column with `anyJsonValue`
under fail-read and hands the record to report-core's parsers, so the
conversion lives in `report-core/src/delegation-job.ts`, not in the store.
`delegation-store.ts` is unchanged.

- **Converted** to schemas used as yes or no stored guards (`storedGuard`,
  decision 6): `parseFrozenDelegationScope`, `parseDelegationExecutedScope`,
  `parseDelegationHarnessGuarantee`, the usage, `parseDelegationJobResult`,
  `parseDelegationJob` with its stored request, qualification snapshot and
  selection, `unreadableDelegationJobFromColumns`,
  `isDelegationVerdictForKind` and `parseDelegationEvaluation`. The wire
  parser `parseDelegationEvaluationInput` decides acceptance with one
  schema through `decodeOwned` and names its issues with the same field
  schemas, same text and order. Each stored parser builds its result from
  the original values, in the same key order, instants normalized as
  before. The stored request, its checkout, scope and client keep reading
  keys this version does not know (a rest record) and the parser still
  drops them; the qualification snapshot is still checked for its version
  and id only and kept as stored.
- **Failure policies unchanged**: unparseable text fails the read as
  `corrupt` (the store's seam), a row of the wrong shape is skipped and
  counted, and a refused job is still offered for release through the same
  `unreadable` tuple. The plan's "delegation jobs … null" text was stale.
- **Oracle first, on unchanged code**:
  `packages/report-core/src/delegation-job.characterization.test.ts`, 3,610
  cases through the job and evaluation parsers, the four nested parsers,
  the release columns, the verdict predicate and the evaluation input (with
  each edge label form), accepted ones with the digest of their exact
  output; four store cases in `delegation-store.test.ts` through
  `queryDelegationJobs` (a result kind that disagrees with its review, an
  extra key in a strict nested fact, a qualification with only version and
  id, a request with an unknown key). The table passes unchanged after
  every conversion commit.
- **One Effect behaviour matched explicitly**: C3's `BoundedList` puts its
  length bound on the encoded side, which `storedGuard` does not decode
  (it decodes `Schema.toType`), so the stored lists use
  `Schema.Array(entry).check(Schema.isMaxLength(n))`. The table caught it
  (lists one past their bound read as accepted).
- **ES-03 (qualification half-checked)**: resolved by the engine's full
  re-check (`parseDelegationQualification` on the record
  `readDelegationQualification` returns), not by a stricter store read: a
  full check in the store would refuse rows it accepts today (ADR 0075
  rule 3, decision 6). The store's check of version, id and purpose is
  left as it is.
- **Store-copy comparison**: the delegation family of
  `tools/compare-stored-guards.ts` now also digests the release tuples
  (they were counted by id only, and this packet rewrites how they are
  built). On a `VACUUM INTO` copy of the real store, the branch and a
  detached worktree of `190282c6` with the tool copied in gave
  byte-identical outputs. The copy and the worktree were deleted.
- **Suppressions**: the complexity suppression of
  `parseDelegationEvaluationInput` is removed (Biome reports it as having
  no effect once the issue list is a separate function); the file size
  suppression and the view's complexity suppression stay. None added.
- **Hand guards still embedded**: C3's `parseDelegationReviewResult` and
  `parseDelegationSelection` through `Schema.declare` (C3 exported no
  schema), `isPrintableSkillObservationText` through C3's `BoundedText`,
  `isRenderableMultilineText` and `normalizeIsoTimestamp` through
  `Schema.makeFilter`.
- **Residual difference outside JSON**: as in C3, the strict decode refuses
  an object with a symbol key, which the hand guards ignored; no stored
  column can hold one.
- **First load**: against the branch's base, not the expected 0 B.
  `bun bundle/closure-delta.ts` against a build of `190282c6` reports +55 B gzip (+55 B brotli, +229 B
  raw, verdict "reported", far under the tripwire). The browser reaches
  `delegation-job.ts` through `DELEGATION_JOB_BOUNDS`
  (`web-contract/src/delegation.ts`), and the module's top-level
  `storedGuard(...)` calls are not tree-shaken, so the delegation route
  chunk (outside the report first load) carries the new schemas, and
  `storedGuard` itself now lands in the shared `schema-boundary` chunk,
  which is in the first load: that helper is the +55 B. No
  `Bundle-Growth:` line is needed. Against main at the merge (`cc60b30e`)
  the first load is unchanged (0 B gzip): the shared schema check helper
  the 55 B paid for had landed on main in the meantime.

## Execution note (2026-12-07): packet D3, part 2

Inventory run on `dbdcb0d5` (the part 2 command, 49 lines, then the names read
from the env objects those lines pass on). Scope: the environment reads of the
product processes and their launchers, that is `apps/*/src` and
`packages/*/src` plus the top-level entry and build files of `apps/*` and
`tools/start-production.ts` and `tools/run-web-demo.ts`; test files, test
fixtures, the browser tests and their Playwright configs, and the check and
measurement tools under `tools/` are out of it. Classification:

- **(a) presence flags, left:** `AI_USAGE_DELEGATION_DEPTH`
  (`report-core/src/delegation-vocabulary.ts`), `DBUS_SESSION_BUS_ADDRESS`
  (`usage-engine-runtime/src/pull-request-source.ts` since plan 145 B), and
  `PATH`, a search list with no vocabulary: handed to `Bun.which`
  (`local-collectors/src/claude-command.ts`,
  `local-machine/src/bounded-process.ts`) or walked directly
  (`apps/web/src/server/session-vcs.server.ts` `findExecutable`,
  `local-collectors/src/review-worker.ts` `locateExecutable`). The env objects
  handed to child processes (allow-listed copies) are not reads.
- **`NODE_ENV`, (c) parsed and used without a check, not converted:**
  `effect-runtime/src/resource.ts` (`resolveRuntimeMode`) maps `production` to
  production and `test` to test, and any other value silently means
  development; it only labels the wide events' `runtimeMode`.
- **(b) already validated by a resolver, left:** the runtime paths
  (`usage-engine-control/src/runtime-paths.ts`, `apps/cli/src/usage-paths.ts`),
  the engine instance id, the web runtime mode (its resolver does not check:
  see the STOP below), the two executables, and
  `AI_USAGE_PERF` (part 1). `AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES === '1'`
  stays fail-closed on purpose (plan 135 C): any other value means off.
  `AI_USAGE_SERVICE_VERSION` matches the name grep but is a constant, not a read.
- **(c) parsed and used without a check, converted:** `LOG_LEVEL` (any other
  value meant `info`), `LOG_FORMAT` (any value but `json` meant the terminal
  default) and `AI_USAGE_LOG_DIR` (a relative value was ignored, except under
  `bun run start`).

What changed: `packages/effect-runtime/src/node/log-environment.ts` owns one
`LogEnvironmentError` (variable, issues, never the value) and the reader
helper; `console-sink.ts` and `resolve-log-dir.ts` each own their schema. An
unset variable keeps the default; any set value outside the vocabulary,
including the empty string, is refused. `LOG_FORMAT=pretty` is accepted and
means pretty, because `ConsoleLogFormat` already has it. The engine refuses
before it touches the store, with `startupReason=log-level-invalid`,
`log-format-invalid` or `log-dir-invalid`; the CLI exits with the error; the
production web server refuses to start, because `apps/web/src/hooks.server.ts`
`init` reads the three values as it reads `AI_USAGE_PERF`, in every runtime
mode (the e2e mode included, whose log sink is silent). A CLI command that
needs the engine and finds none running starts a foreground engine with the
CLI's whole environment (`apps/cli/src/usage-engine.ts`), so it is refused
through that engine: the command fails with "Usage engine foreground process
failed.", because the CLI discards the engine's stderr
(`apps/cli/src/runtime.ts`). `tools/start-production.ts` no longer
judges the log directory, so one refusal (the engine's) covers every launch.
No workspace-wide env module was added.

Correction after review (2026-12-07):

- **Names the first list left out, all (b):** `OPENCODE_CONFIG_DIR` and
  `XDG_CONFIG_HOME` (`apps/mcp/src/register.ts`, the resolved directory refused
  when not absolute), and `AI_USAGE_ROOT_DIR` in `apps/mcp/src/main.ts`
  (`delegationConfigCwd`, refused when not absolute). `HOME` is read only as
  the fallback of `AI_USAGE_HOME` in `usage-engine-control/src/runtime-paths.ts`
  (same resolver, refused when not absolute); `GH_TOKEN` is read only by a test
  fixture (`local-collectors/src/test-fixtures/fake-gh.ts`), and
  `ANTHROPIC_API_KEY` appears only in a comment
  (`report-core/src/provider-quota.ts`), so neither is a product read.
- **Product reads outside `apps/*/src` and `packages/*/src`, all (b):**
  `PORT` (`apps/web/start.mjs` and the dev server binding in
  `apps/web/vite.config.ts`, each refused unless a canonical integer from 1 to
  65535); `AI_USAGE_ENGINE_PORT` (`tools/start-production.ts`
  `parseEnginePort`, refused unless a canonical port from 0 to 65535);
  `TMPDIR` (`tools/start-production.ts`, the fallback of `AI_USAGE_TEMP_ROOT`,
  refused when not absolute, as are its `HOME` fallback and the runtime paths
  it reads); `AI_USAGE_SVELTEKIT_PHASE` (`apps/web/sveltekit-output-paths.ts`,
  refused outside the phase list; its refusal message quotes the value, a
  build-time name only); `ORIGIN` (set by `apps/web/start.mjs`, read by the
  adapter hand-off of `apps/web/sveltekit-loopback-adapter.ts`, refused unless
  the canonical origin of the listener). The `AI_USAGE_WEB_ADAPTER_*` prefix is
  not read from the operator: `apps/web/start.mjs` deletes every inherited
  prefixed name and sets its own values. `tools/run-web-demo.ts` reads only
  `PATH` and builds the rest of its environment itself; the root scripts only
  set `AI_USAGE_ROOT_DIR` (to the working directory).
- **`CODEX_HOME`, (b) whose resolver does not check on the engine side:** only
  `apps/mcp/src/register.ts` refuses a relative value. The engine-side readers,
  `local-collectors/src/codex-review-worker.ts` (`codexCommandFor`, an empty
  string counts as unset) and `local-collectors/src/codex-app-server-client.ts`
  (`codexProcessEnvironment`), forward it to the child unchanged.
- **`CLAUDE_CONFIG_DIR`, (b) whose resolver does not check:** read from the env
  objects that default to `process.env` and forwarded to the child unchanged by
  `local-collectors/src/claude-command.ts` (`claudeCommandFor`, an empty string
  counts as unset), `claude-review-launcher.ts` and `claude-review-worker.ts`
  (both pass on the resolved value to the CLI qualification and the launch).
- **STOP met, not converted: the two harness homes (`CLAUDE_CONFIG_DIR`,
  `CODEX_HOME`).** The child is started in the delegation or review checkout,
  so a relative home resolves inside that checkout and the worker runs under
  another sign-in or none, silently. Direction: refuse a relative value, as is
  done for `AI_USAGE_CLAUDE_EXECUTABLE` and `AI_USAGE_CODEX_EXECUTABLE`.
- **STOP met, not converted: the web runtime mode is a (b) whose resolver does
  not check its vocabulary.** `parseRuntimeMode`
  (`apps/web/src/lib/foundation/runtime-mode.ts`) compares
  `VITE_AI_USAGE_DEMO` and `VITE_AI_USAGE_E2E` with `'1'`, so `true`, `yes`,
  ` 1` or `''` silently mean off. Off is the live mode, which reads the real
  history, so this is not fail-closed. The launchers set only `'0'` or `'1'` today (`tools/start-production.ts`,
  `tools/run-web-demo.ts`, `tools/check-web-dev-build-isolation.ts`, the two
  Playwright configs).
- **Web startup:** the production web server refuses to start on a refused log
  setting: `apps/web/src/hooks.server.ts` `init` reads the three values, as it
  reads `AI_USAGE_PERF`. The Vite dev server catches an `init` failure and
  answers every request with it instead.
- **CLI:** it reads only `AI_USAGE_LOG_DIR` and exits 1 with the uncaught
  `LogEnvironmentError` and its stack. `apps/cli/src/main.ts` has no place that
  turns a startup failure into one line (the `Error: …` line of `runnableApp`
  covers only failures of the command itself, not of the layers provided
  around it), so this was left.
- **Layer error types:** the CLI file sink layer now declares
  `LogEnvironmentError`. The engine and web process layer still fails with it
  as a defect, because the engine runtime (`usage-engine-runtime/src/live.ts`)
  and the web read observability declare a layer that cannot fail; the engine
  names the reason anyway because `apps/usage-engine/src/main.ts` reads the
  three values first.
- **`bun run dev`:** turbo's strict environment mode does not pass `LOG_LEVEL`
  or `LOG_FORMAT` to the dev tasks (`turbo.json` `passThroughEnv`), so under it
  they are neither honoured nor refused.

Follow-ups left by this packet:

- The web runtime-mode vocabulary: a literal schema for `VITE_AI_USAGE_DEMO`
  and `VITE_AI_USAGE_E2E` (`'0'` or `'1'`, unset meaning `'0'`) with a typed
  error naming the variable.
- The two harness homes: refuse a relative `CLAUDE_CONFIG_DIR` or `CODEX_HOME`
  on the engine side, as the two executable variables are refused.
- `LOG_LEVEL` and `LOG_FORMAT` are not passed to the dev tasks by `turbo.json`:
  add them to both dev tasks' `passThroughEnv`.
- The engine and web process layers do not yet name `LogEnvironmentError` in
  their error channel (`usage-engine-runtime/src/live.ts`, the web read
  observability layer).
- The CLI prints the uncaught error with its stack instead of one line naming
  the variable: it needs a startup-failure path in `apps/cli/src/main.ts`.
- A CLI command refused through its foreground engine says only "Usage engine
  foreground process failed.": the engine's `startupReason` line is discarded
  (`apps/cli/src/runtime.ts` `writeDiagnostics`), so the variable is not named.
- The engine validates the `env` argument of `runUsageEngineMain` while its
  sink layer re-reads `process.env`; the two differ only when a caller (a test)
  passes its own environment.
- `AI_USAGE_LOG_DIR` reaches the sink as typed, without normalisation.
- `NODE_ENV` outside `production` and `test` silently labels wide events as
  development (`effect-runtime/src/resource.ts`).

## Execution note (2026-12-07): packet C2, session query, session detail, source control and focused report

Executed on `plan-148-c2-session-and-focused-query-schemas`, on top of
`0833f005`, as item `r8-148-C2` of the 2026-12-06 campaign.

- **Classification.** The requests (`parseSessionQueryRequest`, the
  children, neighbor and lookup requests, `parseSessionDetailRequest`,
  `parseSessionVcsResolveRequest`, `parseFocusedReportQueryScope` and the
  overview, breakdown and revision requests) are wire only. The session
  page, children, neighbor, lookup and anchor results, the presentation row
  and `parseFocusedReportQueryResult` read the served revision's stored JSON;
  `parseFocusedReportSupport` reads the stored support and the publication
  input. `parseSessionVcsContext` and `isSessionVcsContext` reach stored usage
  rows and collector caches (the E1 usage-row guard embeds the predicate).
  The session detail and its response are computed at read time and never
  stored; their messages reach the session analysis panel.
- **Oracles first, on `0833f005`.** One characterization table per module,
  each case accepted with a digest of its exact JSON or refused with its
  class and message: 134 cases for the detail request, 1,507 for source
  control, 5,093 for the session query, 6,175 for the focused report and
  3,852 for the session detail. `report-fingerprints.test.ts` gained request
  vectors whose `range`, `sort` and focused scope keys arrive in another
  order, pinned to the fingerprints of the base. Every table, vector and
  cursor literal passes unchanged after the conversion. `canonicalQueryScope`
  and the focused scope now build their fingerprint input with explicit keys.
- **Conversion.** Each parser decodes with `decodeOwned` and, on success,
  returns a value built from the given input in its historical key order. A
  refusal reruns the hand checks in their historical order, so the message is
  the first fault the hand parser met. Two Effect defaults were matched
  explicitly: lists the hand parsers read with `.map`, `.some` or `.every`
  are declared lists that skip holes, while lists whose holes made them throw
  a `TypeError` stay `Schema.Array` and still throw it; `Schema.Number`
  accepts `NaN`, so the number filters refuse it. The coverage reason schema
  is `Schema.Literals(sessionDetailCoverageReasons)`.
- **Hand guards still embedded** through `Schema.declare`:
  `isServedRevision` (unbranded in the schemas so the contract types stay
  `string`), `isSerializedUsageRowShape`, `parseUsageReportPayload`,
  `parseReportDatasets`, `parseTokenFlow`, `parseProviderStatusDataset`,
  `parseProjectGroupConfigs`, `parseApiPriceMeasurement`,
  `isStrictIsoTimestamp`, `isUsageReportWarnings`, `isReportTimeZone`,
  `isSessionOrigin`, `isOriginProvenanceKind`, `isJsonValue`.
  `sessionProjectionFactsForSerializedRow` is unchanged.
- **Bridges.** All eleven are replaced by `contractSchema` over a copy of the
  converted schema: in `web-contract/src/session.ts`, the six request bridges
  and the detail and source-control responses; in `report.ts`, the three
  focused requests. None is kept. `contract-parity.characterization.test.ts`
  checks, through the Standard Schema seam and on every characterization
  input, that each contract accepts exactly what its parser accepts, with a
  deep-equal value.
- **Suppressions.** The `legacy, plan 127` complexity suppressions of
  `parseSessionVcsContext` and `parseSessionDetail` are removed, because
  Biome reports them unused. Kept: the session row refusal and
  `matchesSessionQuery` in `session-query.ts`, the three query computations
  in `focused-report-query.ts`, and the file-size suppressions of
  `session-query.ts`, `session-detail.ts` and `focused-report-query.ts`.
  Those three legacy-suppressed modules grew: `session-query.ts` 1,884 to
  2,582 lines, `focused-report-query.ts` 3,002 to 3,951, `session-detail.ts`
  1,184 to 1,784.
- **Store-copy comparison.** `tools/compare-stored-guards.ts` gained a
  `servedRevision` family. On a read-only copy of a real store, the tool's
  output on this branch and on main `d3ed2716` (with the same tool files
  copied in) was byte-identical, so no stored row and no served read changes
  verdict.
- **First load and timings.** Measured with `bun bundle/closure-delta.ts`
  against a build of `0833f005`. The first load went from 344,228 B to
  352,097 B gzip (+7,869 B, brotli +6,425 B), under the 10,000 B tripwire,
  so no `Bundle-Growth:` line was needed. Against `d3ed2716`, the final
  figures are gzip +7,602 B, brotli +6,043 B and raw +26,671 B. The lazy
  session-detail chunk went from 5,741 B to 7,992 B gzip (against
  `0833f005`). Local timings on synthetic inputs, indicative only, on the
  packet head against `0833f005`, medians over 20 runs, base then branch:
  `parseSessionPageResult` on a 200-row page took 3.4 ms, then 8.6 ms;
  `parseFocusedReportQueryResult('support', …)` on a bootstrap with 100
  provider rows and 480 analytics groups took 0.9 ms, then 1.8 ms. Both stay
  under D1's 20 ms threshold.
- **For D1 and D2.** Exported: `SessionQueryRequestSchema`,
  `SessionQueryFiltersSchema`, `SessionQueryRangeSchema`,
  `SessionCampaignChildrenRequestSchema`, `SessionNeighborRequestSchema`,
  `SessionLookupRequestSchema`, `SessionPresentationRowSchema`,
  `SessionDetailRequestSchema`, `SessionDetailResponseSchema`,
  `SessionVcsContextSchema`, `SessionVcsResolveRequestSchema`,
  `SessionVcsResolveResponseSchema`, `FocusedOverviewRequestSchema`,
  `FocusedBreakdownRequestSchema` and `FocusedRevisionRequestSchema`.
  Private, request-independent and ready to export: in `session-query.ts`,
  `SessionPageItemSchema`, `SessionPageResultSchema`,
  `SessionCampaignChildrenResultSchema`, `SessionNeighborResultSchema`,
  `SessionLookupResultSchema` and `SessionQueryServerEnvelopeSchema`; in
  `session-detail.ts`, `SessionDetailAnchorResultSchema` and
  `SessionDetailSchema`; in `focused-report-query.ts`,
  `FocusedOverviewResultSchema`, `FocusedBreakdownResultSchema`,
  `FocusedSupportResultSchema` and `FocusedReportSupportSchema`.
- **Closing steps.** The comparison tool was split into family modules (the
  largest non-test tool file is `tools/compare-stored-guards-work-facts.ts`,
  446 lines); two served-revision tests were added in `7ffea5b8` (each single
  read kind's digest recomputed through the public reader; a refused anchor
  counted under the anchor kind only).
- **Left open.** The tool's repeated-cursor guard is unreachable (cursors are
  `sq1.<scope hash>.<offset base 36>` with a strictly growing offset) and, if
  reached, would stop the walk without recording a failure; the digest test
  copies the tool's request constants for overview and breakdown; the four
  multi-read kinds are only checked as distinct; two equivalent mutants (cycle
  guard removed; campaign-children root collection skipped); digest line order
  is not pinned (both sides of a comparison run the same tool).

## Execution note (2026-12-09): packet B4, Work attempts, and packet B5

Executed on `plan-148-b5-remove-valibot`, on top of `d3ed2716` (after packet B4's
first half and plan 137 packet D2, which reduced the Work attempts envelopes to
data plus declared errors).

- **Oracles first** (`9f6794e4`, on unchanged code). `work-attempts.test.ts`
  validates through `standardValidate`, and a characterization table per
  procedure records the whole decoded value of each accepted case and the
  faulty paths of each refused one: an extra key at each level, one-over list
  and text bounds, `networkAccess: true`, the unreadable-attempt rows and each
  declared error's data. The RPC adapter test records status, code, `defined`
  and public message for an invalid input and an answer the contract refuses.
- **Conversion** (`aceda87d`). Each procedure input and output of
  `work-attempts.ts` is wrapped once with `contractSchema`; nested schemas stay
  raw; outputs read plain finite JSON first (`jsonWire`). The start answer
  reads its `ok` tag first (`taggedUnion`); the guarantee is a `Schema.Union`
  of its Claude and Codex members. The `parse*Output` helpers keep their names
  and use `ownedParser`; the exported types derive from the schemas and every
  consumer type-checks unchanged. `apps/web/src/lib/server/rpc/work-attempts.ts`
  decodes with those helpers inside its existing `try`, so a refused answer
  keeps the procedure's declared error. The adapter's public answers did not
  change.
- **Malformed input refused differently** (marked "Effect Schema" in the
  table): every unknown key is reported; an array is refused at the root (the
  list input accepted `[]` as `{}` before); a guarantee that fits neither
  member reports the issues of each member it was tried against, where the
  former union reported the guarantee itself. No accepted case changed. The
  `data.issues` of a 400 is now `{path, message}`; the old library's issues
  echoed the whole input object. No web code reads it for review attempts.
  Outside JSON: an input object with an extra symbol-keyed property is now
  refused (the old library ignored symbol keys); one with an inherited
  enumerable extra key is now accepted (the old library's `for…in` saw it).
  Requests arrive as JSON, so neither can be sent.
- **Removal** (`a0108fca`). The valibot twins left `schema-conventions.ts`
  (`jsonWireValueSchema`, `emptyInputSchema`, `publicMessageSchema`,
  `publicReasonSchema`) and `errors.ts` (`publicErrorSchema`,
  `publicErrorDataSchema`; the `PublicError` type derives from its schema).
  Their tests (`errors.test.ts`, `schema-conventions.test.ts`,
  `rpc-procedure.test.ts`) use the Effect names; the comparisons with the
  former schemas became plain behaviour tests with the same cases. valibot left
  both manifests and `bun.lock` (the install removed that one package), the
  web-contract closure rule and its message, the boundary fixture, the README
  and the comments that named it (`skills.ts`, and the characterization
  comments of `work.test.ts` and `work-threads.test.ts`).
- **B5's file list, corrected.** The plan's two skills server tests were
  already done by B3; the two Work specs and `work-thread-model.test.ts` were
  done by B4's first half. B5 also changed `errors.test.ts`,
  `schema-conventions.test.ts`, `rpc-procedure.test.ts`, `skills.ts` (a
  comment), `work.test.ts` and `work-threads.test.ts` (comments).
- **First load** (closure delta against a build of the previous commit): the
  conversion lowered the first load, almost all of it in the `publication` chunk: valibot
  left the first load with its last browser importer. The removal itself was
  byte-neutral. The commit bodies carry the figures.
- **Boundary test** (`3fae5341`, review fix). A rejection case writes valibot,
  a valibot subpath and another unreviewed package into web-contract
  production source and expects one violation each with the reviewed-packages
  message, so re-adding valibot to the allowed list fails the boundary suite.
- **Phase B done criterion.** "`toStandardSchemaV1` only in
  `schema-boundary.ts`" did not hold on main before this packet either
  (`packages/mcp-adapter/src/tool-input.ts`, ADR 0107;
  `report-core/src/schema-boundary.test.ts`).
- **Left open.** Release and stop refusals are not recorded at the server
  module (only list and start). In `schema-conventions.test.ts`, the
  `JsonWireValue` table compares the schema with the predicate it is built
  from (circular, already so on the base), and three accepted cases have no
  explicit expected answer: a follow-up turns it into `[value, expected]`
  pairs.

## Execution note (2026-12-09): packet C4, Work wire vocabularies

Executed on `plan-148-c4-work-wire-schemas`, on top of `521d9b17`, as item
`r8-148-C4` of the 2026-12-06 campaign, after packet B4 (#190) gave the Work
contract its Effect schemas.

- **Classification** (phase rule of phase C, by what the parser reads):
  - wire only, converted here: `parseRoutingQualification`
    (`work-routing-vocabulary.ts`; the `qualify-review-routing` completion of
    the control plane) and `parseWorkThreadCommand` (`work-thread.ts`; the
    control plane, the web server, the Work e2e fixture server, the contract
    and the store's command path, where it reads the incoming request, not a
    stored row);
  - stored rows, phase E: every `parse*` of `work-attention.ts`,
    `parseWorkThread`, `parseWorkThreadLink`, `parseWorkThreadEvent`;
  - scalar predicates that stay: `isWorkThreadId`, `isBranchRefName`,
    `parseWorkThreadLinkKey`, `isExecutorAccountFingerprint`, `isRoutingId`,
    `isUnreadRemainder`, `isWorkRequestDeclaration`;
  - `work-attempts-vocabulary.ts` holds no parser.
- **Oracles first, on unchanged code** (`93fb457b`):
  `packages/report-core/src/work-wire-characterization.test.ts`, with its cases
  in `work-wire-characterization.test-fixture.ts`, records every outcome of the
  two parsers (accepted with the digest of the exact output, key order aside;
  refused as `null`): every command `op` and key set, each optional key absent,
  `undefined` and `null`, each bound and one over, the follow-state and waiting
  rule over every target state, each link kind with the key of every kind,
  array holes, and the qualification's byte bound exactly at it and one byte
  past it (with one- and two-byte characters). The Work attention client test
  gained a table of outcomes through `createWorkAttentionClient`. Every recorded
  outcome of both parsers holds unchanged after their conversion.
- **Conversion.** Each parser keeps its name, signature and `null` refusal and
  decodes one schema with `decodeOwned`. The qualification schema checks the
  serialized byte bound first, then the strict structure (not exported: no
  consumer needs it). `WorkThreadCommandSchema` (exported) is one strict
  structure per `op`, decoded to the complete command (absent optional values
  filled as before); the follow-state rule and the combination rule are
  filters. `web-contract/src/work-threads.ts` reads the command input with
  `contractSchema` over a copy of it instead of the bridge; the type stays
  `WorkThreadCommand`, and a refused command now names the faulty key in the
  request's error response (the schema's issues travel in the BAD_REQUEST
  body); on screen a refused command reads as before.
- **Hand helpers left embedded**, because the stored-row parsers share them:
  `parseWait` (through `Schema.declareConstructor`, which keeps its instant
  normalization) and `parseWorkThreadLinkKey` (through filters). Lists keep the
  hand parser's reading of a hole (skipped and kept) through a declared guard
  (qualification texts) or one declared list schema (command links,
  acknowledged remainders, participants).
- **Attention client.** `parseWorkAttentionDataset` (still imported by two
  tests, so kept) decodes the contract's `workAttentionDatasetSchema` with
  `decodeOwned`; `WorkAttentionQueryError`, the `MalformedResponse` tag, both
  messages, the declared-error mapping and the abort handling are unchanged; no
  `isRecord` is left. The answers that now fail are values the contract
  refuses, which the server cannot send: an extra key at any level (the hand
  narrowing dropped it), a missing nullable key (it read `null`), an instant
  that is not a canonical string (it normalized it, and it accepted a
  number), an empty string where the contract asks for at least one
  character, and a sessions revision longer than 256 characters. The contract's dataset
  schema is looser than the old narrowing in named places, and the browser
  keeps refusing those values with one check after the decode, so no value the
  Work page used to refuse is shown: names that cannot be blank (fact ids,
  provenance machines, Codex call and session ids and question texts, desktop
  session ids, pull request hosts, repositories and states, checkout paths,
  proposal ids and titles, written branches, side-note sessions, evidence
  entries, root keys, session rows), project and served labels within the
  short-text bound, interpretation texts within the detail bound, the order of
  a Codex request's moments, and no more served roots than `totalRoots`.
  The browser keeps those stricter rules after the contract decode
  (`keepsBrowserRules` in `apps/web/src/lib/rpc/work-attention-client.ts`):
  this packet changes no outcome for a value the contract accepts. Moving
  those rules into the contract's dataset schema, so that the server and the
  browser refuse the same answers, is left to a later plan 148 packet that
  converts the remaining contract bridges.
- **Differences outside JSON**: an own symbol key, which `Object.keys`
  ignored, is refused by the strict decodes; a qualification whose
  serialization throws (a BigInt, a cycle) is refused with `null` instead of
  throwing.
- **Suppressions**: the `legacy, plan 127` complexity suppression on
  `parseWorkThreadCommand` went with the hand parser, and the attention
  client's went with its narrowing. None added.
- **Left to phase E (E2)**, still hand-written: `parseWait`, `parseWorkThread`,
  `parseWorkThreadLink` and `parseWorkThreadEvent` (#197 converted the
  `parse*` of `work-attention.ts`). The contract's `frozenSchema` bridges in
  `web-contract/src/work-threads.ts`, over `parseWorkThread`,
  `parseWorkThreadLink`, `parseWorkThreadEvent` and three parsers #197
  converted (`parseCheckoutStatusObservation`, `parsePullRequestObservation`,
  `parseJiraIssueObservation`), stay until then.
- **First load**: measured with `closure-delta.ts` against a build of
  `521d9b17`; the figures are in the commit body of the client change.

## Execution note (2026-12-10): packet E2, Work threads

Executed on `plan-148-e2-work-thread-stored-rows`, on top of `e5bb4928`, as
item `r9-148-E2-work-threads` of the 2026-12-06 campaign, after packet C4
(#214) converted the Work thread command in the same module.

- **Oracles first, on unchanged code** (`e776ad63`).
  `packages/report-core/src/work-thread-stored-characterization.test.ts`
  (cases in `work-thread-stored-characterization.test-fixture.ts`) feeds
  stored shapes through `parseWorkThread` (with the wait it nests),
  `parseWorkThreadLink` and `parseWorkThreadEvent`, each result pinned whole
  (refused, or the digest of the exact output, key order and holes
  included): every follow state, origin, intent, wait kind, link kind,
  provenance and event kind, each optional field absent, `undefined` and
  `null`, texts at and over each bound, revisions around the safe integers,
  instant spellings (non-canonical, offset, number, `Date`), extra keys and
  an own `__proto__` key at each level, the remainder list with holes, every
  combination of the follow state with the done and waiting fields and of
  the origin with its key, and every link kind against every key grammar.
  `packages/usage-store/src/work-thread-stored-guards.test.ts` plants rows
  on a disposable store (the CHECK constraints set aside) and reads them
  back through `queryWorkThreadById`, `queryWorkThreadsPage`,
  `queryWorkThreadLinks`, `queryWorkThreadEvents` and a command replay
  through `applyWorkThreadCommand`. All passed on `e5bb4928` before any
  conversion and pass unchanged after it.
- **Conversion, one family per commit** (`1c671912` thread and wait,
  `7418173c` link, `8d039ff1` event, `1038d871` replayed command result).
  Each guard is now an Effect schema used through `storedGuard`, a yes or
  no answer; each parser still builds its result from the original values,
  with the same normalization (instants, an absent optional value read as
  `null`, the remainders copied with their holes). The thread's origin,
  done and waiting rules are one filter; the link's key grammar stays
  `parseWorkThreadLinkKey`, as a filter. The schemas reuse C4's field
  schemas (thread id, required and optional text, revision, the
  hole-tolerant list), moved up beside `isWorkThreadId`; no second copy was
  added. `WorkThreadIdSchema` and `WorkThreadRevisionSchema` (C4's
  `RevisionSchema`, renamed) are exported for the store's replay guard,
  which keeps tolerating unknown keys with a rest record as the hand check
  did. The hand helpers and the `isRecord` import left `work-thread.ts`.
  Failure policies are unchanged: a thread or link that fails its guard
  fails the read as `corrupt`, an event that fails is counted in
  `skipped` (the list's looser SQL still dates its task by it), a recorded
  result that does not decode fails the replay. No query, schema version
  or migration changed.
- **Inputs outside the tables.** Effect refuses an own symbol key that
  `Object.keys` ignored; stored rows reach these guards through
  `JSON.parse` or object literals the store builds, so none carries one.
- **Comparison family** (`7746e6c8`). `tools/compare-stored-guards.ts`
  gains `workThreads`, in its own module: every thread read by id, its
  links and events read one thread at a time, and every page of both Work
  tabs following the cursor. It reports counts (returned, skipped, failed
  reads by tag and reason, truncated reads, rows not queryable or not
  reached) and sha256 digests of the returned values. Recorded command
  results are not reached: their only read is the replay inside
  `applyWorkThreadCommand`, a writer, so the store characterization is the
  evidence for them.
- **Store-copy comparison** (operator answer of 2026-12-06): the tool ran
  on a `VACUUM INTO` copy of the real store, once on the branch and once on
  a detached worktree of `e5bb4928` with the tool files copied in. The two
  outputs were byte-identical, every family included. No read was
  truncated, failed or left rows unread, and no stored row is newly
  rejected. The copy and the worktree were deleted.
- **First load**: measured with `bun bundle/closure-delta.ts` against a
  build of `e5bb4928`: gzip 352,779 B to 352,782 B (+3 B), brotli 307,982 B
  to 308,083 B (+101 B), raw unchanged. No `Bundle-Growth:` line was needed.

### Execution note — packet D3, part 2: the CLI names the refused log setting (2026-12-09)

What changed and where:

- `packages/usage-engine-control/src/startup-diagnostic.ts` owns the grammar of the engine's closed
  startup line (`usage-engine startupFailureKind=<kind>[ startupPhase=<phase>][ startupReason=<reason>]`):
  a formatter and a strict parser (three kinds, `[a-z][a-z0-9-]*` tokens of at most 64 characters, exact
  order and spacing; anything else is no diagnostic). It is exported through its own subpath
  `@ai-usage/usage-engine-control/startup-diagnostic`, recorded in `package.json`, in the reviewed engine
  seams of `tools/package-boundary-reviewed-rules.ts` and in `docs/public-package-interfaces.md`; `./node`
  (`rendezvous.ts`) is unchanged. `apps/usage-engine/src/main.ts` formats its line through it,
  byte for byte as before.
- `apps/cli/src/usage-engine.ts`: while draining a foreground engine's stderr, a bounded watcher keeps the
  last complete line that parses as the closed diagnostic (one partial line of at most the parser's
  maximum length; longer lines are skipped up to their newline). Both `engine-unavailable` throws then read
  `Usage engine foreground process failed (startupFailureKind=… [startupPhase=…] [startupReason=…]).`,
  built from the parsed fields. Every byte still goes to `writeDiagnostics`, which the CLI keeps as a no-op.
- `apps/cli/src/main.ts`: a `LogEnvironmentError` from the provided layers prints
  `Error: AI_USAGE_LOG_DIR must be unset or an absolute path.` and exits 1, for every command. No other
  layer failure is caught.
- Both copies of `log-refusal.test-helper.ts` (byte-identical) now compare the refusals built for two
  values that share no character and differ in length: text, `Bun.inspect` without stack frames, JSON,
  every own property (string and symbol keys, recursively, `cause` included, `stack` excluded), the
  constructor chain and the first stack line. Every user moved to it. The engine subprocess test compares
  the whole stderr of two refused runs per variable (`AI_USAGE_PERF`, `LOG_LEVEL`, `LOG_FORMAT`,
  `AI_USAGE_LOG_DIR`); nothing else differed between runs.
- `docs/development.md` (Environment variables) and a dated note under ADR 0014's 2026-12-07 amendment.

Leaking variants the comparison helper was seen catching (in a scratch copy, not committed): a `cause`
carrying the value, a message with the value's basename, a symbol-keyed non-enumerable property, a value
nested in an issue object, a base64 copy in an own property, a one-character prefix in the message, and a
subclass whose name depends on the value. The unchanged refusal gave no difference.

Not covered, with the reason:

- A relative `CODEX_HOME` or `CLAUDE_CONFIG_DIR`, the web runtime-mode vocabulary, and passing `LOG_LEVEL` /
  `LOG_FORMAT` through `turbo.json` to `bun run dev`: each would newly refuse a value an operator may have
  exported, so each is the operator's decision.
- Reporting every refused variable at once: the engine's line carries one closed reason.
- Normalising `AI_USAGE_LOG_DIR` (`..` segments): refusing it would be a new refusal.
- `NODE_ENV` outside `production` / `test`: it only labels wide events.
- `AI_USAGE_SVELTEKIT_PHASE` quoting its value: a build-phase name set by the repository's own scripts.
- The engine validating its `env` argument while its sink re-reads `process.env`: the only caller passes
  `process.env`.
- Typing `LogEnvironmentError` into the engine and web process layers: the pre-reads make that path
  unreachable in production.
- `*.test-helper.ts` not matched by the boundary checker's test patterns: no rule fails on it.
- A store-only CLI read with an out-of-vocabulary `AI_USAGE_PERF`: not tested here; the CLI's own report
  assembly may read that flag, so the documentation only says store-only reads ignore `LOG_LEVEL` and
  `LOG_FORMAT`.

## Execution note (2026-12-10): packet D2, served-revision JSON

Executed on `plan-148-d2-served-revision-row-decoding`, on top of main
`0025c356` (C2 merged as #210), as item `r9-148-D2` of the 2026-12-06
campaign.

- **Sites.** `session-query-sqlite.ts` had one cast decoder used for the page
  items (campaign display roots), the campaign children and their root, the
  neighbors (previous and next) and the lookup; `focused-report-query-sqlite.ts`
  had its own copy (Overview session-selection roots and the advanced Overview
  rows), a cast for the support provider rows, and `readSupport` (object, not
  an array, no `rows` key). All now go through one exported
  `parseServedPresentationRow` in `session-query-sqlite.ts`
  (`decodeOwned(SessionPresentationRowSchema)`, the stored object returned
  as it is), except the advanced Overview rows, which take the fast path
  described below with this decoder as its fallback; and `readSupport` decodes with `decodeOwned(FocusedReportSupportSchema)`
  (the schema C2 left private, now exported; the stored object is returned,
  not `parseFocusedReportSupport`'s rebuilt value, so a sound revision reads
  exactly as before).
- **Failure policy.** A refused row fails the read with a plain `Error`,
  "Report revision contains an invalid session presentation row: <reason>"
  (the house form of these readers; the reason is the one
  `parseSessionPresentationRow` gives, naming a check or field, never a
  value); a refused support keeps "Report revision session
  query database contains invalid support context". No read skips a row.
  Text that is not JSON already failed every read (SQLite's "malformed JSON"
  where a JSON function reads the row first, the runtime's JSON syntax error
  otherwise) and is left as it was.
- **Tests.** `session-query-sqlite.test.ts`: page, campaign children, campaign
  root, neighbors and lookup each fail on a stored row that is an object of
  the wrong shape, an array, a row with a wrongly typed total, or not JSON.
  `focused-report-query-sqlite.test.ts`: the advanced Overview, the Overview
  and the support read fail on the same four rows; the advanced Overview,
  the Overview, the support and the Breakdown fail on a stored support that
  is an array, an object with `rows`, an object missing `generatedAt`, an
  object with an unknown key, or not JSON. Every wrong-shape case failed on
  `0025c356` (the cast accepted it); the pre-existing array and `rows`
  support cases and the non-JSON cases already passed there.
  `tools/compare-stored-guards.test.ts` planted an unknown key in a stored
  row and expected the page to be refused by the result parser
  (`SessionQueryValidationError`); it now expects the reader's plain `Error`.
  The tool itself is unchanged.
  After review: a row missing a presentation field is a fifth row case (the
  advanced Overview, on the fast path, answers on it: the missing field is
  one it does not read, and a test shows the answer parser refuses such a
  row when the answer shows it); the neighbors read is failed through the previous and the next row; the
  Overview is also failed through its own root read of a plain session (a
  row detached from its campaign by a direct write, since the writer always
  sets one). Reverting any of these sites to the cast fails a test.
- **Measure (step 0).** Local timing on synthetic inputs, indicative only:
  the median over 20 runs of parsing and decoding a 200-row page of `row_json`
  stayed far under the 20 ms threshold. In this first version the advanced
  Overview decoded every row of the revision in full (up to the 50,000-row
  ceiling), so its added cost grew linearly with the row count; the fast path
  below replaced that for this one read.
- **Store-copy comparison.** On a read-only `VACUUM INTO` copy of a real
  store, `tools/compare-stored-guards.ts` (unchanged; its `servedRevision`
  family walks every read kind, including the advanced Overview over every
  row and the support read) gave byte-identical outputs on this branch before
  the fast path and on a detached worktree of `0025c356`, so no served read
  changed verdict; the fast path's own comparison is at the end of this note.
  The copy, the outputs and the worktree were deleted.
- **Left open.** The comparison tool's repeated-cursor guard (C2 review
  follow-up) is untouched: this item does not edit that module. Per-field
  SQL reads of `row_json` (`json_extract`) are not decoded: the campaign
  member values of `session-campaign-summaries-sqlite.ts` (`modelSegments`,
  `date`, `endDate`, `costQuota` presence) and the Breakdown token flow's
  `$.partial` count. They feed totals as on the base and are a follow-up
  (decode them or move them to served columns, with a store-copy comparison).

### After review: the advanced Overview fast path

- **The advanced Overview read takes its rows through a fast path, not the full row decode.**
  Decoding every `row_json` with `SessionPresentationRowSchema` made the advanced Overview, which
  reads every row of the served revision on each load (the web always asks for it), cost +77 ms
  at 15,000 rows and +258 ms at 50,000 rows on synthetic revisions (about 5 µs per row of read
  time) (all dates) against main, which casts the rows. That one read now checks each row with
  `isOverviewPresentationRow` (report-core `session-query.ts`) and decodes in full
  (`parseServedOverviewPresentationRow`, usage-store `session-query-sqlite.ts`) every row it
  refuses.

  **Why a refusal is free.** A row the fast path refuses is decoded in full exactly as every other
  read decodes it, so a refusal costs one full decode of that row and never changes an answer or a
  failure: the read fails with the reader's `Error` and the full parser's reason. The fast path may
  therefore refuse anything unusual; it only has to never accept a row whose wrong value would reach
  an answer silently.

  **Three lists, closed by construction** (`OVERVIEW_FAST_PATH_KEYS`):
  - `checkedRow` / `checkedSource`: the keys the advanced Overview reads from a stored row. Each is
    checked with the rule the full check gives it (`SERIALIZED_USAGE_FIELD_RULES`,
    `SERIALIZED_SOURCE_FIELD_RULES`, `SessionPresentationFieldsSchema`), called by name. That
    covers the usage counts and costs, `harness`, `model`, `models`, `modelSegments`, `name`,
    `origin`, the flags (`usageUnavailable` included), the presentation keys `activeTime`,
    `modelKey`, `projectKey`, `projectLabel`, `providerDisplay`, `rowId`, `searchText`, `sortDate`,
    and in `source` `harnessKey`, `machineId`, `machineLabel`, `rootSourceSessionId`,
    `sourceSessionId`.
  - `uncheckedRow` / `uncheckedSource`: keys the publisher writes that the fast path allows without
    a rule, with the reason per key in a comment. The dates, `lineDelta` and `sessionLabel` are
    pinned by the derived-totals check, or reach an answer only through a shown row the answer
    parser decodes. `modelLabel` and the sort keys are read on shown rows or by table sort columns
    only. `project`, `projectGroupId`, `projectSourceId`, `rawProject` and `titleSource` are
    enrichment inputs. `subagent` feeds a sort column only, and `provider` an analytics field the
    executive groups drop. `originProvenance` is read only without an origin, and a wrong value
    fails in the answer parser. In `source`: lineage, merge and identity keys, including the
    source-control context, the costly part of the full check.
  - `fullDecodeRow`: keys the publisher never writes on a stored row (`campaignKey`, the campaign
    counts, `priceMeasurement`). A row holding one, or holding any key outside the lists, is decoded
    in full.

  The fast path judges a row as `JSON.parse` returns it (own enumerable string keys); the readers
  always parse the stored text first.

  **The accepted limit.** A wrong value in an unchecked key, beside a valid change of a checked key in
  the same row, lets that change reach the answer although the full decode would refuse the row for
  the unchecked key. The unchecked key itself changes no number: on a hidden row the answer is
  exactly that of the checked change alone, and on a shown row it differs only by the copied
  unchecked value in the shown copies of the root's campaign row (`.view.topSessions[].row`,
  `.view.records.topCost.row`, `.view.records.longest.row`, `.view.sessionShape.points[].row`,
  `.view.sessionShape.outliers[].row`), which the answer parser refuses; every other value, the
  timeline, heatmap and busiest-day dates included, is equal. A store-seam test pins this with two examples
  (a date without milliseconds beside a changed `activeTime`; a text `subagent` beside a null
  `durationMs`).

  In one pass that stops at the first failure, the fast path checks the key sets, then the checked
  rules, then the derived totals (`hasValidSerializedUsageDerivedFields`, always run). It never
  throws: a value that throws while being checked is a refusal. On synthetic revisions,
  measured alone, the check costs about 0.8 to 1.0 µs per row against 3.2 to 3.8 µs for the full
  decode; in the read it adds +32 ms at 15,000 rows and +103 ms at 50,000 rows over main, about
  40 % of what the full decode adds.

  **Tests.**
  - Completeness (report-core `session-query.test.ts`): the three row lists together hold every key
    of `SESSION_PRESENTATION_ROW_KEYS` exactly once, and the two source lists every key of
    `SERIALIZED_SOURCE_KEYS`. A key later added to the schema fails until someone classifies it.
  - Rule drift: each checked key's rule is proven applied, by values the full decode refuses while
    the derived totals still agree, including a token count at `Number.MAX_SAFE_INTEGER` whose
    floating-point totals agree (only the rules of the totals that pass 2^53
    refuse it: `tokenTotal`, and `freshTokens` when the count is one of its terms). `freshTokens`, `model` and
    `models` are pinned by the derived check. Tests also cover each count past 2^53, the never-throws
    property and the refusal of foreign keys.
  - Key constants against schemas: `SESSION_PRESENTATION_ROW_KEYS` equals the usage keys plus the
    presentation schema's own fields (`SESSION_PRESENTATION_FIELD_KEYS`), `SERIALIZED_USAGE_ROW_KEYS`
    the stored row schema's fields and the rule table, `SERIALIZED_SOURCE_KEYS` the schema's source
    fields and the source rule table plus `delegatedSessions`.
  - Store-seam table (`focused-report-query-sqlite.test.ts`), on one revision published once:
    three target rows (a plain session, a campaign child with segments and every optional count,
    and the campaign root stored after its children). Every stored key is deleted, nulled, given
    the wrong type, made negative or multiplied by ten. Each absent unchecked key is added with a
    valid value, null and a wrong kind. Further cases add `priceMeasurement`, add `campaignKey`
    alone and beside a changed total, label or date, add an unknown key, give `usageUnavailable`
    wrong kinds, and put `{"toString":1}` objects on read fields.
  - The table first decides each case in memory: a row the fast path refuses gets exactly the full
    reader's outcome from the Overview reader (row or message, compared), a row the full decode
    accepts passes the fast path, and the cases that must be refused are refused by both. Only the
    rows the fast path accepts while the full decode refuses can answer wrongly; they are read
    through the requests that apply to the row (each timeline dimension, each filter paired with
    one dimension, the text filter with a fixed string, and a date range: 40 requests), with a sample of one decoded-in-full and two accepted-by-both rows
    per request proving the store read applies the reader. A read must refuse with the full
    reader's exact failure, answer as the sound revision, or answer something the answer parser
    refuses; it never answers differently on a row the full decode refuses.
    `AI_USAGE_GUARD_TABLE_COUNTS=1` prints the counts: 878 cases (609 decoded in full, 117 accepted
    by both, 152 accepted by the fast path only, per target 254 / 367 / 257), 2,144 reads, 0
    violations.

  Every other `row_json` read keeps the full decode. On a read-only copy of a real store, the
  advanced Overview answers are byte-identical on main and on this branch (all dates and 30 days,
  every timeline dimension, day, week and month, no filter), the full decode refuses no stored row,
  and the fast path refuses no stored row, so none pays the fallback.

## Execution note (2026-12-10): the remaining contract bridges and the Work attention browser rules

Executed on `plan-148-remaining-contract-bridges`, on top of `4a0c6060` (main after #176), as item
`r9-148-contract-bridges` of the 2026-12-06 campaign.

- **Bridges on the base** (`git grep -n -E "parsedSchema|handParserContract|handParser\(" -- packages apps ':!*.test.ts'`):
  - replaced here: the three focused report outputs, the project group command, the revision
    manifest and bootstrap results (all `web-contract/src/report.ts`), the Skills config
    (`web-contract/src/skills.ts`), and the activity range result (`report.ts`, added by #193 after
    the assignment was written; same family as the manifest, so taken here);
  - left, owned elsewhere: the provider quota request and result (`report.ts`, item
    `r9-148-E2-quota-executors-context`), so the local `parsedSchema` helper stays for them;
  - left, no owner: the seven `frozenSchema` bridges of `web-contract/src/work-threads.ts`: six over
    `parseWorkThread`, `parseWorkThreadLink`, `parseWorkThreadEvent`, `parseCheckoutStatusObservation`,
    `parsePullRequestObservation` and `parseJiraIssueObservation` (lines 76-87), and a seventh at line
    227 (`volume.apiValue`, over `parseApiPriceMeasurement`). E2 (#219, #197) converted the first six
    parsers but kept the contract bridges; each parser normalizes its output, so replacing the bridge
    needs report-core to export the schemas and their normalization (outside this item's scope). The
    closing step cannot delete `handParser` until they go.
- **Oracle first** (`cb36005b`): `web-contract/src/contract-bridges.characterization.test.ts`, 346 cases
  through the Standard Schema seam, recorded on the bridges: every accepted value whole, every refusal
  as its whole issue list (path and message). It passes unchanged after each conversion.
- **Conversion** (one commit per family: `209dce90` focused outputs, `05904714` project groups,
  `9236bc39` manifest, bootstrap and activity range, `93f83296` Skills config). The report schemas are
  built from the existing pieces (`jsonWire`, `jsonWithinBytes`, `boundedText`,
  `NonNegativeSafeInteger`) and wrapped by a local `refusedAsOneIssue`, so a refusal is still one issue
  at the root reading `Invalid <label>.` (the issue list oRPC answers a refused project group command
  with). Report-core rules not converted yet stay the check, embedded once: the activity range window
  (`parseReportActivityRange`, a declared guard) and the bootstrap's support answer for the manifest's
  revision (`parseFocusedReportQueryResult`, a filter across the two fields). The browser's
  `parseFocused*ServerResult` keep their own envelope parser and messages. Hand parsers deleted:
  `parseSaveProjectGroupsInput`, `parseManifest`, `parseRevisionUnavailable`,
  `parseReportRevisionManifestResult`, `parseReportRevisionBootstrapResult`,
  `parseReportActivityRangeResult`, `parseBoundedSkillConfig`, and their helpers.
- **Skills config.** `@ai-usage/skills` exports no schema for `parseSkillConfigInput` (it also reads the
  persisted config, C6). The contract declares its decision with `Schema.declare`, decodes to what it
  returns through a transformation, and holds the bounds with one filter. The reader therefore runs
  twice per decode. Measured by the closing review (median of 5, on a machine also running other work):
  a 586 KB config, refused for its size, is checked in 7 ms against 4 ms on main; 8.9 MB of targets, refused for their number, in 95 ms against 60 ms.
- **Work attention browser rules** (`a606e74d`, a later addition to the item). Each rule of `keepsBrowserRules`
  was traced to the server's read path. Moved into `workAttentionDatasetSchema` (never broken by the
  read path; "blank" means whitespace-only, "empty" means `""`): non-blank root keys, fact ids, provenance machines, desktop and Codex session ids, pull
  request hosts, repositories and states, checkout paths, written branches, side-note sessions, Codex
  call ids and question texts, evidence entries; the Codex request order; `totalRoots` at least the
  served roots; a non-empty proposal title (at head an empty title is still refused and a whitespace-only
  one is accepted). Dropped from the browser (the read path can produce them): a whitespace-only served
  row id, project and served labels over 256 characters, interpretation texts over 512 characters, a
  whitespace-only resolved proposal id or title. Empty ids and titles stay refused by the contract. `keepsBrowserRules` is deleted. The attention
  client's outcome table changes on those five rows only (now shown instead of `MalformedResponse`).
- **Found, not changed** (each already on main; each makes the server refuse its own answer, so the
  Work attention page shows Unavailable, before and after this change):
  - confirmed by reading the lines: a resolved proposal id of 257 to 512 characters becomes a title
    capped at 256 (`report-data/src/work-attention-read.ts:760` with
    `report-core/src/work-attention.ts:292-297`); a Desktop session row id that is empty or longer than
    512 characters (`usage-store/src/work-session-join.ts:391-396` checks only that it is a string);
  - read once in a trace, not checked line by line: a served label past 4,096 characters,
    interpretation texts past 1,024, concatenated fact ids past 512;
  - the JSON wire check costs memory in the square of the depth: each level copies the ancestor set
    (`web-contract/src/schema-conventions.ts:43`, `new Set(ancestors).add(value)`). The closing review
    measured about 1 GB at depth 5,000 and about 3.6 GB at depth 10,000, the same on main and head. A
    separate item;
  - facts are keyed by `fact.id` in `apps/web/src/lib/features/work/attention/work-attention-detail.svelte:344`,
    so two facts with one id would make Svelte throw.
- **Behaviour the characterization cannot see** (it compares plain inputs with `toStrictEqual`): the
  bootstrap answer now carries the server's `bootstrap` object itself where main returned a shallow
  copy; the activity range answer is returned as given, in its own key order, where main rebuilt it in
  canonical order. Nothing changes on the wire, since the producer already writes canonical order.
- **Mutants**: each replaced schema, plus the Work dataset schema (extended, not converted), loosened
  and tightened once (14 mutants); a test failed for each.
- **Focused envelope defined twice** (`c4af85c3`): the browser's `parseFocusedEnvelopeShape` and the
  contract's focused output schema are now held to the same accept-or-refuse decision by a table of
  46 cases in `contract-bridges.characterization.test.ts` ("focused envelope: the contract and the
  browser decide the same"); five one-sided edits each turn it red.
- **First load** (`bun bundle/closure-delta.ts` against a build of `4a0c6060`): gzip 364,192 B to 363,983 B (-209 B), brotli -290 B, raw -1,929 B, almost all in the `report-client` chunk (-201 B): the browser does import `report.ts` (through `parseFocused*ServerResult`), so the change is not 0 B, but smaller. No `Bundle-Growth:` line needed.
- **Published types** (`1f16d3c7`): each converted procedure publishes the type its bridge published; the schema type must fit it.
- **Base**: every gate ran on the branch as cut from `4a0c6060`; main moved to `710efe47` meanwhile (one pull request, no file in common) and is not merged here.
- **Closing gate** on `c4af85c3`, each run under a memory cap (6G for packages, 16G for the full gate): web-contract 777 pass; `apps/web` `src/lib/rpc` + `src/lib/server/rpc` 320 pass; `bun run check` exit 0; `bun run verify` exit 0 (web 3,424 tests).

## Execution note (2026-12-11): the JSON wire check keeps one ancestor set

Item: the JSON wire check (`isJsonWireValueInternal`, `packages/web-contract/src/schema-conventions.ts`)
copied its ancestor set at every level, so memory held during one check grew with the square of the
nesting depth. Base `825dad77d2dea00e519e27a93ecbdb7ad18e6c85`, branch
`web-contract-json-wire-check-linear-memory`. Commits:
`3d1a7288b53a148282b216b38445559dc8dc841e` (fix) and `c5ceae79644126e9707c1c05078955e1db5a1a28` (tests only,
closing round).

### Change

One ancestor set for the whole walk: `ancestors.add(value)` on the way in, `ancestors.delete(value)` in a
`finally`, so every return path (and a throw) removes it. The function body is otherwise the base body,
unchanged in order of operations (same property reads, same short-circuits, same Proxy trap order). The
set at any child call holds exactly the root-to-current path, which is what the base's per-level copy held,
so every value is accepted or refused as before. No limit added, no message changed, no caller touched.

The `legacy, plan 127` complexity suppression stays: with it removed in a scratch copy, Biome reports
"Excessive complexity of 28 detected (max: 20)". A split into three helpers
(record / array / property) brought it under 20 but puts three frames per nesting level instead of one; at
a 1 MB stack, cold, that split accepts 2,800 and throws at 3,000, against the committed shape's 4,600
accepted / 4,800 thrown; at the default 8 MB stack, cold, the split accepts 13,000 and throws at 20,000. Rejected, so the walk keeps one frame per level.

### Measures (each run under `systemd-run -p MemoryMax=6G -p MemorySwapMax=0`, one process per row)

`{ child: … }` nested `depth` deep; "Skills" = `skillManagementConfigSchema` (the Skills `saveConfig` input)
validated through Standard Schema with `{ extra: deep }`. Peak RSS = `process.resourceUsage().maxRSS`
(process baseline about 58–60 MB).

| Check | Depth | Base time | Base peak RSS | Head time | Head peak RSS |
|---|---:|---:|---:|---:|---:|
| `isJsonWireValue` alone | 1,000 | 12 ms | 88 MB | 0 ms | 60 MB |
| `isJsonWireValue` alone | 5,000 | 278 ms | 940 MB | 1 ms | 61 MB |
| `isJsonWireValue` alone | 10,000 | 1,012 ms | 3,471 MB | 2 ms | 65 MB |
| Skills config save input | 1,000 | 14 ms | 87 MB | 2 ms | 60 MB |
| Skills config save input | 5,000 | 282 ms | 941 MB | 4 ms | 63 MB |
| Skills config save input | 10,000 | 1,007 ms | 3,472 MB | 4 ms | 65 MB |

All twelve runs accepted the value. Depth 20,000 was not run on the base.

Heap retained at the deepest level of a check 4,000 deep (the test's measure, five runs each): base 398.45 / 398.45 / 398.45 / 398.46 / 398.46 MB; head 0.47 MB × 5.

### Tests and mutants

- First commit: decision table, refused-child siblings, 2,000-deep value, memory case (bound 16 MB).
  Mutants killed: (a) no removal on the way out, (b) removal before recursing (ends by `RangeError` on
  the self-cycle), (c) per-level copy back.
- Closing round (`c5ceae79`): memory bound lowered to 4 MB; new row "a check started while another is
  walking sees only its own ancestors" (a Proxy trap re-checks an ancestor during the outer walk; inner
  answer `true`, outer `true`). Base source: that row green, only the memory case red at 398.43 MB. Mutant "copy the set every 100th level" killed: memory case received 4.47 MB. Mutant "set hoisted to module level" killed: the new row received `false`. Head: 10 runs of the test file, 10/10 pass, 19 tests each. The every-100th-level margin is thin (4.47 vs 4 MB); a sparser copy would
  pass.

### Stack overflow depth (left as is)

A value nested deeper than the call stack allows makes the check throw `RangeError: Maximum call stack
size exceeded` on both base and head (the walk stays recursive, one frame per level).

- Head at the default 8 MB stack: accepts 24,000 cold and hot; at
  26,000 accepts cold and throws hot; throws at 30,000 cold and hot. The base was not run at these depths;
  its memory grows with the square of the depth.
- 1 MB stack, one fresh process per depth:
  - Cold: the boundary varies between runs within 4,600–4,800 for both base and head (the implementer's grid: both
    accept 4,600 and throw at 4,800, 4,700 varies; a reviewer measured base 4,700 accepted / 4,800 thrown
    and head 4,600 accepted / 4,700 thrown).
  - After JIT warm-up (200 checks 500 deep, or 20,000 checks 100 deep), one run per depth: base accepts
    4,600 and throws at 4,700; the committed try/finally shape accepts 4,300 and throws at 4,400. The
    four repeats at 4,350 and 4,500: base accepted each time; the single-exit variant, not the committed
    shape, threw `RangeError` each time. Every shared-set shape tried (try/finally, explicit
    delete before each return, single exit) gave the same warm boundary in these grids.
- One process bisecting: at 1 MB, base last accepted 3,762, head 4,687; at
  512 KB, 1,875 for both. The boundary depends on warm-up and on the process, in both directions.

### Twins

- `packages/report-data/src/work-thread-assembly.ts:211` — `const path = new Set([...ancestors, episode.linkKey])`
  in the recursive `nest` of the Work thread episode tree: a per-level copy of the ancestor keys
  (strings). Outside `packages/web-contract`: listed, not edited.
- No other per-level copy of an ancestor set or list in a recursive value walk was found
  (`packages/effect-runtime/src/sanitize.ts` and the log-refusal test helpers share one `seen` set; the
  other cycle walks in the workspace are iterative parent-chain walks).

### Follow-ups

- A throw from the check (a `RangeError` on a too-deep value, a `TypeError` on a revoked Proxy) is not a
  typed refusal: `Schema.declare` calls the predicate bare and oRPC turns a thrown error into a logged
  500, on base and head alike.
- The twin in `packages/report-data/src/work-thread-assembly.ts:211` (above).

## Execution note (2026-12-11): packet E2, provider quota, executors and served local context; plan close

Executed on `plan-148-e2-quota-executor-context-and-close`, on top of
`1ebce183`, as item `r9-148-E2-quota-executors-context` of the 2026-12-06
campaign, the last item of plan 148.

- **Oracles first, on unchanged code** (`31573349`).
  `packages/report-core/src/quota-executor-context-characterization.test.ts`
  (cases in its `.test-fixture.ts`) pins the whole result (value digest,
  `null`, boolean, or thrown class and exact message) of
  `parseProviderQuotaObservation`, `parseProviderQuotaHistoryRequest`,
  `parseProviderQuotaHistoryResult`, `parseExecutorObservation`,
  `parseProjectGroupConfigs` and `isProjectGroupConfigArray`: every provider,
  window kind, account scope (unscoped, fingerprint-scoped, empty), status
  state, executor harness, sign-in state and outcome, optional fields absent,
  `undefined` and `null`, bounds at and over, extra string, symbol and own
  `__proto__` keys, unsafe integers, non-canonical instants, array holes,
  duplicate group ids, overlapping and empty sources.
  `packages/usage-store/src/quota-executor-context-stored-guards.test.ts`
  plants rows on disposable stores and reads them back through
  `queryProviderQuotaObservations`, `queryLatestProviderQuotaObservations`,
  `queryLatestExecutorObservations`, `queryExecutorObservationHistory`, the
  served revision publication and the portable config and local snapshot
  reads. `packages/web-contract/src/provider-quota-contract.characterization.test.ts`
  pins the quota history contract input and output through the oRPC
  contract's Standard Schema. All passed on `1ebce183` before any conversion
  and pass unchanged after it.
- **Conversion, one family per commit.**
  - `8a034207` provider quota: the stored observation is a `storedGuard`
    schema; the parser still builds its result from the original values
    (non-array `windows` still read as an empty list). The history request
    and result are wire schemas (`ProviderQuotaHistoryRequestSchema`,
    `ProviderQuotaHistoryResultSchema`) that build the same normalized
    result; the parse functions keep their exact refusal messages through a
    refusal walk that only picks the message. `web-contract/src/report.ts`
    uses them through `contractSchema`; the local `parsedSchema` helper is
    deleted.
  - `15a23086` executor observations: `storedGuard` schema; the output
    builder (instant normalization, absent fingerprint and method read as
    none) is unchanged. `parseExecutorDeclarations` is untouched.
  - `3dace2cd` project group configs and the served local context: one
    `ProjectGroupConfigsSchema` (other keys kept, holes in a source list
    skipped, distinct ids, no shared source) decides both
    `parseProjectGroupConfigs` (which returns its input and keeps its three
    messages) and `isProjectGroupConfigArray`. The served local context is a
    `storedGuard` built on it; its parser builds the same context (key order
    included, so stored JSON and capture fingerprints do not move) and still
    throws the first fault's message, so a refused context still fails the
    read as corrupt.
  - Symbol keys: the hand guards read objects with `Object.keys`, so a
    symbol key never refused anything; each strict struct carries a symbol
    rest record to keep that (string extra keys and an own `__proto__` stay
    refused).
- **Comparison tool** (`e0dd348f`): `tools/compare-stored-guards.ts` gains a
  `quotaExecutorsContext` family
  (`tools/compare-stored-guards-quota-executors-context.ts`): quota history
  per (provider, machine, exact account scope) in instant ranges no read
  bound cuts (anchors included in the digest), the latest quota heads, the
  latest executor observations per machine and the retained history per
  (machine, harness), and the local context of every served revision.
  Counts and sha256 digests only. Uses only exports present on `1ebce183`.
- **Store-copy comparison**, run twice (on `beda6afe`, and again on the final
  `a507f134` after the review fixes below changed product code): every
  family of the tool, on a fresh `VACUUM INTO` copy taken from a read-only
  connection, gave byte-identical output on the branch and on a detached
  worktree of `1ebce183` with the tool files copied in: no read truncated, no
  read failed, no row newly refused. Each copy, the outputs and the base
  worktree were deleted.
- **Bridges** (`5331a0d6`): `handParserContract` deleted with its test, the
  quota history pair being its last users. `handParser` is NOT deleted: it
  still wraps the seven `frozenSchema` bridges of
  `packages/web-contract/src/work-threads.ts` (definition `:61-62`, uses at
  `:76-78`, `:85-87`, `:227`). They belong to item
  `r9-148-work-contract-bridges`, in flight on branch
  `plan-148-work-contract-schemas-and-bridge-removal`, which deletes
  `handParser` with them.
- **Bundle**: report first load +1,994 B gzip against `1ebce183`
  (364,795 -> 366,789 B; brotli +2,001 B; raw +2,712 B; under the 10,000 B
  tripwire), measured on the final `a507f134` (on `5331a0d6`, before the
  review round, it was +1,946 B). The `provider-quota` chunk grows by 410 B
  (the schemas now reach the browser through the contract); the rest is a
  chunk regrouping (`session-query` split out of `button`, +11,678 B and
  -10,197 B) and changes of 21 B or less in seven other chunks.

### Review round (2026-12-11)

- **One answer changes by decision** (`575bebee`). The quota vocabulary
  filters read a value through `String()`, as the hand guards did; for an
  object whose `toString` is not callable (JSON can write
  `{"toString": null}`) `String()` throws, and inside a schema filter that
  escaped the decode: the quota history contract threw instead of answering
  its one issue. The filter is now total and refuses such a value. Answers
  that differ from the hand guard, all for this one class of input (a
  `state`, `source.confidence`, `source.mode`, coverage `sourceConfidence`
  or point `source.confidence` that is such an object): the stored
  observation reads as none (the hand guard threw `TypeError`); the history
  result parser throws `ProviderQuotaValidationError` (the hand parser threw
  `TypeError`). The contract answers one issue, as the hand parser bridge
  did. These cases are pinned with the base answer beside them; every other
  filter of the four files was checked for a throwing read (none).
- **One decode per read** (`c87ba068`). The decoded side of the two history
  wire schemas re-ran the whole input decode on the built value; it is now a
  plain record guard. The contract's byte bound on the history result runs
  on the wire value before the decode again, as the hand bridge did. At
  5,000 points the contract validate median went from about 33 ms to about
  20 ms (the base, about 12 ms); `parseProviderQuotaHistoryResult`, which
  decoded once already, stays about 13 ms (the base, about 5 ms): the
  schema decode is the cost.
- **Test power** (`575bebee`, `a507f134`): a history point with
  `limitSeconds` 0, an executor harness outside the vocabulary, a symbol key
  on an executor observation and on the served local context (root, machine,
  alias; `parseServedReportLocalContext` exported for its tests), the copy
  of the observation's window list and of each alias pattern list, and a
  compare-tool case where every quota read fails. Each was shown to kill a
  mutant that survived the earlier tests.
- **Final table counts** (accepted / refused): quota observation 221 / 1,170;
  history request 24 / 106; history result 69 / 395; executor observation
  83 / 370; `parseProjectGroupConfigs` 76 / 320; `isProjectGroupConfigArray`
  76 / 320; store reads 160 read / 62 failed (48 corrupt, 7 storage-failure,
  7 revision-unavailable; a read counts rows it skipped); quota history
  contract 16 / 40 (56 cases: 29 request, 27 result).

## Amended done criterion (2026-12-11): D3

The criterion `git grep -n "AI_USAGE_PERF ===" -- apps packages` -> no match
cannot pass and should not: `apps/web/e2e/production-server.ts:247` passes
the variable through to the child server only when it is set
(`=== undefined`), a presence check, not a reading of its value; every
value reading goes through `perfEnabled` (`report-core/src/perf-flag.ts`).
It is replaced by: `git grep -n -E "AI_USAGE_PERF ?[!=]==? ?['\"0-9]" -- apps packages`
-> no match (no code compares the flag's value), and
`git grep -n -E "env(\.|\[['\"])AI_USAGE_PERF" -- apps packages ':!*.test.ts'`
-> only `apps/web/e2e/production-server.ts` (the presence passthrough).
Both hold on `a507f134`. The plan's ADR (0106) does not quote the old
criterion.

## Whole-plan done criteria on `a507f134`

- `valibot` (outside plans and ADRs): no match. Pass.
- `toStandardSchemaV1` in packages and apps: `schema-boundary.ts` plus
  `packages/report-core/src/schema-boundary.test.ts:100`,
  `packages/mcp-adapter/src/tool-input.ts:105` (a comment) and `:114` (plan
  149's MCP SDK v2 tool inputs, #171). Fails as written; no residual is a
  plan 148 bridge.
- `onExcessProperty|errors: 'all'` outside tests: `schema-boundary.ts` plus
  `packages/effect-runtime/src/node/log-environment.ts:48` (packet D3, #208),
  `packages/mcp-adapter/src/delegation.ts:138` (a comment) and
  `tool-input.ts:15,88` (plan 149, #171), `packages/skills/src/validation.ts:16`
  (packet C6, #160: skills keeps its own `foreignFormat` copy). Fails as
  written. The `log-environment.ts` options are not a recorded decision of
  D3: `effect-runtime` depends only on `effect`, so it cannot import
  `schema-boundary.ts` from report-core and states its own options.
- `Schema.is(` in report-core and usage-store:
  `packages/report-core/src/session-query.ts:1224-1231`, eight guards added
  by packet D2 (#223). Fails as written.
- `hasExactKeys|hasOnlyKeys` in `usage-engine-control/src`: no match. Pass.
- D3 (amended above): pass.
- `handParser(` outside tests: `packages/web-contract/src/work-threads.ts:62`.
  Fails; owned by `r9-148-work-contract-bridges` (above).
- `JSON.parse(...) as SessionPresentationRow` in packages: only a test in
  `packages/usage-store/src/focused-report-query-sqlite.test.ts`, added by
  packet D2 (#223); no production cast. Fails as written (the criterion has
  no test exclusion).
- `from 'effect'` in report-core, web-contract, skills,
  usage-engine-control: no match. Pass. The intended reading, from the
  plan's decision: these packages import Effect through its subpaths
  (`effect/Schema`, `effect/Result`, ...), never through the `effect`
  barrel.
- `verify` (which runs the build, the client manifest and the client bundle
  checks): exit 0 on `a507f134`. Pass.
- `test:e2e`: not met locally. The main configuration ran 594 passed, 1
  failed (on `beda6afe`, and again on `a507f134`), the known local-Chrome failure
  `dashboard-presentation.spec.ts:433` ("scales Punchcard…", received
  `flow-end`); the script stops there, so the second configuration was run
  alone on `a507f134`: `playwright.work-pagination.config.ts`, 3 passed.
- ADR merged: ADR 0106 (`docs/adr/0106-effect-schema-one-validation-library.md`),
  status Accepted. Pass.
- Bundle bytes per browser-reaching packet, as the plan file's notes record
  them (first load, gzip): B1 +26,769 B, B2 +51 B, B3 -144 B (phase B
  table); C1 +470 B; E3 0 B; C6 +49 B; C3 +105 B; E2 review attempts +120 B;
  E2 collection facts +60 B; B4 Work attention and threads +52 B; C5 +387 B;
  E2 work facts +58 B; E2 delegation +55 B (0 B against main at its merge);
  C2 +7,869 B (+7,602 B final); B4 attempts and B5: a decrease, figures in
  the commit bodies only; C4: in the commit body only; E2 Work threads +3 B;
  this packet +1,994 B. No figure in the plan file: D2 (its note records
  none), and the `r9-148-contract-bridges` packet (its note is not in the
  plan file). D1, D4 and E1 have no execution note in the plan file.
- Phase E done line ("every stored-fact parser uses `storedGuard` or the
  plan 133 seam with an Effect schema"): no packet checked it, and this one
  did not audit every stored-fact parser either. Known residuals: the hand
  guards packet E3 left embedded (`isUsageMachine`, `isStrictIsoTimestamp`,
  `isUsageReportWarnings`, `isJsonSafeObject`); here, the hand walks kept
  only to pick a refusal's message (`refuseProviderQuotaHistoryRequest`,
  `refuseProjectGroupConfigs`, `refuseServedReportLocalContext` with
  `isServedUsageMachine` and `parseServedProjectAliases`), which run after
  the schema has refused.

## Execution note (2026-12-11): the Work contract bridges and the handParser deletion

Executed on `plan-148-work-contract-schemas-and-bridge-removal`, on top of `8047a15a` (main after
#232), as item `r9-148-work-contract-bridges` of the 2026-12-06 campaign: plan 148's closing step.

- **Bridges on the base** (`git grep -n -E "handParser\b|frozenSchema\(" -- packages apps tools`):
  the seven `frozenSchema` bridges of `web-contract/src/work-threads.ts` (Work thread, link, event,
  the checkout status, pull request and Jira issue facts, the API value of the Work thread's volume),
  plus `handParserContract` (`web-contract/src/schema-conventions.ts`), which
  `r9-148-E2-quota-executors-context` deletes. No other bridge. All seven sit in the list and detail
  answers; no request carries one.
- **Oracle first** (`4249882c`, on unchanged code; placements completed in `810fd9a2`):
  `web-contract/src/work-threads-values.characterization.test.ts` (cases in its `.test-fixture.ts`; a new
  file because `contract-bridges.characterization.test.ts` was at 911 lines). 167 cases, each at every
  place of the list and detail answers that holds a value of its family:

  | Value | Cases | Places | Tests |
  | --- | ---: | ---: | ---: |
  | Work thread | 39 | 2 | 78 |
  | link | 18 | 3 | 54 |
  | event | 18 | 1 | 18 |
  | checkout status fact | 20 | 4 | 80 |
  | pull request fact | 27 | 4 | 108 |
  | Jira issue fact | 25 | 6 | 150 |
  | API value | 20 | 2 | 40 |

  535 tests with the seven "recorded once" checks (391 before `810fd9a2`, when the checkout status and
  pull request facts sat at 2 of their 4 places and the Jira issue fact at 4 of its 6). Accepted values
  are compared as their exact JSON (key order, absent keys, normalized instants, dropped unknown keys, an
  own `__proto__` key), the whole answer deep-equal around them, the API value frozen; refusals as their
  whole issue list (one issue at the value's path, `Invalid Work thread value.`) and the browser
  parser's message. The records were taken on the bridges; the test with every placement passes 535/535
  on `8047a15a` itself (its seven bridges), and 535/535 on the head.
- **Conversion, one commit per family.**
  - Work threads (`521a4354`) and the checkout status, pull request and Jira issue facts (`c6da7849`):
    report-core exports `WorkThreadReadSchema`, `WorkThreadLinkReadSchema`, `WorkThreadEventReadSchema`,
    `PullRequestObservationReadSchema`, `CheckoutStatusObservationReadSchema` and
    `JiraIssueObservationReadSchema`: the existing stored-row schema, decoded through the parser's own
    build function. Each parser keeps `storedGuard` and calls the same build function, so the stored
    reads, their pinned tables and their stored-guard tables are unchanged. Chosen because these
    schemas already decide the stored reads, and the browser already imported these modules.
  - API value (`f5f63716`): report-core exports `ApiPriceMeasurementSchema`, an Effect struct with the
    rules of `parseApiPriceMeasurement`, decoded to the same frozen value in the parser's key order; a
    report-core test holds schema and parser to the same decision and value on 581 plain values. The
    schema also refuses a symbol key the parser accepts; unreachable here, because `jsonWire` refuses any
    symbol key first. `parseApiPriceMeasurement` stays a hand parser for the plan's own reason: it is
    read on stored served-revision rows (`session-query.ts:1013`, `:1601`; `focused-report-query.ts:2363`,
    `:3398`), the plan's inventory puts it in the served-revision family, and narrowing it needs the
    phase E store comparison.
  - One decode-only helper, `normalizedBy`, in `report-core/src/schema-boundary.ts` (`a792cbe6`; it was
    written twice and inlined once before). Encoding is refused, and the type side checks only for an
    object, so `Schema.is` or `Schema.toType` on the seven exports decide nothing; the doc comment and a
    test say so. A real type-side check would run the stored schema a second time on every read.
    `work-attention.ts` (under its existing `legacy, plan 127` length suppression): 1,366 lines on the
    base, 1,411 before the move, 1,399 after.
  - The contract wraps each schema once (`workValue`): it decodes with `decodeOwned`, whatever options
    its caller passes, as the hand parsers took none (the earlier `refusedAsOneIssue` of #229 forwards
    the caller's options instead). A refusal is one issue at the value's path,
    `Invalid Work thread value.` (decision 7's public answer kept). A schema step that throws is the same
    refusal (`b5811fbb`), as the bridge's catch made it. `frozenSchema` and the local `apiValue` wrapper
    are deleted.
- **`handParser` deleted** (`5b108e75`), after main `9b954ed8` (the E2 change, which removed
  `handParserContract`) was merged in (`6b1711f1`, clean). The prepared commit conflicted only in
  `schema-boundary.test.ts`, beside the `normalizedBy` tests added since; resolved by keeping those and
  dropping the `handParser` block. Nothing uses it: `rg -n "handParser\b|handParserContract|frozenSchema" packages apps tools`
  gives no match. ADR 0106 says so in a dated note (`b792a6e2`). The `normalizedBy` type-side test
  now pins through `storedGuard` instead of `Schema.is` (`04468038`), which done grep 4 forbids in
  report-core, tests included.
- **Found on the merge.** Merging this branch with the E2 branch turned `web-contract/src/work.test.ts:524,526`
  into a type error: the walked table's schema is a union of the attention input and output schemas,
  and the output type `standardValidate` infers from it depends on the order the type checker gives
  union members. The fix (`standardValidate<unknown>`) is on this branch (`5d366a71`). With main merged in,
  the final gate passed with no further fix.
- **Test cast** (`14941faf`): `usage-store/src/focused-report-query-sqlite.test.ts:1244` reads each
  stored `row_json` through `parseSessionPresentationRow`, as the served query does.
- **Mutants** (17, each killed): the title, checkout path, Jira comment and API cost bounds dropped; the
  event kind, pull request state and API state literals widened; instant normalization, the absent
  remainder list, the Jira link derivation, the API freeze and the API key order dropped or changed;
  unknown keys kept in a checkout status; an extra key accepted by a link and by the API value; the
  one-issue wrapper dropped for the Work thread; `workValue` without its catch.
- **Final gate** on `044680389d5e3dac9015bc76af2fd24a5fdee123`: `bun run verify` exit 0 (check, lint,
  typecheck, tests, build, client manifest, client bundle). Tests per package: report-core 2079,
  web-contract 1319, usage-store 1268, web 3456, usage-engine-runtime 708, local-machine 696,
  local-collectors 949 (1 skipped), skills 435, report-data 363, usage-engine 318, usage-engine-control 204, cli 167,
  effect-runtime 111, design-system 111, mcp-adapter 95, mcp 25, usage-merge 4; 0 failures. Work browser
  suites (`work-threads.spec.ts`, `work.spec.ts`) on the same commit: 72 passed.
- **First load** (production builds of main `9b954ed8`, the merge base, and the final head `04468038`):
  report route (`bun bundle/closure-delta.ts`, which measures the report route only) gzip 367,581 B to
  367,768 B (+187 B, brotli +88 B), under the 10,000 B tripwire, no `Bundle-Growth:` line; Work route
  (a scratch script doing the same walk over the `/work` route nodes, since `closure-delta.ts` has no route
  option; on `/` it gives the same figures as `closure-delta.ts`) gzip 380,106 B to 380,403 B (+297 B,
  brotli +226 B). The budget guard passes without a ceiling change.
- **Kept on purpose by #229 and not seen by the plan's greps**: the declared checks over hand parsers in
  `web-contract/src/report.ts:234-241` (activity range, over `parseReportActivityRange`) and
  `skills.ts:107-123` (`isSkillConfig`, over `parseSkillConfigInput`), and the declared guards over
  `parseApiPriceMeasurement` (`report-core/src/session-query.ts:991-998`, `:1013`;
  `focused-report-query.ts:3396-3398`).

## Whole-plan done criteria, on the final head `04468038` (main `9b954ed8` merged in)

Each grep of the plan's "Done criteria" run as written on `044680389d5e3dac9015bc76af2fd24a5fdee123`.

| # | Command (as in the plan) | Matches | Verdict |
| --- | --- | --- | --- |
| 1 | `git grep -n -i "valibot" -- . ':!plans' ':!docs/adr'` | none | passes |
| 2 | `git grep -n "toStandardSchemaV1" -- packages apps` | `packages/report-core/src/schema-boundary.ts:70,74`; `packages/mcp-adapter/src/tool-input.ts:105` (comment), `:114` (call); `packages/report-core/src/schema-boundary.test.ts:99` (test) | fails as written: MCP adapter (plan 149, ADR 0107) and a test |
| 3 | `git grep -n -E "onExcessProperty\|errors: 'all'" -- packages apps ':!*.test.ts'` | `schema-boundary.ts:15,18,83`; `packages/effect-runtime/src/node/log-environment.ts:48`; `packages/mcp-adapter/src/delegation.ts:138` (comment), `tool-input.ts:15,88`; `packages/skills/src/validation.ts:16` | fails as written: D3 (effect-runtime does not depend on report-core), plan 149 / ADR 0107, C6 (skills imports no workspace package) |
| 4 | `git grep -n "Schema.is(" -- packages/report-core packages/usage-store` | `packages/report-core/src/session-query.ts:1224-1231`, the eight single-field guards of D2's Overview fast path | fails as written |
| 5 | `git grep -n -E "hasExactKeys\|hasOnlyKeys" -- packages/usage-engine-control/src` | none | passes |
| 6 | `git grep -n "AI_USAGE_PERF ===" -- apps packages` | `apps/web/e2e/production-server.ts:247`, the presence passthrough | fails as written; passes as the E2 item's note amends it |
| 7 | `git grep -n "handParser(" -- packages apps ':!*.test.ts'` | none (`rg -n "handParser\b\|handParserContract\|frozenSchema" packages apps tools`: none either) | passes |
| 8 | `git grep -n -E "JSON\.parse\([^)]*\) as SessionPresentationRow" -- packages` | none (the usage-store test cast was fixed in `14941faf`) | passes |
| 9 | `git grep -n "from 'effect'" -- packages/report-core packages/web-contract packages/skills packages/usage-engine-control` | none | passes |
| 10 | `bun run verify`; build, `test:web-bundle`, `test:web-client-manifest` | exit 0 on `04468038` (verify runs build, client manifest and bundle) | passes |
| 11 | `bun run test:e2e` | Work suites here (`work-threads.spec.ts`, `work.spec.ts`): 72 passed on `04468038`; the whole run on the E2 branch `beda6afe`: 594 passed, 1 failed (the known local Chrome case, `dashboard-presentation.spec.ts:433`) | not run whole here; CI owns it |
| 12 | ADR merged; bundle bytes recorded | ADR 0106 (dated note 2026-12-11: bridges removed); bytes in every packet note | passes |
| 13 | `plans/README.md` row | integrator | open |

Four greps fail as written (2, 3, 4, 6), each only on sites another plan or packet owns. **Amended wording
proposed:**

- 2: "outside tests, only `packages/report-core/src/schema-boundary.ts` and
  `packages/mcp-adapter/src/tool-input.ts` (plan 149, the call and its comment)".
- 3: "only `schema-boundary.ts`, `packages/skills/src/validation.ts` (C6, no workspace import),
  `packages/effect-runtime/src/node/log-environment.ts` (D3, no report-core dependency) and
  `packages/mcp-adapter/src` (plan 149)".
- 4 (a proposal; D2's notes record the fast path, not an exception to decision 6): "only the
  single-field guards of the Overview fast path in `packages/report-core/src/session-query.ts` (D2)".
- 6: as the E2 item's note amends it.

**Status of plan 148 after this change.** Every bridge is gone (`handParser`, `handParserContract`,
`parsedSchema`, `frozenSchema`). **Real work left, no owner yet:**

- The served-revision family's result parsers (`parseSessionPageResult`, `packages/report-core/src/session-query.ts:1770`; `parseFocusedReportQueryResult`; `parseSessionDetailAnchorResult`, `session-detail.ts:740`) are still hand parsers (83 `assertExactKeys(` calls across `focused-report-query.ts`, `session-detail.ts` and `session-query.ts`), called on stored served revisions from `packages/usage-store/src/served-query-catalog.ts:111,141,148`; the plan's inventory puts them in the served revision family, owned by phase E for the stored side.
- Nested in them, `parseApiPriceMeasurement` is still a hand parser read on stored served-revision rows:
  `packages/report-core/src/session-query.ts:991-998` (`isApiPriceMeasurement`, declared at `:1013`),
  `:1601`; `packages/report-core/src/focused-report-query.ts:2363`, `:3398`. The phase E "Done" line
  (every stored-fact parser uses `storedGuard` or the plan 133 seam) is not met; converting it needs the
  phase E store comparison.
- The declared checks over hand parsers #229 kept on purpose: `packages/web-contract/src/report.ts:234-241`
  (activity range, over `parseReportActivityRange`), `report.ts:251-258` (`answersSupportOf`, over
  `parseFocusedReportQueryResult`, the bootstrap filter) and `packages/web-contract/src/skills.ts:107-123`
  (`isSkillConfig`, over `parseSkillConfigInput`). The greps do not see them.

## Status after the campaign and amendments to the done criteria (2026-12-11)

Checked on main at `045d0c65` (#235). The criteria above stay as they were written (plans are append-only);
this note states each amendment.

- **Bridges.** Every helper the plan names as a bridge is gone: `git grep -n -w <name> -- apps packages` gives no
  match for `handParser`, `handParserContract`, `parsedSchema` or `frozenSchema`.
- **Whole-plan done searches that pass as written**: `valibot`, `hasExactKeys|hasOnlyKeys`, `handParser(`,
  `JSON.parse(...) as SessionPresentationRow` and `from 'effect'`.
- **Four searches fail only as written.** Each one's remaining matches, and its amendment:
  - `toStandardSchemaV1` in packages and apps: besides `packages/report-core/src/schema-boundary.ts`, the MCP
    adapter's tool inputs (`packages/mcp-adapter/src/tool-input.ts`, a call and its comment; plan 149, ADR 0107)
    and one test of the schema boundary (`packages/report-core/src/schema-boundary.test.ts`). The packet B4 (Work
    attempts) and B5 note of 2026-12-09 records that the phase B "Done" line did not hold before that packet
    either. Amended criterion, for this search and for the phase B "Done" line: outside tests,
    `toStandardSchemaV1` appears only in `packages/report-core/src/schema-boundary.ts` and
    `packages/mcp-adapter/src/tool-input.ts`.
  - `onExcessProperty|errors: 'all'` outside tests: besides `schema-boundary.ts`,
    `packages/effect-runtime/src/node/log-environment.ts` (packet D3; `effect-runtime` does not depend on
    report-core, so it states its own options), `packages/mcp-adapter/src/tool-input.ts` and a comment in
    `packages/mcp-adapter/src/delegation.ts` (plan 149), and `packages/skills/src/validation.ts` (packet C6: the
    Skills package keeps its own `foreignFormat`). Amended criterion: outside tests, only these files.
  - `Schema.is(` in report-core and usage-store: `packages/report-core/src/session-query.ts:1224-1231`, the eight
    single-field guards of the advanced Overview fast path that packet D2 added (#223). The packet D2 note records
    the fast path, not an exception to design decision 6; the note of the Work contract bridges above proposes the
    exception ("only the single-field guards of the Overview fast path in
    `packages/report-core/src/session-query.ts`"). It is recorded here as a proposal, not as a decision.
  - `AI_USAGE_PERF ===`: `apps/web/e2e/production-server.ts:247`, the presence passthrough packet D3 keeps (the
    coverage review of `plans/README.md` already says the criterion cannot pass). Amended criterion: the two
    searches the packet E2 note above gives ("Amended done criterion (2026-12-11): D3"); on `045d0c65` the first
    gives no match and the second only `apps/web/e2e/production-server.ts`.
- **Not done, no owner.** The served-revision family's result parsers, `parseSessionPageResult`,
  `parseFocusedReportQueryResult` and `parseSessionDetailAnchorResult`, are still hand parsers (83
  `assertExactKeys(` calls outside tests in `focused-report-query.ts`, `session-query.ts` and `session-detail.ts`),
  called on stored served revisions from `packages/usage-store/src/served-query-catalog.ts`; nested in them,
  `parseApiPriceMeasurement` is still a hand parser read on stored served-revision rows. Phase E's "Done" line is
  therefore not met, and converting them needs the phase E comparison on a store copy.
- **Not done, no record.** Packet D1: `packages/web-contract/src/session.ts` still checks the `data` of the four
  session query outputs as a JSON wire value only (`sessionQueryDataSchema`). No merged change carries D1, and no
  note records a decision about it.
- **Kept on purpose by #229**: three declared checks over hand parsers, which the searches do not see. In
  `packages/web-contract/src/report.ts`, the activity range (over `parseReportActivityRange`) and
  `answersSupportOf` for the bootstrap (over `parseFocusedReportQueryResult`); in
  `packages/web-contract/src/skills.ts`, `isSkillConfig` (over `parseSkillConfigInput`).
- **Corrections to the notes above** (they stay as written; these sentences are no longer true):
  - The packet E2 note's bundle bullet says the contract-bridges packet (#229) has no note in the plan file: it has
    one, "Execution note (2026-12-10): the remaining contract bridges and the Work attention browser rules", which
    records a first load of −209 B gzip; the note of the Work contract bridges (#235) records +187 B gzip.
  - The packet E2 note says `handParser` is still in use, its last bridges "in flight", and the `handParser(`
    search "owned by" another item: #235 (`045d0c65`) deleted `handParser` and the seven `frozenSchema` bridges,
    and the `handParser(` search now passes.
  - The table of the Work contract bridges note gives criterion 13 (the `plans/README.md` row) as open: the row is
    written (IN PROGRESS) on 2026-12-11.
- **Status.** The plan stays IN PROGRESS in `plans/README.md`, with the remainder above.

## Session result validation (2026-12-13)

The status note of 2026-12-11 misclassified three readers. On `3427686e`,
`parseSessionPageResult`, the three branches of `parseFocusedReportQueryResult`
and `parseSessionDetailAnchorResult` already decode through the schemas from
packet C2. Their refusal paths replay field checks to preserve the error
class and the first diagnostic. Counting calls to `assertExactKeys` includes
those diagnostics. The request-specific checks still belong in the parsers.

Packet D1 uses the existing result schemas for the data in successful page,
campaign children, neighbor and lookup responses. The envelope still checks
JSON safety. The package exports four schemas from the existing session query
entry point so the contract can share the same structure and limits.
The tests cover unchanged valid responses and malformed nested values,
including an unexpected row field.

On the base revision, decoding a synthetic 200-row page (350,065 bytes) with
`decodeOwned(SessionPageResultSchema)` took a median of 1.92 ms over 20 runs
with Bun 1.4.5, below the 20 ms decision threshold.

The JSON preflight requires an ordinary array prototype before the size and
item checks. A custom prototype could otherwise supply its own `toJSON`
or `every`. A regression test records any invocation of either method.

### Served price measurements (2026-12-13)

`parseApiPriceMeasurement` now decodes with `ApiPriceMeasurementSchema`.
The reader retains the existing own-field checks, enumerable string key
count, first error, field order and frozen output. The wire contract still
rejects symbol keys. A row checks the measurement once alongside its
subtotal. Grouping can reuse immutable prices built by the local constructor.
A frozen value supplied by a caller still goes through validation.

On 50,000 synthetic rows, the median grouping time rose from 16.32 ms to
23.67 ms. Decoding every intermediate price took 55.66 ms in the same
experiment. These are local measurements, not a throughput guarantee.

`bun tools/compare-stored-guards.ts --db <copy>` on the same private copy of
a schema 5 backup gave byte-identical results on `3427686e` and the changed
price reader, including the served revision. This comparison covers the
backup and does not establish compatibility with later data.
