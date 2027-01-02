# Development

How to run, check and test ai-usage while working on it. Contribution rules
(what a change must respect, fixtures, pull requests) are in
[CONTRIBUTING.md](../CONTRIBUTING.md); which workspace owns what is in
[architecture](architecture.md#package-ownership) and
[public package interfaces](public-package-interfaces.md).

## Run against synthetic data

Run the app against deterministic synthetic data without reading local histories:

```sh
bun run demo
```

This isolated runtime binds only to `127.0.0.1`, uses a temporary home, and disables local reads, mutations, source events, and live collector construction. It is intended for development, reproduction, and browser tests.

A [Rust candidate](#rust-candidate) has the same demo, with pages of its own that
make up the report in the browser. Its tasks are in the memory of its Web server and
end with it. That server binds only to `127.0.0.1` and
opens no store, history, engine or configuration, whatever `HOME` and the
`AI_USAGE_*` paths name, and keeps no event log. It listens on port 4176, as
`bun run demo` does, unless `PORT` is set:

```sh
VITE_AI_USAGE_DEMO=1 /absolute/directory/bin/ai-usage-web
```

## Run against this machine's data

Run the report app in development:

```sh
bun run dev
```

This supervises persistent usage-engine and Web tasks with attributable logs.
Web HMR does not restart the engine or trigger collection/publication.
SvelteKit keeps check, development, and production intermediates in separate
`.svelte-kit/{check,dev,build}` trees. The Bun adapter writes production output
to `.output-build/sveltekit`, and concurrent production builds fail through a
narrow lock without deleting active development files.

The dev runtime intentionally reads this machine's configured local data and
refreshes the dashboard through immutable, destination-focused SQLite queries.
Its bounded support bootstrap reports omitted-item counts when summary metadata
does not fit; row-derived destination queries remain independent of those
summary omissions. A failed live bootstrap stays in the route's error/retry
state. Synthetic data is selected only by explicit demo or E2E modes.

## Production build and start

After `bun run build`, start the normal supervised production pair with:

```sh
bun run start
```

`bun run start:web-only` is an explicit diagnostic that reads an existing store
and never starts an engine.

## Environment variables

Paths must be absolute. The engine, web, CLI and MCP server refuse a relative
value. A relative or empty `AI_USAGE_LOG_DIR`, a `LOG_LEVEL` other than `debug`,
`info`, `warn` or `error`, and a `LOG_FORMAT` other than `json` or `pretty` fail
with `LogEnvironmentError`, which names the variable and never the value. The
engine refuses to start, its last stderr line naming
`startupReason=log-dir-invalid`, `log-level-invalid` or `log-format-invalid`.
A log directory that is a symbolic link is refused: the program works and loses
its events. The Rust engine also refuses the link when the value ends with `/`,
where the TypeScript programs follow it.
The CLI itself reads only `AI_USAGE_LOG_DIR`: a relative or empty value refuses
every command, `--help` and the store-only reads included, with exit code 1
and the one line `Error: AI_USAGE_LOG_DIR must be unset or an absolute path.`
A CLI command that needs the engine and finds none running starts a foreground
engine with the CLI's whole environment, so with `LOG_LEVEL`, `LOG_FORMAT` or
`AI_USAGE_PERF` outside its vocabulary that engine refuses and the command
fails with the engine's closed startup fields, for example
`Error: Usage engine foreground process failed (startupFailureKind=startup-failure startupReason=log-level-invalid).`
The CLI relays only those parsed fields and still discards the rest of the
engine's stderr. A store-only read starts no engine and ignores `LOG_LEVEL`
and `LOG_FORMAT`. The demo (`bun run demo`) and the production browser harness
build their own environment, so a log setting exported in the shell does not
reach them. The production web server refuses to start (its startup hook
reads the three values), while the Vite dev server keeps running and fails
every request with the error. The web server refuses in every runtime mode,
including the e2e mode whose log sink is silent, so a value exported in
the shell also breaks the dev server the browser tests start. `bun run dev`
passes `AI_USAGE_LOG_DIR` through to the engine and the web server but not
`LOG_LEVEL` or `LOG_FORMAT` (turbo runs its dev tasks in strict environment
mode), so under it those two are neither honoured nor refused.

Operator settings:

| Name | What it changes | Default |
|---|---|---|
| `PORT` | Port of the web listener, always bound to `127.0.0.1` | `3000` (`5173` for `bun run dev`, `4176` for a demo of a Rust candidate) |
| `AI_USAGE_HOME` | Home directory whose harness histories are read and under which the store and engine state live | `HOME` |
| `AI_USAGE_DATABASE_PATH` | The usage store file | `.config/ai-usage/usage-store.sqlite` under the usage home |
| `AI_USAGE_ENGINE_STATE_DIR` | Engine state directory: rendezvous file, upload inbox and the working directory of the quota helpers | `.config/ai-usage/engine` under the usage home |
| `AI_USAGE_ROOT_DIR` | Config root: where `ai-usage.config.ts` is read and the root the engine identifies itself with | the installation (`bun run start`, the CLI and the MCP server) |
| `AI_USAGE_LOG_DIR` | Directory of the wide-event logs | `logs/` in the installation |
| `AI_USAGE_TEMP_ROOT` | Temporary root of the engine and its workers | `TMPDIR`, else the system temporary directory |
| `AI_USAGE_ENGINE_PORT` | Port of the engine control plane under `bun run start` | a free port chosen at start |
| `AI_USAGE_CLAUDE_EXECUTABLE` | The Claude Code CLI the engine probes and launches reviews with: an absolute path or a bare name | `claude` on the allow-listed `PATH` |
| `AI_USAGE_CODEX_EXECUTABLE` | The Codex CLI the engine probes and launches workers with | `codex` |
| `AI_USAGE_PERF` | `1` or `true` prints benchmark timings and opens the benchmark-only Session query counters route; unset, empty, `0` and `false` leave it off; any other value fails with `PerfFlagError` (the engine refuses to start, with `startupReason=perf-flag-invalid`; the production web server refuses to start; under `bun run dev` the web server keeps running and every request fails with it) | off |

Set by tooling; do not set by hand:

| Name | Who sets it |
|---|---|
| `AI_USAGE_ENGINE_INSTANCE_ID` | `bun run start`, a fresh id per start, which the engine echoes so the supervisor knows its own engine |
| `AI_USAGE_DELEGATION_DEPTH` | The engine, on every delegated or review worker; a process that has it never delegates |
| `AI_USAGE_SVELTEKIT_PHASE` | The web scripts (`dev`, `build`, `check`), to keep each phase's generated output apart |
| `AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES` | The dev Playwright configs; honoured only in E2E mode, and `bun run start` pins it to `0` |
| `VITE_AI_USAGE_DEMO`, `VITE_AI_USAGE_E2E` | The demo launcher and the dev Playwright configs select the synthetic modes; `bun run start` pins both to `0`. Only the [demo of a Rust candidate](#run-against-synthetic-data) is started with the first by hand |
| `AI_USAGE_WEB_ADAPTER_*` | Owned by `apps/web/start.mjs`; inherited values are deleted |
| `AI_USAGE_PRODUCTION_SMOKE`, `AI_USAGE_CODEX_FIXTURE_LOG` | The production smoke and the runtime I/O measurement |
| `AI_USAGE_PRODUCTION_E2E_*`, `AI_USAGE_*_E2E`, `AI_USAGE_*_RECORD`, `AI_USAGE_NATIVE_CODEX_*`, `AI_USAGE_CODEX_NATIVE_REFUSAL`, `AI_USAGE_PLAN073_SMOKE_DIR`, `AI_USAGE_WORK_CAPTURES_DIR`, `AI_USAGE_SESSION_BENCHMARK_OUTPUT` | The browser suites and their fixtures (`apps/web/playwright.*.config.ts`, `apps/web/e2e/`) |
| `AI_USAGE_STATIC_E2E_CANDIDATE` | Whoever runs the browser suite of the static pages: the candidate it opens |
| `AI_USAGE_STATIC_E2E_APPLICATION` | The same person: `TypeScript` opens the application in use in the place of the candidate |

## Implementation choices

Explain a surprising trade-off close to the code or in the relevant guide.
If a tempting alternative could bring back a serious problem, describe what
would make it safe to reconsider. Routine changes can use the PR description.

- The root [manifest](../package.json) pins Bun. Vite owns the adapter
  configuration. Keep development and production outputs isolated.
- Use typed Effect failures and per-execution observability. Keep lint
  exceptions local and removable. The [Biome config](../biome.json) owns the limits.
- Use Playwright and axe for browser regressions. Check keyboard access,
  focus and assistive technology support alongside visual changes.
- Compare the initial client bundle with the actual base. The [CI workflow](../.github/workflows/pr-checks.yml)
  defines the comparison policy and exceptions.
- Prefer Panda recipes and [preset scales](../packages/design-system/README.md#token-scales).
  Keep existing Work CSS scoped to its route and use theme aliases.
  Check contrast, motion preferences and navigation with and without the
  decorative scene. Geometry and palette belong with the rendering code.

A reliable check protects an observable outcome across implementations.
For instance, test that the client build excludes server code and that
changing a theme keeps text legible. Prefer an existing type, schema or
test over a new instruction. Use review for choices that require judgment.

## Checks

`bun run verify` is the broad local gate: check, lint, typecheck (with Effect
diagnostics), tests, build, client manifest and client bundle. The production
start and dev/build isolation checks (`test:web-production`,
`test:web-dev-build-isolation`) and the browser suites run in CI only. The
individual gates follow.

Formatting and static checks (Biome through the Ultracite preset), then autofix:

```sh
bun run check
bun run fix
```

Lint (import restrictions, package boundaries, public exports):

```sh
bun run lint
```

Typecheck:

```sh
bun run typecheck
```

The non-Svelte projects are type-checked by the native TypeScript 7 compiler,
installed as `@typescript/native`. The Svelte project stays on `svelte-check`
with TypeScript 6, which remains installed as `typescript`. Both packages
publish a `tsc` binary, so scripts select one explicitly:
`bun x --no-install --package @typescript/native tsc …`.

### Effect diagnostics

```sh
bun run check:effect
```

This check uses pinned `@effect/tsgo` 0.64.1 and its bundled TypeScript
7.0.2 compiler, separate from the `@typescript/native` compiler of the typecheck
gate. It does not patch `node_modules`, replace TypeScript 6, or change
the Biome or Svelte gates. `bun run typecheck` runs it as its last step, so it
is part of `verify` and CI; its compiler-fixture tests run via `bun test tools`.
The command uses Bun for its launcher
and never downloads a missing executable; run `bun install --frozen-lockfile`
first. It also runs in the repository's `nix develop` shell.

`tsconfig.effect.json` starts from production TypeScript in `effect-runtime`,
`local-machine`, `local-collectors`, and `usage-engine-runtime`. TypeScript follows
their imports, including other workspace source and shared testing helpers;
the exclusions avoid selecting test suites as entry points, not all transitive
imports. Svelte files are still checked by the existing Svelte gate.

The pilot retains the upstream correctness and anti-pattern diagnostics, with
explicit error-channel checks (`unsafeEffectTypeAssertion`,
`effectTryWithoutCatch`, `globalJsonInEffect`, and `returnEffectInGen`). General
style suggestions, API-stability notices, and broad generic-error preferences
are omitted. Three selected simplifications remain visible: `mapConstToAs`,
`provideMergeAllToArray`, and `effectSucceedWithUndefined`. Treat findings as
review candidates: JSON already protected by a domain error handler and
intentional scheduling choices may need no change.

Rules set to `error` fail the command. They are the rules that had no finding
when the check became a gate, so new code cannot add, for example, a floating
Effect. The rules that still had findings then (`effectSucceedWithUndefined`,
`effectTryWithoutCatch`, `globalJsonInEffect`, `unsafeEffectTypeAssertion`)
stay at `warning`: their findings are printed without failing the command, so
inspect the output even when it succeeds. To ratchet one of them, fix its
findings and set it to `error`. TypeScript errors, unknown rule names, invalid
compiler configuration, and tool failures also return a failing exit code. No
automatic fixes or diagnostic baseline are applied. The integration tests in
`tools/check-effect.test.ts` exercise the installed compiler, including this
distinction between warnings and failures. Recheck them and the rule policy
when upgrading either pinned version.

## Rust candidate

The [Rust workspace](architecture.md#rust-candidate) needs Rust 1.99.0 and a C
compiler for SQLite, zstd and TLS. `nix develop` provides both. Elsewhere rustup reads
`rust-toolchain.toml`. `bun run verify` needs neither: a machine without cargo can
still work on the application.

```sh
bun run verify:rust   # the two below
bun run check:rust    # crate boundaries, rustfmt, Clippy with warnings denied
bun run test:rust
```

The tests below run the TypeScript application or share a store with it, so they need its
dependencies. `bun run test:rust` leaves them out and CI runs them:

```sh
bun install --frozen-lockfile --ignore-scripts
cargo test --package ai-usage-store-writer --test typescript -- --include-ignored
cargo test --package ai-usage-store-writer --test rows_typescript -- --include-ignored
cargo test --package ai-usage-web --test compare -- --ignored
```

The second one does random operations on random stores in both languages, and
compares every table after each. A failure prints the `SEED` to set again, and
`STORES` asks for more than 20 stores. After a change to
`packages/usage-store/src/local-rows.ts`, also write the expected values again:

```sh
bun crates/ai-usage-store-writer/tests/typescript/rows.js golden
```

After a change to `packages/usage-store/src/peer-merge.ts`, or to what
`/api/manual-merge/upload` answers:

```sh
bun crates/ai-usage-store-writer/tests/typescript/merges.js golden
bun crates/ai-usage-web/tests/golden/merge-upload.js
cargo test --package ai-usage-engine --test live -- --ignored
```

After a change to `work-thread-branches.ts` there, or to what it uses of the other
`work-thread-*.ts`, write the cases of its rules again and compare random stores:

```sh
bun crates/ai-usage-store-writer/tests/typescript/branches.js golden
cargo test --package ai-usage-store-writer --test branches -- --include-ignored
```

The same goes for what the operator does to a task, after a change to
`work-thread-commands.ts` or `work-thread-combination.ts`:

```sh
bun crates/ai-usage-store-writer/tests/typescript/commands.js golden
cargo test --package ai-usage-store-writer --test commands -- --include-ignored
```

The same after a change to `work-thread-seeding.ts`, `work-thread-waits.ts`, `work-thread-combination.ts` or
`work-thread-rows.ts`, or to `work-thread-seeds.ts` of `report-core`, which give pull requests to tasks:

```sh
bun crates/ai-usage-store-writer/tests/typescript/pull-request-tasks.js golden
cargo test --package ai-usage-store-writer --test pull_request_tasks -- --include-ignored
```

And after a change to `jira-issue-source.ts` or `jira-sync.ts` of `usage-engine-runtime`, or to `work-fact-store.ts`,
`work-thread-waits.ts` or `work-thread-jira-intake.ts`, which say which tickets a run looks at, what is left for the next
one, and which tasks go on. The cases are what the TypeScript source does, and both the store and the source of the Rust
engine are held against them:

```sh
bun crates/ai-usage-store-writer/tests/typescript/jira-issues.js golden
cargo test --package ai-usage-store-writer --test jira_issues -- --include-ignored
cargo test --package ai-usage-engine --bin ai-usage-engine jira_issues -- --include-ignored
```

After a change to review attempts, reservations, delegation jobs or their tallies, refresh the fixed trace and
run the seeded comparison and the cross-process race with Bun. Set `SEED` to replay a particular run.

```sh
bun crates/ai-usage-store-writer/tests/typescript/reviews.js golden
cargo test --package ai-usage-store-writer --test reviews -- --include-ignored
```

After a change to `session-launch-edge-store.ts` there:

```sh
bun crates/ai-usage-store-writer/tests/golden/make-launches.js
cargo test --package ai-usage-store-writer --test launches -- --include-ignored
```

The one of `ai-usage-web` publishes synthetic stores, starts both web servers and asks
each the same questions about reports and Sessions. `SEED` makes other stores and
questions, `COUNT` more of them. The expected values that `test:rust` checks come from
`crates/ai-usage-web/tests/golden/sessions.js` and `report.js` there.

Tests may unwrap (`clippy.toml`). A function shared by the tests of a file in
`tests/` is not a test to Clippy, so such a file allows `unwrap_used` itself.
Format with `cargo fmt --all`. The pre-commit hook leaves Rust alone, because
`rustfmt` also rewrites the unstaged modules of a staged file.

Neither command starts the TypeScript application, since its packages may not be
installed. The tests that run both applications together run on request, in
throwaway directories: the engine protocol with either engine and client, the Rust
engine with the TypeScript command line, and the configuration files that both write
at once. They need `bun` and the installed packages. Run them when the protocol, the
lock or the text of these files changes on either side:

```sh
cargo test -p ai-usage-control --test live -- --ignored
cargo test -p ai-usage-engine --test live -- --ignored
cargo test -p ai-usage-config --test writing --test updating -- --ignored
```

The rules that turn a Session into a stored row and a report row exist in both
applications: prices, model names, projects, campaigns, digests. After a change
to one of them in `packages/report-core`, write the expected values again and
compare thousands of generated Sessions. A failure prints the seed to set again:

```sh
bun crates/ai-usage-domain/tests/golden/make-session-facts.js
cargo test -p ai-usage-domain --test session_facts -- --include-ignored
```

So do the rules that read the histories of Codex. After a change to them in
`packages/local-machine` or `packages/local-collectors`, collect generated
histories with both applications. `SEED` and `HOMES` choose which ones and how
many. A change to what `CodexSession` holds, or to how it is read, also needs
another `CACHE_VERSION` in `crates/ai-usage-sources/src/codex_sessions.rs`:

```sh
bun crates/ai-usage-sources/tests/golden/make-codex-sessions.js
cargo test -p ai-usage-sources --test codex_sessions -- --include-ignored
```

The Skills that a Session was offered, and the ones that its commands read
(`packages/local-machine/src/codex-skill-observation.ts`), are compared with it. A command that shows a rule about them
belongs in `codex-fixed-skills.js`. The commands that read files, and what their flags take, are the table in
`codex_sessions/skills/flags.rs`: a command with a flag that is not in it tells of no Skill.

The limits that the same rollouts hold are read apart from the Sessions, a little in each pass
(`packages/local-collectors/src/codex-quota-history.ts`). A form of a line, or of a file between two passes, belongs in
the fixed ones of `make-codex-limits.js`:

```sh
bun crates/ai-usage-sources/tests/golden/make-codex-limits.js
cargo test -p ai-usage-sources --test codex_limits -- --include-ignored
```

`opencode_sessions` does the same for homes with databases of OpenCode, and for the Skills that were used in them. A home
of your own belongs in `opencode-fixed-homes.js`. The engine keeps what it read of a database with its price here too, so
a change of what is read needs another `CACHE_VERSION` in `opencode_sessions.rs`:

```sh
bun crates/ai-usage-sources/tests/golden/make-opencode-homes.js
cargo test -p ai-usage-sources --test opencode_sessions -- --include-ignored
```

The transcripts of Claude Code have the same two commands. `SEED` and
`TRANSCRIPTS` choose the generated ones. A transcript that shows a rule of its
own belongs in `claude-fixed-transcripts.js`, which is always read:

```sh
bun crates/ai-usage-sources/tests/golden/make-claude-transcripts.js
cargo test -p ai-usage-sources --test claude_transcripts -- --include-ignored
```

`claude_sessions` does the same for whole homes, with `SEED` and `HOMES`. A home of your own belongs in
`claude-fixed-homes.js`:

```sh
bun crates/ai-usage-sources/tests/golden/make-claude-homes.js
cargo test -p ai-usage-sources --test claude_sessions -- --include-ignored
```

The engine keeps what it read of each transcript, with its price. After a change of what is read, or of the prices in
`ai-usage-domain`, raise `CACHE_VERSION` in `claude_sessions.rs`. A test fails until that is done for the prices.

The course of one Session is read from the same homes. `session_analysis` compares it for Claude Code, Codex and
OpenCode, with `SEED` and `HOMES`. The first command keeps the answers to the homes that each show a rule or a bound:

```sh
bun crates/ai-usage-sources/tests/golden/keep-session-analysis.js
cargo test -p ai-usage-sources --test session_analysis -- --include-ignored
```

What a page is told of that course has two more parts. `ai-usage-session-detail` holds a whole detail against the rules
of `packages/report-core/src/session-detail.ts`, and compares it with the report: a case for a rule belongs in
`rules.js`. `ai-usage-web` has the order of the checks and the words of `apps/web/src/server/session-detail.server.ts`:
an answer belongs in `session-detail.js`, which reads histories in a home that it makes. The last command asks both web
servers about the generated homes, where `SEED` and `COUNT` choose other ones:

```sh
bun crates/ai-usage-session-detail/tests/golden/rules.js
bun crates/ai-usage-web/tests/golden/session-detail.js
cargo test -p ai-usage-web --test compare it_tells_a_history -- --ignored
```

The registry of Claude Desktop is compared from its files to the rows of the store, over several looks at each.
`SEED` and `REGISTRIES` choose the random ones. A case for a rule belongs in `desktop-registry-cases.js`:

```sh
bun crates/ai-usage-engine/tests/golden/make-desktop-registries.js golden
cargo test -p ai-usage-engine --test desktop_registries -- --include-ignored
```

The Skills that the Sessions used are read with the transcripts, and `claude-fixed-skills.js` has the rules about them.
What the store keeps of them (`packages/usage-store/src/skill-observation-store.ts`) is compared after each of many
passes. `SEED` chooses other passes:

```sh
bun crates/ai-usage-store-writer/tests/golden/make-skills.js
cargo test -p ai-usage-store-writer --lib skills -- --include-ignored
```

What is said of them in the end is compared too, up to whether a Skill was ever used
(`packages/report-data/src/skill-observation-read.ts` and `apps/web/src/server/skill-observation-join.ts`). `SEED` and
`HOMES` choose other stores and other Skills on the disk:

```sh
bun crates/ai-usage-reports/tests/golden/make-skills.js
cargo test -p ai-usage-reports --test skills -- --include-ignored
```

So is what the store keeps of the questions that the Sessions of Codex asked
(`packages/usage-store/src/codex-work-store.ts`):

```sh
bun crates/ai-usage-store-writer/tests/golden/make-codex-work.js
cargo test -p ai-usage-store-writer --test codex_work -- --include-ignored
```

What the installed clients say of themselves (`packages/local-collectors/src/executor-observations.ts`), and whose
account Codex is signed in to right before a delegated job (`codex-app-server-client.ts`), is asked of stand-ins. What is
said of the clients is stored by both applications (`packages/usage-store/src/executor-observation-store.ts`).
`SEED` chooses other observations to store:

```sh
bun crates/ai-usage-sources/tests/golden/make-executors.js
bun crates/ai-usage-store-writer/tests/golden/make-executors.js
cargo test -p ai-usage-sources -p ai-usage-store-writer --test executors -- --include-ignored
```

How Claude and Codex are started for a review (`packages/local-collectors/src/claude-review-launcher.ts` and
`codex-review-launcher.ts`) and for a delegated task (`claude-review-worker.ts` and `codex-review-worker.ts`), and how each
of them is said to have ended, is recorded with stand-ins too:

```sh
bun crates/ai-usage-sources/tests/golden/make-reviews.js
bun crates/ai-usage-sources/tests/golden/make-workers.js
cargo test -p ai-usage-sources --lib reviews
```

What Git answers about a checkout (`packages/local-collectors/src/checkout-status.ts`) is read, and the looks are stored
(`packages/usage-store/src/work-fact-store.ts`). `SEED` chooses other answers and other looks:

```sh
bun crates/ai-usage-sources/tests/golden/make-checkout-answers.js
bun crates/ai-usage-store-writer/tests/golden/make-checkout-looks.js
cargo test -p ai-usage-sources --lib checkouts -- --include-ignored
cargo test -p ai-usage-store-writer --test checkouts -- --include-ignored
```

What GitHub answers about pull requests (`packages/local-collectors/src/github-pull-requests.ts` and
`github-pull-request-discovery.ts`) is read, the looks are stored (`packages/usage-store/src/work-fact-store.ts`), and the
pull requests that tasks, the report and Claude Desktop name are found again. `SEED` chooses other ones here too:

```sh
bun crates/ai-usage-sources/tests/golden/make-pull-request-answers.js
bun crates/ai-usage-store-writer/tests/golden/make-pull-request-stores.js
cargo test -p ai-usage-sources --lib pull_requests -- --include-ignored
cargo test -p ai-usage-store-writer --test pull_requests -- --include-ignored
```

The settings, the rules, the routes, the prompt and the result of a delegation come from `delegation-policy.ts`,
`delegation-request.ts`, `work-routing.ts`, `delegation-qualification.ts` and `delegation-result.ts` in
`packages/report-core/src`, and what a reading of the limits may say from `provider-status.ts` there. `SEED` chooses other
questions. The routes generator also writes `delegation-launches.json` with the decisions TypeScript makes
after reading back the cited qualification. The stored qualification cases start from the first qualification in
`delegation-routes.json`.
Regenerate the views after the routes. The generator asks `delegation-job.ts` for the JSON of each view and
summary and prints the cuts reached. The evidence counter stays at zero because that step runs only after every finding is gone.

```sh
bun crates/ai-usage-work/tests/golden/make-delegation-rules.js
bun crates/ai-usage-work/tests/golden/make-delegation-routes.js
bun crates/ai-usage-work/tests/golden/make-delegation-views.js
cargo test -p ai-usage-work --test delegation_rules --test delegation_routes -- --include-ignored
```

What `acli` answers about tickets is read as `packages/local-collectors/src/jira-issues.ts` and
`jira-issue-discovery.ts` read it:

```sh
bun crates/ai-usage-sources/tests/golden/make-jira-issue-answers.js
cargo test -p ai-usage-sources --lib jira_issues -- --include-ignored
```

The Skills, their targets and their projects (`packages/skills/src`) are read from random trees. `make.js <trees> <seed>`
chooses other ones. An edit of a `SKILL.md`, and the recovery of one that was cut off, make the same calls to the disk as
`skill-markdown-io.ts`, in the same order. `disturb.js` has the TypeScript code do both again and again. Each time something
happens at another call: it fails, the process dies before it, or somebody changes the files before it. The script writes
down the calls, the answer and the files that are left. The ignored tests kill an edit before each of its changes and have
both applications read what is left. They also let both applications wait for the lock of each other:

```sh
bun crates/ai-usage-skills/tests/golden/make.js
bun crates/ai-usage-skills/tests/golden/disturb.js
cargo test -p ai-usage-skills -- --include-ignored
```

What the pages are told of them, and what becomes of the files that a page changes (`apps/web/src/lib/server/rpc/skills.ts`),
is compared over a home, a library and projects made for it:

```sh
bun crates/ai-usage-web/tests/golden/skills.js
cargo test -p ai-usage-web --bin ai-usage-web skills
```

What needs the attention of the operator, and what is known of the work in a directory, are read from stores that the
TypeScript application wrote, and compared byte for byte with `packages/report-data/src/work-attention-read.ts` and
`work-context-read.ts`. `SEED` chooses other stores:

```sh
bun crates/ai-usage-work/tests/golden/make-attention.js
cargo test -p ai-usage-work --test attention -- --include-ignored
```

The MCP server answers the messages that `apps/mcp` answered, in homes made for them. `make-protocol.js` has the
conversation itself, and writes `src/tools.json`, the definitions of the tools. `make-engine.js` adds an engine that
answers from a script, and `make-reads.js` the stores that the TypeScript application wrote. `make-registration.js` has
the configurations of OpenCode and Codex, and those of a `.mcp.json`. A script stands in for Codex, and no client of
this machine is touched. The reads use the synthetic work of `ai-usage-work`, so regenerate them after its files:

```sh
bun crates/ai-usage-mcp/tests/golden/make-protocol.js
bun crates/ai-usage-mcp/tests/golden/make-engine.js
bun crates/ai-usage-mcp/tests/golden/make-reads.js
bun crates/ai-usage-mcp/tests/golden/make-registration.js
cargo test -p ai-usage-mcp
```

And the sentences that the state of a source says of a warning, from
`packages/usage-engine-runtime/src/source-warnings.ts`:

```sh
bun crates/ai-usage-engine/tests/golden/make-source-warnings.js
cargo test -p ai-usage-engine --bin ai-usage-engine warnings
```

Whether a review of a Session may begin, and what is said when it may not, from
`packages/report-core/src/work-attempts.ts`. The ignored test asks the engines of both languages for the same reviews and
compares what they answer, keep and say:

```sh
bun crates/ai-usage-engine/tests/golden/make-review-decisions.js
cargo test -p ai-usage-engine --bin ai-usage-engine reviews
cargo test -p ai-usage-engine --test live reviews -- --include-ignored
```

What the engine answers, keeps and says when somebody judges a delegated job or saves the rules of delegation. The service of
`packages/usage-engine-runtime/src/delegation.ts` carries out the same commands on a synthetic file and store:

```sh
bun crates/ai-usage-engine/tests/golden/make-delegation-settings.js
cargo test -p ai-usage-engine --bin ai-usage-engine delegations
cargo test -p ai-usage-engine --test delegations
```

The same service says what happens to a delegated job from the qualification of its request to its end, also when it is
cancelled, when the engine ends and when an engine before it died, and which route it recommends for the review of a
Session. Each scene has a checkout and a store of its own, and scripts stand in for both clients. The ignored test hands
the same work out with the engines of both languages, and kills them on the way:

```sh
bun crates/ai-usage-engine/tests/golden/make-delegation-jobs.js
cargo test -p ai-usage-engine --bin ai-usage-engine delegations
cargo test -p ai-usage-engine --test delegations
cargo test -p ai-usage-engine --test live delegations -- --include-ignored
```

Build the candidate into a directory of its own, always in release mode:

```sh
bun run build:rust --out /absolute/directory
bun run build:rust --out /absolute/directory --verification
```

The candidate holds the programs in `bin`, the pages of the application in `web`
and those of the demo in `web-demo`, where `bin/ai-usage-web` looks for them. The build of the pages needs the
dependencies of the repository (`bun install`).

`candidate.json` says what was built. Its `commit` is null when the checkout had
uncommitted changes. The output directory must be new or empty: an earlier
candidate is not replaced. `--verification` adds the stated clock, the
interruption points and the seams of the
[verification harness](verification-harness.md). It compiles in
`target/verification`, so neither build invalidates the other.

`ai-usage-engine` has the modes of the TypeScript engine: `serve`, `once`, `check`
and `backup`. It carries out every command of the contract.

Why a command, a publication or a run of a source failed is in the
[log of events](architecture.md#reading-the-logs), as with the TypeScript engine.
The same holds for the operations of `ai-usage-web`. It writes
`Operation <name> failed: <cause>` on standard error only for a failure that the
operation does not declare, which is a defect, for tasks that no page can show,
whose answer refers to that line, and for a change of a task that nobody recorded:
neither the answer nor the event says why.

These lines on standard error are only of this engine:

| Line on standard error | What happened |
| --- | --- |
| `usage-engine sourceFailure=<source> reason=<word>` | A defect of the engine ended a run of any source, or the look for its input: the word ends in `panicked`. |
| `usage-engine commandFailure=<command> reason=panicked`, `usage-engine publicationFailure=panicked` | A defect of the engine ended a command, or a publication. |
| `usage-engine publicationFailure=invalid-input detail=<text>` | The store has more Sessions than a report may. The text says how many. |

When the quota of a provider is old, the state of its source on `/sources` says whether the provider gave an
answer that can be used. Readings that were due while the machine slept, or while no engine ran, are not repeated.
One reading follows soon after.

`crates/parity.json` lists the scenarios of the harness the candidate claims to
pass. CI compares the candidate with the reference on each of them. CI also
refuses a change that withdraws a claim, judged by the checker of the reviewed
revision. A change limited to the Rust workspace runs only the Rust jobs.

Renaming a claimed scenario takes several pull requests, because the harness and
the candidate may not change together. The one that adds the new name to the
harness keeps the old one until the claim has moved. The pull request that moves
the claim fails Rust Parity, since it withdraws the old name: whoever merges it
decides that. The old name can leave the harness afterwards.

## Tests

Run unit/integration tests:

```sh
bun run test
```

Run the deterministic browser suites (after `bun x playwright install chromium` once):

```sh
bun run test:e2e
bun run test:e2e-pagination
bun run test:e2e-demo
```

After a production build, exercise the supervised loopback lifecycle and the
direct revision-keyed SQLite query path:

```sh
bun run test:web-production
bun run test:web-dev-build-isolation
bun run test:e2e-production
bun run --cwd apps/web benchmark:session-scroll
```

The scripts of `apps/web` read the generated API client. The commands at the root
make it first; before one of those scripts by hand in a new checkout, run
`bun run --cwd packages/api-client build`.

Open the static pages of a production candidate, served by its Rust web server
over a synthetic store. A part of the suite starts an engine on a machine of its
own, once the Rust one of the candidate and once the TypeScript one of the
checkout, with a script in the place of each client. Beside each engine, a review
is also delegated through the command line and the MCP server of the candidate.
The suites of `test:e2e-demo` hold for the demo of the candidate and run here too:

```sh
AI_USAGE_STATIC_E2E_CANDIDATE=/absolute/directory bun run --cwd apps/web test:e2e-static
```

The scenarios about the Overview, the Observatory, campaigns, the histories of Sessions,
tasks, reviews, the names that a person gives, the machines, the Skills and what the
server refuses hold for the application in use too. After `bun run build`, this opens
them there. It tells whether an expectation is the application's or only that of its
port:

```sh
AI_USAGE_STATIC_E2E_APPLICATION=TypeScript AI_USAGE_STATIC_E2E_CANDIDATE=/absolute/directory \
  bun run --cwd apps/web test:e2e-static \
  campaigns names observatory overview refused review sync e2e/session e2e/skills e2e/work
```

After the build, verify that server-only capabilities stay out of the emitted
browser closure:

```sh
bun run test:web-client-manifest
```

The ordinary suite includes request-policy coverage, axe accessibility checks,
and focused visual snapshots. The demo-isolation suite proves the synthetic
runtime cannot reach local data or control capabilities. The production suite
exercises exact-revision oRPC procedures, verifies explicit secret sentinels stay
out of initial SSR HTML, and runs the 5,000-session scroll proof. Useful bounded
report data is intentionally allowed in the initial payload.

### Optional mutation testing

Mutation-test one package:

```sh
bun run test:mutation packages/report-core --mutate src/work-thread-seeds.ts
```

Stryker (pinned `@stryker-mutator/core` with the `@hughescr/stryker-bun-runner`
test runner) changes the code under `--mutate` and reports each change that no
test detects. The shared `stryker.config.json` runs the package's `src` tests
with per-test coverage, so each mutant runs only the tests that reach it.
Without `--mutate`, Stryker mutates the whole package `src`, which is slow for
the large packages; target the files you changed. Other Stryker options follow
the package directory, for example `--incremental` to reuse earlier results.
The HTML report is written to `<package-dir>/reports/mutation/mutation.html`.
Mutation testing is advisory and is not part of `verify`.

Stryker copies the package into a sandbox under `<package-dir>/.stryker-tmp/`,
two directories deeper than the package itself, so any test that resolves a path
above its package relative to its own file (`import.meta.dir` or
`import.meta.url` followed by `..`) fails the initial run. That holds today for
`apps/web` (the SSR tests that locate the repository root), `apps/cli` (`src/main.integration.test.ts`, which
spawns the usage-engine entry point), `apps/usage-engine`
(`src/process-child.test.ts` and `src/process-child-stores.test.ts`),
`apps/mcp` (`src/main.test.ts`, which checks the installation root) and
`packages/design-system` (the `src/svelte/controls` and `src/svelte/overlays`
tests). For such a package, add `--inPlace`, which mutates the checkout itself
and restores it when Stryker exits normally: run it only in a worktree that no
other session uses. The repository scanners behind `bun run lint` skip
`.stryker-tmp/`, so a sandbox that is present or left behind does not fail
them. `apps/web` also needs the preparation its `test` script
runs first (`bun --filter @ai-usage/design-system build` and
`bun run --cwd apps/web dev:prepare`). Stryker stops when a test already fails
without mutation; restrict the run with `--testFiles <test-file>` to the tests
that cover the mutated files.

`cleanTempDir: "always"` in `stryker.config.json` removes the sandbox when a
run ends, including one that ends with an error, but not when a signal stops
Stryker: Ctrl-C, `SIGTERM` (as from a wrapper timeout) or `SIGKILL` leave
`<package-dir>/.stryker-tmp/` behind. With `--inPlace`, a `SIGKILL` or a second
Ctrl-C (Stryker prints "Forced exit") also skips the restore and leaves mutated
sources in the checkout, with the originals under
`<package-dir>/.stryker-tmp/backup-*`. After such a stop, run `git status`;
restore any modified source from that backup, or with
`git checkout -- <package-dir>/src` when the files had no uncommitted edits,
then remove `<package-dir>/.stryker-tmp`.
