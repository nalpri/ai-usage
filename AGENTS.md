# ai-usage — agent and contributor entry point

`ai-usage` turns local AI coding-tool history (Claude Code, Codex, OpenCode,
Cursor) into a usage report: a Bun workspace with a SvelteKit web app, a CLI,
and a background usage engine. It is local-only and single-operator: there is
no remote service and no provider credentials. The engine owns one SQLite
store of record, the usage store (collectors also keep disposable caches beside
it, such as `codex-session-cache.sqlite`, which are not part of it); the
connected platform, replication and accepted Memory were removed (plan 120,
ADR 0074).

## Read the references relevant to the change

Use the nearest instructions and relevant source files. Do not read the entire
project documentation for a small edit or repeat context already available.

- Domain terms and product behavior: use `CONTEXT.md`; its vocabulary and
  "Avoid" lists remain binding.
- Data flow, package boundaries, or process ownership: use
  `docs/architecture.md` and the relevant current entries in `docs/adr/README.md`.
  Consult linked records for rationale. Historical implementation choices
  can change within those constraints.
- Opening real local stores from another code version, schema changes, or store
  upgrades: read `docs/local-store-upgrade.md` before touching those stores.
  Backup and compatibility requirements still apply; there is no downgrade path.
- Finding other documentation: consult `docs/README.md` as needed.
- Executing or resuming a plan: consult `plans/README.md`, the target plan,
  and its handoff. Plans are historical execution records, not current docs.

## Completion and verification

Complete the requested behavior and affected verification before handing back.
Run the checks that cover the change; rerun them after relevant corrections.
Use the broader `verify` gate when the scope or acceptance criteria requires it,
not after every intermediate file edit. Documentation-only changes need reference
and diff checks. Do not claim live-store safety from disposable-fixture tests.

Routine local edits and isolated tests within the authorized task do not need
repeated permission. Preserve explicit boundaries for real stores, publications,
and external systems; reuse authorization already granted for the current scope.

## The two rules that shape everything

1. **Two planes** (ADR 0009): the durable SQLite database is the data plane;
   authenticated numeric-loopback HTTP is the control plane. Only
   `apps/usage-engine` opens the database read-write. Web and CLI read through
   read-only `query_only` connections. The control plane never carries report
   data.
2. **Contract-first browser boundary** (ADR 0076): browser code imports
   only the oRPC contract, never server modules; TanStack Query owns browser
   server state with one named policy per data identity.

## Commands

- `bun run dev` — supervised engine + web development
- `bun run demo` — isolated synthetic runtime (safe, no local history)
- `bun run build` / `bun run start` — production build and supervised start
- `bun run check` — fast Ultracite formatting and static checks
- `bun run check:effect` — Effect diagnostics on selected TS packages, run by `typecheck` (so by `verify` and CI): error-level rules and compiler/tool failures fail it, warnings are printed. Compiler-fixture tests run via `bun test tools`.
- `bun run verify` — broad repository gate: check, lint, typecheck, tests, build,
  client manifest, client bundle. The production start and dev/build isolation
  checks (`test:web-production`, `test:web-dev-build-isolation`) and the browser
  suites run in CI only
- `bun run lint` / `bun run typecheck` / `bun run test` — individual gates
- `bun run test:mutation <package-dir> [--mutate <files>]` — optional Stryker
  mutation testing of one package's `src` tests; not a `verify` gate
- `bun run test:e2e` — browser regressions (run the relevant E2E variant)
- `bun run mcp` / `bun run mcp:register:codex` / `bun run mcp:register:opencode` —
  local stdio MCP server (`work.context`, delegation tools) and its Codex and
  OpenCode registrations
- `bun x ultracite fix` — format and autofix before committing (Biome)

## Code standards

Biome (via the Ultracite preset, `biome.json`) enforces formatting and most
lint rules mechanically — run `bun x ultracite fix` rather than hand-matching
style. What Biome cannot check, and reviews here care about:

- Svelte 5 runes syntax; `class`/`for` attributes, not `className`/`htmlFor`.
- Effect-based code in packages: typed errors, bounded reads, no silent
  fallbacks. Failures are typed and visible (missing store, expired revision,
  engine down) — never swallowed.
- Explicit types where they clarify seams; `unknown` over `any`; narrow instead
  of asserting.
- Extend before adding: find the module, export, table, helper or ADR that
  already owns the concern and extend or amend it, and delete what the change
  leaves unused. A PR that adds a module or public export says why no existing
  one fits.
- Accessibility is a hard gate: axe runs in e2e, keyboard/AT equivalence is an
  accepted decision (ADR 0013).
- Tests accompany behavior changes; browser regressions belong in the single
  Playwright stack (`docs/development.md`). No `.only`/`.skip` committed. Assert behaviour
  through a model, store, HTTP or browser seam, never by reading a source file
  and matching its text.
- Biome caps cognitive complexity at 20 and non-test files at 1,000 lines.
  `legacy, plan 127` suppressions mark existing debt: remove one when its code
  is fixed, and never add one for new code.

## Repository conventions

- Never stage with `git add -A`; stage explicit paths (parallel agent sessions
  may share this worktree).
- A new worktree needs `bun install --frozen-lockfile --ignore-scripts` before
  any gate: without its own `node_modules`, `@ai-usage/*` resolves to another
  checkout, so `check`, `typecheck` and `test` refuse to run.
- Do not commit or push unless the operator asks.
- Generated trees (`styled-system/`, `.svelte-kit/`, `.output-build/`,
  `.turbo/`) are disposable — never hand-edit or commit them
  (`docs/generated-tooling-ownership.md`).
- `plans/` is append-only history; update a plan's status row in
  `plans/README.md` when executing one.
- Amend the current decision when the trade-off changes. Reserve a new ADR
  for a lasting choice across boundaries with a plausible alternative and
  a reason the code cannot convey. Keep working notes in `.agent-memory/`.
