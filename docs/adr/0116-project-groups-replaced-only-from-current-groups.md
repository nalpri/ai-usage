# ADR 0116: Project groups are replaced only from the groups the config still holds

- **Status**: Consolidated under [ADR 0009](README.md#product-and-storage) (2026-12-12)
- **Date**: 2026-12-07
- **Extends**: 0009 (the engine is the sole writer), 0076 (browser boundary)

## Context

The web's project group editor and the report's warning cleanup save the
whole list of project groups with the engine command
`replace-project-groups-by-reference`. The command already names `revision`,
the served publication revision whose groups the editor read; the engine used
it only to resolve the opaque source references, then replaced the config's
groups without comparing anything. A save built from groups that another tab,
a cleanup, a config edit or the CLI had changed since silently overwrote them.

The browser tried to close part of that gap on its own (plan 138, packet H): a
probe of the report's read (`ReportGroupsRead`, `saveProjectGroupsAtRevision`,
`reportDestinationReadSinceInvalidation`, the live report's `readRevision`)
refused a save while the report had not been read again, and refused every
save while an open session detail kept a revision older than the current
publication. The probe saw only its own tab, and the second refusal fired
after any publication, a collection cycle included, even when no group had
changed.

Every served revision already stores the project groups of the config it was
published from: `projectGroupConfigs` in its support (the list the editor
shows) and, captured from the same config, in its served local context. The
groups the editor read can be recovered from the revision the command names,
with no new field and no stored-format change.

## Decision

1. **One rule.** A replacement of the project groups by reference is accepted
   only when the config's current project groups equal the project groups of
   the served revision the command names. The comparison runs inside the
   locked config update (`updateAiUsageConfig`), against the config the write
   replaces; a refusal writes nothing. The engine is the only writer of the
   config and the only place that sees every writer, so the rule lives there.
   The served groups are the revision's support `projectGroupConfigs`, read
   with the support reader the command already used to resolve its references
   (`queryServedReportRevisionSupport`; the engine runtime reads the store
   through the writer facade only); the current groups are
   `config.projectGroups ?? []` of the home config.
2. **Equality.** Both lists are parsed by `parseProjectGroupConfigs` and
   compared in order, field by field: id, name, and each source selector's
   `gitRemote`, `machineId`, `project` and `sourcePath`. A reorder only comes
   from a write, so it counts as a change.
3. **One code for both sides of the rule.** A refusal is the control error
   code `project-groups-stale`, stable message "The project groups changed
   after they were read.", retry `never`. A source reference the named
   revision does not know (neither its groups nor its report projects) is the
   same stale read seen from the other side, and gets the same code; it
   replaces the generic `command-rejected` it had. So does a named revision
   the support reader refuses as expired (a superseded revision past its
   served-revision TTL, five minutes today) or as unavailable: the groups that
   were read can no longer be checked, which the view leaves by reading again.
4. **No protocol bump.** `USAGE_ENGINE_PROTOCOL_VERSION` stays 4. Engine, web,
   CLI and MCP are built and started from one checkout against one
   rendezvous; a client that did not know the code would read the answer as an
   invalid response, which still says the command failed.
5. **The web answer.** The web server maps `project-groups-stale` on
   `projectGroup.save` to the declared `Conflict` with reason
   `project-groups-stale` and the sentence "Project groups changed since this
   report was read. Save again once it shows the new data." Every other failure
   keeps the `EngineUnavailable` answer. A refused save keeps the editor's
   draft and invalidates the current report aliases, as a success does, so the
   report is read again. A second attempt starts from the current groups once
   the view shows them: while a session detail is open the view keeps its
   revision, the read again returns the same groups, and every retry is
   refused until the detail closes (unless the config's groups return to the
   ones that revision holds).
6. **The client probe is deleted.** `ReportGroupsRead`,
   `saveProjectGroupsAtRevision`, `reportDestinationReadSinceInvalidation` and
   `readRevision` are gone. A save names the revision its groups were read at
   (the editor: the breakdown's revision; the warning cleanup: the revision of
   the groups it loaded). `createProjectGroupSave` stays: one save at a time on
   a client, pending until the read it triggers has landed, which gives the
   immediate sentence for two senders in one tab.
7. **The editor saves only from the groups of the revision it names.** Two
   parts, both on the client:
   - *The list follows the revision on screen.* The editor is told the
     revision its groups were read at (the breakdown's, the one its save
     names) and reads its list again from the view whenever that revision
     changes, even when the view hands the same groups array: Query's
     structural sharing keeps the reference of deep-equal groups across
     revisions, so a change of array alone would miss a revision whose groups
     equal the older ones while the editor still lists groups its own save
     wrote (`projectGroupEditorListAfterView`). Only the list is read again;
     the name being typed, the selected sources, the renames being typed and
     the focus stay, as they did when the groups changed. A rename being typed
     for a group the new revision no longer holds disappears with its row.
   - *No save from the editor's own write while the view has not moved.*
     After an accepted save the editor keeps its own write only while its
     list is still the one the save was built from, that is while the list
     was read at the revision the save named (the editor reads that revision
     before it sends the save; `projectGroupEditorListAfterSave`). A live save
     stays pending until the read it triggers has landed, and that read may
     land on a later revision of another writer: the list has then already
     been read again from the view, and it stays what the view gave. Kept
     there, the editor's own write would be labelled with the later revision,
     and the next save, sent at it, would undo the other writer's change.
     When the view has not moved, the editor shows the groups it wrote, which
     no revision the view has read holds. While the view still shows the
     revision that save was built on (a session detail keeps it, or the
     publication has not been read yet), a later save from the editor is
     refused on the client with the same sentence and sent nowhere
     (`createEditorProjectGroupPersist`). Sent at that revision, it would pass
     the engine's comparison as soon as another writer put the groups back to
     that revision's, and undo that writer's change.

   Without the first part, the second would not be enough: once the view
   moved to a later revision whose groups equal the older ones, the editor
   would still list its own write and send it at the new revision, which the
   engine would accept. The same holds for the view moving while the save is
   pending, which is why the second part keeps the editor's own write only
   while the list is still read at the revision the save named. The warning cleanup needs neither part: it saves from
   the groups of the revision it names.

## Consequences

- An open session detail no longer refuses a save after a publication that
  wrote no project group; only a save whose groups really changed underneath
  is refused, within the expiry window below.
- A save from a tab that has not heard of another tab's, a cleanup's or a hand
  edit's change is refused instead of overwriting it.
- **Remaining limit.** After one's own accepted save, a second save from the
  same view is refused until the view shows a revision later than the one the
  first save named: by the editor itself (decision 7), or by the engine for
  the warning cleanup. With a session detail open that means closing it; the
  report's freshness line already names that way out. Likewise, after a save
  the engine refused, every retry from a view a session detail holds is
  refused until the detail closes (unless the config's groups return to the
  ones that revision holds; decision 5). Once the view shows a later
  revision, the editor lists that revision's groups (decision 7), including
  when the view moved while the editor's own save was pending, so what it
  then saves cannot bring back a group that another writer removed in
  between.
- **Expiry window.** A view held on a superseded revision can save only while
  that revision has not expired (five minutes after the publication that
  superseded it). Past that, even with no group change, the save is refused as
  stale until the view reads again: with a session detail open, until it
  closes.
- A repository `ai-usage.config.ts` that defines `projectGroups` overrides the
  home config at publication, so the served groups are the repository's while
  the write replaces the home config's: every save by reference is then
  refused. Such a save had no visible effect before either; no repository
  config of this project defines project groups.
- The by-value command `replace-project-groups`, which no client sends outside
  tests, stays unconditional.

## Rejected alternative

A hash of the groups, or a config revision, carried by the command. It would
add a field to the control contract and to the browser contract for a value
the served revision the command already names determines; the revision is
exactly what the editor read.

## Evidence

- `packages/usage-engine-runtime/src/live.ts` (`replaceProjectGroupsByReference`,
  `resolveReferencedProjectGroups`, `sameProjectGroups`) and the group
  "project group replacement by reference against the current groups" in
  `live.test.ts`.
- `packages/usage-engine-control/src/contracts.ts`, `errors.ts`.
- `apps/web/src/server/report-payload.server.ts` (`saveProjectGroupsForServer`),
  `apps/web/src/lib/query/options/report.ts` (`saveProjectGroupsMutationOptions`),
  `apps/web/src/lib/features/report/actions/project-group-save.test.ts`.
- `apps/web/src/lib/features/report/actions/project-group-editor-list.ts` and
  its test; the browser rows on project group saves in
  `apps/web/e2e/production-report.spec.ts`.
- Plan 138 (`plans/138-web-states-tell-the-truth.md`), packet H and its
  execution note of 2026-12-07.
