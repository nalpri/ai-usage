# Plan 149: Move the MCP Server to SDK v2 and Express Its Tool Shapes in Effect Schema

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. Step 0 is a gate: if its outcome says stop, stop and report; do not
> start Step 1. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. Append your execution notes at the end of this
> file under `## Execution notes` (plans are append-only history; do not edit
> the sections above). When done, update the status row for this plan in
> `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- packages/mcp-adapter apps/mcp tools/check-package-boundaries.ts tools/check-package-boundaries.test.ts docs/mcp.md docs/public-package-interfaces.md package.json bun.lock`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition. A `bun.lock` change that does not
> touch `@modelcontextprotocol/*`, `zod` or `effect` is not a stop.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: MED (every MCP client sees a new JSON Schema dialect in `tools/list`; the pre-validation input bound may move from the SDK into the adapter)
- **Depends on**: `plans/148-effect-schema-everywhere.md`, pilot phase (`usage-engine-control`), for Effect Schema conventions only — there is no code dependency, and this package cannot import another plan's helpers (see Current state, boundary rules). Step 0 may run before plan 148 lands.
- **Category**: migration
- **Planned at**: commit `bd020477`, 2026-12-03
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477); operator remark of 2026-12-03 that Standard Schema should make zod unnecessary

## Why this matters

The local MCP server (`apps/mcp`, protocol edge `packages/mcp-adapter`) is the
only place in the repository that uses zod: the installed SDK 1.32.1 accepts
tool schemas only as zod. The operator decided on 2026-12-03 that validation
moves to Effect Schema everywhere (plan 148); on SDK v1 that is impossible for
the MCP tools. SDK v2 accepts any Standard Schema that can produce JSON Schema,
so the tool shapes can be written once in Effect, the adapter's direct zod
dependency can go, and the server moves to the maintained SDK line. The cost is
visible to every client: `tools/list` moves to JSON Schema draft 2020-12, which
is exactly why plan 119 kept v1. So the plan opens with a gate that proves the
SDK accepts Effect-built schemas and that Claude Code, Codex and OpenCode still
list and call the tools, and it stops cleanly if they do not.

## Findings covered

| Label | Statement | Resolved by | Verification (audit / this plan) |
|---|---|---|---|
| 149-a (origin) | MCP tool inputs are zod schemas because SDK 1.32.1 types them as zod only | Steps 2–4, 6 | re-read; confirmed `node_modules/@modelcontextprotocol/sdk/dist/esm/server/zod-compat.d.ts:3` (`AnySchema = z3.ZodTypeAny \| z4.$ZodType`); zod imported at `packages/mcp-adapter/src/delegation.ts:2` and `index.ts:2`, nowhere else in workspace source |
| 149-b | Plan 119 deferred SDK v2 until clients are ready for draft 2020-12 schemas | Step 0 (gate), Step 7 (ADR records the verified clients) | re-read; the decision is D10 at `plans/119-dependency-upgrade-2026-10.md:41` (the roster cited `:162`, which is only the follow-up list entry) |
| 149-c | The 64-element pre-validation input bound is an SDK v1 option | Step 0 Q4, Step 2 | re-read; `node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.d.ts:12-18`, set at `packages/mcp-adapter/src/index.ts:139`, documented `docs/mcp.md:164-165`, tested `delegation.test.ts:584-604`; whether v2 has it is not verified |
| 149-d | The package-boundary rule names the v1 package only | Step 6 | re-read; `tools/check-package-boundaries.ts:143,224-226` |
| 149-e | The adapter declares `zod` and `@modelcontextprotocol/sdk` directly | Step 6 | re-read; `packages/mcp-adapter/package.json:20-21` |

## Current state

### Files and roles

- `packages/mcp-adapter/src/index.ts` (190 lines) — `createUsageMcpServer`,
  the `work.context` tool and its zod raw shape (`:107-116`), server options
  including `maxToolInputElements` (`:130-149`), handler using `extra.signal`
  (`:161-188`).
- `packages/mcp-adapter/src/delegation.ts` (444 lines) — six `delegation.*`
  tools; zod schemas `:132-199`; registrations `:307-443`; client name via
  `server.server.getClientVersion()` (`:305`).
- `packages/mcp-adapter/src/stdio.ts` (6 lines) — `StdioServerTransport` from
  `@modelcontextprotocol/sdk/server/stdio.js`.
- `packages/mcp-adapter/src/testing.ts` (43 lines) — public `./testing` export:
  an SDK `Client` over `InMemoryTransport`, `CallToolResultSchema.parse`.
  Used by `apps/mcp/src/main.test.ts:14` and `delegation.integration.test.ts:6`.
- `packages/mcp-adapter/src/tool-result.ts` — shared result envelope (192 KiB
  bound, retrieved-data notice). No SDK import; precedent for an
  adapter-internal shared module.
- `packages/mcp-adapter/src/registration.ts`, `apps/mcp/src/register.ts` —
  registration scripts. They import no MCP SDK and no zod (only `node:*` and
  `@ai-usage/skills/projection-lock`); they are used in Step 0 for disposable
  registrations and are not changed by this plan.
- `apps/mcp/src/main.ts` — composition; imports only the adapter, never the SDK.
- Tests: `packages/mcp-adapter/src/index.test.ts`, `delegation.test.ts` (both
  import `Client`, `InMemoryTransport`, `CallToolResultSchema` from the v1 SDK),
  `delegation-list.test.ts` (no SDK), `registration.test.ts`;
  `apps/mcp/src/main.test.ts` (pins the adapter vocabulary and bounds against
  report-core at `:758-793`), `delegation.integration.test.ts`, `register.test.ts`.

### Excerpts

```ts
// packages/mcp-adapter/src/delegation.ts:136-161
const text = (maximum: number) => z.string().min(1).max(maximum);
const uuid = z.string().regex(UUID_PATTERN);
const revision = z.string().min(1).max(requestBounds.maxRevisionCharacters).regex(requestBounds.revisionPattern);

const requestSchema = z.strictObject({
  action: z.enum([...delegationMcpVocabulary.actions, ...delegationMcpVocabulary.reservedActions]),
  checkout: z.strictObject({ path: text(requestBounds.maxCheckoutPathCharacters) }),
  ...
  scope: z.discriminatedUnion('kind', [
    z.strictObject({ commit: revision, kind: z.literal('commit') }),
    z.strictObject({ base: revision, head: revision, kind: z.literal('range') }),
    z.looseObject({ kind: z.literal('working-tree') }),
  ]),
```

```ts
// packages/mcp-adapter/src/delegation.ts:386-394 (delegation.list input, a raw shape with defaults)
      inputSchema: {
        limit: z
          .number()
          .int()
          .min(1)
          .max(delegationMcpBounds.maxListLimit)
          .default(delegationMcpBounds.defaultListLimit),
        liveOnly: z.boolean().default(false),
      },
```

```ts
// packages/mcp-adapter/src/index.ts:130-141
export const createUsageMcpServer = (options: UsageMcpServerOptions = {}): McpServer => {
  const server = new McpServer(
    { name: 'ai-usage', version: '0.1.0' },
    {
      capabilities: { tools: {} },
      instructions: ...,
      maxToolInputElements: mcpServerBounds.maxToolInputElements,
    },
  );
```

Every tool passes a **raw shape** (an object of zod fields) as `inputSchema`
(`index.ts:158`, `delegation.ts:314,344,366,386,412,432`). SDK v1 wraps a raw
shape in a non-strict `z.object`, so unknown **top-level** keys are stripped
today, while nested `request`, `selection`, `evaluation` objects are strict
(unknown keys refused) except the `working-tree` scope member, which is loose
on purpose so the composition can refuse it by reason (`delegation.ts:33-34`).

How v1 fails today (`node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js`):
the element bound throws `InvalidParams` "arguments contain more than the
maximum of N elements" before any schema (`:207-210`); a schema failure throws
"Input validation error: …" (`:222`); both are caught and returned as a
`CallToolResult` with `isError: true` (`:174-182`). The adapter tests rely on
that: invalid input yields `isError: true`, the port is never called, and no
input value is echoed (`delegation.test.ts:296-334`, `:496-515`).

### Facts about SDK v2 (from npm metadata and the official v2 docs, 2026-12-03; not installed, not verified in code)

- Split packages: `@modelcontextprotocol/server` 2.4.0 (published 2026-10-23;
  depends on `zod ^4.2.0` and `@modelcontextprotocol/core` 2.4.0),
  `@modelcontextprotocol/client`, `@modelcontextprotocol/core`.
