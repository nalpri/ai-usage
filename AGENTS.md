# Working on ai-usage

This Bun workspace reports one operator's local coding-tool history.
Use synthetic data for development and tests. Keep personal data, credentials
and local configuration out of fixtures, logs and commits.

## Find the relevant context

- [CONTEXT.md](CONTEXT.md) defines the product vocabulary and terms to avoid.
- [Architecture](docs/architecture.md) describes the data flow, package boundaries
  and reasons behind the design. [Documentation](docs/README.md) links to feature guides.
- Before opening a real store with another code version or changing the schema,
  read [Local store upgrade](docs/local-store-upgrade.md). There is no downgrade.
  Real upgrades and destructive migrations need explicit operator approval.
- Plans and `docs/adr/` are history. Ordinary changes need no decision record.
  Update the relevant living guide when behavior changes. Use the plan and
  its handoff only when executing a plan.

## Boundaries that are easy to miss

- Only `apps/usage-engine` writes the usage database. Web, CLI and MCP read
  SQLite through `usage-store/reader`. Authenticated loopback HTTP carries
  control commands and status. Report data stays in SQLite.
- Browser code uses the oRPC contract. TanStack Query owns remote state.
  Reuse the existing query policy for the same data.
- Prefer existing modules and exports. Explain any new public surface in
  the PR. Keep Effect failures typed, reads bounded and missing data visible.
- Use Svelte 5 runes. Check keyboard and assistive technology access alongside
  the visual interaction.

## Rust workspace

The crates under `crates/` are the native candidate of [plan 163](plans/163-rust-backend-and-static-web.md).
They stand beside the application, and nothing starts them.

- Each crate says in its `lib.rs` or `main.rs` what it owns and who may depend on it.
  `tools/check-rust-boundaries.ts` holds the layers. Only `ai-usage-engine` and
  `ai-usage-seams` use `ai-usage-store-writer`.
- `ai-usage-domain` takes host facts as arguments. The check refuses known database and
  network crates only, so review what it calls. Dates come from
  `ai_usage_platform::clock`, never from SQL.
- Declare a dependency once, in the root `Cargo.toml`, with the features every crate needs.
- `bun run verify:rust` checks the workspace. It needs cargo, which `nix develop` provides.
  See [Rust candidate](docs/development.md#rust-candidate).

## Develop and verify

- In a new checkout run `bun install --frozen-lockfile --ignore-scripts`.
  Each checkout needs its own workspace links.
- `bun run demo` runs in isolation. `bun run dev` reads real local history.
- Test behavior through the model, store, HTTP or browser. Avoid assertions
  on source text, focused or skipped tests and new legacy suppressions.
- Run `bun x ultracite fix` on edited sources, then the affected checks.
  `bun run verify` covers formatting, lint, types, tests, build and client checks.
  Run the relevant [Playwright suite](docs/development.md#tests) for browser changes.
  For documentation alone, check references and the diff.
- Report what ran and any gaps. Fixture results cannot establish live-store safety.

## Delivering changes

For requested changes, use a dedicated worktree and branch. Stage explicit
paths, commit as needed, push the branch and open a pull request ready for
review without asking for confirmation. Reuse the branch and PR for follow-up
fixes. Check CI, fix failures caused by the change and report the PR link and
check results. Leave the merge to the user unless explicitly asked to merge.

Respect any narrower scope in the current request. Git instructions from past
plans apply only to their original runs. Keep generated
[outputs](docs/generated-tooling-ownership.md) out of commits and working
notes in `.agent-memory/`. When executing a plan, update its status in
[the plan index](plans/README.md) and preserve existing history.
