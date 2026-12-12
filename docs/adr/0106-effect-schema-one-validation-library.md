# ADR 0106: Effect Schema is the one validation library

- **Status**: Accepted (decision); implementation tracked by plan 148, phases A to E
- **Date**: 2026-12-06
- **Amends**: [ADR 0076](0076-browser-boundary-orpc-contract-and-tanstack-query.md)
  (runtime schemas of the contract)
- **Preserves**: [ADR 0009](0009-sole-writer-usage-engine-and-direct-sqlite-readers.md),
  [ADR 0020](0020-bundle-ceiling-and-drift-guard.md),
  [ADR 0075](0075-local-store-schema-evolution.md)

## Context

Boundary validation uses three vocabularies. The control plane
(`packages/usage-engine-control`) and report-core use hand parsers with hand
exact-key checks, UTF-8 byte bounds and closed error reasons. The oRPC contract
(`packages/web-contract`) and six server modules of the web app use valibot.
The MCP tools use zod. Each vocabulary re-implements exact keys, bounds and
error mapping, and some boundaries are not validated at all (served-revision
`row_json` is cast, four session outputs check only their envelope). valibot
was never decided: plan 068 took it by default when the web app moved to
SvelteKit and oRPC, without an ADR. The operator chose on 2026-12-03 to
validate everything with Effect, which every server package already uses.

Effect 4's defaults differ from what this repository relies on:
`ParseOptions.onExcessProperty` defaults to `ignore` (unknown keys are
stripped, not rejected), `errors` defaults to `first`, and schema annotations
cannot override either.

## Decision

Effect Schema (`effect/Schema`, Effect 4) is the one library that validates
data crossing a boundary this repository owns: control-plane payloads and the
rendezvous document, the oRPC contract, report-core wire vocabularies,
served-revision JSON, environment values that are parsed, foreign tool
outputs, and stored facts. The MCP adapter also uses Effect Schema.
It rejects unknown arguments at every level. The temporary Zod exception
ended with [the SDK transition](0107-mcp-sdk-v2-effect-schema-tool-inputs.md).

1. **One module owns decoding policy.** `@ai-usage/report-core/schema-boundary`
   defines the parse options, the issue mapping, the decoders, the Standard
   Schema adapter, the stored-row guard, the UTF-8 byte bound, an exact empty
   object and, until its last user was converted, a temporary bridge to hand
   parsers (removed, see the 2026-12-11 note at the end of this section). No call site passes its own
   parse options. Skills, which may import no workspace package, keeps a local
   copy.
2. **Formats we own are strict.** Every decode of a format this repository
   owns rejects unknown keys (`onExcessProperty: 'error'`). A persisted config
   that tolerates unknown keys today (Skills config, machine config) and the
   outputs of other tools (`gh`, `acli`) keep that tolerance with an explicit
   foreign format. `Schema.Struct({})` is never used as an empty object: it
   accepts any non-nullish value, extra keys and arrays included, even in strict
   mode. The empty object is `Schema.Record(Schema.String, Schema.Never)`.
3. **All errors are collected.** Owned decodes run with `errors: 'all'`. Where a
   single reason is expected, only the first issue's path is used. Messages
   never carry input values (`reportInput` is never enabled).
4. **Version before structure.** A versioned envelope reads its version field
   first with a loose decode; a present, unequal version maps to the existing
   closed mismatch reason, then the structure is decoded strictly. A missing
   version or a non-object input keeps its structural reason.
5. **Closed error vocabularies stay closed.** `SchemaError` never leaves a
   package's public function. Each exported `parse*` and `is*` keeps its name,
   signature, thrown class and reason union. Messages a user surface shows keep
   their exact text.
6. **Stored rows are guarded, never transformed, and only widen.** A stored-fact
   guard decodes the schema's type side with unknown keys rejected and returns
   only whether it succeeded; the caller keeps and hashes the original object.
   `Schema.is` is not a guard here: it runs with the default options and
   ignores excess keys. A stored-fact schema accepts exactly what the hand
   guard accepts today, or more. The failure policy of each column stays with
   the stored-JSON decoder seam of plan 133
   ([`packages/usage-store/src/stored-json.ts`](../../packages/usage-store/src/stored-json.ts)),
   which names the policies: skip and count, refuse the record, degrade a
   field, and fail the read as typed `corrupt`.