- `inputSchema`, `outputSchema` and prompt `argsSchema` accept any Standard
  Schema that can produce JSON Schema
  (https://ts.sdk.modelcontextprotocol.io/v2/advanced/schema-libraries.md);
  Effect is not named; escape hatch `fromJsonSchema(document, validator?)`.
- Migration guide (https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2):
  new import paths (`StdioServerTransport` from `@modelcontextprotocol/server/stdio`,
  `serveStdio`), zod 3 dropped, raw shapes deprecated, handler second argument
  `ctx` instead of `extra`, `McpError` → `ProtocolError`, unknown tool rejects
  with -32602, `tools/list` emits JSON Schema 2020-12 and drops
  `execution.taskSupport`, Node 20+, codemod `@modelcontextprotocol/codemod`.
- Unknown until Step 0: whether `registerTool` accepts an Effect-built value,
  which JSON Schema target it requests, whether it validates with
  `~standard.validate` or its own validator, whether `maxToolInputElements`
  exists, how invalid input is reported, where the abort signal and client
  name live on `ctx`, and the in-memory transport and client import paths.

### Facts about Effect Schema (installed `effect` 4.0.5, read in `node_modules/effect/dist`)

- `Schema.toStandardSchemaV1(self, { leafHook?, checkHook?, parseOptions? })`
  (`Schema.d.ts:1091`) and `Schema.toStandardJSONSchemaV1(self)` (`:1107`,
  takes no options). Both **mutate** `self` and merge into one `~standard`
  object, so applying both yields `validate` and `jsonSchema` on the same value
  (`internal/schema/standardSchema.js:48-62`, `:96-110`).
- `validate` decodes with `errors: "all"` by default (`standardSchema.js:22-25`)
  and runs synchronously when the schema has no async parts (`:27-46`).
- The JSON Schema `input`/`output` functions accept only targets
  `draft-2020-12` and `draft-07`; any other target throws
  (`standardSchema.js:68-85`).
- `onExcessProperty` defaults to `"ignore"`; `"error"` refuses unknown keys;
  parse options apply to the whole parse and "schema annotations do not
  override them" (`SchemaAST.d.ts:390-447`). A key covered by an index
  signature is not excess, so `StructWithRest` (`Schema.d.ts:3527`) with a
  `Record(String, Unknown)` keeps one member open under a global `"error"`.
- `toStandardJSONSchemaV1` cannot be told about `onExcessProperty`, so it never
  advertises `additionalProperties: false`; `Schema.toJsonSchemaDocument(schema,
  { onExcessProperty: "error" })` can (`Schema.d.ts:11600-11618`, `:11740`,
  returns a `JsonSchema.Document<"draft-2020-12">`; draft-07 via
  `JsonSchema.toDocumentDraft07`, `JsonSchema.d.ts:432`). `Schema.toType`
  exists (`Schema.d.ts:2124`).
- Issue messages do not contain rejected input unless `reportInput: true`
  (default `false`, `SchemaAST.d.ts:503`; `SchemaIssue.js:81-87`, `:643-662`).
- Types `StandardSchemaV1` and `StandardJSONSchemaV1` are exported as
  `StandardSchema` from `effect` (`dist/index.d.ts:596`).
- No module in the repository uses `effect/Schema` today; plan 148's pilot
  will set the first conventions.

### Constraints you must honour

- ADR 0027 (`docs/adr/0027-mcp-is-an-edge-adapter.md`): the adapter "owns MCP
  protocol schemas, bounded serialization, … cancellation, sanitized errors";
  it owns no storage. Unchanged by this plan.
- Boundary rules: `mcp-adapter may depend only on the portable skills package`
  among workspace packages (`tools/check-package-boundaries.ts:185-186`);
  third-party packages such as `effect` are allowed. Only the adapter may
  import the MCP SDK (`:224-226`). So any Effect Schema helper plan 148 puts in
  `report-core` or `effect-runtime` is **not** importable here.
- Two planes (ADR 0009) are untouched: the MCP process reads the store only
  through `query_only` connections in `apps/mcp/src/main.ts`; nothing here
  changes that.
- Effect code: typed, visible failures, no silent fallback. Biome caps
  cognitive complexity at 20 and non-test files at 1,000 lines; add no
  `legacy, plan 127` suppression.
- `zod` cannot leave `bun.lock`: it is a dependency of `ultracite` and of
  `@modelcontextprotocol/server` 2.x, and a peer of
  `@anthropic-ai/claude-agent-sdk` 0.3.308 (used by `packages/local-collectors`).
  The same SDK peers on `@modelcontextprotocol/sdk ^1.29.0`
  (`node_modules/@anthropic-ai/claude-agent-sdk/package.json:58-61`), so v1 is
  expected to stay in the lockfile as that peer. The goal is: no workspace
  source imports zod or the v1 SDK, and no workspace `package.json` declares them.

## Operator decisions

1. **OD1 — Fetch SDK v2 (spike, then repository).** Step 0c downloads
   `@modelcontextprotocol/server`, `@modelcontextprotocol/client` (and `core` if
   needed) into a scratch directory outside the repository; Step 1 adds them
   to `packages/mcp-adapter` and changes `bun.lock`. Options: (a) approve both
   now; (b) approve the spike only, decide the repository change after the
   Step 0 report; (c) refuse — the plan stops. **Recommended: (b).** The
   executor asks before any download and records the answer.
2. **OD2 — A client does not accept the v2 server.** If Step 0e shows that
   any of Claude Code, Codex or OpenCode fails to list the tools or to call
   one: (a) stop, stay on v1 with zod, record the client and version in the
   execution notes (plan 148 then leaves the MCP adapter on zod, as an
   explicit exception); (b) migrate anyway and accept the broken client.
   **Recommended: (a).** There is no third option on v1: v1 accepts only zod.
3. **OD3 — Real-client checks are run by the operator.** Steps 0e and 8 start
   real harness sessions, which use the operator's accounts and installed
   clients. The executor prepares the disposable configurations and the exact
   prompts; the operator runs them and reports the result. Not a choice, a
   hand-off; recorded here so the executor does not attempt it.

## Design decisions (binding on the executor)

1. **No codemod.** The SDK surface is three source files and two test files;
   the codemod would need a network fetch and its output still needs review.
   Migrate by hand.
2. **One adapter-internal module builds every tool input:
   `packages/mcp-adapter/src/tool-input.ts` (create).** It is the input
   counterpart of `tool-result.ts` (which owns the result envelope); putting
   input construction in `tool-result.ts` would mix two concerns under a name
   that says "result". Not exported from `package.json`. Its interface is one
   function, shaped like:
   ```ts
   export const toolInput = <const Fields extends Schema.Struct.Fields>(fields: Fields) =>
     // builds Schema.Struct(fields) itself and returns it as a Standard Schema V1 (validate) and a
     // Standard JSON Schema V1 (jsonSchema.input/output), typed so registerTool infers the handler
     // arguments as Schema.Struct<Fields>["Type"].
   ```
   - It takes **fields, not a schema**, and builds a fresh `Schema.Struct`
     on every call, so each top-level schema is converted exactly once.
     `toStandardSchemaV1` mutates the schema it is given, and a second call on
     an already converted schema returns it unchanged, so the first call's
     parse options win silently (`internal/schema/standardSchema.js:20-61`,
     early return at `:48-50`). Never pass a shared or nested schema to
     `toStandardSchemaV1` outside `toolInput`.
   - It throws at construction when `fields` is empty: `Schema.Struct({})`
     accepts any non-nullish value even under `onExcessProperty: 'error'`
     (`node_modules/effect/dist/SchemaAST.js:1466-1471`). No current tool takes
     zero arguments; a future one must declare an explicit field or be
     designed separately.
   - `validate` comes from `Schema.toStandardSchemaV1(schema, { parseOptions:
     { errors: 'all', onExcessProperty: 'error' } })`.
   - `jsonSchema.input({ target })` renders `Schema.toJsonSchemaDocument(schema,
     { onExcessProperty: 'error' })` for `draft-2020-12` (and through
     `JsonSchema.toDocumentDraft07` for `draft-07`), attaching non-empty
     `definitions` as `$defs` (2020-12) or `definitions` (07) exactly as
     `internal/schema/standardSchema.js:64-85` does; any other target throws a
     typed error naming the target. `output` does the same on
     `Schema.toType(schema)`.
   - Reason: validation and advertisement must come from the same schema with
     the same excess-property policy; Effect's own `toStandardJSONSchemaV1`
     would advertise open objects while validation refuses unknown keys.
   - Never pass `reportInput: true` and add no custom hook that formats the
     input: an issue message must never carry a client value.
   If Step 0 shows v2 ignores `~standard.jsonSchema` but offers
   `fromJsonSchema(document, validator)`, `toolInput` uses that instead, with
   the same document and Effect's `validate` as the validator. The interface
   above does not change.
3. **Global strict objects, top level included.** Every tool input is one
   `Schema.Struct` (v2 deprecates raw shapes) and every object refuses unknown
   keys, so an unknown top-level key, stripped silently on v1, is refused on
   v2. This is the visible behaviour change of the plan, chosen because a
   silently dropped argument is a silent fallback. The `working-tree` scope
   member stays open via `StructWithRest(Struct({ kind: Literal('working-tree') }),
   [Record(String, Unknown)])`.
4. **Each top-level input stays a single JSON object.** Do not move the
   `work.context` one-scope rule into a top-level union: several clients
   reject a top-level `anyOf`/`oneOf` in function schemas. The rule stays in
   the handler (`index.ts:162-174`).
5. **Field mapping (zod → Effect), confirmed names in `Schema.d.ts`:**
   | zod today | Effect Schema |
   |---|---|
   | `z.string().min(1).max(n)` | `Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(n))` (`:6421`, `:6470`; both count UTF-16 units like zod) |
   | `.regex(re)` | `Schema.isPattern(re)` (`:5584`); keep `UUID_PATTERN` (do not switch to `isUUID`, its version rules differ) |
   | `z.number().int().min(a).max(b)` | `Schema.Int.check(Schema.isBetween({ minimum: a, maximum: b }))` (`:6148`, `:6085`) |
   | `z.number().min(0).max(1)` | `Schema.Finite.check(Schema.isBetween(...))` (`:5874`) |
   | `z.boolean()` / `z.literal(1)` / `z.enum([...])` | `Schema.Boolean` / `Schema.Literal(1)` / `Schema.Literals([...])` (`:2658`, `:2231`, `:4171`) |
   | `x.optional()` on a key | `Schema.optionalKey(x)` (`:1964`; with `exactOptionalPropertyTypes: true` in `tsconfig.json:20`) |
   | `x.default(v)` | `x.pipe(Schema.withDecodingDefaultKey(Effect.succeed(v)))` (`:4895`) |
   | `z.array(x).max(n)` | `Schema.Array(x).check(Schema.isMaxLength(n))` (`Array` exported at `:3896`) |
   | `z.array(x).min(1).max(n)` (`checkoutPaths`, `index.ts:108-112`) | `Schema.Array(x).check(Schema.isMinLength(1), Schema.isMaxLength(n))` — losing `min(1)` would let `checkoutPaths: []` through and become a `checkouts` scope (`index.ts:170-173`) |

   JSON Schema output of these checks, read in `node_modules/effect/dist/Schema.js`:
   on arrays `isMinLength`/`isMaxLength` emit exactly `minItems`/`maxItems`
   (`:5081-5082`, `:5159-5160`). On strings `isMaxLength(n)` emits `maxLength: n`;
   `isMinLength(n)` emits `minLength: ceil(n/2)` when `n > 1`, because JSON
   Schema counts code points and Effect counts UTF-16 units (`:5062-5086`), so
   `idempotencyKey` advertises `minLength: 4` (its `pattern` `{8,128}` still
   advertises the real bound; it is ASCII-only). `withDecodingDefaultKey`
   (`:2973-2981`) adds no `default` annotation, and the document emits
   `default` only from an annotation (`internal/schema/toJsonSchemaDocument.js:22-23`);
   annotate `{ default: v }` (an allowed annotation, `Schema.d.ts:12357`) and
   confirm where it must sit in Step 0 Q11.
   | `z.strictObject({...})` | `Schema.Struct({...})` (`:3016`) under `onExcessProperty: 'error'` |
   | `z.looseObject({ kind })` | `StructWithRest` as in decision 3 (`:3527`, `Record` `:3338`, `Unknown` `:2512`) |
   | `z.discriminatedUnion('kind', [...])` | `Schema.Union([...])` (`:4130`) |
   If a name does not exist or its signature differs at execution time, read
   `node_modules/effect/dist/Schema.d.ts`; never write from memory.
6. **Public type names stay.** `DelegationMcpRequestInput`,
   `DelegationMcpSelectionInput`, `DelegationMcpEvaluationInput` become
   `(typeof schema)['Type']`. Effect types are `readonly`; if
   `apps/mcp/src/main.ts` fails to type-check only because of that, adjust the
   type annotation there, never the behaviour.
7. **The element bound stays at 64 and keeps its message.** If v2 still
   offers `maxToolInputElements` and runs it before validation (Step 0 Q4),
   keep passing it. Otherwise `toolInput`'s `validate` counts array elements
   plus object members first (move the counting rule of
   `delegation.test.ts:130-148` (`elementCount`) into `tool-input.ts`, stopping as soon as the
   count passes the bound) and returns one issue "arguments contain more than
   the maximum of 64 elements" without calling the Effect decoder. Either way
   `mcpServerBounds.maxToolInputElements` stays the one number.
8. **Pin the v2 version** to the version Step 0 verified (2.4.0 unless the
   operator names another), with a caret range like the repository's other
   dependencies (`^2.4.0`).

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Adapter tests | `cd packages/mcp-adapter && bun test` | all pass |
| One adapter test file | `cd packages/mcp-adapter && bun test src/delegation.test.ts` | all pass |
| Adapter type check | `cd packages/mcp-adapter && bun run check` | exit 0 |
| MCP app tests | `cd apps/mcp && bun test` (one file: `bun test src/main.test.ts`) | all pass |
| MCP app type check | `cd apps/mcp && bun run check` | exit 0 |
| Boundary tests | `bun test tools/check-package-boundaries.test.ts` | all pass |
| Format and autofix | `bun x ultracite fix` | exit 0 |
| Fast checks | `bun run check` | exit 0, files inspected > 0 |
| Lint (incl. boundaries) | `bun run lint` | exit 0 |
| Type check | `bun run typecheck` | exit 0 |
| All tests | `bun run test` | exit 0 |
| Full gate | `bun run verify` | exit 0 |
| Start the server by hand | `bun run mcp` | waits on stdin; Ctrl-C exits |

Tooling pitfalls: inside `.claude/worktrees/*`, `bun run check` inspects 0
files and reports success — run gates from a worktree outside `.claude/` or
from the main checkout. In a fresh worktree run
`bun install --frozen-lockfile --ignore-scripts` first, or `@ai-usage/*`
resolves to the main checkout. If the shell has no `node`, put a `node`
symlink to `bun` on `PATH`; do not skip hooks.

## Scope

**In scope** (the only files you may modify):
- `packages/mcp-adapter/package.json`, `bun.lock` (dependency swap only)
- `packages/mcp-adapter/src/index.ts`, `delegation.ts`, `stdio.ts`, `testing.ts`
- `packages/mcp-adapter/src/tool-input.ts` and `tool-input.test.ts` (create)
- `packages/mcp-adapter/src/index.test.ts`, `delegation.test.ts`
- `apps/mcp/src/main.ts` (type annotations only, design decision 6),
  `apps/mcp/src/main.test.ts`, `apps/mcp/src/delegation.integration.test.ts`
  (only if the `./testing` seam changes shape)
- `tools/check-package-boundaries.ts`, `tools/check-package-boundaries.test.ts`
- `docs/mcp.md`, `docs/public-package-interfaces.md` (only if `./testing`
  changes), `docs/adr/<next>-mcp-sdk-v2-effect-schema-tool-inputs.md`
  (create), `docs/adr/README.md` (index row)
- this plan file (execution notes appended), `plans/README.md` (status row)

**Out of scope**:
- `packages/mcp-adapter/src/registration.ts`, `apps/mcp/src/register.ts` —
  no SDK use; registration behaviour is unchanged.
- Tool names, descriptions, annotations, instructions, result payloads, the
  192 KiB bound, failure codes — the client-visible contract other than the
  JSON Schema dialect and top-level strictness must not change.
- Output schemas (`outputSchema`): none today; do not add any.
- Effect Schema anywhere else (plan 148), the client bundle guard (plan 147),
  hermetic tests that launch real CLIs (plan 142), verify/check gate fixes
  (plan 140).
- The operator's real harness configurations (`~/.claude*`, `~/.codex`,
  OpenCode's global config) — never written by the executor.

## Git workflow

- Branch: `chore/mcp-sdk-v2-effect-schema`.
- Commit style from the log: `fix(usage-store): …`, `feat(mcp): register the
  local MCP server in OpenCode configuration (#101)`. Suggested commits:
  `chore(mcp): build tool inputs from Effect Schema` and
  `chore(mcp): move the MCP server to SDK v2 and drop zod`.
- Stage explicit paths only (never `git add -A`; peer sessions share the tree).
  Commit only if the operator asked; no push, no PR, no AI attribution.

## Steps

### Step 0 — Gate: golden capture, spike, client check

**0a. Capture the v1 contract (no install).** On `main`, in an empty
directory outside the repository (`$SPIKE`, for example under `$TMPDIR`),
write `golden-v1.ts` that imports `createUsageMcpServer` from
`<repo>/packages/mcp-adapter/src/index.ts` and `connectInMemoryMcpClient` from
`<repo>/packages/mcp-adapter/src/testing.ts` (absolute paths), composes a
delegation port and a Work reader whose every method resolves
`{ code: 'unavailable', kind: 'error' }`, and prints as JSON: `listTools()`,
and the result of these calls: `delegation.qualify` with an unknown key in
`request`; `delegation.qualify` with an unknown top-level key next to a valid
request (take `request` from `delegation.test.ts:22-31`); `delegation.status`
`{ jobId: 'JOB-7' }`; `delegation.list` `{ limit: 51 }`; `delegation.list`
`{}`; `work.context` `{ checkoutPath: '' }`; the 65-element payload of
`delegation.test.ts:589-593` (inside the test at `:584`).
**Verify**: `bun $SPIKE/golden-v1.ts > $SPIKE/golden-v1.json` → exit 0; the
file lists 7 tools; record whether the unknown top-level key was accepted
(expected: accepted, stripped).

**0b. Ask OD1.** No download before the operator's answer.

**0c. Spike (after OD1).** In `$SPIKE/v2` (its own `package.json`, never the
repository): `bun add @modelcontextprotocol/server@2.4.0 @modelcontextprotocol/client@2.4.0 effect@4.0.5`
(add `@modelcontextprotocol/core@2.4.0` only if an import needs it). Write a
prototype of `toolInput` (design decision 2) and register two tools whose
inputs reproduce every shape class used here: strict nested struct, union
with an open `working-tree` member, regex string, bounded array, optional
key, decoding default (`limit`), integer and finite ranges. Answer and record
in the execution notes, with the `.d.ts` path and line that proves each:

- Q1 Does `registerTool` accept the `toolInput` value (type check and run)?
  If not, does `fromJsonSchema(document, validate)` work?
- Q2 Which `target` does the server request, and what exactly does
  `tools/list` emit (dialect, `$schema`, `additionalProperties`, `required`,
  bounds, any `$ref`)?
- Q3 Does the server call `~standard.validate`, its own JSON Schema
  validator, or both, and in which order?
- Q4 Does `McpServer` still accept `maxToolInputElements`, and does it run
  before validation?
- Q5 Invalid input: a `CallToolResult` with `isError: true`, or a JSON-RPC
  error (code)? Exact text; does it include issue messages; does any client
  value appear?
- Q6 On the handler's `ctx`: the `AbortSignal` path, and how to read the
  client's declared name (v1: `server.server.getClientVersion()?.name`).
- Q7 Import paths for `McpServer`, stdio transport, in-memory transport,
  `Client`, and the `CallToolResult`/`ListToolsResult` types (and a runtime
  result schema, if any).
- Q8 Does the handler receive `limit: 20` when `limit` is omitted?
- Q9 Real stdio under the repository's Bun (`bun --version`; `packageManager`
  is `bun@1.4.4`): spawn the spike server and connect a v2 `Client` over the
  stdio client transport; list and call.
