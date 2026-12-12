# ADR 0103: The CLI's config root is the installation, never the caller's working directory

- **Status**: Consolidated under [ADR 0102](README.md#product-and-storage) (2026-12-12)
- **Date**: 2026-12-06
- **Extends**: [0009](0009-sole-writer-usage-engine-and-direct-sqlite-readers.md) (the engine target identity), [0077](0077-delegation-independent-of-the-calling-harness.md) (the MCP server's config root)
- **Plan**: [136](../../plans/136-worker-launch-and-local-file-hardening.md), packet E

## Context

The repository config `ai-usage.config.ts` is TypeScript: reading it means importing it, so its
top-level code runs before any field is checked. The CLI resolved its config root as
`AI_USAGE_ROOT_DIR`, else the directory it was started in, and passed that root to the engine it
spawns. Running `ai-usage` inside any other repository therefore executed that repository's
`ai-usage.config.ts` in the operator's account. The local MCP server already avoided this: an MCP
client starts it in its own project directory, so its root is `AI_USAGE_ROOT_DIR`, else the AI
Usage installation (`apps/mcp/src/main.ts`, `delegationConfigCwd`).

## Decision

The CLI follows the MCP server's rule. Its config root is `AI_USAGE_ROOT_DIR` when set, else the AI
Usage installation that holds the CLI (`apps/cli/src/usage-paths.ts`, `cliInstallationRoot`). The
CLI never executes a repository config from the caller's working directory.

- File arguments (for example the file `cursor import` reads) still resolve against the caller's
  working directory (`operatorCwd`); only the config root moves.
- The installed `ai-usage` bin (`apps/cli/src/main.ts`) starts Bun with `--no-env-file` and
  `--config=/dev/null` in its shebang, so a `.env` in the caller's directory cannot set
  `AI_USAGE_ROOT_DIR` back to that directory and a `bunfig.toml` there cannot `preload` its code.
  A root the parent process passes in the environment is still honoured. The foreground engine
  the CLI spawns (`apps/cli/src/usage-engine.ts`) also starts in the caller's directory, so it
  gets the same two flags: no `.env` and no `bunfig.toml` preload from there reaches the store's
  writer.
- The shared default in `packages/usage-engine-control/src/runtime-paths.ts` is unchanged: the
  engine and web processes are always started with `AI_USAGE_ROOT_DIR` (by the CLI, by
  `tools/start-production.ts` or by `bun run dev`), so their target identity does not move.

## Consequences

- Operators who run the CLI from the checkout (`bun run cli`, the quota timer) see no change.
- Run from another directory, the CLI reads the installation's `ai-usage.config.ts` and targets
  the same engine as a run from the checkout, instead of a second target named by that directory.
- `cursor import` stores managed exports under the installation's `.ai-usage/cursor-exports`
  rather than under the caller's directory, unless `AI_USAGE_ROOT_DIR` names another root.

## Rejected alternative

- Replacing the TypeScript repository config by a parsed JSON file: it removes code execution
  entirely but changes a documented file format and needs a migration, for a threat the
  installation root already closes.

## Evidence

`apps/cli/src/usage-paths.ts`, `apps/cli/src/main.ts` (shebang) and `usage-paths.test.ts`;
`apps/mcp/src/main.ts` (`delegationConfigCwd`); plan 136, packet E (operator decision 1, option A).
