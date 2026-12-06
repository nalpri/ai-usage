# ADR 0105: Report the client first load against the base, trip only on a jump

- **Status**: Accepted
- **Date**: 2026-12-06
- **Supersedes**: these clauses of
  [ADR 0020](0020-bundle-ceiling-and-drift-guard.md), and no others:
  - both bullets of "Decision" (the round ceiling and the 2 % drift guard
    against the last recorded measurement);
  - "Growth stays deliberate: it moves one number, and the reasoning lives in
    the commit that moves it.";
  - the 2026-10-24 amendment (the ceiling and its headroom expectation);
  - the 2026-11-08 amendment (the 315,000 B ceiling);
  - the consequence "The drift baseline updates only alongside the change that
    moves it."
- **Preserves** from ADR 0020: no per-feature byte ledger; bundle weight is
  reduced through configuration fixes or different primitives, never through
  per-component `import()` splitting of the design system; the structural
  bundle tests read the CI build output instead of producing a second build.

## Context

ADR 0020 guarded the report's first load (the gzip "initial closure": the
SvelteKit client runtime, the app entry and the report route's layouts and
page nodes, gzipped per asset and summed) with two numbers edited by hand: a
ceiling and a recorded measurement with a 2 % band. Across the eighteen commits
that touched the guard between 2026-08-23 and 2026-11-22:

- the recorded measurement moved 11 times and the ceiling was raised twice
  (+5,000 B and +10,000 B);
- the band was exceeded 3 times, and each time the answer was to re-record it.
  It never identified the eager dynamic import it was written to catch;
- the ceiling was exceeded 4 times: twice the answer was to raise it, twice a
  real reduction (about 11.4 KB in total). Both reductions undid weight that
  had built up over several commits, not one jump.

From 2026-10-24 the recording sat under the ceiling by less than the headroom
ADR 0020 itself required, so every change that grew the closure turned into a
ceiling debate, and the next one would have been the browser-side Effect
Schema work of plan 148.

## Decision

- **Measure the change against its own base, in CI.** A `Report First Load`
  job builds the change and its base and measures both with the change's
  `apps/web/bundle/closure-delta.ts`, which uses
  `apps/web/bundle/initial-closure.ts`, the one walk of the closure (the same
  algorithm as before: gzip level 9 per asset, summed). It writes to the job
  summary the gzip, brotli, raw and asset totals of both builds, the delta, and
  the ten chunk groups that changed most. A chunk group is the manifest key or
  stylesheet path with its content hash removed, or Rollup's chunk name for a
  shared chunk whose key is only a hash.
- **The base depends on the event.** A pull request is checked out as its
  merge commit, so its base is the parent, the base branch tip; a manual run
  also uses the parent. A push to `main` uses the previous tip of `main`,
  because one push can carry several commits. When that tip cannot serve
  (first push, not fetched, or not an ancestor after a force push), the base
  falls back to the parent and the summary says why. Any other event is
  refused (see "No silent fallback"). The same base starts the commit-message
  range below.
- **One tripwire, fixed by policy.** The tripwire is a growth of the closure
  by more than **10,000 B gzip** against the base. A line
  `Bundle-Growth: <reason>` in a commit message of `<base>..HEAD` accepts it
  (what counts as such a line: "No silent fallback"), and the summary prints
  the reason. The line counts anywhere in a message,
  not only as a trailer, because a GitHub squash message concatenates the
  bodies of the pull request's commits. 10,000 B sits above the largest
  legitimate single-commit growth on record (+8,739 B) and below a route node
  or one of the larger lazy chunks going eager. The number never follows the
  measurement; it changes only through an amendment of this record.
