/**
 * Frozen corpus of the home configuration files (ADR 0075 rule 3, "Reads only widen").
 *
 * Each sample is the exact text a public writer (`updateAiUsageConfig`, `writeMachineConfig`) stored on the
 * commit named beside it. A test writes that text into a temporary private home and reads it back through the
 * public readers, never through the parser alone. The `config.json` sample uses every top-level field the
 * reader accepts.
 *
 * The samples are append-only. A change that makes one of them fail narrows a persisted shape: it needs a
 * migration under ADR 0075, not an edit of the sample. When a writer starts storing a new field, append a
 * sample for it with its own `written by` line.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Effect } from 'effect';
import { createLocalHistoryStorage, LocalHistoryStorage } from './local-history';
import { readAiUsageConfig, readMachineConfigIfPresent } from './machine-config';
import { readLocalRoutingDeclarations } from './routing-config';

// written by 449b133f, 2026-12-05
const CONFIG_JSON = `{
  "campaignLabelOverrides": [
    {
      "campaignKey": "machine-corpus:codex:root-a",
      "label": "Corpus campaign"
    }
  ],
  "cursor": {
    "clusterGapMs": 1800000,
    "maxSessionSpanMs": 14400000,
    "reconcileWindowMs": 600000,
    "usageExportDir": "/work/example/cursor-exports",
    "usageExportPaths": [
      "/work/example/cursor-usage.csv"
    ],
    "user": "corpus-user@example.test"
  },
  "delegation": {
    "defaults": {
      "maxAttempts": 2,
      "reservePercent": 25
    },
    "models": [
      {
        "declaredAt": "2026-12-01T08:00:00Z",
        "discouragedFor": [
          "documentation"
        ],
        "harnesses": [
          "claude-code"
        ],
        "id": "opus",
        "nativeId": "claude-opus-4-1",
        "provider": "anthropic",
        "recommendedFor": [
          "correctness"
        ]
      }
    ],
    "preferences": {
      "harnesses": [
        "claude-code"
      ],
      "models": [
        "claude-opus-4-1"
      ],
      "nearResetMinutes": 45
    },
    "routes": [
      {
        "accountScope": "personal",
        "context": "personal",
        "harness": "claude-code"
      }
    ],
    "rules": [
      {
        "effect": "forbid",
        "id": "no-work-on-personal",
        "match": {
          "githubOwner": "corpus-org"
        },
        "routes": {
          "contexts": [
            "personal"
          ]
        }
      }
    ]
  },
  "github": {
    "accounts": [
      {
        "ghUser": "corpus-user",
        "host": "github.com",
        "owner": "corpus-owner"
      }
    ],
    "enabled": true,
    "hostAliases": {
      "github-alias.example.test": "github.com"
    },
    "sharedBranches": [
      "release"
    ]
  },
  "jira": {
    "enabled": true,
    "handedOffStatuses": [
      "In Review"
    ],
    "site": "corpus.example.test"
  },
  "projectAliases": [
    {
      "match": [
        "/work/example/project*"
      ],
      "name": "project"
    }
  ],
  "projectGroups": [
    {
      "id": "corpus-group",
      "name": "Corpus group",
      "sources": [
        {
          "machineId": "machine-corpus",
          "sourcePath": "/work/example/project"
        }
      ]
    }
  ],
  "routing": {
    "executors": [
      {
        "accountScope": "personal",
        "authorization": "allowed",
        "capabilities": [
          "read-only-review"
        ],
        "declaredAt": "2026-12-01T08:00:00.000Z",
        "harness": "claude-code",
        "machineId": "machine-corpus",
        "quality": "review-capable",
        "subscription": "verified",
        "targets": [
          {
            "kind": "any-local-session"
          }
        ]
      }
    ],
    "reviewTargets": [
      {
        "checkoutPath": "/work/example/project/",
        "label": "main"
      }
    ]
  },
  "skills": {
    "ignoredTargetFindings": [
      "claude:duplicate-skill"
    ],
    "projectPaths": [
      "/work/example/project"
    ],
    "projectsRootPath": "/work/example",
    "sourceRepoPath": "/work/example/skills"
  },
  "sourcePolicies": {
    "codex.sessions": {
      "enabled": false
    }
  }
}
`;

// written by 449b133f, 2026-12-05
const MACHINE_JSON = `{
  "id": "machine-corpus",
  "label": "Corpus workstation"
}
`;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

/** A temporary home whose private `.config/ai-usage` holds the given files, as the writers leave them. */
const homeWith = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const home = await mkdtemp(path.join(tmpdir(), 'ai-usage-config-corpus-'));
  roots.push(home);
  const directory = path.join(home, '.config', 'ai-usage');
  await mkdir(directory, { mode: 0o700, recursive: true });
  for (const [name, text] of Object.entries(files)) {
    await writeFile(path.join(directory, name), text, { encoding: 'utf8', mode: 0o600 });
  }
  return home;
};