7. **Packages that must stay runtime-free import validation modules only.**
   report-core, web-contract, skills and usage-engine-control import Effect
   only through `effect/Schema`, `effect/SchemaIssue`, `effect/SchemaAST`,
   `effect/SchemaGetter`, `effect/SchemaTransformation`, `effect/Exit` and
   `effect/Result`, never through the `effect` barrel or `Effect`, `Layer`,
   `Context` or `ManagedRuntime`. Biome's `noRestrictedImports` and the
   web-contract closure check enforce it. report-core stays pure: it gains
   validation modules, not an Effect runtime.

The contract exposes Effect schemas to oRPC through
`Schema.toStandardSchemaV1(schema, { parseOptions })`, called in exactly one
place. That call writes `~standard` onto its argument, and a later call on the
same schema returns it unchanged, so the first call's options win silently in
both directions.

2026-12-11, bridges removed: the temporary bridge to hand parsers (`handParser`) and the contract
bridges built on it (`handParserContract`, `parsedSchema`, `frozenSchema`) are deleted. The Work
threads contract reads its Work thread, link, event, checkout status, pull request and Jira issue
facts and API value through report-core schemas decoded to what their parsers return
(`normalizedBy`, a decode-only helper of the boundary module).

## Evidence from the phase 0 spike

A throwaway branch (`plan-148-phase-0-effect-schema-decision-spike`, never
merged) converted `packages/web-contract/src/work-routing.ts` and the two
valibot `parse` calls of its server router, and then the envelope of
`parseUsageEngineMergePreviewOutput`.

- `bun run typecheck` passed (exit 0, all 18 tasks): oRPC's `StandardSchemaV1`
  accepts Effect's declaration structurally, and the web app type-checked with
  the readonly types Effect infers. The work-routing contract tests (23) and the
  web router and client tests (7) passed unchanged; usage-engine-control's 128
  tests passed with the converted merge preview envelope.
- Through `~standard.validate`, an extra key returned
  `{ path: ['extra'], message: 'Expected no excess property' }`; several bad
  fields returned several issues; an over-long string reported its bound, not
  its value.
- A second `toStandardSchemaV1` call with `onExcessProperty: 'ignore'` did not
  loosen a strict schema, and a strict second call did not tighten a loose
  first one.
- `Schema.Struct({})` accepted `{ a: 1 }` and `[]` under
  `onExcessProperty: 'error'`; `Schema.Record(Schema.String, Schema.Never)`
  accepted `{}` and rejected `{ a: 1 }`, `[]`, `'x'`, `null` and `undefined`.
- A required `Schema.Unknown` field rejects a missing key, so an envelope decoded
  with nested fields as `Schema.Unknown` keeps the hand parser's exact-key
  check.
- Biome's `lint/performance/noNamespaceImport` rejects
  `import * as Schema from 'effect/Schema'`. No code imports Effect Schema yet;
  the existing Effect imports use named imports from the `effect` barrel
  (`Effect`, `Exit`, `Console` and the like), a form rule 7 forbids in these
  packages. Packet A1 must settle the import form before the first conversion:
  named imports from the subpaths, or `noNamespaceImport` turned off in the
  overrides of the four packages (a subpath module is a leaf, not the barrel
  the rule guards against).
- `toStandardSchemaV1` runs its decode through an Effect fiber
  (`Effect.runFork` on a synchronous scheduler), so a contract module pulls
  Effect's fiber runtime into its browser chunk transitively. Rule 7 governs
  what source code imports, not what the adapter needs. Decoders that do not go
  through the adapter (`decodeUnknownExit`) carry less.

## Consequences

Browser cost, measured with gzip level 9 on production builds of `fe3dfec1`
(informative; the operator ruled on 2026-12-06 that it never blocks, and plan
147 owns the bundle guard):