- Q10 Older clients: connect the repository's v1 `Client`
  (`<repo>/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js`)
  to the v2 server in memory or over stdio; record the negotiated protocol
  version and whether `listTools`/`callTool` succeed.
- Q11 `default` in the advertised schema: with
  `.annotate({ default: 20 })` placed on the inner schema before
  `withDecodingDefaultKey`, and alternatively on the result, which placement
  makes `jsonSchema.input` emit `default: 20` for `limit` (and `false` for
  `liveOnly`) while the decoder still applies the default (Q8)? If neither
  does, record it: the lost `default` becomes an expected 0d difference (the
  decoder still applies it, so behaviour is unchanged). It is not a STOP.

**Outcome**: continue only if Q1 (either way), Q9 and Q10 succeed. If Q4 is
"no", design decision 7's adapter-owned bound applies; if Q3 shows the server
walks the payload with its own validator before `validate`, STOP (the bound
would no longer run "before any schema"; the operator decides whether that is
acceptable).

**0d. Diff.** Print the spike's `tools/list` for the two tools and compare
by hand with the matching parts of `golden-v1.json`. Expected differences:
dialect/`$schema`; the `execution` field (v1 sets `{ taskSupport: 'forbidden' }`
on every tool, `node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js:125,748`;
v2 drops it); top-level `additionalProperties: false`; union rendered as
`oneOf` or `anyOf`; string `minLength` halved for minimums above 1 (design
decision 5, e.g. `idempotencyKey` 8 → 4); `default` absent if Q11 says so.
Anything else (a lost `maxLength`, `pattern`, `enum`, `minimum`/`maximum`,
`minItems`/`maxItems`, `required`) must be fixed in the prototype before Step 2.