const readFromHome = <A, E>(home: string, effect: Effect.Effect<A, E, LocalHistoryStorage>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))));

describe('home configuration corpus (append-only samples, ADR 0075 rule 3)', () => {
  test('a config.json using every top-level field still reads as written', async () => {
    const home = await homeWith({ 'config.json': CONFIG_JSON });

    expect(await readFromHome(home, readAiUsageConfig)).toEqual({
      campaignLabelOverrides: [{ campaignKey: 'machine-corpus:codex:root-a', label: 'Corpus campaign' }],
      cursor: {
        clusterGapMs: 1_800_000,
        maxSessionSpanMs: 14_400_000,
        reconcileWindowMs: 600_000,
        usageExportDir: '/work/example/cursor-exports',
        usageExportPaths: ['/work/example/cursor-usage.csv'],
        user: 'corpus-user@example.test',
      },
      delegation: {
        defaults: { maxAttempts: 2, reservePercent: 25 },
        models: [
          {
            declaredAt: '2026-12-01T08:00:00Z',
            discouragedFor: ['documentation'],
            harnesses: ['claude-code'],
            id: 'opus',
            nativeId: 'claude-opus-4-1',
            provider: 'anthropic',
            recommendedFor: ['correctness'],
          },
        ],
        preferences: { harnesses: ['claude-code'], models: ['claude-opus-4-1'], nearResetMinutes: 45 },
        routes: [{ accountScope: 'personal', context: 'personal', harness: 'claude-code' }],
        rules: [
          {
            effect: 'forbid',
            id: 'no-work-on-personal',
            match: { githubOwner: 'corpus-org' },
            routes: { contexts: ['personal'] },
          },
        ],
      },
      github: {
        accounts: [{ ghUser: 'corpus-user', host: 'github.com', owner: 'corpus-owner' }],
        enabled: true,
        hostAliases: { 'github-alias.example.test': 'github.com' },
        sharedBranches: ['release'],
      },
      jira: { enabled: true, handedOffStatuses: ['In Review'], site: 'corpus.example.test' },
      projectAliases: [{ match: ['/work/example/project*'], name: 'project' }],
      projectGroups: [
        {
          id: 'corpus-group',
          name: 'Corpus group',
          sources: [{ machineId: 'machine-corpus', sourcePath: '/work/example/project' }],
        },
      ],
      routing: {
        executors: [
          {
            accountScope: 'personal',
            authorization: 'allowed',
            capabilities: ['read-only-review'],
            declaredAt: '2026-12-01T08:00:00.000Z',
            harness: 'claude-code',
            machineId: 'machine-corpus',
            quality: 'review-capable',
            subscription: 'verified',
            targets: [{ kind: 'any-local-session' }],
          },
        ],
        reviewTargets: [{ checkoutPath: '/work/example/project/', label: 'main' }],
      },
      skills: {
        ignoredTargetFindings: ['claude:duplicate-skill'],
        projectPaths: ['/work/example/project'],
        projectsRootPath: '/work/example',
        sourceRepoPath: '/work/example/skills',
      },
      sourcePolicies: { 'codex.sessions': { enabled: false } },
    });
  });

  test('a machine.json still reads as this machine identity', async () => {
    const home = await homeWith({ 'machine.json': MACHINE_JSON });

    expect(await readFromHome(home, readMachineConfigIfPresent)).toEqual({
      id: 'machine-corpus',
      label: 'Corpus workstation',
    });
  });

  test('the sections parsed entry by entry later still parse without an issue', async () => {
    const home = await homeWith({ 'config.json': CONFIG_JSON, 'machine.json': MACHINE_JSON });

    const routing = await readLocalRoutingDeclarations(home);

    expect(routing.machineId).toBe('machine-corpus');
    expect(routing.issues).toEqual([]);
    expect(routing.reviewTargetIssues).toEqual([]);
    expect(routing.delegation.issues).toEqual([]);
    expect(routing.declarations.map(({ harness, machineId }) => ({ harness, machineId }))).toEqual([
      { harness: 'claude-code', machineId: 'machine-corpus' },
    ]);
    expect(routing.reviewTargets).toHaveLength(1);
    expect(routing.githubAccounts).toEqual([{ ghUser: 'corpus-user', host: 'github.com', owner: 'corpus-owner' }]);
  });
});
