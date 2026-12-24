# Documentation map

Start with the guide for the task. The [architecture overview](architecture.md)
explains how the pieces fit together and why the design works this way.

## Living reference

- [`../README.md`](../README.md) — what ai-usage is and the quick start.
- [`configuration.md`](configuration.md) — the home and installation files, how they
  combine, and the data file the Rust candidate reads.
- [`reports.md`](reports.md) — reading usage: CLI report and options, output
  formats, provider quota and its JSON feed, the interactive report.
- [`multi-machine.md`](multi-machine.md) — usage snapshots, merging them, the
  file-only `/sync` transfer, and project groups across machines.
- [`work.md`](work.md) — optional Work view setup in the home config (review
  executors and checkouts, Jira, branch evidence) and the Work context read.
- [`development.md`](development.md) — run modes, checks and test suites for
  contributors.
- [`verification-harness.md`](verification-harness.md) — the pinned reference
  and the checks that judge a migration against it.
- [`verification-handoff.md`](verification-handoff.md) — what that harness
  proves, what it measured, what is missing and what to decide before a port.
- [`architecture.md`](architecture.md) — data flow, process/package ownership,
  the data-plane/control-plane split.
- [`delegation.md`](delegation.md) — delegating read-only reviews from any MCP
  client: setup, MCP registration (Claude Code, Codex, generic stdio), the
  portable caller instruction, rules, results and limits.
- [`mcp.md`](mcp.md) — the local stdio MCP server: its tools, start,
  registration rules, and failure and redaction rules.
- [`local-store-upgrade.md`](local-store-upgrade.md) — operator procedure for
  moving the local usage store across code versions (backup, update, verify,
  recover) and its limits.
- [`../CONTEXT.md`](../CONTEXT.md) — the ubiquitous language of the domain.
- [`public-package-interfaces.md`](public-package-interfaces.md) — current
  import seams.
- [`generated-tooling-ownership.md`](generated-tooling-ownership.md) — which
  generated trees exist and who owns them.
- [`skills-management.md`](skills-management.md) — the Skills control plane
  feature overview.
- [`session-analysis-sources.md`](session-analysis-sources.md) — what each
  harness can truthfully provide, per metric.
- [`provider-quota-data-sources.md`](provider-quota-data-sources.md) — quota
  windows and supported sources per provider (research, re-verified
  2026-08-08).
- [`future-work.md`](future-work.md) — the product backlog.

## Dated records

These records describe their original context. Use the living guides for current behavior.

- [Decision archive](adr/README.md) — historical trade-offs and links from older work.

- [`session-scroll-benchmark.md`](session-scroll-benchmark.md) — the plan 031
  decision measurements.
- [`performance/`](performance/) — measured baselines and optimization
  records (usage-engine I/O, web migration, session pipeline, plan 072
  artifacts). Each file states its measurement date and commit.