**0e. Client check (operator, OD3).** Give the operator: the spike server
command (`bun $SPIKE/v2/server.ts`, stdio) and, per client, a configuration
that touches no real config. Claude Code: a JSON file
`{"mcpServers":{"ai-usage-v2-spike":{"command":"<bun path>","args":["$SPIKE/v2/server.ts"]}}}`
used with `claude --mcp-config <file> --strict-mcp-config` (confirm the flags
with `claude --help`). OpenCode: a scratch project directory with an
`opencode.json` written by `bun <repo>/apps/mcp/src/register.ts opencode <scratch>/opencode.json`
after replacing the registered args with the spike server, or a hand-written
equivalent (confirm the format in `docs/mcp.md`, "Registration"). Codex: a
per-run override of `mcp_servers.<name>.command`/`args` with `-c` (confirm
with `codex --help`; do not run `register.ts codex`, it edits
`$CODEX_HOME/config.toml`). In each client the operator asks the model to call
both spike tools once with valid arguments and once with an unknown key, and
reports: tools listed (yes/no), valid call reached the handler (yes/no),
invalid call refused (yes/no), client version (`--version`). If a client
fails, rerun the same check against the main checkout's v1 server
(`bun <repo>/apps/mcp/src/main.ts`) to separate a v2 problem from a client
problem. **That server reads the operator's real usage store by default**
(paths resolve from `HOME`, `packages/usage-engine-control/src/runtime-paths.ts:41-50`).
In every client configuration that starts `apps/mcp/src/main.ts` (here and in
Step 8), set the server's environment to disposable paths:
`AI_USAGE_HOME=$SPIKE/home`, `AI_USAGE_DATABASE_PATH=$SPIKE/home/usage.sqlite`
(absent, so the store tools answer `store-missing`),
`AI_USAGE_ENGINE_STATE_DIR=$SPIKE/home/engine` (no engine, so the engine tools
answer `engine-unavailable`). Use the client's own per-server env field:
`env` in the Claude Code JSON, the OpenCode `environment` key, and
`mcp_servers.<name>.env` for Codex. Confirm each field name with the client's
documentation or `--help`.
**Outcome**: all three pass → continue (ask OD1's repository half if (b) was
chosen). Any v2-only failure → OD2.

### Step 1 — Dependencies

On the branch: `cd packages/mcp-adapter && bun add @modelcontextprotocol/server@^2.4.0 @modelcontextprotocol/client@^2.4.0 effect@^4.0.5`
(plus `core` only if Q7 requires it). Keep `@modelcontextprotocol/sdk` and
`zod` for now so every step stays green.
**Verify**: `cd packages/mcp-adapter && bun test` → all pass (nothing uses v2
yet); `git diff --stat` shows only `packages/mcp-adapter/package.json` and
`bun.lock`.

### Step 2 — `tool-input.ts` and its tests

Create `tool-input.ts` per design decisions 2, 3 and 7 (SDK-independent:
import only `effect`). Create `tool-input.test.ts` (pattern:
`delegation-list.test.ts`, which tests an internal module without the SDK)
with a small struct covering every shape class:
- valid input decodes; the decoding default is applied;
- unknown key refused at top level and nested; the open member accepts extra
  keys;
- a distinctive input string (`private-value-…`) never appears in any issue
  message for type, length, pattern and excess-key failures;
