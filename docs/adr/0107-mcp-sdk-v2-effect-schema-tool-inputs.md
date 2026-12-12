# ADR 0107: The local MCP server runs on MCP SDK v2 with Effect Schema tool inputs

- **Status**: Consolidated under [ADR 0106](README.md#browser-and-software-boundaries) (2026-12-12)
- **Date**: 2026-12-07
- **Extends**: [ADR 0027](0027-mcp-is-an-edge-adapter.md) (the adapter owns the protocol schemas)
- **Closes**: the MCP exception of [ADR 0106](0106-effect-schema-one-validation-library.md)
  ("MCP tool shapes and zod, until plan 149")
- **Plan**: [plan 149](../../plans/149-mcp-sdk-v2-effect-schema-tool-shapes.md)

## Context

Plan 119 kept the MCP SDK on v1 (decision D10): v2 changes what every client
sees, because each tool's `inputSchema` moves from JSON Schema draft-07 to
draft 2020-12 and `execution.taskSupport` leaves `tools/list`. SDK v1 accepts
tool schemas only as zod, so the MCP adapter stayed the one place in the
repository that validated with zod after ADR 0106 chose Effect Schema as the
one validation library. SDK v2 (`@modelcontextprotocol/server` and `client`
2.4.0) accepts any Standard Schema that also implements Standard JSON Schema.

On v1 the tool inputs were raw zod shapes that the SDK wrapped in a non-strict
object, so an unknown top-level argument was dropped silently while nested
objects refused unknown keys.

## Decision

1. **SDK v2.** `@ai-usage/mcp-adapter` depends on `@modelcontextprotocol/server`
   and `@modelcontextprotocol/client` (`^2.4.0`) and on `effect`. No workspace
   package declares or imports `zod` or `@modelcontextprotocol/sdk`; the package
   boundary check refuses the v1 SDK in every package, the adapter included,
   and keeps the v2 packages (`server`, `client`, `core`) to the adapter. Both
   remain in `bun.lock` as dependencies of other packages (ultracite, the SDK
   v2 packages, Stryker, and the Claude Agent SDK's peer on v1).
2. **One module builds every tool input.** `packages/mcp-adapter/src/tool-input.ts`
   (`toolInput(fields)`) builds one `Schema.Struct` per tool and gives it to the
   SDK as both `~standard.validate` and `~standard.jsonSchema`, so the call is
   validated and advertised from the same schema under the same policy:
   unknown keys are refused at every level (`onExcessProperty: 'error'`), all
   issues are reported, and a refusal names the path of the field, including
   the name of an unknown key cut to 64 characters followed by `…` (it tells
   the calling model which argument to drop; a declared field name is never
   cut), and never a value sent. The one open
   object is the reserved `working-tree` delegation scope (an index signature,
   so its extra keys are not excess), which the composition refuses by reason.
   It takes fields rather than a schema because Effect's Standard Schema
   conversion mutates the schema it converts.
3. **What a client sees.** `tools/list` advertises JSON Schema draft 2020-12
   (the only target the SDK requests) with `additionalProperties: false` on
   every closed object, the root included. Tool names, titles, descriptions,
   annotations, instructions, results, adapter failure texts and every bound
   are unchanged. The rendering differs from v1 only in form: no `$schema`, no
   `execution`, unions as `anyOf`, literals as one-value `enum`, the open member
   through `allOf`, and a string minimum above 1 advertised as half of it (JSON
   Schema counts code points, Effect counts UTF-16 units; the
   `idempotencyKey` pattern still advertises the real 8). The adapter tests pin
   each tool's whole advertised schema.
4. **Unknown arguments are refused.** An argument a tool does not know is now
   refused with `isError: true` before any port runs, instead of being dropped.
   OpenCode drops such a key itself before sending (it validates the call
   against the advertised schema), so the refusal is not observable through
   OpenCode.
5. **The element bound stays the SDK's.** SDK v2 still offers
   `maxToolInputElements` and checks it before the input schema runs, with the
   same message; the adapter keeps passing `mcpServerBounds.maxToolInputElements`
   (64).
6. **Client identity.** The delegation evaluation label reads the client's
   declared name from the request's own envelope (protocol revision
   2026-07-28) and otherwise from the connection's `initialize` (the 2025-era
   revisions every client used here); a miss stays `null`.

## Verified clients

Over stdio, with every store path pointed at a disposable directory (the store
answers `store-missing`, which proves the call passed validation). A row counts
as observed only when the client listed the tools and called one against that
server.

| Client | Version | Protocol | Plan step | Result |
|---|---|---|---|---|
| Claude Code | 2.1.337 | 2025-11-25 | 149 Step 0e (spike server) | listed and called; an unknown key refused by the server |
| Codex (`codex exec`) | 0.174.0 | 2025-06-18 | 149 Step 0e (spike server) | listed and called; an unknown key refused by the server |
| OpenCode (`opencode run`) | 2.4.1 | 2025-11-25 | 149 Step 0e (spike server) | listed and called; the unknown key dropped by the client before sending |
| Claude Code | 2.1.337 | — | 149 Step 8 (this server) | listed 7 tools; `delegation.list` and `work.context` answered `store-missing` |
| Codex (`codex exec`) | 0.174.0 | — | 149 Step 8 (this server) | not observed: both turns (2026-12-07) were refused before any model turn with "You’ve hit your usage limit. … try again at Dec 13th, 2026 10:01 PM." |
| OpenCode (`opencode run`) | 2.4.1 | — | 149 Step 8 (this server) | connected with 7 tools; `delegation.list` and `work.context` answered `store-missing` |

## Rejected alternative

Stay on SDK v1 with zod. It keeps the draft-07 rendering every client already
reads, but leaves a second validation library in the repository for the one
package that cannot follow ADR 0106, on an SDK line that only receives fixes,
and keeps the silent drop of unknown top-level arguments.

## Reversal condition

A supported client (Claude Code, Codex, OpenCode) stops listing or calling the
tools because of the draft 2020-12 schemas. Re-run the plan 149 client check
when the SDK or a client changes major version.
