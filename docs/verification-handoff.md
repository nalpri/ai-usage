# Handoff of the verification harness

Plan 163 builds a harness before it ports anything. This is the state in which
packets H0 to H6 and H8 leave it: what is proven, what was measured, what is missing
and what has to be decided before the first line of the port. How the harness
works is in [Verification harness](verification-harness.md).

No product code was changed. Every run so far compares the reference with itself,
with the reference made wrong on purpose, or with a stand-in for a candidate that
is made of the reference.

## Reference and verifier

| | |
| --- | --- |
| Reference | `422c15c5c201c2aa6e19e08578ab3046aaf4649e`, the merge of pull request [#250](https://github.com/nalpri/ai-usage/pull/250) |
| Runtime | Bun 1.4.4 on Linux x64 |
| Verifier | `tools/verification` at the revision that contains this file. `bun run verification status` says whether its receipts still hold |

`main` may move on. The reference does not follow it.

## Reproduce

From a fresh clone with its full history, in the `nix develop` shell or with
`AI_USAGE_VERIFICATION_BUN` naming a Bun 1.4.4 binary:

```sh
bun install --frozen-lockfile
bun run verification verify                        # every packet; exits 0
bun run verification status                        # all eight packets passed
bun run verification control                       # the deliberate faults
bun run verification control writer-loses-last-confirmation   # one of them; exits 1
```

The first run rebuilds the reference and its web application and takes a few
minutes more. To see a resume, stop `verify` in the middle and start the same
command again. To see a refusal of stale evidence, change a file of the verifier
and run `status`.

A measurement needs a quiet machine and about half an hour:
`bun run verification measure`. It overwrites `measure/baseline.json`.

## What is proven

| Packet | What it adds | Checks |
| --- | --- | ---: |
| H0 | The pinned reference, rebuilt from Git, and the closed list of what it exposes | 5 |
| H1 | A sandbox without network, operator data or installed providers | 10 |
| H2 | Replays of the real processes, in seven scenarios, two of them from H4 | 10 |
| H3 | A comparison with named tolerances | 7 |
| H4 | The join of every operation to the cases that show it, and two store scenarios | 6 |
| H5 | Measurements, the quota schedule and provisional budgets | 8 |
| H6 | Resuming, refusal of stale evidence and protected expectations | 3 |
| H8 | A candidate made of native programs, judged by the same scenarios | 7 |

The receipts are in
[`register/receipts`](../tools/verification/register/receipts).

### Cases

7 scenarios hold 69 cases, and one more that only a port is held to. Four of them are the same in every scenario: each process
ends as expected, none is left running, only the expected files change and the store stays sound.

| Scenario | Its own cases |
| --- | --- |
| `quota.window-coverage` | `import`, `stored-rows`, `replayed-keys`, `history`, `complete-history`, `graph`, `feed-at-fifteen-minutes`, `feed-one-millisecond-later`, `stored-read-effects` |
| `quota.two-accounts` | `stored-rows`, `history`, `feed` |
| `quota.provider-poll` | `conversation`, `stored-observation`, `feed`, `stored-read-effects`, and for a port `reading-publishes-no-report` |
| `report.pinned-revision` | `first-revision`, `next-page`, `after-a-newer-revision`, `page-identity`, `unknown-revision`, `expired-revision`, `read-effects` |
| `engine.command-refusal` | `engine-answers`, `web-answers`, `process-answers`, `store-while-serving`, `effects-while-serving`, `process-effects`, `accepted-controls` |
| `store.interrupted-write` | `killed-while-writing`, `nothing-half-imported`, `nothing-pretended-after-restart`, `imported-after-restart`, `imported-once`, `previous-revision-stays`, `published-after-restart` |
| `store.missing` | `commands`, `pages`, `effects`, `no-store-made` |

### Accepted controls

What must not be reported as a difference is not: the reference twice, the
reference at other directories and ports, a store rewritten without a change of
content, and JSON whose keys change order.

### Rejected controls

Each fault below is rejected by exactly the detectors named for it, and by no
other.

| Scenario | Faults |
| --- | --- |
| `quota.window-coverage` | `answer-loses-last-confirmation`, `writer-loses-last-confirmation`, `writer-keeps-a-row-for-an-hour`, `replayed-key-counts-as-new`, `feed-stale-one-millisecond-early`, `stored-read-writes-a-row`, `stored-read-contacts-the-engine` |
| `quota.two-accounts` | `writer-merges-two-accounts`, `reader-folds-the-log-into-the-store` |
| `quota.provider-poll` | `poll-stores-another-instant-until-the-next`, `unknown-credits-become-zero` |
| `report.pinned-revision` | `repeated-call-counts-twice`, `tokens-without-a-price-are-dropped`, `unknown-price-reads-as-free`, `pages-read-from-the-newest-revision`, `pages-named-after-another-revision`, `filter-is-ignored`, `unknown-revision-gets-the-current-one` |
| `engine.command-refusal` | `unknown-property-is-ignored`, `engine-lets-its-answers-be-kept`, `engine-is-found-under-another-name`, `refused-command-leaves-a-process`, `refusal-reports-success`, `refused-request-leaves-a-file`, `refused-command-is-stored` |
| `store.interrupted-write` | `cursor-advances-before-its-events-are-stored`, `publication-is-visible-before-it-ends`, `publication-is-over-when-it-is-killed`, `publication-names-a-revision-before-its-rows` |
| `store.missing` | `reader-makes-the-store-it-does-not-find`, `reader-leaves-a-file-behind`, `reader-leaves-a-log-beside-no-store` |

Seven faults that only a candidate can have are put into the stand-in:
`answers-without-a-security-header`, `refuses-under-another-name`,
`keeps-the-envelope-of-the-reference`, `replaces-the-address-of-an-engine`,
`publishes-a-report-for-each-quota-reading`, `is-built-without-an-interruption-point`
and `draws-one-reading-less`. Four more make it unfit to compare: answers that no
scenario can read, a command that never does the same twice, a page server that
never listens and a command that destroys the store.

Beside these, challenges cover an altered source, an altered web build, a
dependency out of place, forbidden paths, tools and network requests, processes
that outlive their run, private text in evidence, gaps in the coverage register,
stale proofs, unlawful approvals, skipped polls, an undeclared sleep, a heavy
child, a heavy process that outlives the one that started it, refused work, work
left undone, a needless publication, failed instruments, an unsound baseline, a
second run on one register, altered notes and receipts, and an expectation
weakened by the change it judges.

## What was measured

20 cores (x64), 31 GiB of memory, Linux 6.18.68, bun 1.4.4. Five runs of each workload, one at a time, except
the resident one, which mostly waits. The host's file cache was neither cleared nor warmed.

Median, lowest and highest of five runs. Memory and files in MiB.

| Workload, phase | Peak of the engine | Peak of the group | Resident at the end | Processor | Duration | Written | Publications |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `incremental`, cold start | 734 (729–756) | 734 (731–757) | 477 (383–534) | 8.0 s (7.9 s–8.0 s) | 6.6 s (6.5 s–6.7 s) | 304 | 1 |
| `incremental`, unchanged pass | 729 (609–747) | 730 (609–749) | 555 (436–585) | 740 ms (710 ms–820 ms) | 620 ms (610 ms–630 ms) | 0.0 | 0 |
| `incremental`, small append | 811 (801–822) | 811 (803–822) | 524 (439–533) | 3.6 s (3.6 s–3.7 s) | 3.3 s (3.3 s–3.4 s) | 206 (205–206) | 1 |
| `incremental`, rewritten history | 1136 (877–1203) | 1136 (879–1203) | 818 (642–940) | 3.8 s (3.7 s–3.9 s) | 3.5 s (3.4 s–3.5 s) | 207 | 1 |
| `incremental`, quota tick | 1002 (824–1178) | 1004 (825–1178) | 737 (545–876) | 3.1 s (3.0 s–3.3 s) | 3.0 s (3.0 s–3.1 s) | 218 (213–221) | 1 |
| `publication-16000`, cold start | 673 (668–702) | 675 (670–704) | 515 (445–564) | 5.5 s (5.5 s–5.6 s) | 4.1 s (4.1 s–4.2 s) | 256 | 1 |
| `publication-16000`, quiet for 5 s | 512 (442–562) | 512 (442–562) | 315 (160–342) | 100 ms (90 ms–230 ms) | 5.1 s (5.1 s–5.2 s) | 0.0 | 0 |
| `publication-16000`, unchanged reopen | 688 (686–700) | 690 (686–702) | 500 (417–536) | 6.4 s | 5.1 s (5.1 s–5.2 s) | 162 | 1 |
| `publication-50000`, cold start | 1597 (1503–1606) | 1598 (1505–1608) | 1353 (1288–1365) | 13.4 s (13.1 s–13.4 s) | 11.1 s (11.0 s–11.2 s) | 784 | 1 |
| `publication-50000`, quiet for 5 s | 1353 (1285–1372) | 1355 (1285–1373) | 766 (225–856) | 450 ms (310 ms–540 ms) | 5.1 s | 0.0 | 0 |
| `publication-50000`, unchanged reopen | 1573 (1563–1583) | 1575 (1565–1584) | 1374 (1354–1396) | 17.0 s (17.0 s–17.2 s) | 14.4 s (14.4 s–14.7 s) | 504 | 1 |
| `publication-160000` | the reference fails | | | | | | |
| `quota-only`, start | 194 (190–197) | 196 (192–198) | 163 (159–168) | 1.7 s (1.5 s–1.8 s) | 1.3 s (1.3 s–1.4 s) | 26 | 1 |
| `quota-only`, 50 quota writes and reads | 351 (305–362) | 360 (317–382) | 248 (217–261) | 14.1 s (13.9 s–14.2 s) | 20.4 s (20.0 s–20.6 s) | 724 (721–727) | 50 |
| `quota-only`, 50 more while Sessions change | 363 (331–390) | 384 (344–409) | 255 (226–276) | 27.6 s (27.4 s–27.6 s) | 38.0 s (37.8 s–38.1 s) | 1548 (1546–1552) | 100 |
| `responsiveness`, start | 743 (661–758) | 743 (663–758) | 419 (417–454) | 8.0 s (7.8 s–8.1 s) | 6.6 s (6.5 s–6.7 s) | 304 | 1 |
| `responsiveness`, nothing to do | 408 (406–412) | 410 (408–412) | 173 (171–320) | 440 ms (430 ms–490 ms) | 3.1 s (3.1 s–3.2 s) | 0.0 | 0 |
| `responsiveness`, while it publishes | 659 (649–907) | 661 (651–907) | 479 (464–646) | 3.1 s (3.0 s–3.2 s) | 2.9 s (2.9 s–3.0 s) | 179 (179–268) | 1 |
| `surfaces`, page server until its first answer | 98 (97–99) | 98 (97–99) | 98 (97–99) | 340 ms (290 ms–410 ms) | 200 ms (180 ms–210 ms) | 2.4 | — |
| `surfaces`, command line report | 489 (486–503) | 489 (486–503) | 389 (364–451) | 1.1 s (1.0 s–1.1 s) | 600 ms (590 ms–600 ms) | 0.3 | — |
| `resident`, reopened | 983 (957–1026) | 985 (958–1027) | 762 (688–844) | 9.9 s (9.9 s–10.0 s) | 7.8 s (7.7 s–7.8 s) | 179 | 1 |
| `resident`, idle for 1 s | 762 (686–843) | 762 (686–843) | 411 (180–419) | 90 ms (60 ms–110 ms) | 1.1 s | 0.0 | 0 |
| `resident`, idle for 15 s | 411 (179–419) | 411 (180–419) | 177 (177–181) | 230 ms (170 ms–230 ms) | 14.1 s | 0.0 | 0 |
| `resident`, idle for 60 s | 438 (436–444) | 438 (436–444) | 178 (178–181) | 960 ms (950 ms–990 ms) | 45.1 s | 0.0 | 0 |
| `resident`, idle for 300 s | 860 (855–864) | 860 (855–864) | 690 (686–707) | 7.8 s (7.7 s–7.9 s) | 242.5 s (242.5 s–242.6 s) | 258 (255–258) | 1 |
| `resident`, the minute after | 689 (685–706) | 690 (685–707) | 202 (200–317) | 1.2 s (1.1 s–1.3 s) | 60.1 s | 0.0 | 0 |

### Against the budgets of plan 163

They are provisional, and the reference is expected to miss them.

| Limit | Workload, phase | At most | The reference | |
| --- | --- | ---: | ---: | --- |
| `residentPeakBytes` | `publication-16000`, cold start | 200 MiB | 702 MiB | missed |
| `residentPeakBytes` | `publication-160000`, cold start | 200 MiB | — | cannot be measured |
| `publications` | `quota-only`, 50 quota writes and reads | 0 | 50 | missed |
| `quotaPublications` | `quota-only`, 50 more while Sessions change | 0 | 50 | missed |
| `residentPeakBytes` | `incremental`, quota tick | 100 MiB | 1178 MiB | missed |
| `residentBytes` | `resident`, idle for 1 s | 30 MiB | 419 MiB | missed |
| `residentBytes` | `resident`, idle for 15 s | 30 MiB | 181 MiB | missed |
| `residentBytes` | `resident`, idle for 300 s | 30 MiB | 707 MiB | missed |
| `residentBytes` | `resident`, idle for 60 s | 30 MiB | 181 MiB | missed |
| `residentPeakBytes` | `resident`, the minute after | 30 MiB | 706 MiB | missed |
| `residentPeakBytes` | `incremental`, rewritten history | 100 MiB | 1203 MiB | missed |
| `residentPeakBytes` | `incremental`, small append | 100 MiB | 822 MiB | missed |
| `residentPeakBytes` | `incremental`, unchanged pass | 100 MiB | 747 MiB | missed |

### Budgets proposed for the rest

Plan 163 asks H5 to calibrate limits for the whole group of processes, processor
time, files and responsiveness. These are proposals. They are in
[`budgets.json`](../tools/verification/measure/budgets.json) with the source
`measured`, and freezing them is the operator's decision.

| Limit | Workload, phase | At most | The reference | |
| --- | --- | ---: | ---: | --- |
| `residentPeakBytes` | `surfaces`, command line report | 100 MiB | 503 MiB | missed |
| `engineAnswerMaxMs` | `responsiveness`, while it publishes | 250 ms | 2.7 s | missed |
| `firstAnswerMs` | `publication-16000`, unchanged reopen | 1.0 s | 2.6 s | missed |
| `pageAnswerMaxMs` | `responsiveness`, while it publishes | 50 ms | 31 ms | met |
| `residentPeakBytes` | `surfaces`, page server until its first answer | 100 MiB | 99 MiB | met |
| `groupResidentPeakBytes` | `publication-16000`, cold start | 232 MiB | 704 MiB | missed |
| `cpuMs` | `publication-16000`, cold start | 5.7 s | 5.6 s | met |
| `unexplainedPublications` | `quota-only`, 50 more while Sessions change | 0 | 0 | met |
| `groupResidentPeakBytes` | `incremental`, quota tick | 132 MiB | 1178 MiB | missed |
| `cpuMs` | `incremental`, quota tick | 500 ms | 3.3 s | missed |
| `writtenBytes` | `incremental`, quota tick | 1.0 MiB | 221 MiB | missed |
| `walPeakBytes` | `incremental`, small append | 96 MiB | 90 MiB | met |
| `writtenBytes` | `incremental`, small append | 210 MiB | 206 MiB | met |
| `cpuMs` | `incremental`, unchanged pass | 850 ms | 820 ms | met |

### Left alone at its real cadence

The reference ran untouched on a small history of 20 Sessions, with a quota that
never changed. No poll was absent, early or late.

| Duration | Polls of the quota | Reports published | Longest interval | Resident memory, first, highest and last |
| ---: | ---: | ---: | ---: | ---: |
| 2 hours | 25 | 24 | 300.2 s | 111, 139 and 134 MiB |
| 1 hour | 12 | 11 | 300.1 s | 111, 127 and 127 MiB |

The two-hour run was judged before two rules were added: that a poll ends with
success, and that it matches a request which the provider received. The one-hour
run was judged by them as well.

### Two findings about the reference

- **A quota reading always publishes the whole report**, even when it says
  nothing new. Fifty readings make fifty publications.
- **More than 50,000 Sessions are never published.** 50,000 are. With 50,001 the
  publication fails, is tried again for ever, and readers keep the previous
  report. The limit is `MAX_PORTABLE_USAGE_ROWS`, checked in
  `served-report-store.ts` when a revision is written. The budget at 160,000
  Sessions can therefore bind a port but not be compared with the reference.

## What is missing

The register of coverage lists 188 aspects that a case
shows and 541 that none shows yet, by the packet that owes them:

| Packet | Shown | Pending |
| --- | ---: | ---: |
| B3 | 136 | 46 |
| B4 | 4 | 17 |
| C1 | 0 | 53 |
| C2 | 6 | 82 |
| C3 | 1 | 140 |
| C4 | 0 | 44 |
| C5 | 0 | 102 |
| I | 0 | 6 |
| P | 17 | 18 |
| Q | 24 | 32 |
| R | 0 | 1 |

Not covered by any scenario yet:

- the pages in a browser. The harness starts the production web server and asks
  it over HTTP. The browser suites of the repository remain the only evidence for
  what a page does;
- collection from Codex, OpenCode and Cursor histories, damaged or compressed
  histories, and the shape of the workload that packet P asks for: 20 projects,
  one oversized record, a split record, a mutable tail;
- what the quota schedule does after a timeout or a refused sign-in, with a
  disabled source and when the wall clock jumps. A suspended machine and a
  provider that refuses every poll are exercised. The rules to judge the others
  exist, the scenarios do not;
- 24 hours of endurance. Two hours are the longest run so far;
- a second time zone in the comparison of whole reports, exports and imports,
  older stores and their migration, the MCP server, delegation and Skills;
- the cost of a page in the browser, and a control group for exact group peaks;
- four of the workloads on a candidate. `measure --candidate` runs those that ask
  only the engine. Three others ask a page or the command line in the words of the
  reference, and any change of the instruments makes the baseline stale: it has to
  be measured again on a quiet machine. The fourth, `publication-160000`, is never
  finished by the reference. Its budget needs a statement of the work that belongs
  to it before a candidate can be held to it;
- a publication of 50,001 Sessions on a candidate, which must fail once, with a
  clear error, and not be tried again for ever.

One defect of the harness is known and left: a run killed while it suspends an
engine leaves three stopped processes behind. No verdict depends on it. The code
belongs to the instruments, so correcting it makes the baseline stale: do it
together with the next measurement.

The coverage join knows that a scenario asked for an operation. That a case looks
at the right part of the answer remains a matter of review.

## What a port must provide

The harness runs a port as processes. The directory it expects is described in
[Candidate](verification-harness.md#candidate). A port needs these seams, because
the reference offers them only through its source:

- a clock for tests, frozen or advancing, that every process reads. The `now` of
  SQLite stays real;
- a way to import quota events and to compute the points of the Quotas chart,
  which have no process or protocol of their own in the reference;
- the two interruption points, `quota-import` and `publication`. The process
  prints `interrupted at <point>, transaction open: <bool>` before it dies;
- the event stream of the engine, which gives publications, source runs and
  queue delays. Its events are numbered without a gap.

## Decisions before the port

1. **Budgets.** Freeze, change or reject the proposed values.
2. **The limit of 50,000 Sessions.** Decided: a port keeps it, says so with a clear
   error and does not try again for ever. No scenario holds a port to it yet.
3. **Quota ticks.** Decided: a port publishes nothing for a quota reading alone. It
   is written in `traceability/approved-behaviours.ts`, because it shows at more
   places than `approved-changes.json` could list.
4. **The guard.** The workflow that runs it can be changed by the pull request it
   judges, and the root `package.json` and lockfile decide what CI installs
   before it verifies. A rule of the repository closes that gap: a required review
   of `.github/workflows`, `tools/verification`, `package.json` and `bun.lock`.
5. **The reference.** Decide whether it moves when product pull requests merge.
   Moving it means a new pin, a new inventory, new digests, new receipts and a
   new baseline.
6. **Dependencies and compatibility policy** of packet A, which this harness does
   not touch.

## First port packet

Packet A comes first, because everything else requires it. After it, B1 is the
packet to start with: whether a Rust process can read live Claude quotas through
a supported interface decides whether packet Q is possible as planned. B3 is the
one that the harness judges best today, and can run beside it.