- `jsonSchema.input({ target: 'draft-2020-12' })`: `type: 'object'`,
  `additionalProperties: false` on every closed object, `required` lists only
  non-optional keys, `maxLength`/`minLength`/`pattern`/`enum`/`minimum`/
  `maximum`/`minItems`/`maxItems` present (string `minLength` as design
  decision 5 states), no `$ref` anywhere; an array with `isMinLength(1)`
  refuses `[]` and advertises `minItems: 1`;
- an unsupported target throws;
- `toolInput({})` throws; two `toolInput` calls with the same field object
  give two independent values (each refuses an unknown key), which proves no
  shared schema was converted twice;
- if the adapter owns the element bound: 64 elements pass, 65 fail with the
  fixed message and the decoder is not called.
**Verify**: `cd packages/mcp-adapter && bun test src/tool-input.test.ts` → all
pass; `bun run check` (package) → exit 0.

### Step 3 — Port the server to v2 and the shapes to Effect

- `delegation.ts`: replace the zod schemas (`:132-199`) with Effect schemas
  per design decision 5; each `inputSchema` becomes `toolInput({...})`
  over the same fields (including `idempotencyKey`, `jobId`, `limit`/`liveOnly`
  with defaults). Handlers take `ctx` and read the signal and client name per
  Q6. Export type names unchanged (decision 6).
- `index.ts`: `McpServer` from the v2 server package; `work.context` input via
  `toolInput`; `maxToolInputElements` kept or removed per Q4/decision 7;
  handler signal per Q6.
- `stdio.ts`: v2 stdio transport per Q7.
- `testing.ts`: v2 `Client` and in-memory transport per Q7. Keep the
  `InMemoryMcpClient` interface; if v2 reports invalid input as a JSON-RPC
  error (Q5), `callTool` rejects with it — document that on the interface.
- Remove every `zod` and `@modelcontextprotocol/sdk` import from `src/`.
**Verify**: `rg -n "from 'zod|@modelcontextprotocol/sdk" packages/mcp-adapter/src`
→ only the two test files until Step 4; `cd packages/mcp-adapter && bun run check`
→ exit 0 (test files may fail to type-check until Step 4; if so, run Step 4
before re-verifying).

### Step 4 — Adapter tests on v2

In `index.test.ts` and `delegation.test.ts`, switch to the v2 client and
in-memory transport (or to `connectInMemoryMcpClient` from `./testing`). Keep
every existing assertion about the port not being called, values never echoed,
sanitized failures, response bound and element bound. Adapt only the channel
of invalid-input refusals if Q5 says JSON-RPC error (assert the rejection and
its code instead of `isError`). Add:
- `delegation.test.ts`: an unknown top-level key on `delegation.qualify` is
  refused before the port (the v1 behaviour was to strip it);
- `delegation.test.ts` (registration describe): the advertised schema of
  `delegation.start` — `additionalProperties: false` at top level and in
  `request`, `checkout`, `client`, the `choice`/`abstain` members; the
  `working-tree` member open; `idempotencyKey` `minLength` 4 (Effect's
  code-point form of 8, design decision 5), `maxLength` 128 and the `{8,128}`
  `pattern`; the call with a 7-character key is still refused; `request.objective` `maxLength` 2000; `criteria` `maxItems` 12;
  no `$ref`;
- `index.test.ts`: `work.context` advertises `sinceDays` as integer 1–3650 and
  `checkoutPaths` `minItems` 1 and `maxItems` 10 (the existing call with
  `checkoutPaths: []` at `index.test.ts:135` must stay refused before the
  reader); `delegation.list` advertises `default` 20 and `false` if Q11 found
  a placement.
**Verify**: `cd packages/mcp-adapter && bun test` → all pass, including the new
cases; `rg -n "from 'zod|@modelcontextprotocol/sdk" packages/mcp-adapter/src`
→ no match.

### Step 5 — Composition

**Verify**: `cd apps/mcp && bun run check && bun test` → exit 0, all pass. If a
type error appears in `main.ts`, apply decision 6 only. If
`delegation.integration.test.ts` or `main.test.ts` fail because of the
`./testing` seam, adapt them the same way as Step 4, nothing else. The
vocabulary/bounds pins at `main.test.ts:758-793` must pass unchanged.

### Step 6 — Drop zod and v1 from the adapter; update the boundary rule

