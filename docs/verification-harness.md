# Verification harness

The harness in [`tools/verification`](../tools/verification) can prove a
migration claim wrong. It rebuilds one pinned commit of ai-usage, the
*reference*, and compares observable behavior against it. It ships with no
product code, uses synthetic data only and never reads this checkout's
sources as the reference.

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
```

The reference lives in `~/.cache/ai-usage-verification`, or in the absolute
path `AI_USAGE_VERIFICATION_CACHE` names. It comes from the Git objects of the
pinned commit. The clone also needs the history down to the older `main` commit
that plan 163 was written from, because the harness checks that descent.

| Exit code | Meaning |
| ---: | --- |
| 0 | Every requirement of the invoked scope passed |
| 1 | A requirement failed, or a deliberate fault went undetected |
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
