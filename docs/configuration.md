# Configuration

ai-usage reads two configuration files and one identity file.

| File | Who writes it | What it says |
| --- | --- | --- |
| `~/.config/ai-usage/config.json` | the operator, and the engine for the settings the interface changes | everything |
| `ai-usage.config.ts` of the installation | whoever installs ai-usage | `cursor`, `projectAliases`, `projectGroups` and `skills` |
| `~/.config/ai-usage/machine.json` | the engine, once | the id and the label of this machine |

The installation has the last word. `cursor` combines setting by setting, and so
do `skills`, `skills.targets` and `skills.connectors`. `projectAliases` and
`projectGroups` of the installation replace those of the home as a whole.

`campaignLabelOverrides`, `delegation`, `github`, `jira`, `routing` and
`sourcePolicies` say how the accounts and the work of one person are used. They
are refused in an installation.

A relative path in `cursor`, in either file, starts at the installation, wherever
the program was started. Write the paths of `skills` as absolute ones: a relative
one starts wherever the program was started. No path expands `~`.

`AI_USAGE_ROOT_DIR` names another installation. The other variables are in the
[development guide](development.md).

The home directory of ai-usage is private. A `config.json` or a `machine.json`
that is a link, or that has a second name, is refused.

The home file is read tolerantly: a setting that this version does not know, at
the top, in `cursor`, in an alias or in a group, stays in the file and does
nothing. An unknown setting in `github`, `jira`, `routing` or `delegation`, or a
value of the wrong type anywhere, makes the whole file unusable. Collection then
stops, and what is already stored stays readable. An error names the file and
never repeats a value of it.

## Rust candidate

The [Rust candidate](architecture.md#rust-candidate) never runs the code of an
installation. It reads the same settings as data, from `ai-usage.config.json`
beside the place of `ai-usage.config.ts`:

```json
{
  "$schema": "./crates/ai-usage-config/ai-usage.config.schema.json",
  "cursor": { "usageExportDir": "./.ai-usage/cursor-exports" }
}
```

`$schema` lets an editor check and complete the file. The path above is the one
from a checkout. It configures nothing.

An installation that only has `ai-usage.config.ts` is refused, with the name of
that file: its settings would otherwise be lost without a word. Once
`ai-usage.config.json` is there, the candidate no longer looks at the module.

`bun --no-env-file tools/export-config.ts` writes the JSON file of this checkout
from its module, or of the installation that `AI_USAGE_ROOT_DIR` names. It runs
the module once, in a process of its own with the environment `bun run start`
gives the application, so a setting that the module computes is written with the
value it has at that moment. A setting that JSON cannot say, or that the candidate
does not accept, is refused with its place, and then nothing is written. A JSON
file that is there and says something else is first copied beside itself, as
`ai-usage.config.json.<time>.bak`. The file is no more open to other people than
the module and the file it replaces. The module stays: the TypeScript application
still reads it, and a later change of one file does not reach the other.

This file is new, so nothing older has to stay readable: an unknown setting is
refused with its place, such as `unknown field: cursor.usageExportsDir`. The
rules of the home file, of `machine.json` and of the environment do not change.
An error also says where the setting that is wrong stands, and never its value. A
name that is not a short word is told by its position, such as
`github.hostAliases[2]`, because it may hold something private.