- `cd packages/mcp-adapter && bun remove @modelcontextprotocol/sdk zod`.
- `tools/check-package-boundaries.ts:143,224-226`: the rule covers the v2
  packages (`@modelcontextprotocol/server`, `client`, `core`) — only the
  adapter may import them — and refuses `@modelcontextprotocol/sdk` in every
  package, the adapter included (v1 stays installed as a peer of the Claude
  Agent SDK and must not creep back). Keep the message style ("Only mcp-adapter
  may import the MCP protocol SDK directly.").
- `tools/check-package-boundaries.test.ts`: model after the test at `:834-863`;
  add cases: a non-adapter package importing `@modelcontextprotocol/server` is
  a violation; the adapter importing `@modelcontextprotocol/sdk` is a
  violation; the adapter importing `@modelcontextprotocol/server` is not.
**Verify**: `bun test tools/check-package-boundaries.test.ts` → all pass;
`bun run lint` → exit 0; `rg -n '"zod"|"@modelcontextprotocol/sdk"' --glob 'package.json' --glob '!node_modules' .`
→ no match; `rg -n "from ['\"]zod" --glob '!node_modules' -g '*.ts' -g '*.svelte' .`
→ no match.

### Step 7 — Docs and ADR

- `docs/mcp.md`: line 5 ("strict input schemas") stays true; rewrite
  `:164-165` to say who enforces the 64-element bound now (SDK option or the
  adapter's input validation) and that unknown keys are refused at every
  level; line 187 ("SDK's in-memory transport") stays true for v2; add one
  sentence that tool input schemas are advertised as JSON Schema draft 2020-12.
- `docs/public-package-interfaces.md:199-203`: update only if `./testing`
  changed shape.
- New ADR, next free number in `docs/adr/` at execution time (0093 is the
  last on main; do not reuse 0086–0088): "MCP server on SDK v2 with Effect
  Schema tool inputs". Context: plan 119 D10, v1 zod-only, plan 148. Decision:
  v2 split packages; inputs are Effect schemas built by `tool-input.ts`;
  strict objects at every level for validation and advertisement; where the
  element bound lives; draft 2020-12; the client versions verified in Step 0e
  and Step 8. Rejected alternative: stay on v1 with zod. Reversal condition: a
  supported client regresses on 2020-12 tool schemas. Link plan 149, ADR 0027,
  and plan 148's ADR if it exists. Add the row to `docs/adr/README.md`.
**Verify**: `rg -n "SDK refuses a call" docs/mcp.md` → no match;
`rg -n "<next number>" docs/adr/README.md` → one row.

### Step 8 — Gates and final client check

Run `bun x ultracite fix`, then `bun run verify` from a worktree outside
`.claude/` or the main checkout. Then repeat Step 0e with the branch's real
server (`bun <worktree>/apps/mcp/src/main.ts`, with the disposable
`AI_USAGE_HOME`/`AI_USAGE_DATABASE_PATH`/`AI_USAGE_ENGINE_STATE_DIR`
environment of Step 0e, so it never reads the real store), asking each client to call
`delegation.list` with `{}` and `work.context` with `{"projectLabel":"<any>"}`.
An answer of `store-missing`, `engine-unavailable` or `unavailable` still proves the call passed
validation. Record versions in the ADR.
**Verify**: `bun run verify` → exit 0; operator reports three passes.

## Test plan

- New `packages/mcp-adapter/src/tool-input.test.ts` (Step 2 cases), modelled
  on `delegation-list.test.ts`.
- `delegation.test.ts`: unknown top-level key refused; advertised
  `delegation.start` schema assertions (Step 4). Existing cases kept: bounds,
  reserved actions and scopes admitted, values never echoed, recursion guard,
  sanitized failures, response bound, element bound 64/65.
- `index.test.ts`: advertised `work.context` bounds (Step 4); existing cases kept.
- `tools/check-package-boundaries.test.ts`: three cases (Step 6).
- All assertions go through the MCP protocol seam (in-memory client) or the
  module interface, never through source text. No `.only`/`.skip`.

## Done criteria

- [ ] Step 0 outcome recorded in `## Execution notes` with Q1–Q10 answers and
      the three client results with versions
- [ ] `cd packages/mcp-adapter && bun test` and `cd apps/mcp && bun test` pass
- [ ] `bun test tools/check-package-boundaries.test.ts` passes
- [ ] `bun run verify` exits 0 (run outside `.claude/worktrees/*`)
- [ ] `rg -n "from ['\"]zod|@modelcontextprotocol/sdk" --glob '!node_modules' -g '*.ts' .`
      returns no match outside `tools/check-package-boundaries*.ts`
- [ ] `rg -n '"zod"|"@modelcontextprotocol/sdk"' --glob 'package.json' --glob '!node_modules' .` returns no match
- [ ] `git diff --stat main` lists only in-scope files
- [ ] the new ADR exists and is indexed; `docs/mcp.md` no longer says the SDK enforces the bound unless Q4 said it still does
- [ ] `plans/README.md` status row updated

## STOP conditions

- OD1 refused, or not answered, before any download.
- Q1 fails both ways (no Standard value accepted, `fromJsonSchema` unusable),
  or Q9 or Q10 fails.
- Q3 shows the SDK walks the arguments with its own validator before ours
  (the element bound cannot stay "before any schema").
- A client fails only on v2 in Step 0e or Step 8 (go to OD2).
- The v2 `tools/list` differs from the v1 golden in anything other than the
  expected differences of 0d and cannot be fixed in `toolInput`.
- A tool name, description, annotation, instruction, adapter-owned failure
  text (`Work context retrieval failed (…)`, `Delegation … failed (…)`, the
  response-bound and element-bound messages) or result payload would have to
  change. Not a STOP: the SDK's validation-error wording (v1 prefixes "Input
  validation error: …" with zod messages, `mcp.js:222`) and its channel (Q5)
  necessarily change. The invariants that stay are: refused before the port,
  no client value echoed, element bound at 64.
- `apps/mcp/src/main.ts` needs a behaviour change, or any change outside type
  annotations.
- `bun install`/`bun add` pulls a second `effect` version into the lockfile
  (types cross packages; ADR 0071 and plan 119 D8 keep one Effect).

## Maintenance notes

- Future SDK v2 minors may change how Standard JSON Schema is consumed; the
  advertised-schema assertions in `delegation.test.ts` and `index.test.ts` are
  the tripwire. Re-run Step 0e when bumping the SDK major or a client's major.
- Plan 148 may later define shared Effect Schema conventions; the adapter
  cannot import them (boundary rule). Align by copying a convention, not by
  adding a workspace dependency.
- Reviewers: check that `toolInput` uses the same parse options for validation
  and advertisement, that no `reportInput` appears, and that the
  `working-tree` member is the only open object.
- `@modelcontextprotocol/sdk` v1 remains in `bun.lock` as a peer of the Claude
  Agent SDK; the boundary rule keeps it out of workspace imports. It leaves
  the lockfile when that SDK peers on v2.

## Execution notes

(append below)

### Step 0 (2026-12-06, at fe3dfec1)

Gate passed: continue to Step 1 once the two open decisions at the end of these
notes are settled. OD1 = (b) (the spike may download SDK v2 outside the
repository) and the client checks of 0e were run by the executor, both per the
operator answers. The SDK was installed into a scratch directory outside every
repository; nothing was added to this repository, `apps/mcp/src/main.ts` was
never started and no step opened the real usage store.

**0a.** The v1 golden lists 7 tools. Every v1 `inputSchema` carries
`"$schema": "http://json-schema.org/draft-07/schema#"` and every tool carries
`execution: { taskSupport: 'forbidden' }`. An unknown top-level key next to a
valid `request` was accepted: the port was called (answer
`Delegation qualify failed (unavailable).`). An unknown nested key, a bad
`jobId`, `limit: 51` and `checkoutPath: ''` all came back as `isError: true`
with `MCP error -32602: Input validation error: …`. The 65-element payload came
back as `isError: true` with `MCP error -32602: Invalid arguments for tool
delegation.start: arguments contain more than the maximum of 64 elements`.
`delegation.list {}` reached the port.

**0c.** Installed: `@modelcontextprotocol/server` 2.4.0, `client` 2.4.0, `core`
2.4.0 (a dependency of both; no direct import needed), `effect` 4.0.5, `zod`
4.6.7 (a dependency of the SDK packages). The scratch lockfile holds one
`effect`. Paths below are under `node_modules/@modelcontextprotocol/server/dist/`.

- **Q1: yes.** `registerTool` accepts any value whose `~standard` has
  `validate` (`isStandardSchema`, `src-DdvbAHrR.mjs:5363-5369`). It passes
  non-zod values through unchanged (`normalizeRawShapeSchema`, `:7612-7618`)
  and advertises `~standard.jsonSchema.input(...)` when present
  (`standardSchemaToJsonSchema`, `:5384-5388`). The types agree:
  `registerTool<…, InputArgs extends StandardSchemaWithJSON>`
  (`mcp-BCJHyo7l.d.mts:3373`), with the handler typed
  `(args: StandardSchemaWithJSON.InferOutput<Args>, ctx: ServerContext)`
  (`:3536`). The `toolInput` prototype type-checks with tsc 7.0.2 under the
  repository's compiler flags (including `exactOptionalPropertyTypes`).
  Handler arguments are inferred from the Struct (`limit: number`,
  `retryOf: string | undefined`, readonly arrays); two `@ts-expect-error`
  probes show that unknown fields and mutation of readonly arrays are
  rejected. Prototype notes for Step 2:
  - The generic constraint must be
    `{ readonly [key: string]: Schema.Constraint & { readonly DecodingServices: never } }`.
    With `Schema.Struct.Fields`, `toStandardSchemaV1` refuses the struct: its
    `ConstraintDecoder<unknown, never>` requires `DecodingServices: never`.
  - One `as unknown as StandardSchemaWithJSON<…>` remains at the SDK seam,
    after attaching `jsonSchema`.
  - `fromJsonSchema(document, validator)` exists (`src-DdvbAHrR.mjs:7695-7710`)
    but is not needed.
- **Q2.** The server requests `draft-2020-12` and nothing else
  (`JSON_SCHEMA_CONVERSION_TARGET`, `:5372`). For an input schema it throws
  when an explicit root `type` is not `'object'`, and otherwise stamps
  `type: 'object'` on the root (`:5406-5410`). With the prototype,
  `tools/list` emits:
  - no `$schema` and no `$ref`/`$defs`;
  - `additionalProperties: false` on the root and on every closed object,
    including the `commit`/`range` union members;
  - `required` listing exactly the non-optional keys;
  - `maxLength`/`pattern`/`minimum`/`maximum`/`minItems`/`maxItems`
    preserved; a string `minLength` above 1 is emitted halved (design
    decision 5; `idempotencyKey` 8 → 4, see 0d);
  - `Int` rendered as `type: 'integer'`, unions as `anyOf`;
  - the open `working-tree` member as
    `{ type: 'object', properties: { kind }, required: ['kind'], allOf: [{ type: 'object', additionalProperties: {} }] }`,
    with no `additionalProperties: false` on it, so it stays open;
  - no `execution` field.
- **Q3.** Only `~standard.validate` validates the tool's input. A `tools/call`
  request goes through these steps, in order:
  1. The transport decodes the JSON and parses the JSON-RPC envelope. Its
     `params` is a loose object (core `schemas-DscsoNZN.mjs:140-150, 176-180`)
     that passes `arguments` through unchanged: a loose object's undeclared
     keys go through `z.unknown()` (zod `v4/core/schemas.js:951-981`).
  2. The request-params parse, run twice. `Server` parses the request first
     and discards the parsed copy (`mcp-oHn3ureC.mjs:987-990`). The generic
     request-handler wrapper then parses it again and hands its parsed copy
     to the tool handler (`src-DdvbAHrR.mjs:6861-6869`). Both parses use the
     era's `tools/call` schema, whose `arguments` is
     `z.record(z.string(), z.unknown()).optional()`: the 2025 era at
     `src-DdvbAHrR.mjs:1216-1219` (selected at `:2262`), the 2026-07-28 era at
     `:3127-3131`. Zod's record parser (zod 4.6.7,
     `v4/core/schemas.js:1719-1885`) refuses a value that is not a plain
     object (`:1725-1732`). Otherwise it enumerates the top-level own
     enumerable keys (`Reflect.ownKeys`, `:1811-1816`), checks each key
     against `z.string()`, and copies each value into a new object
     (`:1857-1870`). One exception: it skips an own `__proto__` key
     (`:1812-1813`), and `JSON.parse` creates one when the request carries
     it, so that key is dropped silently and never reaches the tool's
     schema, even one that refuses excess properties. The value schema
     is `z.unknown()`, whose parse returns
     its input unchanged (`:764-767`), so nested values are not walked. This
     parse is one level deep. A refusal here is the JSON-RPC error of Q5.
  3. The element count (`McpServer.validateToolInput`,
     `mcp-oHn3ureC.mjs:1638-1639`), on the copy from step 2.
  4. `validateStandardSchema` (`src-DdvbAHrR.mjs:5439-5449`), which calls
     `schema['~standard'].validate(data)` and formats each issue as
     `path: message`.

  No SDK JSON Schema validator runs on tool arguments: `_jsonSchemaValidator`
  is used for elicitation only (`mcp-oHn3ureC.mjs:1356`).

  v1 runs the same one-level record parse, twice, before the element count,
  but the two parses run in the opposite order. In the repository's SDK
  1.32.1 (`node_modules/@modelcontextprotocol/sdk/dist/esm/`):
  - the envelope's `params` is the same loose object (`types.js:58-63, 85-88, 114-120`);
  - `CallToolRequestParamsSchema` declares the same
    `arguments: z.record(z.string(), z.unknown()).optional()`
    (`types.js:1328-1337`, built with `zod/v4`, `types.js:1`);
  - `Server.setRequestHandler` wraps the `tools/call` handler and registers
    the wrapper through the generic `setRequestHandler`
    (`server/index.js:106-135`), so the generic wrapper is the outer one:
    it parses first with `parseWithCompat` and passes its parsed copy on
    (`shared/protocol.js:914-920`);
  - the `Server` wrapper then parses that copy again and hands it on
    unchanged (`server/index.js:107-114`);
  - the tool handler then counts elements (`server/mcp.js:165, 206-209`)
    before it runs the tool schema (`:218`).

  In both SDKs the tool handler receives a parsed copy. Both resolve zod
  4.6.7, and its `v4/core/schemas.js` is byte-identical in the two installs,
  so the `__proto__` exception applies to v1 too. The migration changes
  nothing about what parses `arguments` before the bound.

  What changes on that path is how a refusal by the request-params parse is
  reported, on the 2025-era protocol versions the spike negotiated
  (2025-06-18 and 2025-11-25, see 0e). A non-record `arguments` (for example
  `arguments: []`) or a missing or non-string `name` (`types.js:1328-1337`;
  `src-DdvbAHrR.mjs:1216-1219`) comes back as `-32603` InternalError with the
  raw zod message in v1 (`server/zod-json-schema-compat.js:44-49`,
  `shared/protocol.js:426-427`), and as `-32602` InvalidParams with the
  `Invalid tools/call request: ` prefix in v2 (`mcp-oHn3ureC.mjs:989-990`).
  Other malformed requests, and the 2026-07-28 era of v2, whose `tools/call`
  params schema is a different one (`src-DdvbAHrR.mjs:3117-3131`), were not
  compared.

  Orchestrator's reading of the STOP condition (Outcome paragraph of step 0
  and the STOP conditions): the condition is about the SDK validating the
  tool's input before the bound, meaning a deep walk driven by a schema. A
  one-level parse of the request envelope that v1 already performs is not
  that case, so step 0 continues. This fact is reported to the operator with
  the step 0 result.
