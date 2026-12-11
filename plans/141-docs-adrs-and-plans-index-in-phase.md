# Plan 141: Bring Docs, ADRs and the Plans Index Back in Phase With the Code

> **Executor instructions**: Follow this plan packet by packet, step by step.
> Run every verification command and confirm the expected result before moving
> on. If anything in "STOP conditions" occurs, stop and report; do not
> improvise. This plan changes documentation only: no source, test or
> configuration file. `plans/` is append-only history: you correct status
> cells, titles and the index's own prose in `plans/README.md`; you never edit
> the body of a plan file. Do not add, remove or edit the rows of plans
> 129–155; if a row for 141 exists, set it when done, otherwise leave the index
> to the reviewer who dispatched you.
>
> **Drift check (run first)**:
> `git diff --stat bd020477..HEAD -- plans/README.md docs/adr/README.md docs/adr/0006-one-browser-regression-stack.md docs/adr/0063-durable-work-threads-and-personal-follow-up.md docs/adr/0073-ultracite-8-rule-policy.md docs/architecture.md docs/future-work.md docs/public-package-interfaces.md AGENTS.md packages/usage-engine-runtime/src/source-adapters.ts packages/local-collectors/src/codex-history.ts biome.json packages/report-core/src/source-control.ts apps/web/e2e apps/cli/src apps/mcp/src packages/mcp-adapter/src apps/web/src/lib/server/rpc`
> At `e938dc29` this lists `plans/README.md` and
> `apps/web/e2e/work-e2e-fixture.spec.ts`; the spec differs only by #112's
> in-place placeholder replacements and no packet relies on it.
> `plans/README.md` is expected to differ from `bd020477` by exactly three
> additions: one intro paragraph before "## Execution order & status", the 27
> rows of plans 129–155 after the row of plan 128, and the section
> "## 2026-12-03 two-pass audit (plans 129-155)" before the 2026-08-26
> section, plus one in-place line replacement by #112 under "## Findings
> considered and rejected" (the bullet starting "- Copy Meridian's HTTP/cache
> event model"). `git diff bd020477 -- plans/README.md | rg "^-" | rg -v "^--- a/"` → that
> one removed line only. Those additions shift every later line, so Packet A
> locates rows by the plan number at the start of the row and prose by the
> quoted phrase, never by line number. Any other change: compare the "Current state" excerpts of the packet
> it touches with the live file; on a mismatch, treat it as a STOP condition.

## Status

- **Priority**: P3
- **Effort**: S
- **Risk**: LOW (documentation only; no test reads a file this plan edits, see Packet C)
- **Depends on**: none
- **Category**: docs
- **Planned at**: commit `bd020477`, 2026-12-03
- **Refreshed**: 2026-12-04 against `e938dc29` for the parts touched by #112, #114 and #115
- **Origin**: two-pass audit of 2026-12-03 (read-only, main at bd020477)

## Why this matters

`docs/adr/README.md:7-9` makes `plans/README.md` the implementation-status
source, and agents resuming work read it first. At `bd020477` it reports as
unmerged, "not pushed" or TODO at least 30 plans that are merged, delivered or
deliberately removed, so an agent can hunt for branches that no longer matter or
redo closed work. Three ADRs and four docs also contradict or blur the code (a clause no
caller honours, an undocumented lint ratchet, wrong counts, a retired rule
restated); the dead ADR 0076 evidence link and the README snapshot count the
audit also found were fixed upstream by #115 and #114. After this plan, every status row matches
`git log` and the code, and every corrected document states what the code does.

## Findings covered