- **No silent fallback.** This is the complete rule for when the job fails;
  every other sentence of this record that mentions a failure of the job
  points here. An unmeasured build is never read as zero. An accepting line
  is a line of a commit message in `<base>..HEAD` that starts with
  `Bundle-Growth:`, then exactly one space, then a reason that is not empty.
  A bare `Bundle-Growth:`, one followed only by whitespace, or one whose
  reason follows two spaces or a tab accepts nothing.
  - The head does not install or build: the job fails at its install or
    build step. No line accepts it.
  - The event is not `pull_request`, `push` or `workflow_dispatch`: the base
    chooser exits 2 and the job fails at that step. No line accepts it. The
    workflow's current triggers are exactly these three, so this guards a
    future trigger.
  - The base does not check out, install or build: the job fails at the base
    build step, before any measurement. No line accepts it.
  - The head builds but cannot be measured (a missing manifest or asset): the
    measurement throws and the job fails without writing a summary. No line
    accepts it.
  - The base builds but cannot be measured: the summary says "base not
    measured", with the reason, and reports no delta. The job fails unless an
    accepting line is present (a framework upgrade that moves the build
    manifests, for example).
  - The tripwire is crossed: the summary says "tripped" and the job fails
    unless an accepting line is present, in which case it says "accepted".
  - `closure-delta.ts` is invoked wrongly (a missing or empty `--head` or
    `--base`, an unknown flag, a chooser boolean other than `true` or
    `false`): it exits 2 without a summary and the job fails at that step.
    The Compare step fails the same way when `git log` cannot list
    `<base>..HEAD`, or when the commit messages cannot be read or the
    summary cannot be written. No line accepts any of these. The workflow
    as written passes valid arguments, so this guards a future edit of it.
  - In every case not listed above, the job passes and the summary reports
    the delta, a shrinking one included.
- **No first-load size remains in the tests.** The gzip ceiling and the
  recorded measurement are deleted. `apps/web/bundle/client-bundle.test.ts`
  keeps its structural assertions (resolved Panda tokens, breakpoints, the
  token and keyframe set, compiled-out e2e fixtures) and one absolute size:
  a coarse 720,000 B raw limit, applied separately to each report layout
  entry and to the report page entry.
  `bun run --cwd apps/web bundle:closure` prints the first load of a local
  build.

## Consequences

- Creep is visible in the summary of every change that reaches the browser
  scope, and no failing check bounds the first load any more (only the coarse
  raw limit on each report layout and page entry, a few assets of it,
  remains). Slow accumulation, which is
  what both historical reductions undid, and small lazy chunks (4–5 KB) going
  eager are no longer caught by a check; someone has to read the summary.
- A push to `main` is measured against that push's own previous tip, not
  against the last tip a run checked. GitHub keeps at most one pending run per
  concurrency group and cancels an older pending run when a newer one queues,
  so when several pushes land while a run is in progress, the range of a
  replaced push is never measured and its `Bundle-Growth:` lines are never
  read. A change that went through a pull request was still measured there; a
  local fast-forward pushed in such a burst is not. A job-level concurrency
  group would not close this, because it applies the same pending rule.
- No number has to be moved by hand when the closure grows legitimately.
- Plan 148's browser-side phases report their cost like any other change.
  The delta job fails them as "No silent fallback" states; a phase that
  crosses the tripwire carries a `Bundle-Growth:` line with its measured
  cost. The raw limit on each report layout and page entry can also fail
  them, in `verify`, and no line accepts that.
- The delta needs a base build, so it stays a CI job. `bun run verify` runs
  `test:web-bundle`, which no longer holds the aggregate gzip ceiling or the
  recorded measurement, but keeps the coarse 720,000 B raw limit on each
  report layout and page entry: that limit can still fail `verify`.

## Evidence

- [Delta and comparison base](../../apps/web/bundle/closure-delta.ts)
- [Closure measurement](../../apps/web/bundle/initial-closure.ts)
- [Structural bundle tests](../../apps/web/bundle/client-bundle.test.ts)
- [CI workflow](../../.github/workflows/pr-checks.yml)
- [Plan 147](../../plans/147-client-bundle-guard-without-a-hand-moved-ceiling.md)