- **Q4: yes.** `McpServerOptions = ServerOptions & { maxToolInputElements?: number }`
  (`mcp-BCJHyo7l.d.mts:3226-3232`), resolved at
  `mcp-oHn3ureC.mjs:1469-1473, 1522`, and checked before the schema
  (`:1639`). The message is unchanged:
  `Invalid arguments for tool <name>: arguments contain more than the maximum of 64 elements`.
  Measured: 65 elements are refused before the tool's input schema runs
  (after the shallow protocol-level parse of Q3); a 64-element
  invalid payload reaches the schema. Design decision 7 therefore keeps passing
  the SDK option; `tool-input.ts` does not need its own counter, and the
  "adapter owns the bound" tests of Step 2 do not apply.
- **Q5.** Input that fails the element count or the tool's input schema
  (both run after the protocol-level parse of Q3) comes back as a
  `CallToolResult` with `isError: true`, not as a JSON-RPC error: the
  `tools/call` handler catches and calls
  `createToolError` (`mcp-oHn3ureC.mjs:1614-1633`). Text:
  `Input validation error: Invalid arguments for tool <name>: <path>: <message>[, …]`
  (v1 prefixed `MCP error -32602: `; v2 does not). Issue messages are
  included, for example `extra: Expected no excess property`,
  `checkout.extra: Expected no excess property`,
  `limit: Expected a value between 1 and 50`,
  `idempotencyKey: Expected a value with a length of at least 8`,
  `criteria: Expected array`, and
  `retryOf: Expected a string matching the RegExp ^[0-9a-f]…$`, which echoes
  the server's own pattern, not the client value. No client value appeared:
  six rejected cases carried a `private-value-*` marker (an unknown key at the
  top level, nested, in the `commit` scope and in `spike.list`; the bad
  pattern; the bad type), and none of the 17 results echoed it, for either
  client. The other rejected cases used values without the marker (a short
  key, an empty array, `1.5`, `51`, element-count arrays, an unknown tool).
  Two cases are JSON-RPC errors `-32602` instead: an unknown tool
  (`Tool <name> not found`, `:1605`), and an `arguments` value that is not a
  record, which the protocol-level parse refuses with
  `Invalid tools/call request: …` before that catch runs (`:987-990`).
- **Q6.** The abort signal is at `ctx.mcpReq.signal` (`BaseContext`,
  `mcp-BCJHyo7l.d.mts:2111-2190`); it was an `AbortSignal` in every run. The
  client name is still `server.server.getClientVersion()?.name` on every
  connection seen (in memory, stdio, Claude Code, Codex and OpenCode, all on
  2025-era protocol revisions). The accessor is `@deprecated`
  (`:3079-3085`): on 2026-07-28 requests the name is in `ctx.mcpReq.envelope`,
  and the SDK documents a per-request backfill of the accessor only where
  `createMcpHandler` serves that revision. Recommendation for Step 3: read the
  envelope first and fall back to `getClientVersion()`; `authorLabel` may be
  `null`, so a miss stays visible and safe.
- **Q7.**
  - `McpServer`, `InMemoryTransport`, `fromJsonSchema` and the types
    `CallToolResult`, `ListToolsResult`, `ServerContext`,
    `StandardSchemaWithJSON` come from `@modelcontextprotocol/server`.
  - The stdio transport is `StdioServerTransport` (plus `serveStdio`) from
    `@modelcontextprotocol/server/stdio`.
  - `Client`, `InMemoryTransport` and `ListToolsResult` come from
    `@modelcontextprotocol/client`; `StdioClientTransport` from
    `@modelcontextprotocol/client/stdio`.
  - `core` is never imported directly.
  - The v2 `Client.callTool({ name, arguments })` returns the result without a
    result schema argument. A runtime check exists, `isCallToolResult`
    (exported by server), if `testing.ts` still wants to narrow.
- **Q8: yes.** With `limit` omitted the handler receives
  `limit: 20, liveOnly: false`.
- **Q9: yes.** Under Bun 1.4.4, the spike server spawned through
  `StdioClientTransport` and a v2 `Client` listed both tools and called them:
  the valid call and `{}` reached the handler, and an unknown key was refused.
  The negotiated protocol was `2025-11-25`.
- **Q10: yes.** The repository's v1 `Client` 1.32.1 was tried in memory and
  over stdio. It negotiated `2025-11-25`; in memory, `listTools` returned tool
  definitions byte-identical to the v2 client's, and every `callTool` gave the
  same result as v2. The one difference is the unknown-tool JSON-RPC error,
  whose message the v1 client prefixes with `MCP error -32602: `.
- **Q11.** `.annotate({ default: v })` on the inner schema, before
  `withDecodingDefaultKey`, emits `default: 20` in both draft-2020-12 and
  draft-07, and the decoder still applies the default. Placed on the result, it
  emits nothing, the same as no annotation. Other prototype checks: an
  unsupported target throws a typed error naming it; `toolInput({})` throws;
  two `toolInput` calls on the same field object give independent values, each
  refusing an unknown key; `validate` is synchronous.

**0d. Diff of the spike's `tools/list` against the v1 golden** (matching parts
of `delegation.start`, `delegation.list`, `work.context`, `delegation.status`).
The diff covers only the constructs the spike declares. The spike's two tools
are a reduced fixture, not copies of the real tools; the list at the end of 0d
gives what the fixture leaves out. Expected differences, all observed on the
declared constructs:

- `$schema` draft-07 is gone (the SDK requests draft-2020-12);
- `execution` is gone;
- `additionalProperties: false` now appears on the root;
- unions moved from `oneOf` to `anyOf`;
- `idempotencyKey` `minLength` went from 8 to 4, while its `pattern` `{8,128}`
  is unchanged, and a 7-character key is still refused;
- `default` is kept (Q11 found the placement).

