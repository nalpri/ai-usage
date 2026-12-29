# Verification harness

The harness in [`tools/verification`](../tools/verification) can prove a
migration claim wrong. It rebuilds one pinned commit of ai-usage, the
*reference*, and compares observable behavior against it. It ships with no
product code, uses synthetic data only and never reads this checkout's
sources as the reference.

What it proves today, what was measured and what is missing is in the
[handoff](verification-handoff.md).

"Harness" here means this test tool. In the product, a
[harness](../CONTEXT.md) is an installed AI coding tool.

## Run it

The harness runs on Linux x64 with the Bun release the reference pins. Use the
repository's `nix develop` shell, or point `AI_USAGE_VERIFICATION_BUN` at that
binary.

```sh
bun install --frozen-lockfile
bun run verification reference   # rebuild the reference, or verify the cached copy
bun run verification verify      # run every packet in dependency order
bun run verification status      # what the committed receipts still prove
bun run verification control     # list the deliberate faults, or show how one is rejected
bun run verification candidate <directory> [<scenario>...] [--keep <directory>]   # judge a port
```

A complete run takes a few minutes. `verify --fast` leaves out the checks that
repeat at length what others sample, and those that depend on real time. It
names what it left out and files no receipt. `verify --part H2 H9` runs these two
packets and not what they rest on. It says what that is, and files no receipt.

The reference lives in `~/.cache/ai-usage-verification`, or in the absolute
path `AI_USAGE_VERIFICATION_CACHE` names. It comes from the Git objects of the
pinned commit. The clone also needs the history down to the older `main` commit
that plan 163 was written from, because the harness checks that descent.

| Exit code | Meaning |
| ---: | --- |
| 0 | Every requirement of the invoked scope passed |
| 1 | A requirement failed, a candidate failed a scenario, or a deliberate fault went undetected. For `control <fault>`, the fault was rejected, as a faulty port would be |
| 2 | The harness reached no verdict: bad input, missing capability or crash |

## Reference and inventory

[`reference.json`](../tools/verification/reference/reference.json) pins the
full commit, its tree, a content digest, the lockfiles and the Bun release. A
branch, a tag or a short SHA is refused. So is a commit that does not descend
from the changes the pin claims. The installed dependencies have their own
pinned digest. Every run checks both before using them. The install uses its
own home and package cache, never the operator's. An interrupted build is
replaced by the next run.

[`inventory.json`](../tools/verification/reference/inventory.json) lists what
the reference exposes: web procedures, HTTP routes, pages, server loads,
request handlers, the paths they answer or read themselves, what a demo
answers for each route, CLI commands, engine endpoints and commands, MCP
tools, collection sources, stored queries and store objects. It is computed from the declarations and one disposable store.
A declaration the inventory cannot read stops it, so a new way of routing is
never mistaken for an absent route. An operation missing from either side also
stops the run. After an approved change of reference,
`bun run verification inventory --write` records the new list for review.