| Measure | Before | After | Delta |
| --- | ---: | ---: | ---: |
| Report route initial closure (N0 → N1, `apps/web/bundle/client-bundle.test.ts` method) | 312,012 B | 312,012 B | 0 |
| Report route initial closure, after the merge preview conversion | 312,012 B | 312,011 B | −1 B |
| Report page node alone (the chunk that contains `project-group-control`), after the merge preview conversion | 52,849 B | 52,848 B | −1 B |
| `/work/sessions` page closure beyond the initial closure | 101,365 B | 126,867 B | +25,502 B |
| `/delegation` page closure beyond the initial closure | 50,958 B | 76,459 B | +25,501 B |
| Sync page node alone (the chunk that contains `manual-transfer-client`), after the merge preview conversion | 11,716 B | 11,716 B | 0 |
| Sync page closure beyond the initial closure, after the merge preview conversion | 14,376 B | 39,517 B | +25,141 B |
| Control parser chunk that the project-group save loads lazily, with its static imports beyond the initial closure, after the merge preview conversion | 2,660 B | 27,801 B | +25,141 B |
| That control parser chunk alone | 2,419 B | 2,492 B | +73 B |

Every size in the table is `gzipSync` from `node:zlib` at level 9, run under
Bun 1.4.4 and summed per asset, the method `apps/web/bundle/client-bundle.test.ts`
uses under `bun test`. Node's own `zlib` and the `gzip -9` command give
slightly different numbers for the same files.

`project-group-control` itself sits in the report page node, inside the
initial closure; its save path loads the control parser chunk lazily. After
the merge preview conversion the report page node and the initial closure each
shrink by one byte (the node names the renamed lazy chunk); on that path Effect
reaches only the lazily loaded control parser chunk. The "after" columns of the merge preview rows come
from the spike commit `95ba0bf5`.

2026-12-06, import form: the namespace form (`import * as Schema from 'effect/Schema'`)
stays, allowed by turning `noNamespaceImport` off in the four packages' Biome overrides. On the
phase A control plane conversion (plan 148, A4), the namespace form and a scratch named-import
form of `contracts.ts` and `schema-boundary.ts` build to the same bytes: Sync page closure beyond
the initial closure 46,107 B and 46,107 B, control parser chunk with its static imports beyond the
initial closure 34,388 B and 34,388 B (the same method as the table; before phase A 14,376 B and
2,660 B).

- The report route's first load does not reach the work-routing family:
  N1 equals N0. Each other page that adopts Effect Schema pays about 25 KB gzip
  once, shared with every later conversion on that page. A conversion that
  reaches the report route's initial closure will add that cost to it; plan 147
  must have replaced the hand-moved ceiling first (its 315,000 B ceiling leaves
  about 3 KB of headroom over today's 312,012 B).
- Four packages gain an `effect` dependency (report-core, web-contract,
  usage-engine-control, skills), at the workspace's existing `^4.0.5` range.
  valibot leaves the workspace at the end of phase B.
- Tests stop pinning Effect's wording: they assert the class, the reason and the
  first issue path.

## What does not move

- Harness extractors (Claude, Codex, OpenCode, Cursor readers): foreign formats
  read tolerantly on purpose (plan 130 owns per-file degradation).
- The skills front matter parser, a text parser that emits diagnostics.
- `isJsonWireValue`: kept as a custom check and wrapped as a declared schema.
- Typed SQLite columns: only JSON payload columns and the schema version are
  decoded (operator decision 1 (a) of plan 148).
- The CLI argument parser, which is typed already.

## Rejected alternative

Keeping valibot for the contract and Effect Schema for the rest was rejected:
it keeps two vocabularies with different defaults at the one boundary where
they meet (web-contract wraps report-core parsers), and valibot would still
have no recorded reason.

## Evidence

- Plan: [`plans/148-effect-schema-everywhere.md`](../../plans/148-effect-schema-everywhere.md)
- `node_modules/effect/dist/SchemaAST.d.ts` (`ParseOptions`),
  `node_modules/effect/dist/internal/schema/standardSchema.js`
  (`toStandardSchemaV1`), `node_modules/@orpc/contract` (`AnySchema`)
- [Contract work-routing family](../../packages/web-contract/src/work-routing.ts),
  [control-plane contracts](../../packages/usage-engine-control/src/contracts.ts)
- [Bundle closure test](../../apps/web/bundle/client-bundle.test.ts)