Two differences the plan did not list. Both accept the same documents and
neither loses a bound:

1. Literals: v1 `{ "const": 1 }` / `{ "const": "commit" }`, v2
   `{ "enum": [1] }` / `{ "enum": ["commit"] }` (Effect renders
   `Literal`/`Literals` as `enum`).
2. The open `working-tree` member: v1 has `additionalProperties: {}` on the
   member; v2 has `allOf: [{ type: 'object', additionalProperties: {} }]` (the
   `StructWithRest` rendering).

All three real clients (0e) accepted these exact schemas. Neither difference is
a STOP.

What the spike fixture leaves out or simplifies compared with the v1 golden.
These gaps come from the fixture, not from the SDK or Effect, and none of
these parts was compared:

- Layout: `spike.request` puts the request fields at its root, while
  `delegation.qualify` and `delegation.start` nest them under a required
  `request` object (next to `idempotencyKey` and `selection` at the root of
  `delegation.start`). The spike's root also mixes in fields from elsewhere:
  `idempotencyKey` (root of `delegation.start`), `confidence` (inside the
  `choice` member of `selection`), and `checkoutPaths` and `sinceDays`
  (`work.context`).
- `action` declares two of the four values (`read-only-review`,
  `code-change`); `commit` and `publish` are left out.
- `client` declares only `name`; `correlationId` (1–128) and `sessionRef`
  (1–256) are left out.
- The request's `objective` (1–2000), `constraints` (at most 12 strings of
  1–500) and `taskCategory` (an enum of six values) are left out.
- `selection` is not declared. That covers the `choice`/`abstain` union and
  its fields: `qualificationId`, `routeId`, `selectorVersion`, `rationale`
  (at most 4 strings of 1–300), `note` and the four-value `reason` enum.
- `work.context` contributes only `checkoutPaths` and `sinceDays`.
  `checkoutPath`, `projectLabel` and its all-optional root (no `required`)
  are left out.
- `delegation.status` and `delegation.cancel` appear only as the UUID pattern
  construct (on `retryOf`). `delegation.evaluate` is not represented: its
  `evaluation` object holds `checks`, a `kind` constant, a `note` with
  `maxLength` and no `minLength`, and a four-value `verdict` enum.
- `spike.list` matches `delegation.list` field for field (`limit`, `liveOnly`
  and their defaults).
- Tool titles, descriptions and annotations are the spike's own and were not
  compared.

No complete comparison of each real tool's advertised schema against
`golden-v1.json` exists yet. What exists: 0d compared the constructs the spike
declares (the lists above); the adapter's existing registration tests assert
the top-level property names of `delegation.start`
(`packages/mcp-adapter/src/delegation.test.ts:209-213`) and `work.context`
(`packages/mcp-adapter/src/index.test.ts:72-77`), the delegation tools'
annotations (`delegation.test.ts:181-200`) and three of `work.context`'s four
hints (`index.test.ts:71`); Step 4's advertised-schema assertions add the
parts of `delegation.start`, `work.context` and `delegation.list` that they
name. The rest of the golden's input schemas, including those of
`delegation.qualify`, `delegation.status`, `delegation.cancel` and
`delegation.evaluate` (apart from the UUID pattern construct above), is
compared by none of these. Recommended for Step 4:
assert each real tool's whole advertised schema against the golden, with the
expected differences listed above as the only allowed ones.

**0e. Real clients** (spike server over stdio; the v1 fallback was never
needed):

| Client | Version | Config | Protocol | Tools listed | Valid call reached handler | Invalid call refused |
|---|---|---|---|---|---|---|
| Claude Code | 2.1.337 | `--mcp-config <json> --strict-mcp-config`, per-server `env` | 2025-11-25 | yes | yes (both tools; `{}` got the defaults) | yes, by the server, for both tools (`extra: Expected no excess property`) |
| Codex | 0.174.0 (`codex exec`) | `--ignore-user-config --ephemeral`, `-c mcp_servers.<name>.command/args/env` | 2025-06-18 | yes | yes | yes, by the server, for both tools |
| OpenCode | 2.4.1 (`opencode run --standalone`) | scratch `opencode.json`, `mcp.servers.<name>` with `type: local`, `command`, `environment` | 2025-11-25 | yes (`mcp connected … tools=2`) | yes | not observed: the client dropped the unknown key before sending (the server received the call without it). Substitute check: the client validates arguments against the advertised schema itself, and `limit: 51` was refused client-side ("Expected a value less than or equal to 50") and never reached the server |

OD2 is triggered by a client that fails to list the tools or to call one. All
three clients listed and called both tools, so OD2 does not apply. The
unknown-key refusal was observed through Claude Code and Codex only: OpenCode
dropped the unknown key in these runs, so the server's top-level strictness
cannot be observed through it, and these captures do not show how it behaves
with an argument it does not drop. Two further OpenCode runs with another model
provider failed before any model turn, for a reason unrelated to MCP (the
server had already connected with 2 tools); they were not counted.

**Open decisions.**

- OD1's repository half is not answered yet: Step 1 adds
  `@modelcontextprotocol/server` and `@modelcontextprotocol/client` `^2.4.0` to
  `packages/mcp-adapter` and changes `bun.lock`. The answer recorded so far
  covers the scratch spike only.
- Step 4 must either pin or normalise the two differences of 0d that the plan
  did not list (`const` rendered as `enum`, the open member rendered through
  `allOf`): pin them in the advertised-schema assertions, or normalise them in
  `toolInput` and assert the normalised form.

### Steps 1 to 8 (2026-12-07, base 7df7484b)

OD1's repository half was answered yes by the operator on 2026-12-07. The v1
golden was captured again from this base before any change (the Step 0a copy
predates `branches`); it stays outside the repository.

- **Step 1.** `packages/mcp-adapter` depends on `@modelcontextprotocol/server`
  and `client` `^2.4.0` (both resolve 2.4.0, with `core` 2.4.0) and on `effect`
  `^4.0.5`. `bun.lock` holds one `effect`; `bun install --frozen-lockfile` passes.
- **Step 2.** `tool-input.ts` builds every tool input (design decisions 2 and
  3). It imports Effect only from `effect/Schema`, `effect/JsonSchema` and
  `effect/StandardSchema` (types), so it does not depend on the SDK. A refusal
  names the path of the field, including the name of an unknown key cut to 64
  characters followed by `…` (a declared field name is never cut), and never a
  value sent. A Biome
  override for `packages/mcp-adapter/src` turns `noNamespaceImport` off and
  forbids the `effect` barrel, `Layer`, `Context` and `ManagedRuntime`, like
  the other Effect overrides, but allows `effect/Effect`, which the decoding
  defaults need. The element-bound cases do not apply (Q4).
- **Step 3.** The server, the stdio transport and the `./testing` seam run on
  v2; every input is `toolInput({...})`; handlers read `ctx.mcpReq.signal`;
  the evaluation label reads the request envelope first, then
  `getClientVersion()`. `maxToolInputElements` is still passed (Q4). The
  `./testing` interface did not change shape, so `apps/mcp` tests and
  `docs/public-package-interfaces.md` did not change.
- **Step 4.** The adapter tests use the v2 client. Each tool's whole advertised
  schema is pinned. Against the recaptured golden, every difference is one of
  the listed ones (`$schema` and `execution` gone, root
  `additionalProperties: false`, `oneOf` to `anyOf`, a string minimum above 1
  halved, `const` to a one-value `enum`, the open member through `allOf`);
  titles, descriptions and annotations are identical.
- **Step 5.** `apps/mcp` type-checks and passes unchanged; `main.ts` needed no change.
- **Step 6.** `zod` and `@modelcontextprotocol/sdk` left the adapter. The
  boundary rule keeps `server`, `client` and `core` to the adapter and refuses
  `@modelcontextprotocol/sdk` everywhere, the adapter included.
- **Step 7.** `docs/mcp.md` keeps the bound sentence (the SDK still enforces it,
  Q4) and states the strict, draft 2020-12 inputs. ADR 0107 records the decision.
- **Step 8.** Client check against this branch's `apps/mcp/src/main.ts`, store
  paths in a disposable directory: Claude Code 2.1.337 and OpenCode 2.4.1 listed
  the 7 tools and called `delegation.list` and `work.context` (both answered
  `store-missing`). OpenCode called `delegation.list {}`; Claude Code called it
  with `{limit: 20, liveOnly: false}`, which its model filled in from the
  advertised defaults, so only OpenCode and the in-memory tests exercised the
  server-side defaults of an empty call. Codex 0.174.0 was not observed: both turns were
  refused for the account's usage limit before any model turn. The whole gate
  result is in the campaign report.