Pull request [#250](https://github.com/nalpri/ai-usage/pull/250) is part of the
reference. Against the `main` commit plan 163 was written from, the integrated
tree adds the `/quotas` page and the `quota.announcements` procedure, which
makes 50 procedures. Against the Quotas branch it adds no operation. Its eight
stored queries now sit in one catalogue.

## Sandbox

Every product process runs in a sandbox made of Linux namespaces. It has its
own files, process table, host name and loopback interface. There is no other
network interface and no route. The reference, the harness probes and the fake
tools are mounted read-only. The product can write to its working directory
and its temporary directory. From the host's own files it sees five system
tools, the libraries that they and Bun load, and the time zone files. Everything
else, the operator's home and the installed providers included, is absent rather
than forbidden.

- The environment is built from an allowlist. A credential variable, or a
  provider executable outside the fakes, is refused.
- A *fixture* declares the initial files, the links between them and the fake
  tools. It is decoded before anything exists on disk. A path that leaves its
  root or leads over one of these links, or a request for an installed tool, is
  refused at that point.
- Once the product has run, fixture files are written from inside the sandbox.
  A path that goes through a link is refused.
- A fake tool reports its bounded arguments to the runner and waits until they
  are recorded. The product can add a false call but cannot erase one.
- Dates come from the clock the scenario declares, frozen or advancing. Every
  process of a step reads the same clock. Timers and measured durations stay
  real. SQLite's own `now` stays real as well. Its local time and JavaScript's
  agree in the time zone the scenario sets.
- A step has a time and an output limit. The sandbox has a memory limit and a
  lifetime, for all its processes together. Resident memory is sampled ten
  times a second, so a shorter peak is not seen.
- Closing the sandbox ends every process in it. It fails if one survives or a
  file remains. The sandbox also ends when its runner dies. A check given up at
  its deadline loses its sandboxes before its files are touched.
- One replay of a scenario has two minutes. One that hangs is given up by the
  name of its scenario, once its sandbox is closed. A check that compares
  implementations declares how many replays it makes, and its deadline follows
  that number, so a new scenario never uses up the time of the others. The check
  of one scenario and those of H2 have two minutes for all they do, as any other
  check: there the check is given up, by its own name.

Two things are not hidden. The product can read the host path of each mount in
`/proc/self/mountinfo`. It can also fill the disk of the temporary directory
within its time limit.

The sandbox needs unprivileged user namespaces, util-linux and iproute2. Where
they are missing, the harness reaches no verdict. It never falls back to an
unconfined run. Ubuntu 24.04 restricts these namespaces by default, so CI lifts
that restriction on its disposable runner.

Evidence is published with the repository. A check whose evidence names a home
directory, the operator, the machine or a credential is invalid.

## Scenarios

A *scenario* starts from one fixture and performs named actions, each at a
declared instant: a command line, one engine command, requests to a serving
engine, requests to the production web server, a conversation with the tool
server, or a reading of the store. An *adapter* knows how one implementation performs them. The runner owns the
sandbox, the fixture and everything observed: responses, exit codes, files
changed, rows stored and what each fake tool was asked.

One action may have several *steps*, one after the other or all at once, with a
real engine beside them or without one. Each step has its own result, and what
changed is told of the whole action. Many questions that change nothing cost
about as much as one this way. Nothing reads the store beside a command that
starts an engine of its own: the reference cannot close a store that somebody
else has open, and then leaves its lock to the next engine. A scenario names the
home directory `<home>`, in an argument or in a file it brings: an implementation
may have it anywhere.

A scenario may also configure the installation. It says what the settings are,
and each adapter writes them where its implementation reads them: the reference
runs `ai-usage.config.ts`, a port reads `ai-usage.config.json`. A scenario that
configures nothing leaves the installation as its owner has it, see
[Candidate](#candidate). A configured installation has a directory of its own,
`<installation>`, that the application may write to, and the scenario may change
its settings on the way.

A step may repeat what an earlier one was answered,
`<from start: stdout/job/jobId>`, or one of an earlier action,
`<from crashed/start: stdout/job/jobId>`. It may be asked again until it is
answered what it waits for. It names the answers that it may have meanwhile, and
any other one is final: a question that fails once is not asked until it
succeeds. An engine that has taken commands at `POST /v1/commands` is told to end
only once its event stream has told the end of each, because its status does not
count them: an application that gives a command up on the way out would otherwise
answer by chance. The ends of the commands that a step sent are part of its
result, with their outcome: one for each, unless it never ended or ended twice at
once. All ends together are read again when everything is done, and are told with
the server. That includes those of commands that others sent, such as a command
line beside the engine, and one that is told again later with another result.
What the engine tells after that is not looked at. The reference tells a new
listener the ends among its last 128 events, and the longest action with commands
has 88. An end that never comes is waited for once in a replay and is then a
difference like any other. What an engine owes to a command that it is still at
has a scenario of its own,
`engine.told-to-end`. There the harness holds the lock of a file which the first
command needs, and tells the engine to end once somebody has looked at that lock:
the command has then begun, and another one waits behind it. The lock is let go
six seconds after the engine stopped listening. An engine that gives its command
up sooner is noticed. One that has more patience is not, because a writer itself
gives a lock up after 15 seconds. For the same reason the harness waits three
seconds at most for the engine to stop listening: whatever it listens for longer
is missing from the six. In a conversation with the tool server a greeting that fails, an
answer marked as an error and a line too many are final too. An action may also kill its engine at the end, in place of telling it
to stop. What the engine had started is then ended before the next action,
unless the scenario has the next action meet it.

A fake `git`, or a fake reviewer, is a *script*: what it prints for the words
it is asked with, and whether it then ends or stays until it is stopped. What it
prints may stand in a file that the scenario writes anew between two actions. An
answer may also wait until others are on their way, or until one is over, so that
what comes first does not rest on how fast a machine is. Another one kills the
process that asked, so an implementation has to start its tools itself and not
through another program. The script reports where it was started and what it was
given to read, whole or, when it is long, by its size, its digest and how it
begins. It refuses a question that nobody scripted. A fake reviewer also reads the file with the shape of its
answer, reports it with its permissions, and fails when that is no schema. A checkout is a file below `<work>`, which every
implementation has at the same place, because digests of its path are stored.

| Scenario | What it holds the application to |
| --- | --- |
| `quota.window-coverage` | Six confirmations of one value make four intervals, two segments and one gap. A replay adds nothing. The stored feed turns stale after fifteen minutes |
| `quota.two-accounts` | Two accounts read in turn keep separate histories |
| `quota.provider-poll` | One poll asks the provider its four questions once. Credits the provider does not mention are unknown, not zero |
| `report.pinned-revision` | A page answers from the revision it names after a newer one is served. A repeated call counts once. Tokens without a price stay counted |
| `engine.command-refusal` | A refused command changes nothing, whichever way it is refused. The same command, allowed, is seen |
| `engine.told-to-end` | An engine that is told to end finishes the command it is at, whose effect is stored, and starts none that waits. The next engine finds the one and not the other |
| `engine.work-commands` | What an engine does when somebody works on a task: one is written, linked, named, noted, awaited, ended and followed again, a ticket is put aside, and the tasks of one ticket are combined and separated. It goes to the limits: the longest texts and requests, the most links, and the refusal that counts where two apply. What cannot be done is refused, changes no task, and is kept with its answer. The refusal says why, but where that takes more words than an answer has room for: then a command failed. For the next engine a command that was carried out is nothing to do, and one that was refused is refused again in the same words |
| `web.work-commands` | Somebody works on tasks on the page: the web server hands each command to the engine as it was asked, and says what came of it. Each kind of command is asked once. A command that is sent again because its answer was not heard counts once. One that the engine does not carry out is an answer that says why. What is no command is refused before the engine hears of it |
| `store.interrupted-write` | An application killed while it imports quotas or publishes a report leaves nothing half written. Doing it again makes up for all of it, once |
| `store.missing` | Readers that find no store answer that nothing is known, or say why. They make none and ask no provider, and the commands ask no engine either |
| `cli.refused-lines` | Command lines that cannot be carried out, one for each rule that refuses one and those of retired commands included, each say why on standard error and exit with 1. No store is made |
| `cli.reports` | One history as a table, as rows, as CSV and as a payload, sorted and filtered, collected by the command, by an engine beside it, or read from the store |
| `cli.portable-files` | An export only its owner can read. Files merged twice or in another order make one report, and what they disagree on is said. Only what this machine did itself is stored |
| `cli.stored-lookups` | The identity and the name of the machine, a quota and its history, and delegated jobs that nobody knows, with an engine and without one |
| `cli.work-context` | The sessions, the task and the open question of a checkout, a branch, a project or a directory above them, and nothing of another checkout |
| `config.effective-values` | What the home directory and the installation set, which of them wins, where a relative path starts, what is imported below the installation, what a paused source keeps, and several settings changed at once |
| `config.invalid-values` | Four configurations that cannot be used: what would write is refused, what was stored is still read, and nothing in the file is repeated, in an answer, in telemetry or in a log |
| `mcp.conversation` | A client over standard input and output: what the seven tools say of themselves, what they answer without a store, without an engine and beside one, what they refuse, that each question has one answer, and how the server ends |
| `mcp.delegated-review` | An assistant hands a review to another harness, watches it and stops it, and may judge neither what never finished nor what its owner wants |
| `delegation.jobs` | A simulation starts nothing. One key starts one read-only review of what was qualified, which is told that it is one. That it ran, that it holds and that its owner wants it stay three facts |
| `delegation.interruptions` | A review that runs keeps others from starting. It is cancelled, lost with an engine that was killed, or ended with one that was told to stop, and its checkout and its account are free again once it is gone, not before |
| `delegation.rules` | Who may review is what the owner of the machine wrote down: rules saved over what was read, a reserve, a fact nobody knows, and nothing started on rules that changed, on a qualification that expired or by a reviewer, however it gives its request |
| `report.sessions-at-scale-small` | Three hundred Sessions, one of them with five sub-agents. Searches, filters, orders with ties, lists followed to their last page, neighbours, campaigns, their names, activity by the hour, and the questions that are refused |
| `store.refused-versions` | A store of a later or an earlier version, one without a table, one with a broken page and a file that is no store. Everybody who meets one says why, no provider is asked, and what is there stays as it is |
| `collection.claude-histories` | Forked, resumed, damaged, growing and emptied transcripts, and sub-agents that only a file beside them names. Each call counts once, and what cannot be read is said, retires no Session and is read again later. The same histories collected again write nothing |
| `collection.codex-histories` | Rollouts that are copied, compressed, damaged, taken up again and still written, with records as long as they can be and letters that a reader meets in two parts. Each answer counts once, and so does a summary. What changes while the source is disabled is read once it is enabled again |
| `collection.opencode-histories` | The two databases of OpenCode, in both of its layouts, one of them migrated. One is there alone and whole. OpenCode is closed, writes its log again from the start, was killed or lets nobody read. A database is emptied beside its log, cut, of another program, gone and back. Each call counts once, and one that OpenCode handed to Claude Code is not counted here. What cannot be read is said and retires no Session. The databases stay as they are, and so does what OpenCode has begun to write. For what lies beside them, see [Readers](#readers) |
| `web.file-transfer` | A page gives the Sessions of this machine as a file, a retired one as such, and none that came from another machine. A file of another machine is shown, and taken in with the proof of that preview: for that file alone, as long as the store is what it was, and also by another engine. After a later file, an earlier one again, one of version 2 and two under a new name, the store and the pages have what the last file said of each Session. Thirty requests are refused and change nothing, seven of them for a proof of another file or of an earlier store. No file that was brought stays in the directory of the engine |
| `collection.codex-quotas` | The readings of its limits that Codex left in its rollouts. What is stored when a reading differs from the one before it in one member, and which lines are none. Those of the last 35 days to the millisecond, each once: a rollout is read up to its last whole line and from there the next time, also when it is compressed or another version left the place, and one that was written anew gives what stands behind the place that was reached, or all of it when it is shorter or compressed, where nothing stood before. One that says the same as the latest one confirms it, for half an hour: the latest one is the one that began last, not the one that was confirmed last. Of those older than 30 days an engine that starts keeps the one of each hour that was stored first, and the one that a machine has now. A collection gets on by at most 20 rollouts and 2 MiB, in the order of their names, and beyond these by the rest of a line or of an archive. How much it reads for that is not looked at: the start of a long line may be read twice. An archive that cannot be read, broken off or with another end of a line, costs all of that time. A collection that finds nothing new changes nothing. Codex itself is asked first, unless its last answer is of a later date than the clock. What it says is shown, of each account that was signed in, and beside it a reading of a rollout that is newer than all of these. An instant without a zone is one of the zone of the machine, which is UTC in every play, so nothing here tells an implementation that takes it for UTC. Nobody repeats what else a rollout says |
| `web.work` | The tasks that somebody follows, twenty-eight of them, with what GitHub, Jira, the checkouts and the Sessions told of each: the order of the list, its two tabs, projects, searches and pages, where a task stands, what is next and since when it waits, what was asked of its owner, what it cost, and which tasks could be one. A source that failed, was refused, was never asked or is disabled is said beside what was known before. Seven of these tasks by themselves, with their events, their Sessions and those below them, and one that nobody knows. Then a second store with a task for each rule that these leave open, such as a request that was merged and one that was given up beside it: all of them in the list, and each by itself. And a third one for what two implementations can read otherwise although they agree on what is regular: two questions in one call, milliseconds, two spellings of a repository, a moment that two things share, signs of two units, and tickets that a review or an ended task names. A read that is seven days old, and a minute older. Questions that are refused, a store without a report, one with an old report, and rows that nobody can read. No read writes |
| `web.skill-changes` | What the page of the Skills changes on the disk, and what it leaves alone. Before anything is linked, a text can be saved and a Skill switched off, and what a person has at its place stays. A preview says twice what would be linked and links nothing: like every look at the library it completes or undoes the edits that were cut off, and changes nothing else. What it says is planned anew when it is applied, because another program was there first. Links are made, repaired, taken away and made again, whoever made them; a copy, a link with a name that no Skill has and a target that is a link itself stay as they are. A text is saved over the one that was read, with the mode it had, and never over the edit of another program, which stays; a second name of the file keeps the old text. The longest text that is allowed is saved, and one byte more is neither saved nor read. Whoever names no target gets the usual ones. A Skill or a text behind a link that leads out of the library is not read and not written. Sixteen edits that ended at one of their steps are completed or undone by the first look at the library, to the byte, but for the six where a text would be lost or nobody can tell which one is the new one, and two more by whoever reads or saves the text. An old lock and one of a program that is no more are taken over, one that is a link is refused, and so is every change when nobody can read which Skills are off, or the settings. The other pages keep their settings, and what this one saves is written with all its parts. A library with texts, files and entries of every kind is reached by a link; one that is gone costs nobody a link |
| `work.review-attempts` | The reviews that somebody asks for on the page of a task: which account may do them, what the reviewer is handed and may do, the variables of its environment included, and what is told of a review that ends, is stopped, is asked for twice or is refused |
| `work.review-interruptions` | A review whose engine is killed, with its reviewer or without it, or told to end. The next engine starts no other one beside a reviewer that still runs, and its place is let go of once it is gone |
| `work.review-outcomes` | Commits of every form, and reviewers that end in every way: a merge, a first commit, files that were moved, removed or are pictures, more of them, more lines and more bytes than a reviewer is handed, a commit with nothing to review, none at all, and Git that fails. An error, blanks, a program that fails, says nothing, or says more than anybody reads, and what it says besides its answer, which nobody is told. Where it is reviewed when Claude Desktop, or a directory of the checkout, says otherwise. A program that cannot be told to leave the configuration of its owner alone does not review |
| `work.review-rules` | What keeps an account from a review: what its owner forbade or did not write down, a quota that is used up, was read too long ago or began again since, somebody else who is signed in or nobody at all, requests that are paid one by one, and a review that a program handed over |
| `collection.skills` | Which Skills Codex offered a Session, which a command read, in the words of a shell or in JavaScript, and which a text or a command only mentions. Which Claude Code used, and what came of it. A Session that is copied, compressed, taken up again or still written tells of each once, and what is learnt later corrects what is stored. A list is kept for 400 days to the millisecond, what was read or used for good, also when its file is gone or its Session retired. What cannot be read or is refused is counted, and that one rollout told of more than is taken from it is said. Nobody repeats what a Skill was asked, or what else a command did |
| `collection.desktop-registry` | The files in which Claude Desktop keeps what it knows of its Sessions: one that says all it can, one that another started, texts and lists that are too long, members of another shape, one written as no program of JavaScript would, and files that cannot be read or are none of a Session. The title names a Session of Claude Code in the report, also after it went on under another identity, unless Claude Code gave it one. A later turn ends the one before, what the person wrote in between is its answer, and a turn that comes back keeps both. A file counts as changed when its text or its date did, also at the same place and of the same size. A Session that is known and then has a member of another shape is stored again, and keeps its turns. A registry that says the same again makes no other report, and one that is emptied, or holds as many files as are read or one more, retires no Session. What a suggestion would be started with is repeated nowhere |
| `collection.cursor-exports` | The usage export of Cursor, a table that a person saves from its page and imports, also beside a running engine. A line counts in the conversation in whose time it falls, from three minutes before it to an hour after it or until the next one begins, and otherwise in a Session of its own. Exports overlap, are imported again, are cut, are replaced at the same place, and are taken away and come back; a conversation comes later, goes, and returns: a line counts in one Session, whoever holds it, but for the two ways in which the reference counts it twice, which are stated as they are. When two files divide the tokens of one line otherwise, what the file says that is read first is stored: first the files that the settings name, then what was imported, then the directory of the settings. Cells of another shape are left out and said, and nobody is told what stood in them, but for the copy that the installation keeps. Sixty-four files are compared with what was stored before, and one more is said. An import looks only for the names of five columns in the first 4,096 letters: one that passes and lacks a column silences every export at the next collection, wherever it stands among them, and that is said. A file that is no export leaves nothing behind |
| `collection.cursor-histories` | The conversations of Cursor, each a Session of which no end is known. What was billed says which models answered, whatever was chosen last, and a conversation without counts is told all the same. When Cursor gives up the counts of a conversation, the ones that were stored stay. Counts, dates and bills of another shape are left out and counted. Each folder that was opened has a database that names its conversations; one that is in pieces, or of which too much is said, is said and read again later. The database of Cursor is absent, closed, open with a log that grows, locked, damaged, of another program, gone, at the place of another platform, back, and disabled. A database that cannot be read, or a description of a folder that is too long, is said and retires no Session. A record or a description of another shape is not said, and takes no other with it. Counts that come later are stored, and counts that are gone stay. Cursor's files stay as they are. Nobody is told what was asked and answered, but for the question that names a conversation, or who is signed in: not in the store, not in a cache, not in a log and not in what is printed. Whoever asks without Cursor gets none of it, also of what is stored |
| `collection.checkouts` | What Git says of the checkouts in which the Sessions of the last two weeks worked, and of those in the report: with changes, a conflict, no commit, no branch, an upstream, and second checkouts of one repository. A directory that is gone, is no repository, or gives an answer that is too late, too long or of another shape is told as that, and one with a branch of too long a name is not stored. How Git is asked, and with which variables. Counts that changed keep their date after the look that found it is forgotten. Three looks with a clock that was set back: one from before that change, and before all that are kept, leaves the date. One that already counts what the next one counts takes the date over, and one that counts otherwise makes the next one the change. Of two looks at the very same moment that both told the counts, the first one is kept. Five looks at each directory are kept, and the last one that told something. Of more than a hundred directories those that are there come first, then those of Claude Desktop, then those with the most Sessions. No look makes another report. Not here: a directory that nobody may read, links, the directories of another machine, how much sooner than after six seconds an answer is given up, and a Git that never says when the last commit was |
| `collection.checkouts-without-git` | A machine on which Git is not installed. The source says why it looks at nothing, and nothing is stored |
| `collection.pull-requests` | What a login of GitHub finds of its own pull requests, of those that wait for it or for its team, and what GitHub shows of these and of those that Sessions and tasks name: drafts, forks, checks of every kind, threads, reviews and what became of each. Three repositories have a pull request of the same number, two of them of one owner and two of one name, some that only Sessions name have the number of another one, and GitHub uses words that nobody knows. What it does not show, refuses, or answers in another shape is told as that. Each owner is asked about as its own login, and all as the one in use where none is named. How `gh` is asked, with which variables, and that a token is in no argument, file, log or answer. Those merged are let go once it is known what became of them. No look makes another report. For the tasks of Work that are made of what is found see `work.pull-requests`. Not here: which of several tasks of one instant is asked about first, which the reference draws at random |
| `collection.pull-requests-refused` | A login without a token, one that GitHub no longer takes, and a machine that reaches nobody. The other pull requests of that login are not asked about, those of another one are. Of more than forty the followed ones come first, then those of Claude Desktop, then those of the report. Five looks at each are kept, and the last one that told something, also when the clock was set back |
| `collection.pull-requests-too-slow` | A `gh` that has not answered within ten seconds is ended. What a search finds and what a pull request looks like is taken after three and a half seconds, and not after fifteen, so that a busy machine decides neither: a deadline somewhere between the two is not told from the right one. That a `gh` is ended which does not give a token or what became of a pull request is shown too, but not how long it is waited for. After a token or a pull request that does not come nothing more is asked for its login. A search that is too late ends the searches alone, and a `gh` that does not say what became of a pull request ends nothing. A `gh` that is left running shows as that, or as a replay that does not end |
| `collection.pull-requests-without-gh` | A machine on which `gh` is not installed. The source says why it looks at nothing, and nothing is stored |
| `collection.jira-issues` | What `acli` shows of the tickets of a login, and of those that the branches of the Sessions of Claude Desktop name: a status in small and capital letters, also beyond ASCII, and its kind by its key or by its name alone, sprints, parents, the last ten comments as texts or in Jira's own format, texts and names that are cut in the middle of a letter, dates in other zones, and answers of three shapes. A ticket of another name, an answer that is too large, a ticket that is gone and an `acli` that is ended are told as that. Three are asked about at once and twenty by one run, and what is left is remembered for the next one: those that changed come first, and those that could not be told last. The site is asked for once, and the second ticket that needs it is only told after that. How `acli` is asked, with which variables, and that neither of the two addresses that Jira gives for persons is in a file, a log or an answer. An address in the words of a comment is kept as the application in use keeps it, and is not shown here. The options of `acli` and the shapes of its answers are those that the reference assumes, nobody recorded them |
| `collection.jira-issues-refused` | Searches that are refused, tell of others than were asked about, or find more than they may give, and a machine that is signed out or offline. Only what a search tells for certain moves the time from which changes are asked for, and only a search that found all says which tickets are not of the login any more. What one part of a search found is looked at although the next part fails. When nothing was left to do, changes are asked for again after a minute. After six hours all are looked at again, and also when the clock was set back. Five looks at each are kept, and the last one that told something. Not told here: a second `acli` that starts between two runs |
| `collection.jira-issues-killed` | An engine that is killed while it asks for a ticket that changed. The next run looks at that ticket, although Jira tells of no change any more. A clock that is set back to before the last question looks at all of them again |
| `collection.jira-issues-too-slow` | An `acli` that has not answered within ten seconds is ended. An answer after three and a half seconds is taken, and one after fifteen is not, so that a busy machine decides neither: what lies between ten seconds and fifteen is not told apart. After a ticket that does not come, or one that is refused, those that are asked about already are still told, and no other is asked for. The refusal waits for the two others to be on their way, and they for the refusal. Three seconds later they answer, which leaves nearly seven until they would be ended. A site that does not come leaves the ticket without its address |
| `collection.jira-issues-without-acli` | A machine on which `acli` is not installed. The source says why it looks at nothing, and nothing is stored |
| `work.pull-requests` | The tasks that are made of the pull requests of a login, and those that a request belongs to instead: the one with the Session that noted it, also when it ended, then the one that has its branch, on whichever machine, then the only one that follows the ticket in the name of its branch, by itself or by another request. Requests that two of these rules would give to two tasks show their order. What is too little: a branch of a fork, of another repository, of a task that ended, or of two of which one ended, a review, a ticket that two tasks follow, that one ended with, that only another machine has or that is one of two in the name of a branch, a word that is not of Claude Code, the Sessions of two tasks, so that the branch decides, a task that has a request or had one, one without room, a link that somebody took away. A task that was put into another one gives what it gets to that one, until it is taken out again. One that waits for something else still waits when it gets a request. The second run makes nothing twice, lets the tasks keep their titles, and takes what GitHub did not show before. Not told here: in which order two things that happened to a task at one moment are stored |
| `work.pull-request-waits` | When the wait of a task for a review ends: at a merge after it began, or at a decision after it began when an earlier look told of another one, whatever the looks in between told. That look may be of the very moment in which the wait began. What happened as GitHub was asked counts, and what the clock of GitHub puts later waits for the next run; a look may have failed, and the decision may have been seen by somebody else. What came before the wait ends nothing, nor does what is closed, dismissed or only commented. Where no look shows that the decision is a new one, the task still waits, and the run says so. A task that waits for somebody, or for a request that was taken away from it, is not touched. The run that ends waits makes tasks of what the search finds as well. The second run ends what the first one could not, and opens nothing again |
| `work.jira-issues` | Which tickets the tasks name: those of open tasks of this machine, the newest link first, and those in the names of the branches of their pull requests, also when the last look at one failed. A task that was put into another one counts for both, and what was taken away counts for none. A task that waits for a ticket goes on when its status is another one than before the wait. The first look that shows it says what was there before, and nobody guesses: a change without a look from before it, with an unknown date, or one that is still to come leaves the task waiting and is told. A change that was still to come ends the wait of the next run, also when its ticket is gone by then. What Jira says at the moment of an earlier look is not stored, and ends nothing. Another spelling is another status. No ticket makes a task. A ticket that somebody dismissed stays dismissed |
| `work.jira-issues-many` | Tasks with more than two hundred tickets, of which two hundred are followed, and a store in which what the last run left to do cannot be read. The run says both, and looks at everything again |
| `collection.rtk-savings` | What RTK saved, in the one Session of its place and time that a command counts in. The database of RTK is absent, closed, open with a log, locked, damaged, of another program, without a column that is read, gone, at the place of another platform, back, and disabled. Counts that are none are left out and said. What RTK forgets of a Session as a whole stays, as does all that cannot be read, and what it remembers in part is replaced. A Session keeps what it was given when a shorter one comes later. Savings of which one count alone changes are stored again, all of them can be read back by the application, and every collection serves its Sessions with their savings. Every replay runs in UTC, so a date without a zone is held to that one alone |

Every scenario runs twice and the two observations must be equal. The checks of
one verification share the first of these runs: it is also the one that other
implementations are compared with. Each
scenario then has facts of its own to meet, so that two runs that fail alike do
not pass. Four facts hold for every action of every scenario: each process
ends as expected, none is left running, only the expected public files change,
and the store is sound: once created it stays, SQLite finds it intact, it has the
reference's version, and only its owner can open it. What an engine had started
may go on or not once a scenario kills that engine: only the comparison with the
reference looks at it. An answer in a shape that a
fact cannot read misses that fact. A probe of the harness that fails gives no
verdict. A server that closes on a request, or a command that hangs, fails the
application. So does a tool server that never answers, answers late or says more
than anybody reads: its client asks nothing after the first question without an
answer, and always ends in time. It also reports an answer that nobody waited
for and a last line without an end.

A scenario brings files as text, or as base64 for bytes that are no text. It may
also add to the end of a file that is there, which stays the same file, as a
coding tool does with the transcript it keeps open.

It may take files away. And it may start a *companion*: a program of `sandbox/`
that works on files of its own, as a coding tool does, and stays beside the
actions until the scenario closes or kills it. A companion is none of what an
action left running, a scenario that ends with one is refused, and one that is
there when an action fails ends with the sandbox. `sandbox/database-writer.ts`
stands for OpenCode or RTK: it writes to a database with a write-ahead log, which
holds what was written last for as long as it runs. It may let nobody else read,
or keep the lock of a writer. An implementation that ends a companion fails.

A scenario may also put a store in the place of the application's own. It is read
at once, so what the next action does to it is told from that store. For stores
that the application has to refuse, `scenarios/recorded-store.ts` makes copies of
one that the reference recorded from synthetic data, so that every implementation
meets the same bytes. A store of another version, or one that cannot be read, is
compared by its bytes as well, after an engine as after a reader.

The stores of `web.work`, `work.pull-requests` and `work.pull-request-waits`
hold what the application would have written, as its own writers wrote it.
`scenarios/work-tasks.ts`, `work-rules.ts`, `work-lineage.ts`, `work-more.ts`,
`work-found.ts` and `work-reviews.ts` list what each writer is given,
`scenarios/work-stores.ts` which of them make a store, and
`bun scenarios/record-work-stores.ts <directory of the reference>` hands them to
the writers of the pinned reference and keeps what comes of it. It has to run
again after a change of these lists, with the pinned Bun, as another one writes
the same rows into other bytes. A test compares the lists and the stores with
the digests that it left. Only what no writer makes, such as an event that is no
JSON, is put into the copy that a replay takes.

A scenario may kill the application at a named *interruption point*: once a
quota import has written its events and cursors, or once a publication has
named its new revision, and before either transaction ends. The reference has
no such points, so its adapter adds the lines that kill the process there. A
port must have the same two built in. Before it dies, the process prints which
point it reached and whether its transaction is open. The scenario fails unless
both were. A killed process logs in a directory of its own: the lock it leaves
on its log is waited for by the wall clock, which a frozen clock never moves.

A scenario may declare values that nobody may be told. Each action is searched
for them, in all that a program says and in every file it changed, before
telemetry and logs are set aside. The observation says where one was found and
never repeats it.

Private files are `engine/`, `*-cache.json` and `*-cache.sqlite` in `~/.config/ai-usage`, and
`ai-usage` and `bun` in `~/.cache`. A changed file anywhere else, a source
written again with the same content included, is a difference.

The page procedures are named by what they ask. How they travel belongs to the
adapter, except in the refusals that only HTTP can express. Two functions of
the reference have no process, protocol or page of their own: the writer that
recognises a replayed quota event by its key, and the drawing of the Quotas
chart. `sandbox/reference-seams.ts` calls them directly.

Time is frozen during an action. The reference orders revisions of one instant
by their random identifiers and keeps three, so a scenario must not let two
publications of one instant compete for the last place. Where an action does,
the *earlier revisions* are declared undecided after it. Only which of them
stands in that last place is then left out: how many are kept, their instants
and whether each has all its rows stay compared, and so does everything in the
others. A scenario may also declare one column undecided, such as the digest of
an identity that is drawn at random.

The web server is the production build. It is built once per cache at a fixed
path, without network access, the operator's home or a process that outlives
it, and its digest is pinned like the others. That digest leaves out what the
machine decides: how a precompressed file was compressed, and the order and
times of the adapter's table of static files.

## Comparison

Two implementations are compared by what each did in one scenario: the
result of each action, the public files it changed, all that the store holds
once it is over, what it asked the fake tools and what it left running. A *discrepancy* names the case and the
part that differs. Two kinds are reported side by side:

- `parity.*`: the candidate does otherwise than the reference;
- `invariant`: it misses a fact the scenario states on its own. A fault that
  both implementations share is still found this way.

Only observations of the same fixture, questions, instants and time zone are
compared. A question that repeats part of an earlier answer, such as a cursor,
declares it, and that part may differ as the answers did. Random identifiers
are matched by what stands beside them, so that a row too many is reported
once. Nothing else is set aside than what these rules
name:

| Rule | Permits | Still compared |
| --- | --- | --- |
| `opaque-identifiers` | Other identifiers drawn at random | Every reference between them. An identifier the scenario chose is data |
| `assigned-places` | Other directories and ports given by the harness | Which of them a value points to |
| `row-order` | Another order of stored rows | Every row, repeated ones included, with the number that the store gave it where its table has one, as `skill_observations` does. There the order in which rows were written counts |
| `tool-start-order` | Another order between two started tools | The requests to each one, their order and their parameters |
| `store-layout` | In a store of the reference's version: other pages, another write-ahead log, other spaces and comments in the statement of a table | Schema, version and rows, read by SQL after each action that touched the store. The words of a statement, in their order. What a reader does to the files, see [Readers](#readers) |
| `stored-json` | The same spellings of JSON in a column named `*_json` as in an answer | Any other column to the letter, and a stored size, which counts the bytes of that spelling |
| `stored-savings` | In `usage_row_enrichments`, where the reference reads no savings whose hash is another than that of their members in the stored order: other spaces and another spelling of a number | That order, as far as it decides whether the savings are read back |
| `file-identities` | Another device and inode for a file whose identity the store keeps | Which file it is. A row that stays the same keeps the file it was written for, also when that one is gone, and those that were at one path after each other are numbered in the order in which they went. A pair of numbers that no file had when the row was written stays as it is, also when a new file gets them |
| `answered-file-identities` | Another device and inode for a directory that an answer points to, where both are texts | Which directory it is. A pair that no file has stays as it is |
| `private-files` | Another log, other caches and other files in `engine/` | Any other file, with its kind, mode and content, whether `engine/rendezvous.json` or the writer's lock is left behind, an `engine/` that others can open, and whether only their owner can open the caches. Two runs of one implementation must also change the same private files |
| `index-of-a-log` | Another content of the `-shm` file beside a database of OpenCode, RTK or Cursor, in which SQLite draws a number at random and counts the readers | That it was made, changed or taken away, its mode and its size. The database and its log, with their content |
| `telemetry` | Lines of telemetry on standard error, and on the standard output of a server. Where the log says that one write took longer than its deadline of one second, which tells how busy the machine was: that line, and those after it as far as this one write explains their numbers: one failure, and the records dropped until the log writes again | Every other line: a log that lost records without naming a slow write, or more of them than it explains, a write that failed, and records lost on the console |
| `transfer-headers` | `date`, what frames one transfer (`content-length`, `content-encoding`, `transfer-encoding`, `connection`, `keep-alive`) and a marker of the web framework | Every other response header |
| `process-numbers` | Another process number for a tool the application started, under `pid`, in a list under `pids` and after `pid` in a text | Which start of which tool it was, by its first argument and the identifiers it was given, and by its turn among starts that are alike. Two that are alike and start at once have to do so in the same order. A number that no tool had stays as it is |
| `begun-reviews` | Whether a review that somebody just asked for, or handed over, is `starting` or `running`, in the answer to them and in the line of the log. The reviewer may speak before the application wrote down that it was started | Any other state, a line of the log that says another one than the answer, a review that was there before, and how far one is when somebody looks at it later |
| `measured-durations` | Another time that a review took, up to ten minutes, where its reviewer did not say one: the application measured it | That it is a whole number of milliseconds, of at least 250, and that a review has one time in all answers and in the store. The reviewers of the scenarios say a longer time, which stays as it is |
| `selection-digests` | Another digest of the choice a job was started on, where the choice names another random identifier | That it is the digest of the choice stored beside it. Any other text, and none, stay as they are |
| `preview-proofs` | Another digest in the token that a preview of a file proves itself with. It is taken of the store as it is written, statements and JSON included | That it is a token of the kind that a server takes. What it is good for, and what not, is seen when it is given back to the letter |
| `disk-order` | Another order between the Skills in what is said of a library, which an implementation says as it reads the directory | All that is said of each Skill, in its order; what is said of the state before them and of the targets after them, in its place |
| `procedure-question` | A procedure asked at the address of a candidate, with the input alone | The input to the letter, a key sent twice and an integer no JavaScript number holds included, the headers and the size in bytes, so that a limit is met by the same one |
| `procedure-answer` | A result without its envelope | The result, the status and the headers |
| `procedure-refusal` | A refusal of a procedure in the shape of a candidate, without the word of the contract library on whether the contract declares it | Code, message, data and status |
| `unavailable-procedure` | The same for a procedure that is unavailable and gives no data | That the procedure was reached. `Unavailable` without data and with status 500 is a refusal made before one |
| `request-refusal` | A refusal made before a request reaches its procedure, in the same shape as any other | Code, message and status. Which of the two kinds of refusal it is |
| `procedure-method` | `POST` where the reference reads with `GET` | That the other method is refused, with the header and the message that name the right one |
| `json-spelling` | Spaces, key order and `1.0` for `1` | Absent, null, empty and zero values. An empty text in JSON, `""`, from no output at all. A duplicate key or an integer a JavaScript number would round is kept beside the value |

Each rule lives in one module and comes with inputs that show a variation it
permits and a real difference just beside it. A rule that hides too much fails
the harness. The six rules about a `procedure` or a `request` apply to a candidate
alone, and only to the procedures under `/rpc`. An implementation is never excused from a whole endpoint or table.

### Readers

Only an engine writes the store. The seam that imports quota events does too, and
so may a command that starts an engine of its own. Anything else reads: the page
server alone, a command beside an engine, one with `--stored` or `--history`, and
`work`, `machine` and `delegation`. Several steps are held to it if each of them
reads and no engine is beside them. After a reader that changed nothing the store says,
the files of the store are looked at:

- a reader may leave `usage-store.sqlite-shm` and an *empty* `usage-store.sqlite-wal`
  beside the database. The readers of the reference do, because SQLite makes them
  for whoever opens such a database. A reader that leaves neither is as good;
- it may not change one byte of the database, nor of a log that holds writes, nor
  fold that log into the database.

After any action at all, a log or an index beside a database that is not there is
a change of files. All of these fail the comparison of files, the shared case
`public-files` and the cases about effects.

A database of OpenCode is a source, so whatever changes beside it is told. The
reference opens one as SQLite does for a reader that may write in its directory:

- beside a database that OpenCode closed, SQLite makes an empty `-wal` and a
  `-shm`, and leaves them there;
- beside an empty database it takes the log away, whatever the log holds.

A port that has SQLite read the files as they are does neither, and leaves the
directory of another program as it was. For that it fails, in
`collection.opencode-histories`:

- the case `public-files`;
- the comparison of files after `alone`, `closed`, `let go`, `emptied` and `enable`;
- the comparison of results after `emptied`. The reference took the log away, so it
  says that the files changed while it read. Such a port says that the database has
  no table that it knows.

No claim of the register rests on these, and no rule sets them aside: which of the
two a port shall do is [still to be decided](#decided-differences). The reference
opens the databases of RTK and of Cursor in the same way. No collection of
`collection.rtk-savings` or `collection.cursor-histories` meets one that was
closed with a log, so that neither scenario asks the question again.

The comparison is itself held to three things. The reference at other
directories and ports must not differ from the reference. Neither must one
whose store is rewritten or whose JSON keys change order, printed or stored.
Each deliberate fault that `verification control` lists must be rejected by
exactly the cases it breaks. A fault alters one place of the source, one answer, one question, or adds one side
effect. The pinned reference is never edited: an altered file is mounted over
the original in one sandbox.

## Coverage

[`obligations.json`](../tools/verification/traceability/obligations.json) says what
a port must be held to. It lists every operation of the inventory by name, with
the packet of plan 163 that owes it and what must be shown of it. A command,
an endpoint or a procedure owes an answer, a refusal and its effects. A table
owes its definition and its rows. Behaviors that no single operation shows,
such as an atomic import, are listed beside them with the file of the reference
that decides them.

Each *aspect* names the cases that show it. An empty list means that nothing
does yet: the aspect is *pending*. A behavior says why, where it is more than that
nobody came to it. The totals are written in the same file, so
an aspect cannot turn pending, nor a case disappear, without a line that says
so. The register is joined to the inventory and to the scenarios in both
directions:

- an operation that is not registered, or registered and gone, is rejected. So
  is one of a kind that has no rule for what must be shown;
- a case that supports nothing is rejected, and so is a claim whose case does
  not exist or whose scenario never asked for the operation;
- a scenario that leaves out one of the four cases every scenario shares is
  rejected;
- a scenario needs one *proof*: a comparison of all its cases with the
  reference. A proof made from another reference, lockfile, verifier, candidate
  or fixture is stale;
- a difference is rejected unless
  [`approved-changes.json`](../tools/verification/traceability/approved-changes.json)
  holds that exact difference, with the decision, the reason and a case of the
  same scenario for what must not change along with it. The approval then holds
  the port to the new value: another one is a difference nobody decided, and the
  old one leaves an approval that describes nothing. Both are rejected.

Approvals apply to a port alone. The reference is always compared with itself
without them. A fact that a scenario states cannot be approved away. Where a
port must do otherwise than the reference, the scenario has a case that only a
port is held to. See [Decided differences](#decided-differences).

The join knows that a scenario asked for an operation. That a case looks at the
right part of the answer is for a reviewer to say. For collection sources, a
scenario states which ones its commands collect. The inventory is the one of
the reference: an operation that only a port exposes is not seen here.

The register covers what the harness plans to hold a port to, not what it holds
it to today. Its pending rows belong to the packets that port the operation.
Code of the reference is retired only once none is left for it.

## Candidate

A *candidate* is a directory of native programs, built with the seams of the
harness:

| Path | What it is |
| --- | --- |
| `candidate.json` | `version` 1, `commit`, `profile`, `verification` and the names of its `binaries` |
| `bin/ai-usage` | The command line |
| `bin/ai-usage-engine` | `serve --port <port>` and `once <request>`, with both interruption points built in |
| `bin/ai-usage-web` | The page server, on the `PORT` it is given |
| `bin/ai-usage-seams` | `import-quota`, which reads and prints what `sandbox/reference-seams.ts` does |
| `seams/plot.js` | The drawing of the Quotas chart, run by Bun |
| `bin/ai-usage-mcp` | The server of tools, on standard input and output |
| `web` | The static pages. No scenario looks at them yet |

It holds plain files and directories alone, at most 1 GiB in 50,000 entries and
256 MiB in one file. A link, a pipe or a socket is refused, wherever it leads.
The harness copies the candidate once into a private directory, and digests,
reads and runs that copy. What becomes of the original meanwhile does not matter.

The copy is also the installation of the candidate, so it gets the configuration
that the reference has in its own. The two read it differently, which is an
approved difference and not one that a normalization hides: the reference runs
`ai-usage.config.ts`, a port reads the `ai-usage.config.json` that an owner makes
of it with [`tools/export-config.ts`](../tools/export-config.ts). The harness may
not run that program, because it belongs to the tree that is judged. It reads the
module of the reference in a sandbox and writes the same file, which a test holds
to what the program writes in a checkout, the name of the schema for editors
included. The file comes into the copy after its digest was
taken. The settings, and the fingerprint of them that every published revision
has, are compared. A build that brings a configuration of its own is refused.

`bun run verification candidate <directory>` replays every scenario, or those
named, once on the reference and twice on the candidate. It prints one verdict per
scenario, the first differences and every case they belong to. A case that the two
runs of a candidate answer differently is rejected as `replay.runs-disagree`, by
its own name: there is nothing to compare in what it does once. In all the others
both runs are compared with the reference, so that their order decides nothing.
Runs that did not take the same steps have no case left. A scenario in which both
runs of the candidate have a slow log, and the reference beside them has none, is
rejected as `candidate.slow-log`: such a log may lose every record. Whoever reads
that has to find out whether the machine or the program is slow.

- An answer that a scenario cannot read fails that scenario. So does a server that
  never listens, a store that cannot be read afterwards, and a run without an end: the
  reference was observed by the same means just before. A scenario that could not
  be judged for another reason is `invalid`. Neither hides what the others found.
- A candidate passes when every scenario asked for passes, once and with all its
  cases. A scenario that is asked for twice is refused. What it is held to is
  checked first, over every scenario there is: an approval of an action that no
  scenario performs, or a decision that no case states, gives no verdict at all.
- `--keep` leaves all that was observed on both sides in a new directory that only
  its owner can open. It may not exist yet, nor be in the repository, the candidate
  or the cache where the harness keeps the reference.
- A program that is absent fails the scenarios that start it. `notJudged` names
  the agreed parts that are absent, whether or not a scenario starts them, and the
  decisions that no scenario holds yet. A verdict says nothing of either.
- `commit` is what the build says of itself: the digest printed beside it is what
  was judged. `interpreted` names the programs that are scripts. The harness does
  not refuse them, because the stand-in is made of some.
- Evidence that names a private path is withheld from the report. It is shown where
  standard error is a terminal, and never sent to a log. `--keep` has all of it.

Nothing of a candidate runs outside a sandbox. It gets the same one as the
reference, and in addition the shared libraries its programs name. They are found
by reading the headers of the programs, because the usual tools run the loader
that a program chooses. Only a library installed by the system is mounted, from
`/nix/store`, `/lib` or `/usr/lib`, and only under the plain spelling of its path. A
program that needs another one does not start, and says which one it misses.

A command that runs beside an engine finds the address of one that answers
nothing. The harness counts the connections and looks at the file of the address
before and after: a command that replaces, edits or removes it, or that opens its
directory to others, has had an effect.

An engine that serves is found by the document it publishes. The harness reads
`engine/rendezvous.json` while the engine runs, as a client of the reference does:
its five fields, the target, the port, the version of the protocol, and that only
its owner can open the file and its directory. What a client would refuse it for
is told as `discovery` beside the server. A document that is absent, cut short,
in a directory that nobody can enter yet, or still under the second name it was
published from is waited for, as long as for the server itself. Anything else
counts once the document no longer changes. In one replay, documents that are
there and never become right have that time once between them, without the time
each took to appear: the fault is told of each start of the engine, and the
replay still ends.

The engine is asked all the same, and its answers are compared. Only a document
without a token that a client could send leaves nothing to ask it with. The
action then has no answers, and says why. Such an engine is stopped while it may
still be at work, so two of these runs may differ in what it stored.

A candidate answers a procedure at `POST /api/v1/<namespace>/<procedure>`, with
plain JSON in both directions and one shape of refusal:
`{"error":{"code","message","data"}}`, with `null` for `data` where there is none. The adapter writes each question in those
words and each answer in the words of the reference, by the rules of the table
above. A refusal in any other shape is reported as it is. A body that is no JSON
is sent as it is. Requests outside the procedures are sent unchanged.

Some questions and answers have no counterpart. A scenario with one of them is
`invalid` for every candidate:

- a body with another envelope than `{"json": <input>}`;
- a read without `data`. The reference refuses it, and an empty input is another
  question. A candidate has no way yet to be asked for nothing;
- an address within three bytes of the limit of 16 KiB: that of a candidate is
  that much longer, and would be refused where the other one is not;
- an answer of the reference with `meta`, which spells values that JSON has not.

### Decided differences

A decision may show at more places than anyone could list: a report that is not
published moves every later revision of a scenario. Such a decision is written
in [`approved-behaviours.ts`](../tools/verification/traceability/approved-behaviours.ts)
as the least change of the reference that makes it. A candidate is compared
with the reference so changed. Everything stays compared exactly, and nothing is
set aside for the decision. A case that only a port is held to states it. The
pinned reference misses that case, and so does a port that ignores the decision.

| Decision | Where it is held |
| --- | --- |
| A quota reading alone publishes no report, whether Codex gave it when it was asked or left it in a rollout. The next publication carries it, and an engine that starts publishes once | `quota.provider-poll/reading-publishes-no-report`, `collection.codex-quotas/reading-of-a-rollout-publishes-no-report`, and the comparison of every scenario |
| Above 50,000 Sessions a publication fails once with a clear error and is not tried again for ever | [`crates/ai-usage-engine/tests/publication.rs`](../crates/ai-usage-engine/tests/publication.rs), `a_store_with_more_sessions_than_a_report_can_have_is_told_and_left_until_it_changes`: 50,001 Sessions are too heavy for a scenario. The workload `publication-160000` is above the limit and the reference never finishes it, so there is still no measure of it |

A scenario must state facts that hold with and without these decisions. One whose
facts are untrue of the reference so changed is `invalid` for a candidate, with
the code `candidate.unfounded-case`. After a quota reading, let an engine publish
before the action that is looked at, and give each publication an instant of its
own.

### The stand-in

No port is needed to show that this works. The *stand-in* is a candidate made of
the reference: small programs start its entry points, and a server written apart
from the adapter puts the transport of a candidate in front of its pages. Its
packages are files, where an installation of the reference has links. Every
scenario must pass on it, with the configuration that the harness exports: it
reads no other. Faults that only a candidate can have must each be rejected as
expected: a missing program, answers that no scenario can read, a command that
never does the same twice, alone and beside a wrong answer, a page server that
never listens, a store that is destroyed or replaced, and invalid requests.

## Measurement

`bun run verification measure` runs eight *workloads* on the reference, five
times each, and records every run in
[`baseline.json`](../tools/verification/measure/baseline.json). One run follows
the other, apart from `resident`, whose five mostly wait and go side by side. It
takes about half an hour on a machine that should do nothing else. Name a
workload to run that one alone. New runs take the place of the ones before, and
the file goes on saying how many of those had failed.

| Workload | What happens |
| --- | --- |
| `incremental` | 16,000 Sessions, then one collection at a time: nothing new, one more answer, 100 files written again, a new quota |
| `publication-16000`, `-50000`, `-160000` | First collection and publication of that many Sessions, then the same store opened again |
| `quota-only` | Fifty new quota readings, each followed by a page read, alone and then between fifty changes of a Session |
| `responsiveness` | How long the engine and a page keep a client waiting, at rest and while a report is written |
| `surfaces` | The page server until its first answer, and one report on the command line |
| `resident` | An engine that finds a valid report and is left alone for six minutes |

Each *phase* of a workload gets one reading from four instruments:

- the kernel counts resident memory and its peak, processor time, and bytes read
  and written for one process, and the processor time of the children it waited
  for;
- samples taken every 10 ms see the memory of everything the process started, its
  own anonymous memory and the write-ahead log. A process that outlives the one
  that started it is still counted;
- the engine's own event stream gives publications, source runs and queue
  delays. A publication is attributed to the sources that finished since the one
  before was begun. One that only a quota made necessary counts as a quota
  publication, and one that no run explains is counted as such;
- clients that ask all the time tell how long an answer takes. The longest wait
  of the engine is its longest uninterrupted work.

An instrument that failed leaves its counters out. They are never zero, and a
budget that needs one is then undecided. The same holds for a run that was
killed, for fewer than five runs, for samples that came more than 250 ms apart
and for an event stream in which a number is missing. Known amounts of memory,
processor time, bytes and a child of a known size check the instruments
themselves.

Work that is not done costs nothing, so it must not count as cheap. A run is
refused when a request in it is not granted, when the engine stops by itself, or
when a report is written between two phases. Every workload declares its phases
and the instruments that each one needs. The one that the reference cannot do
must fail with the code it names.

The numbers hold for one commit, one set of instruments and one history. A
baseline that rests on anything else is stale and fails the packet. They were
taken on one machine, which the file describes. Another machine can check the
file but adds no numbers to it. The caches of the host are neither cleared nor
warmed: every workload starts from new files, and an engine that is opened again
finds them in the cache.

`bun run verification measure --candidate <directory> [<workload>...]` runs the
same workloads on a candidate and records nothing. It holds the numbers to the
budgets, and each run to the one of the baseline: work that was left out, a run
that failed or memory in another process is rejected, because it makes the rest
look cheap. So is a report too many, and one too few unless only a quota had
changed. The baseline counts the runs of all sources together. Which source ran,
and how it ended, is therefore compared with one more run of the reference, made
beside those of the candidate. A run with warnings did its work. One that failed,
was skipped or ran out of time did not. The sources are compared over the whole
workload: one that runs in another phase than in the reference, while as many
others take its place there, is not noticed. `publication-160000` is refused:
the reference never finishes it, so nothing says what a candidate has to do there,
and one that does nothing would meet its budget. `quota-only`, `responsiveness` and `surfaces` are refused. They ask
a page or the command line in the words of the reference, and the baseline rests
on the text of the workloads. As long as the budgets are provisional, one that is
exceeded is reported and fails nothing.

What the numbers do not show:

- the memory of a group is a sum over processes, so pages that they share count
  twice. A peak of the group that lasts less than 10 ms can be missed. The peak
  of the engine itself cannot, because the kernel keeps it;
- a control group would count both exactly. An ordinary user can only make one
  through the session manager of the host, which the sandbox does not touch;
- the bytes that children read and write are not counted, only their processor
  time;
- the engine writes a first report while it starts, before anybody can listen. No
  event tells of it, so it is not among the publications. Its memory, time and
  bytes are in those of the first phase;
- the cost in the browser is not measured here. The browser suites have budgets
  of their own.

### Schedule

An engine is watched while it polls by itself, until the harness stops it. The
instants come from its events. Each must match a request of its own that the fake
provider received, and each request must belong to a run that was reported. A poll
is *late* after a cadence and a quarter, and *absent* after one and a half: the
time is then nearer to two of them. Rejected are

- an absent poll, and three cadences without any;
- polls that all come late, so that there are fewer than the cadence promises;
- a poll before half a cadence is over, unless it catches up after a gap;
- a poll without a result, which the reference reports as a warning;
- requests that no run accounts for, and runs without a request.

A time in which none could be expected, because the machine slept, the source was
disabled or the provider failed, is declared with its reason. It is listed apart,
with the time until the next poll, and never forgiven silently.

The check shortens the cadence to 2.5 seconds by altering the reference, so that
it sees several polls in a few seconds. `bun run verification endure <minutes>`
leaves the reference alone at its own cadence instead, for up to a day, on a
machine that must stay awake. Plan 163 asks for 24 hours of that, which no
verification run contains.

### Budgets

[`budgets.json`](../tools/verification/measure/budgets.json) holds the limits of
plan 163, each for one counter of one phase. They are provisional: the packet
reports which ones the reference meets and fails on none of them. A run of five
is judged by its worst value. Two implementations are also compared phase by
phase, for what no budget of the engine's own process shows. A candidate may not
hold 32 MiB more than the reference in other processes, publish more often, run
its sources less often, or have more runs without success. Its own processor
time, memory and bytes are for the budgets alone.

The reference, worst of five runs. Memory is that of the engine and everything it
started; for the last two rows, that of the page server and of the command line.

| | Memory at its peak | Memory at the end | Processor | Written | Publications |
| --- | ---: | ---: | ---: | ---: | ---: |
| First collection of 16,000 Sessions | 757 MiB | 534 MiB | 8.0 s | 304 MiB | 1 |
| One more answer in a Session | 822 MiB | 533 MiB | 3.7 s | 206 MiB | 1 |
| 100 files written again | 1,203 MiB | 940 MiB | 3.9 s | 207 MiB | 1 |
| A new quota and nothing else | 1,178 MiB | 876 MiB | 3.3 s | 221 MiB | 1 |
| First publication of 50,000 Sessions | 1,608 MiB | 1,365 MiB | 13.4 s | 784 MiB | 1 |
| 50 new quotas and nothing else | 382 MiB | 261 MiB | 14.2 s | 727 MiB | 50 |
| Left alone for a minute | 444 MiB | 181 MiB | 1.0 s | 0.0 MiB | 0 |
| Page server | 99 MiB | 99 MiB | 0.4 s | 2.4 MiB | — |
| Report on the command line | 503 MiB | 451 MiB | 1.1 s | 0.3 MiB | — |

A quota alone always writes the whole report again. More than 50,000 Sessions are
never published: the publication fails and is tried again for ever, while readers
keep the previous report. `publication-160000` therefore has no numbers.

## Packets, receipts and status

A packet is a unit of harness work with declared checks, prerequisites and a
stop condition. A receipt records one attempt and is never edited. The state of
a packet is derived: its latest receipt must pass, match the current reference,
lockfiles, toolchain and verifier code, and rest on the receipts its
prerequisites still have. Anything else is stale, and `status` names the input
that moved.

`bun run verification verify --record` files receipts in
[`register/receipts`](../tools/verification/register/receipts). The digest
inside a receipt catches corruption and careless edits, not a forger. A receipt
from an untrusted branch proves nothing: run the packet again.

A *challenge* is a check that injects one fault. It passes only when the
expected detector rejects it, once, for the expected reason. Silence or another
rejection fails the challenge. A crash makes it invalid.

To see a rejection, run `bun run verification control <fault>`. It puts one fault
in the reference, judges it like a port and fails with what gave it away.

### Interruption

A run notes each result before it prints it, in `register/interrupted-run.json`,
which Git ignores. The same command goes on from there after a crash, a kill or a
reboot. It keeps every result it finds, failures included, repeats the check that
was cut short and removes the directory that check left, unless `TMPDIR` is
another one by then. The receipt names the checks that were resumed.

What was interrupted is taken over only if nothing moved that it rests on:

| Said on the terminal | Why the run starts over |
| --- | --- |
| `resume.stale` | The verifier, the reference, a lockfile, the pinned toolchain or a prerequisite changed, or another receipt of a packet that had ended was filed since. Named for each packet; the others are kept |
| `resume.altered` | The note was edited or cut short |
| `resume.other-command` | Another set of checks had been asked for |

A note that is under version control is refused altogether, with
`resume.committed`: it did not come from a run on this machine. If an earlier
packet fails when it is made again, the run ends there and the note keeps what it
holds of a later one.

One moment leaves something behind. `H5.schedule-holds` suspends an engine for a
few seconds. A run killed just then leaves three stopped processes, which use no
processor and hold no result. `pkill -CONT -x nsenter` ends them.

Two runs cannot share a register: the second one is refused while the first one
lives. To start over on purpose, delete the note.

### Protected expectations

What a port is held to is everything under `tools/verification`: scenarios,
normalization rules, approved differences, budgets, the measured reference and
the declared checks. A port that could change it could make its own fault pass.
Two rules prevent that:

- a change of the harness is a pull request of its own. `bun run verification
  guard <commit>` refuses a commit that changes both the harness and the
  product. It names the files. Documentation, repository tools and the JSON, lock
  and Markdown files at the root may go with either. The tools that start the
  product belong to the product. So do `tools/build-candidate.ts`, which builds what
  is judged, and `tools/check-rust-*.ts`, which checks what a port claims;
- the reviewed revision judges. The guard reads the candidate as Git objects and
  runs none of its files. It must be started from a checkout of the revision the
  candidate is based on, and it refuses to run from altered files. CI does this
  for every pull request that touches the harness.

`H6.protects-expectations` demonstrates it. A branch makes a scenario ask an easier
question, so that one product fault passes by the branch's own harness. The
reviewed harness still rejects that fault, and the guard rejects the branch.

The workflow file of a pull request comes from that pull request. A change of
`.github/workflows/pr-checks.yml` can therefore remove the guard, and only a
reviewer or a rule of the hosting service can prevent that. The guard runs before
anything of the pull request does. The run after it does not: `package.json` and
the lockfile decide what is installed, so a change of them deserves the same
attention.

### CI

| Change | What runs |
| --- | --- |
| The harness itself | The guard, then the complete run |
| A push to `main` | The complete run |
| The toolchain only: `package.json`, `bun.lock`, `bunfig.toml` or the workflow | The guard, then the fast run |
| Anything else | Nothing yet. The first port packet connects its own run |

Either run is cut in parts, which run side by side with `verify --part`. The
matrix of the job `verification-parts` says which packets are in which part. Every
packet has to be in exactly one, and `tools/pr-checks-verification-parts.test.ts`
fails when a new one is forgotten. `packets/registry.test.ts` fails when a scenario
of `scenarios/scenarios.ts` or a fault of the lists in `faults/` is in no packet, or
in two. One that is taken out of its list is missed by no test.

A part has 30 minutes. A new scenario goes into the packet that fits it, and a
packet that takes more than about 18 minutes in CI is cut:

| Packet | What its scenarios are about |
| --- | --- |
| H9 | The histories of the coding tools but Cursor, and what is collected from them |
| H10 | The work around Sessions: Claude Desktop, checkouts and pull requests |
| H11 | What is added to Sessions, shown of them, refused, or carried to another machine |
| H12 | The histories of Cursor: its conversations, and the usage exports that somebody imports |
| H13 | The tasks that somebody follows: what they are made of, and the page that shows them |
| H14 | The tickets of Jira, and the tasks that wait for one |
| H15 | The reviews that somebody asks for on a page: who does them, what the reviewer is handed, what is told of them, and what becomes of one whose engine is gone |
| H16 | The Skills, as the page of them shows and changes them |
| H17 | The same reviews of changes that are no plain edit of one file, by reviewers that do not just answer, and what keeps an account from one |

Packets rest on each other, and a part does not wait for the others. Within a
part the order holds, and nothing runs that rests on a packet of the same part
which failed. What a part takes for granted from another one is printed as
`restsOn`. So a part alone proves nothing. The job `Verification Harness` needs
all of them, runs whatever became of them, and passes only if each one passed. It
is the one to require. No packet reads what another one found. They only share
clean runs of the reference, which a part makes again where it needs them: H3, H4
and H7 stay together because they use the same ones.

Receipts are recorded by hand after a complete run on the machine that measured
the baseline. CI repeats the checks and does not read them.