| Label | Statement | Resolved by | Audit verification / what this plan confirmed |
| --- | --- | --- | --- |
| TOOL-03 | The plans index says "not merged", "not pushed" or "draft" for merged plans and cites a plan 124 that has no file on `main` | Packet A | re-read. Confirmed rows 127, 128, 118–121, 123 and the 124 citation; found more stale rows the audit missed: 075, 077–082 (TODO but delivered in #36), 099–110 (connected platform removed), 111–113 (#51 merged), 114, 115, 117, 122, and the "Current continuation" paragraph |
| TOOL-03 (plan 081, from the direction report) | Row 081 says TODO while `apps/cli/src/cli.ts:205` ships `quota --history` | Packet A | re-read. Confirmed (`renderQuotaHistory` at `apps/cli/src/quota.ts:232`) |
| TOOL-03 (ADR index note) | `docs/adr/README.md:23-27` says ADRs 0049–0059 "land with PR #67"; #67 landed on 2026-10-25 | Packet B, step B1 | re-read. Confirmed (`4088634a`) |
| TOOL-08 / ADR 0063 | ADR 0063 says "the web and the CLI read it"; no CLI command or MCP tool reads Work threads; it also still names the replication outbox ADR 0084 removed | Packet B, step B2 | re-read. Confirmed: a case-insensitive search for `work_thread` or `workThread` in `apps/cli`, `apps/mcp` and `packages/mcp-adapter` finds nothing; `work.context` reads `packages/report-data/src/work-context-read.ts`, which never touches `work_thread*` |
| TOOL-08 / ADR 0073 | ADR 0073 claims to hold the reasons for `biome.json` rules but omits plan 127's complexity cap and file-length limit, two off rules, and still reports suppressions in a deleted file | Packet B, step B3 | re-read. Confirmed: `biome.json:48-51` (`noExcessiveLinesPerFile`), cap 20 from `node_modules/ultracite/config/biome/core/biome.jsonc:165`, `noBarrelFile` (`biome.json:41`) and `noNonNullAssertion` (`biome.json:45`) never mentioned; `docs/adr/0073-ultracite-8-rule-policy.md:204-207` cites `memory-workspace.ts`, deleted by #80 |
| TOOL-08 / ADR 0076 | ADR 0076 links a file deleted in #80 | Done upstream by #115 (step B4 is a check only) | Confirmed at `bd020477` (line 201 was the only broken relative link). Fixed by #115, verified at `e938dc29`: `docs/adr/0076-browser-boundary-orpc-contract-and-tanstack-query.md:201` is now plain text and the link scan in "Commands" prints nothing |
| TOOL-08 (same audit report) / ADR 0006 | ADR 0006 and `README.md:705` say four screenshots; the ordinary suite holds eight Linux baselines | Packet B step B5; README half done upstream by #114 (step C2 is a check only) | re-read. Confirmed: 4 in `apps/web/e2e/visual-regression.spec.ts-snapshots/`, 4 in `apps/web/e2e/compact-review.spec.ts-snapshots/` (`*-linux.png`). #114 moved the README sentence to `docs/development.md:152-153` and dropped the count ("and focused visual snapshots"), verified at `e938dc29` |
| TOOL-08 (same audit report) | `docs/future-work.md:31-33` restates the promotion rule ADR 0021 retired | Packet C, step C3 | re-read. Confirmed against `docs/adr/0021-design-system-promotion-policy.md:3-14` |
| K42 (first half) | `docs/architecture.md:739` says "exact eight-source catalogue"; the catalogue has 13 ids | Packet C, step C1 | re-read. Confirmed: `packages/report-core/src/source-control.ts:7-24` lists 13 ids; `parseSourceControlSnapshot` requires each exactly once (`:759-762`) |
| Plan 145 writer (no audit label) | `docs/public-package-interfaces.md:250` says "the seven engine-owned durable source adapters"; the registry builds one scheduled source per catalogue id | Packet C, step C4 | re-read. Confirmed: not covered by C1 before this addition; `createScheduledSourceRegistry` (`packages/usage-engine-runtime/src/source-adapters.ts:2360`) returns a map keyed by `CollectionSourceId`, and the catalogue has 13 ids |
| Plan 136 writer (no audit label) | `AGENTS.md:6-7` says "The engine owns one SQLite store, the usage store", but the Codex collector also writes `codex-session-cache.sqlite` | Packet C, step C5 | re-read. Imprecise, not wrong: the file (`packages/local-collectors/src/codex-history.ts:356-357`, opened at `:570-574`) is a versioned, disposable cache whose stale rows are deleted (`:674-694`); `docs/local-store-upgrade.md:582-584` already classes it as a harness cache that "is not part of the store"; ADR 0084 decision 3 is "The engine opens one store". The sentence gets a precise rewording, not a correction of fact |

Not here: the `connections.ts:96-97` comment (plan 133); K42 second half, the
CLI help text (plan 134); the plans index rows for plans 129–155 (the
orchestrator).

## Scope

**In scope** (the only files you may modify): `plans/README.md`,
`docs/adr/README.md`, `docs/adr/0006-one-browser-regression-stack.md`,
`docs/adr/0063-durable-work-threads-and-personal-follow-up.md`,
`docs/adr/0073-ultracite-8-rule-policy.md`,
`docs/architecture.md`, `docs/future-work.md`,
`docs/public-package-interfaces.md`, `AGENTS.md` (lines 6–8 only;
`.claude/CLAUDE.md` is a symlink to it, never edit the link).

Plan 140 also edits `AGENTS.md` (the `verify` command line and one worktree
bullet). This plan touches only the opening paragraph (lines 6–8), so the two
changes do not overlap; whichever lands second rebases with no conflict. If a
conflict appears anyway, keep both edits.

**Out of scope**: every plan file body (append-only history); the rows of
plans 129–155; the rest of `AGENTS.md` (it already states the lint ratchet
correctly); the root `README.md`, `docs/development.md` and
`docs/adr/0076-browser-boundary-orpc-contract-and-tanstack-query.md` (their
findings were fixed upstream by #114 and #115); any
source, test or configuration file, including `biome.json`; the
`connections.ts` comment (plan 133); CLI help text (plan 134).

## Packet status

| Packet | What | Files | Status |
| --- | --- | --- | --- |
| A | Correct the plans index | `plans/README.md` | MERGED to main as #118 (`cd3e6c45`, 2026-12-05) |
| B | Amend ADRs 0006, 0063, 0073; fix the ADR index note (the 0076 link was fixed by #115) | `docs/adr/README.md`, `docs/adr/0006-…`, `0063-…`, `0073-…` | MERGED to main as #118 (`cd3e6c45`, 2026-12-05) |
| C | Correct four docs (the README snapshot count was fixed by #114) | `docs/architecture.md`, `docs/future-work.md`, `docs/public-package-interfaces.md`, `AGENTS.md` | MERGED to main as #118 (`cd3e6c45`, 2026-12-05) |

The packets share no file and may run in parallel or in any order. One
executor can do all three in one branch with one commit per packet.

## Design decisions (binding on the executor)

1. **Plan bodies are never edited.** Only `plans/README.md` changes in
   `plans/`. Where a plan body is now wrong (plan 125 names ADR `0084`, which
   the Memory retirement took), the row says so.
2. **A new status value, `RETIRED`.** Plans 099–107 and 115 were delivered and
   later removed from `main` by an accepted decision. `DONE` would claim they
   are on `main` (the legend sentence "`DONE` means the plan's done criteria
   are present and verified on `main`" in `plans/README.md`), `REJECTED` would claim they were
   never built. `RETIRED` is added to the legend and each such row names the
   ADR and the removing PR. Never-started plans withdrawn by ADR 0074
   (108–110) are `REJECTED` with that rationale, as the legend already allows.
3. **Every corrected row cites its evidence**: the PR number, the short merge
   commit and the date, or the ADR. The executor re-runs the evidence commands
   in Step A1 before writing a row; a row whose evidence fails is a STOP for
   that row only.
4. **Prevent the drift from recurring with one legend sentence** (Step A4): a
   squash PR cannot record its own merge, so the first index change after a
   merge records it. No tooling, no new check: that would be speculative.
5. **ADR corrections follow the house rules.** A changed clause gets a dated
   amendment note in the record (style of
   `docs/adr/0009-sole-writer-usage-engine-and-direct-sqlite-readers.md:16-19`
   for a short note, of `docs/adr/0073-ultracite-8-rule-policy.md:158` for a
   section); the original clause text is not rewritten. Each amended record's
   row in `docs/adr/README.md` gets the amendment in its Status cell. No new
   ADR: nothing here is a new decision (`docs/adr/README.md:28-35` defines
   "amended").
6. **No drifting counts in prose.** Write "the complete source catalogue
   (`collectionSourceIds`)" rather than "13 sources". The test-suite sentence
   that said "four focused visual snapshots" already carries no count since
   #114 moved it to `docs/development.md:152-153`. The ADR 0006 amendment may
   state the count because it is dated.
7. **Reasons are not invented.** ADR 0073's amendment states the verifiable
   reason for `noBarrelFile` and says plainly that `noNonNullAssertion` has
   been off since the Ultracite adoption with no recorded reason. Turning it on
   is a code change outside this plan (Maintenance notes).
8. Use the execution date (`YYYY-MM-DD`) wherever the texts below say
   `<date>`.

## Findings re-checked and dropped or corrected

- "378 `biome-ignore` exist today" (audit report): the number depends on the
  glob (`rg -c biome-ignore` over the repository returns 390 with docs and
  plans included). Not written into any doc (decision 6).
- "0086–0088 collide with an unmerged branch": on `main` 0086, 0087 and 0088
  exist (`ls docs/adr`). Irrelevant here because this plan adds no ADR.
- Plan 116 TODO ("nothing implemented"): holds. None of its phase markers
  (`opencode-task-part`, `codex-spawn-output`, `claude-agent-parent`,
  `campaign.fleet`) exists in `apps/` or `packages/`. Row unchanged.
- Plan 125 TODO: holds (no `otlp` in `apps/` or `packages/`); only its ADR
  number note is added.
- Rows 083–085 (`DESIGN READY`): await an operator decision; unchanged.

## Commands you will need

| Purpose | Command | Expected on success |
| --- | --- | --- |
| Is a commit on `main`? | `git merge-base --is-ancestor <sha> HEAD && echo on-main` | `on-main` |
| Show a merge | `git log -1 --format='%h %ad %s' --date=short <sha>` | the subject with the PR number |
| Broken relative links | the link scan below | no output (at `bd020477` it printed only the ADR 0076 line 201 link; #115 fixed it and at `e938dc29` it prints nothing) |
| Stale phrases in the status table | the stale-phrase scan below | no output (11 lines before Packet A, at `bd020477` and at `e938dc29`) |
| Whitespace | `git diff --check` | no output |
| Scope | `git status --short` | only the files of the packets you executed |

Link scan (run from the repository root; read-only):

```sh
for f in docs/adr/*.md docs/*.md CONTEXT.md README.md AGENTS.md; do
  d=$(dirname "$f")
  grep -noP '\]\(\K(<[^>]+>|[^)\s#]+)' "$f" | while IFS=: read -r ln target; do
    t=${target#<}; t=${t%>}
    case "$t" in http*|mailto:*|\#*) continue ;; esac
    [ -e "$d/$t" ] || echo "$f:$ln -> $t"
  done
done
```

Stale-phrase scan:

```sh
awk '/^## Execution order/{f=1} /^Status values/{f=0} f && !/^\| 1(29|[34][0-9]|5[0-5]) \|/' plans/README.md \
  | rg -n "not merged|not pushed|draft PR|pending integration|DELIVERED locally|DONE locally|acceptance tracked in PR"
```

No `bun run verify`: the repository rules ask documentation-only changes for
reference and diff checks, and Biome does not lint Markdown (`biome.json:3-19`
includes no `*.md`). The pre-commit hook (`lefthook.yml` → lint-staged →
`ultracite fix`) runs on staged `.md` files and has passed for earlier
docs-only commits; if the agent shell lacks `node`, put a `node` symlink to
`bun` on `PATH` rather than skipping hooks.

## Git workflow

- Branch: `docs/realign-docs-adrs-and-plans-index`.
- One commit per packet, conventional style as in `git log`:
  - A: `docs(plans): correct the status rows of merged, delivered and retired plans`
  - B: `docs(adr): amend 0006, 0063 and 0073 and correct the index note`
  - C: `docs: correct the source catalogue and retired design-system rule`
- Stage explicit paths only (`git add plans/README.md`), never `git add -A`:
  other sessions may write to the same worktree.
- Do not commit unless the operator asked; never push or open a PR; no AI or
  agent attribution in commits.

---

## Packet A — Correct the plans index

### Current state

`plans/README.md`. Line numbers shift whenever the orchestrator adds rows, so
locate everything by anchor: a row by `rg -n "^\| 127 \|" plans/README.md`
(the plan number between the first two pipes), prose by the quoted phrase.
The status table follows the heading "## Execution order & status" and ends
before the line starting "Status values:"; the legend is that line and the two
paragraphs after it. Excerpts at `bd020477`:

- The paragraph starting "Current continuation:" (just under "## Execution
  order & status"): "Current continuation: [123 — Work thread convergence] …
  Local delivery is verified at `bdccc108` …". Plans 122 and 123 merged with
  #74.
- Row `| 127 |`: "DONE on `refactor/structural-cleanliness` (2026-11-21, PR
  #105 open, not merged to main; …"
- Row `| 128 |`: "DONE on `refactor/cleanliness-follow-ups` (2026-11-22, PR
  #107 open, not merged) — … two pre-existing migration defects found, pinned
  by tests and left for the operator"
- Row `| 125 |`, title cell: "(was 124; 124 is taken by the multi-account
  delegation plan)"; `ls plans` has no `124-*` file.
- Row `| 081 |`: "| TODO |".
- Rows `| 118 |` to `| 121 |`: "DONE locally … not pushed", "DONE locally …
  not pushed", "PHASE B DONE locally … not pushed", "draft PR #73".

Merge facts, verified with `git log --first-parent main` and
`git log --diff-filter=A -- plans/<file>` (the commit that added each plan file
is the PR that carried it):

| PR | Commit | Date | Carried |
| --- | --- | --- | --- |
| #36 | `c3de318a` | 2026-08-21 | plans 074–085 files and implementations of 075, 077–082 |
| #51 | `8e637c51` | 2026-09-03 | plans 111, 112, 113 |
| #53 | `6ea7c5c4` | 2026-09-08 | connected runtime of plans 101–107 |
| #55 | `b93f2f6d` | 2026-10-04 | plan 114 phases 1–3 |
| #60 | `49089b68` | 2026-10-07 | plan 115 |
| #67 | `4088634a` | 2026-10-25 | plans 117, 118; ADR 0049 (distillation retired) |
| #68 | `81f41dad` | 2026-10-25 | plan 119; first of plan 120 phase A (#68–#72) |
| #69 | `3b1b03ad` | 2026-10-25 | connected platform removed (ADR 0074) |
| #73 | `2e1a3660` | 2026-10-26 | plan 121 |
| #74 | `fbb8c50b` | 2026-10-26 | plans 122, 123 |
| #80 | `e759be2b` | 2026-10-28 | plan 120 phase B (ADR 0084: Memory, Checkout resolution, replication retired) |
| #105 | `73606226` | 2026-11-21 | plan 127 |
| #107 | `ff7309b9` | 2026-11-22 | plan 128 |
| #108 | `4d145ec9` | 2026-11-22 | fixes the two migration defects plan 128 pinned (`plans/128-cleanliness-follow-ups.md:215-231`) |

Delivered-plan evidence in the code at `bd020477` (re-run in Step A1):

| Plan | Command | Expected |
| --- | --- | --- |
| 075 | `rg -n "machineLabel" apps/web/src/lib/features/sync/manual-transfer.svelte; rg -n "Confirm import" apps/web/src/lib/features/sync/manual-transfer.svelte` | line 337 (`From {preview.data.bundle.machineLabel} · generated …`) before line 370 (`Confirm import`) |
| 077 | `rg -n "data-first-run-guidance" apps/web/src/lib/features/sources/sources-page.svelte` | 1 hit |
| 078 | `rg -n "export const createSessionsExport" apps/web/src/lib/features/report/dashboard-breakdown-export.ts` | 1 hit (it serializes with `sessionCampaignCsv`, not the `serializedRowsToCSV` the plan's criteria named) |
| 079 | `rg -n "'cursor'" apps/web/src/server/manual-merge-upload.server.ts; ls apps/web/src/server/machine-label.server.ts` | hits, file exists |
| 080 | `rg -n "providerValueCompact" apps/web/src/lib/features/shell/provider-quota-rail.svelte; rg -n "1080x1920" apps/web/e2e/dashboard-presentation.spec.ts` | hits in both |
| 081 | `rg -n "export const renderQuotaHistory" apps/cli/src/quota.ts; rg -n "quota --history" apps/cli/src/cli.ts` | 1 hit in `quota.ts`; 3 hits in `cli.ts` (`:205`, `:335`, `:340`) |
| 082 | `rg -n "memberSummaries" packages/report-core/src/focused-report-query.ts; rg -n "data-timeline-other-members" apps/web/src/lib/features/report/overview/activity-timeline.svelte` | hits in both |
| 111–113 | `ls apps/web/src/lib/features/skills/worktable/skill-drawer.svelte packages/local-machine/src/skill-observation-extractors.test.ts` | both exist |
| 115 retired | `ls docs/session-distillation.md; rg -li distillation packages` | file absent; no package hit |

### Steps

#### Step A1: Re-verify the facts

Run `git merge-base --is-ancestor <sha> HEAD && echo on-main` for every commit
in the merge table, and every command in the evidence table.

**Verify**: 14 × `on-main`; each evidence command gives its expected result.
Any failure is a STOP for the rows that depend on it; the other rows proceed.

#### Step A2: Replace the status cells

Edit only the last cell (Status) of each row below, except row 125 whose title
cell also changes. Keep all other cells byte-identical. Texts (backticks as
shown):

| Row | New Status cell |
| --- | --- |
| 075 | DONE — delivered in #36 (`c3de318a`, 2026-08-21); the preview shows the bundle's machine label, generation time and warnings before Confirm |
| 077 | DONE — delivered in #36 (`c3de318a`, 2026-08-21) |
| 078 | DONE — delivered in #36 (`c3de318a`, 2026-08-21); the export serializes campaign display rows (`createSessionsExport`), not `serializedRowsToCSV` as the plan's criteria named |
| 079 | DONE — delivered in #36 (`c3de318a`, 2026-08-21) |
| 080 | DONE — delivered in #36 (`c3de318a`, 2026-08-21) |
| 081 | DONE — delivered in #36 (`c3de318a`, 2026-08-21) |
| 082 | DONE — delivered in #36 (`c3de318a`, 2026-08-21) |
| 099 | RETIRED — the connected platform was deleted by plan 120 phase A (#69, `3b1b03ad`, 2026-10-25; ADR 0074) and the local Memory and replication by phase B (#80, `e759be2b`, 2026-10-28; ADR 0084) |
| 100 | RETIRED — topology superseded by the local-only product (ADR 0074, #69) |
| 101 | RETIRED — delivered via #53, deleted with the connected platform by #69 (ADR 0074) |
| 102 | RETIRED — delivered via #53, deleted by #69 (ADR 0074); the stable project identity it kept locally was retired by #80 (ADR 0084) |
| 103 | RETIRED — delivered via #53, deleted by #69 (ADR 0074); the local authorizer was retired by #80 (ADR 0084) |
| 104 | RETIRED — delivered via #53, deleted with the connected platform by #69 (ADR 0074) |
| 105 | RETIRED — delivered via #53; the shared half deleted by #69 (ADR 0074), local Memory removed by #80 (ADR 0084) |
| 106 | RETIRED — Memory search deleted by #69 and #80 (ADR 0074, ADR 0084); the harness-agnostic MCP adapter it introduced survives as `packages/mcp-adapter` (`work.context` and delegation tools; ADR 0027 as amended) |
| 107 | RETIRED — server replication deleted by #69 (ADR 0074); the local outbox removed by #80 (ADR 0084) |
| 108 | REJECTED — never started; its connected phase was withdrawn with the platform (ADR 0074); local Work threads were delivered instead by plan 123 (ADR 0063) |
| 109 | REJECTED — never started; withdrawn with the connected platform (ADR 0074) |
| 110 | REJECTED — never started; withdrawn with the connected platform (ADR 0074) |
| 111 | DONE — merged to main in #51 (`8e637c51`, 2026-09-03); ADR 0022 accepted |
| 112 | DONE — merged to main in #51 (`8e637c51`, 2026-09-03); the adopt action remains plan 083 |
| 113 | DONE — merged to main in #51 (`8e637c51`, 2026-09-03); the adopt action remains plan 083; Activity sparkline recorded as a contract gap |
| 114 | IN PROGRESS — phases 1–3 merged to main in #55 (`b93f2f6d`, 2026-10-04), reconciled with continuous exploration; phase 4 lanes and agent view pending |
| 115 | RETIRED — delivered in #60 (`49089b68`, 2026-10-07); Session distillation retired by ADR 0049 (landed with #67) and the Memory it fed removed by #80 (ADR 0084) |
| 117 | PARTIAL — the slice merged to main with #67 (`4088634a`, 2026-10-25); the PR #66 Memory URL repair and the distillation residual lot became moot when Memory was removed (#80, ADR 0084); the nonproduction SIGHUP restart timeout remains unresolved |
| 118 | DONE — merged to main with #67 (`4088634a`, 2026-10-25; lots M, K and L, gate at `efd2a9bc`); open at merge: Jira contract-only, real hook probe pending |
| 119 | DONE — merged to main as #68 (`81f41dad`, 2026-10-25) |
| 120 | DONE — phase A merged as #68–#72 (2026-10-25); phase B merged as #80 (`e759be2b`, 2026-10-28; ADR 0084, usage schema 5); upgrading a real store is an operator step (`docs/local-store-upgrade.md`) |
| 121 | DONE — merged to main as #73 (`2e1a3660`, 2026-10-26); native smoke passed in both directions (Claude Code ↔ Codex); review defects F1–F7 fixed with regression tests before merge |
| 122 | BLOCKED for B10 native no-credit guarantee; L1/L3/L4/L5 merged to main with #74 (`fbb8c50b`, 2026-10-26) |
| 123 | DONE — merged to main with #74 (`fbb8c50b`, 2026-10-26; rounds 2–6, two adversarial reviews, real-data proof on store copies); open at merge: Jira real path and daily-store activation |
| 125 | TODO — Step 0 measurement first; STOP if `request_id` does not join transcripts. Its ADR takes the next free number at execution: the `0084` the plan body names was taken by the Memory retirement. The `docs/architecture.md` "eight-source" sentence it mentions was corrected by plan 141 |
| 127 | DONE — merged to main as #105 (`73606226`, 2026-11-21); all five packets executed and adversarially reviewed with no confirmed defect; full gate plus e2e (411 + 3) green on the merged branch; 264 complexity and 33 file-length suppressions remained at merge; one P4 criterion missed (script 450 lines, not under 350) and accepted |
| 128 | DONE — merged to main as #107 (`ff7309b9`, 2026-11-22); ten packets executed and adversarially reviewed; full gate green except one e2e assertion that failed identically on `main` under Chrome 158; the two pre-existing migration defects it pinned were fixed by #108 (`4d145ec9`, 2026-11-22) |

Row 125 title cell: replace "(was 124; 124 is taken by the multi-account
delegation plan)" with "(was 124; 124 is reserved by a multi-account delegation
plan on an unmerged branch and has no file on `main`)".

**Verify**: the "Stale phrases in the status table" command → no output;
`grep -c "^| " plans/README.md` → the same count as before the edit (no row
added or lost).

#### Step A3: Replace the paragraph starting "Current continuation:"

New text:

> Plans 122 and 123 merged to `main` with #74 on 2026-10-26. At `bd020477` no
> plan before 129 has unmerged work on a branch except where its row says so.
> Earlier delivery records remain historical.

The orchestrator's intro paragraph about plans 129–155 (before "## Execution
order & status") stays untouched.

**Verify**: `rg -n "Current continuation" plans/README.md` → no hit;
`rg -n "Plans 122 and 123 merged" plans/README.md` → 1 hit.

#### Step A4: Extend the legend (the line starting "Status values:" and the paragraphs after it)

1. In the "Status values:" sentence, after `REJECTED (with one-line rationale)`,
   add `| RETIRED (delivered, later removed from main by a recorded decision:
   name the ADR and the removing PR)`.
2. After the paragraph starting "`DONE` means the plan's done criteria", which
   defines `DONE` and `IN PROGRESS`, add:

   > A row records the branch, the PR number and the gate result when a plan
   > is executed. A squash PR cannot record its own merge commit, so the first
   > index change after the merge replaces "open" or "not merged" with the
   > merge commit and date.

**Verify**: `rg -n "RETIRED \(delivered" plans/README.md` → 1 hit;
`rg -n "cannot record its own merge" plans/README.md` → 1 hit.

#### Step A5: Mark the platform section historical

Directly under the heading `## 2026-08-26 AI operations and memory platform
program (plans 099-110)`, insert:

> Historical (plan 141, `<date>`): the connected platform was deleted on
> 2026-10-25 (plan 120 phase A, ADR 0074) and the local Memory and replication
> on 2026-10-28 (phase B, ADR 0084). This section describes a programme that is
> no longer on `main`; the status rows above are current.

Do not edit the rest of the section.

**Verify**: `rg -n "Historical \(plan 141" plans/README.md` → 1 hit.

### Done criteria (Packet A)

- [ ] Steps A1–A5 verifications all pass.
- [ ] `git diff --stat -- plans/` shows only `plans/README.md`.
- [ ] `git diff plans/README.md` touches no row numbered 129–155.

---

## Packet B — Amend the ADRs

### Current state

- `docs/adr/README.md:23-27`: "References to ADRs 0049–0059 in this table and
  in the records mean those on `feat/work-resume-cockpit`, which land with PR
  #67." Rows: 0006 at `:44`, 0063 at `:101`, 0073 at `:105`.
- `docs/adr/0063-durable-work-threads-and-personal-follow-up.md:24-29`:

  ```
  - A **Work thread** is stored locally in the usage store (`work_threads`,
    `work_thread_links`, `work_thread_events`), additive under the current
    `user_version`, outside the served revision, the publication and the
    replication outbox. Only the usage engine writes it, through the
    `work-thread` control-plane command; the web and the CLI read it through
    `query_only` connections.
  ```

  Its header (`:1-7`) lists **Amended by** ADRs; there is no dated note.
- `docs/adr/0073-ultracite-8-rule-policy.md`: `:48-51` "`biome.json` turns
  these rules off under `linter.rules`. Biome 2.5.15 rejects comments in
  `biome.json`, so the reasons are recorded here:"; the list (`:52-76`) names
  `noAwaitInLoops`, `useDestructuring`, `noIncrementDecrement`,
  `noEqualsToNull`, `noReturnAssign`, `noUnnecessaryConditions`,
  `useErrorCause`. Top amendment notes at `:7-16`; the nursery amendment
  section starts at `:158`; `:204-207` says "Suppressions: 2, both
  `lint/nursery/noFloatingPromises` in
  `apps/web/src/lib/query/options/memory-workspace.ts`" (absent on `main`). That file was deleted
  by #80 and no `noFloatingPromises` suppression remains
  (`rg -n "biome-ignore lint/nursery/noFloatingPromises"` → nothing).
- `biome.json` at `bd020477`: `performance.noBarrelFile: "off"` (`:41`),
  `style.noNonNullAssertion: "off"` (`:45`), `style.noExcessiveLinesPerFile`
  error with `maxLines: 1000` (`:48-51`), override turning it off for
  `**/*.test.ts` and `**/*.spec.ts` (`:97-100`), `extends` the Ultracite core
  preset (`:260-265`). Plan 127 (#105) deleted the repository-wide
  `complexity.noExcessiveCognitiveComplexity: "off"`, so the preset's
  `maxAllowedComplexity: 20`
  (`node_modules/ultracite/config/biome/core/biome.jsonc:165`) applies.
  Existing debt carries suppressions such as
  `// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127`
  (`tools/check-web-production-start.ts:219`); `AGENTS.md:86-88` states the
  ratchet. `noBarrelFile` and `noNonNullAssertion` have been off since before
  ADR 0073 (`git log -S noBarrelFile -- biome.json` → `fec73ab4`,
  `git log -S noNonNullAssertion -- biome.json` → `b5918002`).
- `docs/adr/0076-browser-boundary-orpc-contract-and-tanstack-query.md:201`: at
  `bd020477` a link to the deleted
  `apps/web/src/lib/server/rpc/subrequest-normalization.server.ts`. #115
  (`e938dc29`) replaced it in place with plain text ("Subrequest
  normalization: `…/subrequest-normalization.server.ts`, removed by this ADR
  (git history keeps it)"). Nothing is left to edit in this file.
- `docs/adr/0006-one-browser-regression-stack.md:12`: "… and four high-value
  screenshots cover stable application states." Its existing amendment is at
  `:18`. The ordinary suite (`apps/web/playwright.config.ts:20-32` ignores
  neither file) asserts 4 screenshots in `apps/web/e2e/visual-regression.spec.ts`
  (`:226`, `:271`, `:372`, `:388`) and 4 atmosphere crops in
  `apps/web/e2e/compact-review.spec.ts:161` (two destinations × widths 390 and
  1440), i.e. eight `*-linux.png` baselines.

### Steps

#### Step B1: Correct the ADR index note

Replace the sentence at `docs/adr/README.md:26-27` with: "References to ADRs
0049–0059 in this table and in the records mean those that were on
`feat/work-resume-cockpit` and landed on `main` with PR #67 (`4088634a`,
2026-10-25)."

**Verify**: `rg -n "landed on .main. with PR #67" docs/adr/README.md` → 1 hit;
`rg -n "which land with PR #67" docs/adr/README.md` → no hit.

#### Step B2: Amend ADR 0063

Insert after the header list (after the `- **Amended by:**` line, before
`## Context`):

> Amended `<date>` (plan 141): the decision said "the web and the CLI read it
> through `query_only` connections". Only the web reads Work threads; no CLI
> command and no MCP tool reads them (`work.context` reads its own bounded
> projection, ADR 0058). A future CLI or MCP read stays read-only through
> `query_only`. The replication outbox named in the same clause was removed by
> ADR 0084; Work threads were never in it. The decision is otherwise unchanged.

In `docs/adr/README.md`, the row starting `| [0063]` (Step B1 may have
shifted its line): its Status cell becomes: "Accepted; extends 0050, 0051, 0054; amended
`<date>` (only the web reads Work threads; outbox clause)".

**Verify**: `rg -n "Amended .*\(plan 141\)" docs/adr/0063-durable-work-threads-and-personal-follow-up.md`
→ 1 hit; `ls docs/adr/0058-harness-sessions-read-work-context-through-one-bounded-projection.md` → exists.

#### Step B3: Amend ADR 0073

1. Add a top note after the note starting "> Amended 2026-10-24 (nursery
   rules)":

   > Amended `<date>` (complexity and file length): plan 127 turned on the
   > cognitive-complexity cap and the file-length limit, and two rules that
   > were already off had no recorded reason. See "Amendment `<date>`:
   > complexity and file-length limits" at the end.

2. Append a section at the end of the file:

   ```
   ## Amendment <date>: complexity and file-length limits

   **Context.** This record says the reasons for `biome.json` rules live here.
   Plan 127 (#105, 2026-11-21) changed two rules without amending it, and two
   rules were off before this record was written without being listed.

   **Decision.**

   - `complexity/noExcessiveCognitiveComplexity` is on with the Ultracite core
     preset's threshold, `maxAllowedComplexity: 20`. Plan 127 removed the
     repository-wide `off`.
   - `style/noExcessiveLinesPerFile` is an error at `maxLines: 1000` for
     non-test files; an override turns it off for `**/*.test.ts` and
     `**/*.spec.ts`.
   - Code that exceeded either limit when plan 127 landed carries a suppression
     whose reason is `legacy, plan 127`. Fixing that code removes its
     suppression. New code never takes one (`AGENTS.md`).
   - `performance/noBarrelFile` is off: package entry points such as
     `@ai-usage/design-system/svelte` and `/report` re-export their modules on
     purpose, and public package exports are the boundary that
     `tools/check-public-package-exports.ts` polices.
   - `style/noNonNullAssertion` has been off since the repository's first
     commit, before Ultracite was adopted. No reason was recorded. Turning it on
     is a code change and needs its own diagnostics count.
   - The "Suppressions: 2" note in the 2026-10-24 nursery amendment named
     `apps/web/src/lib/query/options/memory-workspace.ts`, which ADR 0084
     deleted with Memory. Those two suppressions no longer exist.

   **Consequences.** A change to either limit, or a new repository-wide `off`,
   is a dated amendment to this record.
   ```

   Do not wrap the inserted section in a code fence: the fence above only
   delimits it in this plan.

3. In `docs/adr/README.md`, the row starting `| [0073]`: its Status cell becomes: "Accepted, amended 2026-10-24 (platform-only
   text removed; nursery promise and Svelte rules on) and `<date>` (complexity
   and file-length limits; two unlisted off rules)".

**Verify**: `rg -n "maxAllowedComplexity: 20|noExcessiveLinesPerFile|noBarrelFile|noNonNullAssertion" docs/adr/0073-ultracite-8-rule-policy.md`
→ at least 4 hits, all below the new heading "## Amendment `<date>`:
complexity and file-length limits" (step 1 inserts lines near the top, so do
not compare by line number). The section "### Rules turned off
repository-wide" is unchanged: `git diff -U0 docs/adr/0073-ultracite-8-rule-policy.md | rg "^-[^-]"`
→ no output (the file only gains lines), and
`awk '/^### Rules turned off repository-wide/{f=1;next} /^### /{f=0} f' docs/adr/0073-ultracite-8-rule-policy.md | diff - <(git show bd020477:docs/adr/0073-ultracite-8-rule-policy.md | awk '/^### Rules turned off repository-wide/{f=1;next} /^### /{f=0} f')`
→ no output.

#### Step B4: Confirm the ADR 0076 evidence link (done upstream)

Done by #115 and verified at `e938dc29`: line 201 is plain text, no longer a
link. Do not edit
`docs/adr/0076-browser-boundary-orpc-contract-and-tanstack-query.md`.

**Verify**: the "Broken relative links" command → no output;
`git diff --stat -- docs/adr/0076-browser-boundary-orpc-contract-and-tanstack-query.md`
→ no output.

#### Step B5: Amend ADR 0006

Append after the existing amendment section (before `## Rejected
alternative`):

```
### <date> amendment: eight Linux baselines in two specs

The ordinary suite now holds eight Linux screenshot baselines: four
application states in `apps/web/e2e/visual-regression.spec.ts` and four crops
of the workspace atmosphere (two destinations at two widths) in
`apps/web/e2e/compact-review.spec.ts`. The decision is a small, reviewable set
of stable states, not the number four.
```

(Again, the fence is only this plan's delimiter.) In `docs/adr/README.md`, the row starting `| [0006]`: its Status cell
becomes: "Accepted, amended 2026-10-24 (design-system fixture exception) and
`<date>` (eight Linux baselines in two specs)".

**Verify**: `ls apps/web/e2e/*-snapshots/*-linux.png | wc -l` → `8`;
`rg -n "eight Linux baselines" docs/adr/0006-one-browser-regression-stack.md docs/adr/README.md`
→ 2 hits.

### Done criteria (Packet B)

- [ ] Steps B1–B5 verifications pass.
- [ ] `git diff --stat -- docs/adr` lists exactly `README.md`, `0006-…`,
      `0063-…`, `0073-…`.
- [ ] No original clause text removed: `git diff docs/adr | rg "^-" | rg -v "^---"`
      shows only the replaced sentence of B1 and the three Status cells.

---

## Packet C — Correct four docs

### Current state

- `docs/architecture.md:739-741`:
  "- Browser snapshot replacement requires the exact eight-source catalogue,
  canonical labels/cadences, consistent policy/availability/lifecycle/outcome/
  generation axes, and explicit operational bounds before accepting state."
  The catalogue `collectionSourceIds` (`packages/report-core/src/source-control.ts:7-24`)
  has 13 ids; `parseSourceControlSnapshot` accepts a snapshot only when it
  carries every id exactly once (`:759-762`).
- The test-suite sentence that was at `README.md:704-705` at `bd020477`
  ("… and four focused visual snapshots.") was moved by #114 to
  `docs/development.md:152-153`, which reads "The ordinary suite includes
  request-policy coverage, axe accessibility checks, and focused visual
  snapshots." The count is gone; nothing is left to edit.
- `docs/future-work.md:31-33`, under `## Design System`: three bullets ("Audit
  `@ai-usage/design-system/report` after another app exists…", "Promote
  genuinely reusable primitives … only when there is a concrete second
  consumer.", "Keep report-specific style slots in
  `@ai-usage/design-system/report` rather than making the root API
  app-specific."). ADR 0021 retired exactly that rule on 2026-10-24
  (`docs/adr/0021-design-system-promotion-policy.md:3-14`: the root entry
  exports only the Panda preset; one application consumer; "needs no record of
  its own").
- `apps/web/src/lib/features/sources/first-run.test.ts:49` reads the root
  `README.md` and checks its "Supported session sources" table (still in the
  root README at `README.md:7` after #114). This plan no longer edits
  `README.md`, and no test reads a file it edits, so the test is not one of its
  checks.
- `docs/public-package-interfaces.md:250`: "- `./source-adapters`: the seven
  engine-owned durable source adapters." The entry exports
  `createScheduledSourceRegistry`
  (`packages/usage-engine-runtime/src/source-adapters.ts:2360`), whose result
  is a `ReadonlyMap<CollectionSourceId, ScheduledSource>`.
- `AGENTS.md:6-8`: "The engine owns one SQLite store, the usage store; the
  connected platform, replication and accepted Memory were removed (plan 120,
  ADR 0084)." The Codex collector also keeps
  `$HOME/.config/ai-usage/codex-session-cache.sqlite`
  (`packages/local-collectors/src/codex-history.ts:356-357`, `:570-574`): a
  versioned parse cache, rebuilt from the rollouts, outside the store and its
  upgrade procedure (`docs/local-store-upgrade.md:582-584`).

### Steps

#### Step C1: Fix the catalogue sentence

Replace "requires the exact eight-source catalogue," with "requires the
complete source catalogue (`collectionSourceIds` in
`packages/report-core/src/source-control.ts`), each source exactly once,".
Re-wrap the bullet to the file's line width; keep the rest of the sentence.

**Verify**: `rg -n "eight-source" docs/architecture.md` → no hit;
`rg -n "collectionSourceIds" docs/architecture.md` → at least 1 hit.

#### Step C2: Confirm the snapshot sentence carries no count (done upstream)

Done by #114 and verified at `e938dc29`: the sentence now lives at
`docs/development.md:152-153` and says "focused visual snapshots" with no
count. Edit neither `README.md` nor `docs/development.md`.

**Verify**: `rg -n "four focused visual" README.md docs/development.md` → no
hit; `rg -n "and focused visual snapshots" docs/development.md` → 1 hit.

#### Step C3: Delete the retired rule from future-work

Delete the three bullets at `docs/future-work.md:31-33`. Keep the `## Design
System` heading and the Drawer/Tabs bullet that follows.

**Verify**: `rg -n "second consumer|style slots" docs/future-work.md` → no hit;
`rg -n "Drawer/Tabs" docs/future-work.md` → 1 hit.

#### Step C4: Fix the source-adapter count

Replace "the seven engine-owned durable source adapters." with "the scheduled
source registry (`createScheduledSourceRegistry`): one engine-owned source per
id of the collection source catalogue (`collectionSourceIds`)." Re-wrap to the
file's line width.

**Verify**: `rg -n "seven engine-owned" docs/public-package-interfaces.md` → no
hit; `rg -n "createScheduledSourceRegistry" docs/public-package-interfaces.md`
→ 1 hit; `rg -n "export const createScheduledSourceRegistry" packages/usage-engine-runtime/src/source-adapters.ts`
→ 1 hit.

#### Step C5: Make the one-store sentence precise in `AGENTS.md`

Edit `AGENTS.md` itself (`.claude/CLAUDE.md` is a symlink to it:
`ls -l .claude/CLAUDE.md` shows `-> ../AGENTS.md`). Replace "The engine owns
one SQLite store, the usage store;" with "The engine owns one SQLite store of
record, the usage store (collectors also keep disposable caches beside it, such
as `codex-session-cache.sqlite`, which are not part of it);". Keep the rest of
the sentence and re-wrap the paragraph. Touch no other line of `AGENTS.md`
(plan 140 owns its other edits there).

**Verify**: `rg -n "store of record" AGENTS.md` → 1 hit;
`git diff --stat -- AGENTS.md` → only `AGENTS.md`, within its first 10 lines
(`git diff -U0 AGENTS.md | rg "^@@"` shows hunks starting at line 8 or
earlier); `test -L .claude/CLAUDE.md && echo link` → `link`.

### Done criteria (Packet C)

- [ ] Steps C1–C5 verifications pass.
- [ ] `git diff --stat` for this packet lists exactly `docs/architecture.md`,
      `docs/future-work.md`, `docs/public-package-interfaces.md`,
      `AGENTS.md`.

---

## Test plan

No behaviour changes, so no test is added (repository rule: documentation-only
changes need reference and diff checks). The checks are: the evidence commands
of Step A1, the link scan, the stale-phrase scan, the per-step `rg` checks
and `git diff --check`. No test reads a file this plan edits.

## Done criteria (whole plan)

- [ ] Packet A, B and C done criteria hold.
- [ ] The "Broken relative links" command prints nothing.
- [ ] The "Stale phrases in the status table" command prints nothing.
- [ ] `git diff --check` prints nothing.
- [ ] `git status --short` lists only the nine in-scope files.
- [ ] `rg -n "/home/" plans/README.md docs/adr/README.md docs/adr/0006-one-browser-regression-stack.md docs/adr/0063-durable-work-threads-and-personal-follow-up.md docs/adr/0073-ultracite-8-rule-policy.md docs/architecture.md docs/future-work.md docs/public-package-interfaces.md AGENTS.md`
      → no hit introduced by this change.

## STOP conditions

Stop and report if:

- A merge commit in the Packet A table is not an ancestor of `HEAD`, or an
  evidence command fails: stop for the affected rows, finish the others, and
  report which rows were left and why.
- A plan file body seems to need correcting to make a row true: do not edit it;
  report it.
- A row you would change has been edited since `bd020477` by someone else
  (other than rows 129–155): compare, and report instead of overwriting.
- `work_thread` or `workThread` now appears in `apps/cli`, `apps/mcp` or
  `packages/mcp-adapter`: the ADR 0063 amendment would be false; report it.
- `biome.json` no longer matches the facts in Packet B (a limit changed, a rule
  turned on or off): rewrite nothing from this plan's text; report.
- Any step seems to require a source, test or configuration change.

## Maintenance notes

- The legend sentence of Step A4 is the only guard against this drift. Whoever
  merges a plan's PR (or the next index edit after it) records the merge commit
  in the row.
- When a recorded count in an ADR changes (screenshots, suppressions), add a
  dated amendment; keep counts out of `README.md`, `docs/development.md` and
  `docs/architecture.md`.
- Deferred: whether to turn on `style/noNonNullAssertion` (a code change with
  its own diagnostics count, then an ADR 0073 amendment); a line-by-line audit
  of `docs/architecture.md` and the other docs the audit did not cover
  (`docs/delegation.md`, `docs/mcp.md`, `docs/skills-management.md`,
  `docs/session-analysis-sources.md`, `docs/provider-quota-data-sources.md`,
  `docs/public-package-interfaces.md`), and the conformance of the ADRs the
  audit did not sample.
- Reviewers: check each changed row against the merge table, and that the
  amendments add text without rewriting decision clauses.
