/**
 * Frozen corpus of the portable documents an operator carries between machines (ADR 0075 rule 3, "Reads only
 * widen"): manual merge bundles (versions 1 to 3) and CLI snapshots (schema versions 1 to 3).
 *
 * Each sample is the exact text of one document, as a string literal. The current samples were written on the
 * commit named beside them with the public writers (`createUsageMergeBundle`, `createUsageSnapshot`); the legacy
 * merge rows carry the genuine pre-VCS hashes a version 1 or 2 writer stored (fingerprint without `vcs`, content
 * hash over that fingerprint). Every sample is read through the public parsers (`parseUsageMergeBundle`,
 * `parseUsageSnapshot`) and its parsed result is pinned whole.
 *
 * The samples are append-only. A change that makes one of them fail, or changes its parsed result, narrows or
 * changes a portable format: it needs a decision, not an edit of the sample. When a writer starts emitting a new
 * field, append a sample for it with its own `written by` line.
 *
 * The envelope characterization tables below were recorded on f9f963c1, before the envelopes were expressed as
 * schemas. Each case is accepted (with a digest of the exact parsed output, key order included) or refused (with
 * the exact message). Only the cases plan 148 decision 4 changes on purpose (a present, unsupported version
 * together with another fault now reports the version) may change, each one named in the commit that changes it.
 */
import { describe, expect, test } from 'bun:test';
import { parseUsageMergeBundle, parseUsageMergeBundleValue, usageContentHash } from './merge-bundle';
import { MAX_PORTABLE_USAGE_ROWS } from './portable-usage';
import { parseUsageSnapshot } from './snapshot';

// written by f9f963c1, 2026-12-07 (a version 1 bundle: no modelSegments, no source.vcs, pre-VCS hashes)
const MERGE_BUNDLE_V1 = `{
  "version": 1,
  "machine": {
    "id": "machine-corpus",
    "label": "Corpus workstation"
  },
  "generatedAt": "2026-05-02T00:00:00.000Z",
  "rows": [
    {
      "date": "2026-05-01T09:00:00.000Z",
      "endDate": "2026-05-01T09:02:00.000Z",
      "harness": "Codex",
      "provider": "OpenAI",
      "name": "Legacy v1 session",
      "model": "gpt-5",
      "project": "corpus-project",
      "tokIn": 100,
      "tokOut": 40,
      "tokCr": 10,
      "tokCw": 0,
      "costActual": 0.25,
      "costApprox": 0.00052625,
      "costKnown": true,
      "calls": 2,
      "durationMs": 120000,
      "turns": 0,
      "tools": 0,
      "linesAdded": null,
      "linesDeleted": null,
      "source": {
        "harnessKey": "codex",
        "sourceSessionId": "corpus-legacy-1",
        "sourcePath": "/work/example/legacy-1.jsonl",
        "machineId": "machine-corpus",
        "machineLabel": "Corpus workstation"
      },
      "activeDate": "2026-05-01T09:02:00.000Z",
      "sessionLabel": "Legacy v1 session",
      "tokenTotal": 150,
      "freshTokens": 140,
      "lineDelta": null,
      "sourceFingerprint": "cdf63684a6614f9b00fe75110f90fa88b73ce07cebd18ddc31e1b6807d87d456",
      "rowKey": "v1:machine-corpus:codex:corpus-legacy-1",
      "status": "active",
      "contentHash": "fa68dfb5cab77d10778d20fa484507d761ebd5201715cf8ef4999a88aa6f58f7"
    }
  ],
  "warnings": []
}
`;

// written by f9f963c1, 2026-12-07 (a version 2 bundle: modelSegments and delegated sessions, no source.vcs, pre-VCS hashes)
const MERGE_BUNDLE_V2 = `{
  "version": 2,
  "machine": {
    "id": "machine-corpus",
    "label": "Corpus workstation"
  },
  "generatedAt": "2026-05-02T00:00:00.000Z",
  "rows": [
    {
      "date": "2026-05-01T09:00:00.000Z",
      "endDate": "2026-05-01T09:02:00.000Z",
      "harness": "Codex",
      "provider": "OpenAI",
      "name": "Legacy v2 session",
      "model": "gpt-5",
      "modelSegments": [
        {
          "costApprox": 0.2,
          "costKnown": true,
          "model": "gpt-5",
          "tokCr": 10,
          "tokCw": 0,
          "tokIn": 100,
          "tokOut": 0
        },
        {
          "costApprox": 0,
          "costKnown": false,
          "model": "gpt-5-mini",
          "tokCr": 0,
          "tokCw": 0,
          "tokIn": 0,
          "tokOut": 40
        }
      ],
      "models": [
        "gpt-5",
        "gpt-5-mini"
      ],
      "project": "corpus-project",
      "tokIn": 100,
      "tokOut": 40,
      "tokCr": 10,
      "tokCw": 0,
      "costActual": 0.25,
      "costApprox": 0.2,
      "costKnown": false,
      "calls": 2,
      "durationMs": 120000,
      "turns": 0,
      "tools": 0,
      "linesAdded": null,
      "linesDeleted": null,
      "source": {
        "harnessKey": "codex",
        "sourceSessionId": "corpus-legacy-2",
        "delegatedSessions": [
          {
            "harness": "codex",
            "sourceSessionId": "00000000-0000-4000-8000-0000000000c1"
          }
        ],
        "machineId": "machine-corpus",
        "machineLabel": "Corpus workstation"
      },
      "activeDate": "2026-05-01T09:02:00.000Z",
      "sessionLabel": "Legacy v2 session",
      "tokenTotal": 150,
      "freshTokens": 140,
      "lineDelta": null,
      "sourceFingerprint": "ef2f8f5f09ed87a94bcaf61fff817f01f81536a76d3a3130305435b7f763a4d1",
      "rowKey": "v1:machine-corpus:codex:corpus-legacy-2",
      "status": "superseded",
      "contentHash": "269d7245230258e40804ccbecb68c8e02781b101d8d052e15f04dbaa1583587a"
    }
  ],
  "warnings": [
    {
      "message": "Corpus warning",
      "operation": "collect",
      "harness": "codex"
    }
  ]
}
`;

// written by f9f963c1, 2026-12-07 (a version 3 bundle: source.vcs, modelSegments, delegated sessions, each row status)
const MERGE_BUNDLE_V3 = `{
  "version": 3,
  "machine": {
    "id": "machine-corpus",
    "label": "Corpus workstation"
  },
  "generatedAt": "2026-05-02T00:00:00.000Z",
  "rows": [
    {
      "date": "2026-05-01T09:00:00.000Z",
      "endDate": "2026-05-01T09:02:00.000Z",
      "harness": "Codex",
      "provider": "OpenAI",
      "name": "Segmented session",
      "model": "gpt-5",
      "modelSegments": [
        {
          "costApprox": 0.2,
          "costKnown": true,
          "model": "gpt-5",
          "tokCr": 10,
          "tokCw": 0,
          "tokIn": 100,
          "tokOut": 0
        },
        {
          "costApprox": 0,
          "costKnown": false,
          "model": "gpt-5-mini",
          "tokCr": 0,
          "tokCw": 0,
          "tokIn": 0,
          "tokOut": 40
        }
      ],
      "models": [
        "gpt-5",
        "gpt-5-mini"
      ],
      "project": "corpus-project",
      "tokIn": 100,
      "tokOut": 40,
      "tokCr": 10,
      "tokCw": 0,
      "costActual": 0.25,
      "costApprox": 0.2,
      "costKnown": false,
      "calls": 2,
      "durationMs": 120000,
      "turns": 0,
      "tools": 0,
      "linesAdded": null,
      "linesDeleted": null,
      "source": {
        "harnessKey": "codex",
        "sourceSessionId": "corpus-session-1",
        "delegatedSessions": [
          {
            "harness": "codex",
            "sourceSessionId": "00000000-0000-4000-8000-0000000000c1"
          }
        ],
        "sourcePath": "/work/example/session-1.jsonl",
        "vcs": {
          "branches": [],
          "headCommit": null,
          "partial": false,
          "pullRequests": [],
          "repository": {
            "host": "github.com",
            "ownerPath": "example/corpus",
            "provenance": "harness-recorded",
            "webUrl": "https://github.com/example/corpus"
          }
        },
        "machineId": "machine-corpus",
        "machineLabel": "Corpus workstation"
      },
      "activeDate": "2026-05-01T09:02:00.000Z",
      "sessionLabel": "Segmented session",
      "tokenTotal": 150,
      "freshTokens": 140,
      "lineDelta": null,
      "sourceFingerprint": "a83bcdbd4d766646aee35e36fe8d3d959dc43da9f1e0e754fcd13e5bac9215f7",
      "rowKey": "v1:machine-corpus:codex:corpus-session-1",
      "contentHash": "f6178cdc4bdbcce84a332f05447d15a00383c607dc0129ac9123c01e4a1bf829",
      "status": "active"
    },
    {
      "date": "2026-05-01T09:00:00.000Z",
      "endDate": "2026-05-01T09:02:00.000Z",
      "harness": "Codex",
      "provider": "OpenAI",
      "name": "Superseded session",
      "model": "gpt-5",
      "project": "corpus-project",
      "tokIn": 100,
      "tokOut": 40,
      "tokCr": 10,
      "tokCw": 0,
      "costActual": 0.25,
      "costApprox": 0.00052625,
      "costKnown": true,
      "calls": 2,
      "durationMs": 120000,
      "turns": 0,
      "tools": 0,
      "linesAdded": null,
      "linesDeleted": null,
      "source": {
        "harnessKey": "codex",
        "sourceSessionId": "corpus-session-2",
        "machineId": "machine-corpus",
        "machineLabel": "Corpus workstation"
      },
      "activeDate": "2026-05-01T09:02:00.000Z",
      "sessionLabel": "Superseded session",
      "tokenTotal": 150,
      "freshTokens": 140,
      "lineDelta": null,
      "sourceFingerprint": "5491f3fcf5344c50ceac51445cb8c4e9b18a64ab6bdc083afed2a69fc5f15f22",
      "rowKey": "v1:machine-corpus:codex:corpus-session-2",
      "contentHash": "ca1b9a5f10d3b874dc64d9a5f2b02e5678e1ef2a292b919c242488a7242b9e17",
      "status": "superseded"
    },
    {
      "date": "2026-05-01T09:00:00.000Z",
      "endDate": "2026-05-01T09:02:00.000Z",
      "harness": "Codex",
      "provider": "OpenAI",
      "name": "Retired session",
      "model": "gpt-5",
      "project": "corpus-project",
      "tokIn": 100,
      "tokOut": 40,
      "tokCr": 10,
      "tokCw": 0,
      "costActual": 0.25,
      "costApprox": 0.00052625,
      "costKnown": true,
      "calls": 2,
      "durationMs": 120000,
      "turns": 0,
      "tools": 0,
      "linesAdded": null,
      "linesDeleted": null,
      "source": {
        "harnessKey": "codex",
        "sourceSessionId": null,
        "artifactPath": "/work/example/export.csv",
        "machineId": "machine-corpus",
        "machineLabel": "Corpus workstation"
      },
      "activeDate": "2026-05-01T09:02:00.000Z",
      "sessionLabel": "Retired session",
      "tokenTotal": 150,
      "freshTokens": 140,
      "lineDelta": null,
      "sourceFingerprint": "b13dddadbe18befba7ca3c8cb182238ee351f6b58ece687021497a6ddba7a483",
      "rowKey": "v1:machine-corpus:codex:02f1202ccadeffffe247dfade63200879ab777abd9f66a40d0d195ee05a94ade",
      "contentHash": "4611874ea3ee783288e56bc44d306d1ba9e93b07bc8f137ab77deffc9c70f2d6",
      "status": "deleted"
    }
  ],
  "warnings": [
    {
      "message": "Corpus warning",
      "operation": "collect",
      "harness": "codex"
    }
  ]
}
`;

// written by f9f963c1, 2026-12-07 (schema version 1: appVersion null, no hostname, no warnings, datasets or facets)
const SNAPSHOT_V1 = `{
  "schemaVersion": 1,
  "snapshotId": "00000000-0000-4000-8000-00000000a001",
  "generatedAt": "2026-05-02T00:00:00.000Z",
  "machine": {
    "id": "machine-corpus",
    "label": "Corpus workstation"
  },
  "source": {
    "appVersion": null,
    "platform": "macos"
  },
  "rows": [
    {
      "date": "2026-05-01T09:00:00.000Z",
      "endDate": "2026-05-01T09:02:00.000Z",
      "harness": "Codex",
      "provider": "OpenAI",
      "name": "Snapshot v1",
      "model": "gpt-5",
      "project": "corpus-project",
      "tokIn": 100,
      "tokOut": 40,
      "tokCr": 10,
      "tokCw": 0,
      "costActual": 0.25,
      "costApprox": 0.00052625,
      "costKnown": true,
      "calls": 2,
      "durationMs": 120000,
      "turns": 0,
      "tools": 0,
      "linesAdded": null,
      "linesDeleted": null,
      "source": {
        "harnessKey": "codex",
        "sourceSessionId": "corpus-snap-1",
        "machineId": "machine-corpus",
        "machineLabel": "Corpus workstation"
      },
      "activeDate": "2026-05-01T09:02:00.000Z",
      "sessionLabel": "Snapshot v1",
      "tokenTotal": 150,
      "freshTokens": 140,
      "lineDelta": null
    }
  ]
}
`;

// written by f9f963c1, 2026-12-07 (schema version 2: appVersion and hostname, warnings, providerStatus, a future
// and a retired dataset, the retired cursor facet)
const SNAPSHOT_V2 = `{
  "schemaVersion": 2,
  "snapshotId": "00000000-0000-4000-8000-00000000a002",
  "generatedAt": "2026-05-02T00:00:00.000Z",
  "machine": {
    "id": "machine-corpus",
    "label": "Corpus workstation"
  },
  "source": {
    "appVersion": "0.5.0",
    "platform": "windows",
    "hostname": "corpus-host-2"
  },
  "rows": [
    {
      "date": "2026-05-01T09:00:00.000Z",
      "endDate": "2026-05-01T09:02:00.000Z",
      "harness": "Codex",
      "provider": "OpenAI",
      "name": "Snapshot v2",
      "model": "gpt-5",
      "modelSegments": [
        {
          "costApprox": 0.2,
          "costKnown": true,
          "model": "gpt-5",
          "tokCr": 10,
          "tokCw": 0,
          "tokIn": 100,
          "tokOut": 0
        },
        {
          "costApprox": 0,
          "costKnown": false,
          "model": "gpt-5-mini",
          "tokCr": 0,
          "tokCw": 0,
          "tokIn": 0,
          "tokOut": 40
        }
      ],
      "models": [
        "gpt-5",
        "gpt-5-mini"
      ],
      "project": "corpus-project",
      "tokIn": 100,
      "tokOut": 40,
      "tokCr": 10,
      "tokCw": 0,
      "costActual": 0.25,
      "costApprox": 0.2,
      "costKnown": false,
      "calls": 2,
      "durationMs": 120000,
      "turns": 0,
      "tools": 0,
      "linesAdded": null,
      "linesDeleted": null,
      "source": {
        "harnessKey": "codex",
        "sourceSessionId": "corpus-snap-2",
        "machineId": "machine-corpus",
        "machineLabel": "Corpus workstation"
      },
      "activeDate": "2026-05-01T09:02:00.000Z",
      "sessionLabel": "Snapshot v2",
      "tokenTotal": 150,
      "freshTokens": 140,
      "lineDelta": null
    }
  ],
  "warnings": [
    {
      "message": "Corpus warning",
      "operation": "collect",
      "harness": "codex"
    }
  ],
  "datasets": {
    "providerStatus": {
      "schemaVersion": 1,
      "generatedAt": "2026-05-01T23:00:00.000Z",
      "providers": [
        {
          "key": "codex",
          "label": "Codex",
          "generatedAt": "2026-05-01T23:00:00.000Z",
          "machineId": "machine-corpus",
          "machineLabel": "Corpus workstation",
          "source": "local-history",
          "state": "ok",
          "windows": []
        }
      ]
    },
    "futureDataset": {
      "kept": true
    },
    "cursorCommitAttribution": null
  },
  "facets": {
    "cursor": {
      "commitAttribution": [
        {
          "commitHash": "old"
        }
      ]
    },
    "retained": {
      "ok": true
    }
  }
}
`;

// written by f9f963c1, 2026-12-07 (schema version 3: source.vcs, modelSegments, delegated sessions, providerStatus,
// a future and a retired dataset, the retired cursor facet beside a retained facet)
const SNAPSHOT_V3 = `{
  "schemaVersion": 3,
  "snapshotId": "00000000-0000-4000-8000-00000000a003",
  "generatedAt": "2026-05-02T00:00:00.000Z",
  "machine": {
    "id": "machine-corpus",
    "label": "Corpus workstation"
  },
  "source": {
    "appVersion": "0.9.0",
    "platform": "linux",
    "hostname": "corpus-host"
  },
  "rows": [
    {
      "date": "2026-05-01T09:00:00.000Z",
      "endDate": "2026-05-01T09:02:00.000Z",
      "harness": "Codex",
      "provider": "OpenAI",
      "name": "Snapshot segmented",
      "model": "gpt-5",
      "modelSegments": [
        {
          "costApprox": 0.2,
          "costKnown": true,
          "model": "gpt-5",
          "tokCr": 10,
          "tokCw": 0,
          "tokIn": 100,
          "tokOut": 0
        },
        {
          "costApprox": 0,
          "costKnown": false,
          "model": "gpt-5-mini",
          "tokCr": 0,
          "tokCw": 0,
          "tokIn": 0,
          "tokOut": 40
        }
      ],
      "models": [
        "gpt-5",
        "gpt-5-mini"
      ],
      "project": "corpus-project",
      "tokIn": 100,
      "tokOut": 40,
      "tokCr": 10,
      "tokCw": 0,
      "costActual": 0.25,
      "costApprox": 0.2,
      "costKnown": false,
      "calls": 2,
      "durationMs": 120000,
      "turns": 0,
      "tools": 0,
      "linesAdded": null,
      "linesDeleted": null,
      "source": {
        "delegatedSessions": [
          {
            "harness": "codex",
            "sourceSessionId": "00000000-0000-4000-8000-0000000000c1"
          }
        ],
        "harnessKey": "codex",
        "sourceSessionId": "corpus-snap-3",
        "vcs": {
          "branches": [],
          "headCommit": null,
          "partial": false,
          "pullRequests": [],
          "repository": {
            "host": "github.com",
            "ownerPath": "example/corpus",
            "provenance": "harness-recorded",
            "webUrl": "https://github.com/example/corpus"
          }
        },
        "machineId": "machine-corpus",
        "machineLabel": "Corpus workstation"
      },
      "activeDate": "2026-05-01T09:02:00.000Z",
      "sessionLabel": "Snapshot segmented",
      "tokenTotal": 150,
      "freshTokens": 140,
      "lineDelta": null
    }
  ],
  "warnings": [
    {
      "message": "Corpus warning",
      "operation": "collect",
      "harness": "codex"
    }
  ],
  "datasets": {
    "providerStatus": {
      "schemaVersion": 1,
      "generatedAt": "2026-05-01T23:00:00.000Z",
      "providers": [
        {
          "key": "codex",
          "label": "Codex",
          "generatedAt": "2026-05-01T23:00:00.000Z",
          "machineId": "machine-corpus",
          "machineLabel": "Corpus workstation",
          "source": "local-history",
          "state": "ok",
          "windows": []
        }
      ]
    },
    "futureDataset": {
      "schemaVersion": 2,
      "payload": {
        "values": [
          1,
          true,
          null
        ]
      }
    },
    "cursorCommitAttribution": [
      {
        "commitHash": "old"
      }
    ]
  },
  "facets": {
    "retained": {
      "ok": true
    },
    "cursor": {
      "commitAttribution": null
    }
  }
}
`;

type Json = Record<string, unknown>;

const parseDocument = (text: string): Json => JSON.parse(text) as Json;

const rowsOf = (document: Json): Json[] => document.rows as Json[];

describe('portable document corpus (append-only samples, ADR 0075 rule 3)', () => {
  test('a version 1 merge bundle reads as version 3 with its rows migrated to the VCS-aware identity', () => {
    const document = parseDocument(MERGE_BUNDLE_V1);
    const [row] = rowsOf(document);

    expect<unknown>(parseUsageMergeBundle(MERGE_BUNDLE_V1)).toStrictEqual({
      version: 3,
      machine: { id: 'machine-corpus', label: 'Corpus workstation' },
      generatedAt: '2026-05-02T00:00:00.000Z',
      rows: [
        {
          ...row,
          sourceFingerprint: '86b7c0e5b5ce1234076ae6b4e2c19b94cde5ae29e97da19fca10b45a64528b20',
          contentHash: 'ad464804029ef1a7f0e030f86e93566cc91899c3ad3d2af4f78e976a3a377176',
        },
      ],
      warnings: [],
    });
  });

  test('a version 2 merge bundle reads as version 3 with its rows migrated to the VCS-aware identity', () => {
    const document = parseDocument(MERGE_BUNDLE_V2);
    const [row] = rowsOf(document);

    expect<unknown>(parseUsageMergeBundle(MERGE_BUNDLE_V2)).toStrictEqual({
      version: 3,
      machine: { id: 'machine-corpus', label: 'Corpus workstation' },
      generatedAt: '2026-05-02T00:00:00.000Z',
      rows: [
        {
          ...row,
          sourceFingerprint: '2275bea100d683915fe4e38786614c66cf61add518b9774a3e476342dc0351ea',
          contentHash: 'd5c68a7b85c35a424bcc452dfc48ed000c969f59f41af0ee88d006cd1b3ead76',
        },
      ],
      warnings: [{ harness: 'codex', message: 'Corpus warning', operation: 'collect' }],
    });
  });

  test('a version 3 merge bundle reads as written, every row and status kept', () => {
    const document = parseDocument(MERGE_BUNDLE_V3);

    const parsed = parseUsageMergeBundle(MERGE_BUNDLE_V3);

    expect<unknown>(parsed).toStrictEqual(document);
    expect(parsed.rows.map((row) => row.status)).toEqual(['active', 'superseded', 'deleted']);
  });

  test('a schema version 1 snapshot reads as schema version 3', () => {
    const document = parseDocument(SNAPSHOT_V1);

    expect<unknown>(parseUsageSnapshot(SNAPSHOT_V1)).toStrictEqual({
      schemaVersion: 3,
      snapshotId: '00000000-0000-4000-8000-00000000a001',
      generatedAt: '2026-05-02T00:00:00.000Z',
      machine: { id: 'machine-corpus', label: 'Corpus workstation' },
      source: { appVersion: null, platform: 'macos' },
      rows: rowsOf(document),
    });
  });

  test('a schema version 2 snapshot reads as schema version 3 without its retired dataset and facet', () => {
    const document = parseDocument(SNAPSHOT_V2);
    const datasets = document.datasets as Json;

    expect<unknown>(parseUsageSnapshot(SNAPSHOT_V2)).toStrictEqual({
      schemaVersion: 3,
      snapshotId: '00000000-0000-4000-8000-00000000a002',
      generatedAt: '2026-05-02T00:00:00.000Z',
      machine: { id: 'machine-corpus', label: 'Corpus workstation' },
      source: { appVersion: '0.5.0', hostname: 'corpus-host-2', platform: 'windows' },
      rows: rowsOf(document),
      warnings: [{ harness: 'codex', message: 'Corpus warning', operation: 'collect' }],
      datasets: { futureDataset: { kept: true }, providerStatus: datasets.providerStatus },
      facets: { retained: { ok: true } },
    });
  });

  test('a schema version 3 snapshot reads as written, without its retired dataset and facet', () => {
    const document = parseDocument(SNAPSHOT_V3);
    const datasets = document.datasets as Json;

    expect<unknown>(parseUsageSnapshot(SNAPSHOT_V3)).toStrictEqual({
      schemaVersion: 3,
      snapshotId: '00000000-0000-4000-8000-00000000a003',
      generatedAt: '2026-05-02T00:00:00.000Z',
      machine: { id: 'machine-corpus', label: 'Corpus workstation' },
      source: { appVersion: '0.9.0', hostname: 'corpus-host', platform: 'linux' },
      rows: rowsOf(document),
      warnings: [{ harness: 'codex', message: 'Corpus warning', operation: 'collect' }],
      datasets: {
        futureDataset: { payload: { values: [1, true, null] }, schemaVersion: 2 },
        providerStatus: datasets.providerStatus,
      },
      facets: { retained: { ok: true } },
    });
  });
});

type Outcome = { readonly accepted: string } | { readonly refused: string };

/** Accepted with a digest of the exact parsed output (key order included), or refused with the exact message. */
const outcomeOf = (parse: () => unknown): Outcome => {
  try {
    return { accepted: usageContentHash(JSON.stringify(parse())) };
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }
};

type Mutation = (document: Json) => Json;
type EnvelopeCase = readonly [name: string, parse: () => unknown];

const withField =
  (key: string, value: unknown): Mutation =>
  (document) => ({ ...document, [key]: value });

const withoutField =
  (key: string): Mutation =>
  (document) => {
    const { [key]: _removed, ...rest } = document;
    return rest;
  };

const withRows =
  (change: (row: Json) => Json): Mutation =>
  (document) => ({ ...document, rows: rowsOf(document).map(change) });

const withRowSource =
  (change: (source: Json) => Json): Mutation =>
  (document) => ({
    ...document,
    rows: rowsOf(document).map((row) => ({ ...row, source: change(row.source as Json) })),
  });

const combine =
  (...mutations: readonly Mutation[]): Mutation =>
  (document) =>
    mutations.reduce((current, mutation) => mutation(current), document);

/** A top-level text whose `rows` array holds `count` zeros, for the row bound without the cost of real rows. */
const rowsOfZeros = (document: Json, count: number): string =>
  JSON.stringify({ ...document, rows: [] }).replace(
    '"rows":[]',
    `"rows":[${Array.from({ length: count }, () => '0').join(',')}]`,
  );

const wrongValues: readonly (readonly [string, unknown])[] = [
  ['null', null],
  ['a number', 7],
  ['a string', 'text'],
  ['an array', []],
  ['an object', {}],
];

const versionValues: readonly (readonly [string, unknown])[] = [
  ['0', 0],
  ['4', 4],
  ["'3'", '3'],
  ['null', null],
];

/** A fault is one mutation; `keys` names the top-level keys it touches, so two faults combine only when they don't overlap. */
interface Fault {
  readonly keys: readonly string[];
  readonly mutate: Mutation;
  readonly name: string;
}

const pairsOf = (faults: readonly Fault[]): (readonly [Fault, Fault])[] =>
  faults.flatMap((first, index) =>
    faults
      .slice(index + 1)
      .filter((second) => !second.keys.some((key) => first.keys.includes(key)))
      .map((second) => [first, second] as const),
  );

const envelopeCases = (input: {
  readonly base: Json;
  readonly faults: readonly Fault[];
  readonly fields: readonly string[];
  readonly parse: (text: string) => unknown;
  readonly specific: readonly (readonly [string, Mutation])[];
  readonly versionKey: string;
}): EnvelopeCase[] => {
  const { base, parse, versionKey } = input;
  const read = (mutate: Mutation) => () => parse(JSON.stringify(mutate(base)));
  return [
    ['the valid document', read((document) => document)],
    ['root: an array', () => parse('[]')],
    ['root: null', () => parse('null')],
    ['root: a string', () => parse('"document"')],
    ['root: a number', () => parse('7')],
    ...input.fields.map((key): EnvelopeCase => [`missing ${key}`, read(withoutField(key))]),
    ['an extra top-level key', read(withField('zzExtra', 1))],
    ['an extra key in machine', read(withField('machine', { ...(base.machine as Json), zzExtra: 1 }))],
    ...input.fields.flatMap((key) =>
      wrongValues.map(([label, value]): EnvelopeCase => [`${key} is ${label}`, read(withField(key, value))]),
    ),
    ...versionValues.flatMap(([label, value]): EnvelopeCase[] => [
      [`${versionKey} ${label}`, read(withField(versionKey, value))],
      [
        `${versionKey} ${label} with an extra key`,
        read(combine(withField(versionKey, value), withField('zzExtra', 1))),
      ],
      [
        `${versionKey} ${label} with machine a number`,
        read(combine(withField(versionKey, value), withField('machine', 7))),
      ],
    ]),
    [`${versionKey} absent with an extra key`, read(combine(withoutField(versionKey), withField('zzExtra', 1)))],
    [`${versionKey} absent with machine a number`, read(combine(withoutField(versionKey), withField('machine', 7)))],
    ...input.specific.map(([name, mutate]): EnvelopeCase => [name, read(mutate)]),
    ...pairsOf(input.faults).map(
      ([first, second]): EnvelopeCase => [
        `${first.name} and ${second.name}`,
        read(combine(first.mutate, second.mutate)),
      ],
    ),
  ];
};

const machineFaults: readonly Fault[] = [
  { name: 'an extra key', keys: ['zzExtra'], mutate: withField('zzExtra', 1) },
  { name: 'machine a number', keys: ['machine'], mutate: withField('machine', 7) },
  { name: 'generatedAt a number', keys: ['generatedAt'], mutate: withField('generatedAt', 7) },
  { name: 'rows a number', keys: ['rows'], mutate: withField('rows', 7) },
  { name: 'an invalid row', keys: ['rows'], mutate: withField('rows', [0]) },
  { name: 'warnings a number', keys: ['warnings'], mutate: withField('warnings', 7) },
  {
    name: 'a row machine label that differs',
    keys: ['machine'],
    mutate: withField('machine', { id: 'machine-corpus', label: 'Other workstation' }),
  },
];

const mergeBundleV1 = parseDocument(MERGE_BUNDLE_V1);
const mergeBundleV2 = parseDocument(MERGE_BUNDLE_V2);
const mergeBundleV3 = parseDocument(MERGE_BUNDLE_V3);
const snapshotV3 = parseDocument(SNAPSHOT_V3);
const [corpusRow = {}] = rowsOf(mergeBundleV3);
const corpusSegments = corpusRow.modelSegments;
const corpusVcs = (corpusRow.source as Json).vcs;

const mergeBundleCases: readonly EnvelopeCase[] = [
  ...envelopeCases({
    base: mergeBundleV3,
    parse: parseUsageMergeBundle,
    versionKey: 'version',
    fields: ['generatedAt', 'machine', 'rows', 'version', 'warnings'],
    faults: [...machineFaults, { name: 'version a number', keys: ['version'], mutate: withField('version', 7) }],
    specific: [
      ['machine id empty', withField('machine', { id: '', label: 'Corpus workstation' })],
      ['generatedAt not canonical', withField('generatedAt', '2026-05-02T00:00:00Z')],
      ['a warning with an extra key', withField('warnings', [{ message: 'Corpus warning', zzExtra: 1 }])],
      ['version 1 over the version 3 rows', withField('version', 1)],
      ['version 2 over the version 3 rows', withField('version', 2)],
      ['a row machine id that differs', withField('machine', { id: 'machine-other', label: 'Corpus workstation' })],
      ['a row machine label that differs', withField('machine', { id: 'machine-corpus', label: 'Other workstation' })],
      [
        'the version 1 bundle with modelSegments in a row',
        () => withRows((row) => ({ ...row, modelSegments: corpusSegments }))(mergeBundleV1),
      ],
      [
        'the version 1 bundle with source.vcs in a row',
        () => withRowSource((source) => ({ ...source, vcs: corpusVcs }))(mergeBundleV1),
      ],
      [
        'the version 2 bundle with source.vcs in a row',
        () => withRowSource((source) => ({ ...source, vcs: corpusVcs }))(mergeBundleV2),
      ],
      ['the version 2 bundle under version 3 hashing', () => ({ ...mergeBundleV2, version: 3 })],
    ],
  }),
  ['rows at the bound (text)', () => parseUsageMergeBundle(rowsOfZeros(mergeBundleV3, MAX_PORTABLE_USAGE_ROWS))],
  ['rows over the bound (text)', () => parseUsageMergeBundle(rowsOfZeros(mergeBundleV3, MAX_PORTABLE_USAGE_ROWS + 1))],
  [
    'rows at the bound (value)',
    () =>
      parseUsageMergeBundleValue({ ...mergeBundleV3, rows: Array.from({ length: MAX_PORTABLE_USAGE_ROWS }, () => 0) }),
  ],
  [
    'rows over the bound (value)',
    () =>
      parseUsageMergeBundleValue({
        ...mergeBundleV3,
        rows: Array.from({ length: MAX_PORTABLE_USAGE_ROWS + 1 }, () => 0),
      }),
  ],
];

const snapshotCases: readonly EnvelopeCase[] = [
  ...envelopeCases({
    base: snapshotV3,
    parse: parseUsageSnapshot,
    versionKey: 'schemaVersion',
    fields: [
      'datasets',
      'facets',
      'generatedAt',
      'machine',
      'rows',
      'schemaVersion',
      'snapshotId',
      'source',
      'warnings',
    ],
    faults: [
      ...machineFaults,
      { name: 'schemaVersion a number', keys: ['schemaVersion'], mutate: withField('schemaVersion', 7) },
      { name: 'snapshotId a number', keys: ['snapshotId'], mutate: withField('snapshotId', 7) },
      { name: 'source a number', keys: ['source'], mutate: withField('source', 7) },
      { name: 'datasets a number', keys: ['datasets'], mutate: withField('datasets', 7) },
      { name: 'facets a number', keys: ['facets'], mutate: withField('facets', 7) },
    ],
    specific: [
      ['machine id empty', withField('machine', { id: '', label: 'Corpus workstation' })],
      ['generatedAt not canonical', withField('generatedAt', '2026-05-02T00:00:00Z')],
      ['snapshotId empty', withField('snapshotId', '')],
      ['an extra key in source', withField('source', { ...(snapshotV3.source as Json), zzExtra: 1 })],
      ['source appVersion empty', withField('source', { ...(snapshotV3.source as Json), appVersion: '' })],
      ['source appVersion a number', withField('source', { ...(snapshotV3.source as Json), appVersion: 1 })],
      ['source appVersion absent', withField('source', { hostname: 'corpus-host', platform: 'linux' })],
      ['source hostname a number', withField('source', { ...(snapshotV3.source as Json), hostname: 1 })],
      ['source hostname absent', withField('source', { appVersion: '0.9.0', platform: 'linux' })],
      ['source platform unknown', withField('source', { ...(snapshotV3.source as Json), platform: 'freebsd' })],
      ['source platform absent', withField('source', { appVersion: '0.9.0', hostname: 'corpus-host' })],
      ['a warning with an extra key', withField('warnings', [{ message: 'Corpus warning', zzExtra: 1 }])],
      ['datasets with an invalid providerStatus', withField('datasets', { providerStatus: { schemaVersion: 2 } })],
      ['datasets with only a future dataset', withField('datasets', { futureDataset: { kept: true } })],
      ['facets with only the retired cursor facet', withField('facets', { cursor: { commitAttribution: null } })],
      ['schemaVersion 1 over the version 3 rows', withField('schemaVersion', 1)],
      ['schemaVersion 2 over the version 3 rows', withField('schemaVersion', 2)],
      [
        'schemaVersion 1 over rows without modelSegments but with source.vcs',
        combine(
          withField('schemaVersion', 1),
          withRows(({ modelSegments: _segments, models: _models, ...row }) => row),
        ),
      ],
      ['a row machine id that differs', withField('machine', { id: 'machine-other', label: 'Corpus workstation' })],
      ['a row machine label that differs', withField('machine', { id: 'machine-corpus', label: 'Other workstation' })],
    ],
  }),
  [
    'datasets holding a number that is not finite',
    () => parseUsageSnapshot(JSON.stringify(snapshotV3).replace('"datasets":{', '"datasets":{"zzFuture":1e400,')),
  ],
  ['rows at the bound', () => parseUsageSnapshot(rowsOfZeros(snapshotV3, MAX_PORTABLE_USAGE_ROWS))],
  ['rows over the bound', () => parseUsageSnapshot(rowsOfZeros(snapshotV3, MAX_PORTABLE_USAGE_ROWS + 1))],
];

/** The outcome of every case by name; a repeated name would hide a case, so it is refused. */
const outcomesOf = (cases: readonly EnvelopeCase[]) => {
  const names = cases.map(([name]) => name);
  if (new Set(names).size !== names.length) {
    throw new Error('Two envelope cases share a name');
  }
  return Object.fromEntries(cases.map(([name, parse]) => [name, outcomeOf(parse)]));
};

// recorded on f9f963c1, 2026-12-07
const MERGE_BUNDLE_OUTCOMES: Readonly<Record<string, Outcome>> = {
  'the valid document': {
    accepted: '4f25741c937fe8d5c57279a8a9eff88bbe2ab51cd1d8bf51db1c7ccfc76a2ff6',
  },
  'root: an array': {
    refused: 'Usage merge bundle must be an object',
  },
  'root: null': {
    refused: 'Usage merge bundle must be an object',
  },
  'root: a string': {
    refused: 'Usage merge bundle must be an object',
  },
  'root: a number': {
    refused: 'Usage merge bundle must be an object',
  },
  'missing generatedAt': {
    refused: 'Usage merge bundle contains an invalid generatedAt',
  },
  'missing machine': {
    refused: 'Usage merge bundle missing machine',
  },
  'missing rows': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'missing version': {
    refused: 'Unsupported usage merge bundle version',
  },
  'missing warnings': {
    refused: 'Usage merge bundle contains invalid warnings',
  },
  'an extra top-level key': {
    refused: 'Usage merge bundle contains unknown fields',
  },
  'an extra key in machine': {
    refused: 'Usage merge bundle missing machine',
  },
  'generatedAt is null': {
    refused: 'Usage merge bundle contains an invalid generatedAt',
  },
  'generatedAt is a number': {
    refused: 'Usage merge bundle contains an invalid generatedAt',
  },
  'generatedAt is a string': {
    refused: 'Usage merge bundle contains an invalid generatedAt',
  },
  'generatedAt is an array': {
    refused: 'Usage merge bundle contains an invalid generatedAt',
  },
  'generatedAt is an object': {
    refused: 'Usage merge bundle contains an invalid generatedAt',
  },
  'machine is null': {
    refused: 'Usage merge bundle missing machine',
  },
  'machine is a number': {
    refused: 'Usage merge bundle missing machine',
  },
  'machine is a string': {
    refused: 'Usage merge bundle missing machine',
  },
  'machine is an array': {
    refused: 'Usage merge bundle missing machine',
  },
  'machine is an object': {
    refused: 'Usage merge bundle missing machine',
  },
  'rows is null': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'rows is a number': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'rows is a string': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'rows is an array': {
    accepted: '94481879c094bb04db61c4f37bdba62c9dc5c26b984ef3a7712db70688073fe2',
  },
  'rows is an object': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'version is null': {
    refused: 'Unsupported usage merge bundle version',
  },
  'version is a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  'version is a string': {
    refused: 'Unsupported usage merge bundle version',
  },
  'version is an array': {
    refused: 'Unsupported usage merge bundle version',
  },
  'version is an object': {
    refused: 'Unsupported usage merge bundle version',
  },
  'warnings is null': {
    refused: 'Usage merge bundle contains invalid warnings',
  },
  'warnings is a number': {
    refused: 'Usage merge bundle contains invalid warnings',
  },
  'warnings is a string': {
    refused: 'Usage merge bundle contains invalid warnings',
  },
  'warnings is an array': {
    accepted: 'e7dd5b1a20da24ac0272ec84ba7e22f5a225f22724bc4651c8ce384c95c2a702',
  },
  'warnings is an object': {
    refused: 'Usage merge bundle contains invalid warnings',
  },
  'version 0': {
    refused: 'Unsupported usage merge bundle version',
  },
  // Plan 148 decision 4: a present, unsupported version is reported first (recorded: 'Usage merge bundle contains unknown fields').
  'version 0 with an extra key': {
    refused: 'Unsupported usage merge bundle version',
  },
  'version 0 with machine a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  'version 4': {
    refused: 'Unsupported usage merge bundle version',
  },
  // Plan 148 decision 4: a present, unsupported version is reported first (recorded: 'Usage merge bundle contains unknown fields').
  'version 4 with an extra key': {
    refused: 'Unsupported usage merge bundle version',
  },
  'version 4 with machine a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  "version '3'": {
    refused: 'Unsupported usage merge bundle version',
  },
  // Plan 148 decision 4: a present, unsupported version is reported first (recorded: 'Usage merge bundle contains unknown fields').
  "version '3' with an extra key": {
    refused: 'Unsupported usage merge bundle version',
  },
  "version '3' with machine a number": {
    refused: 'Unsupported usage merge bundle version',
  },
  'version null': {
    refused: 'Unsupported usage merge bundle version',
  },
  // Plan 148 decision 4: a present, unsupported version is reported first (recorded: 'Usage merge bundle contains unknown fields').
  'version null with an extra key': {
    refused: 'Unsupported usage merge bundle version',
  },
  'version null with machine a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  'version absent with an extra key': {
    refused: 'Usage merge bundle contains unknown fields',
  },
  'version absent with machine a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  'machine id empty': {
    refused: 'Usage merge bundle missing machine',
  },
  'generatedAt not canonical': {
    refused: 'Usage merge bundle contains an invalid generatedAt',
  },
  'a warning with an extra key': {
    refused: 'Usage merge bundle contains invalid warnings',
  },
  'version 1 over the version 3 rows': {
    refused: 'Usage merge bundle legacy v1 rows cannot contain modelSegments',
  },
  'version 2 over the version 3 rows': {
    refused: 'Usage merge bundle legacy v2 rows cannot contain source.vcs',
  },
  'a row machine id that differs': {
    refused: 'Usage merge bundle row machineId does not match bundle machine',
  },
  'a row machine label that differs': {
    refused: 'Usage merge bundle row machineLabel does not match bundle machine',
  },
  'the version 1 bundle with modelSegments in a row': {
    refused: 'Usage merge bundle legacy v1 rows cannot contain modelSegments',
  },
  'the version 1 bundle with source.vcs in a row': {
    refused: 'Usage merge bundle legacy v1 rows cannot contain source.vcs',
  },
  'the version 2 bundle with source.vcs in a row': {
    refused: 'Usage merge bundle legacy v2 rows cannot contain source.vcs',
  },
  'the version 2 bundle under version 3 hashing': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'an extra key and machine a number': {
    refused: 'Usage merge bundle contains unknown fields',
  },
  'an extra key and generatedAt a number': {
    refused: 'Usage merge bundle contains unknown fields',
  },
  'an extra key and rows a number': {
    refused: 'Usage merge bundle contains unknown fields',
  },
  'an extra key and an invalid row': {
    refused: 'Usage merge bundle contains unknown fields',
  },
  'an extra key and warnings a number': {
    refused: 'Usage merge bundle contains unknown fields',
  },
  'an extra key and a row machine label that differs': {
    refused: 'Usage merge bundle contains unknown fields',
  },
  // Plan 148 decision 4: a present, unsupported version is reported first (recorded: 'Usage merge bundle contains unknown fields').
  'an extra key and version a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  'machine a number and generatedAt a number': {
    refused: 'Usage merge bundle missing machine',
  },
  'machine a number and rows a number': {
    refused: 'Usage merge bundle missing machine',
  },
  'machine a number and an invalid row': {
    refused: 'Usage merge bundle missing machine',
  },
  'machine a number and warnings a number': {
    refused: 'Usage merge bundle missing machine',
  },
  'machine a number and version a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  'generatedAt a number and rows a number': {
    refused: 'Usage merge bundle contains an invalid generatedAt',
  },
  'generatedAt a number and an invalid row': {
    refused: 'Usage merge bundle contains an invalid generatedAt',
  },
  'generatedAt a number and warnings a number': {
    refused: 'Usage merge bundle contains an invalid generatedAt',
  },
  'generatedAt a number and a row machine label that differs': {
    refused: 'Usage merge bundle contains an invalid generatedAt',
  },
  'generatedAt a number and version a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  'rows a number and warnings a number': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'rows a number and a row machine label that differs': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'rows a number and version a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  'an invalid row and warnings a number': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'an invalid row and a row machine label that differs': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'an invalid row and version a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  'warnings a number and a row machine label that differs': {
    refused: 'Usage merge bundle contains invalid warnings',
  },
  'warnings a number and version a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  'a row machine label that differs and version a number': {
    refused: 'Unsupported usage merge bundle version',
  },
  'rows at the bound (text)': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'rows over the bound (text)': {
    refused: 'Usage merge bundle contains more than 50000 rows; maximum is 50000',
  },
  'rows at the bound (value)': {
    refused: 'Usage merge bundle contains invalid rows',
  },
  'rows over the bound (value)': {
    refused: 'Usage merge bundle contains 50001 rows; maximum is 50000',
  },
};

// recorded on f9f963c1, 2026-12-07
const SNAPSHOT_OUTCOMES: Readonly<Record<string, Outcome>> = {
  'the valid document': {
    accepted: 'db3682ecbe7362c77275d48a61b0aab6cfe6b706f93c768dc7448f452d6d70c7',
  },
  'root: an array': {
    refused: 'Snapshot must be an object',
  },
  'root: null': {
    refused: 'Snapshot must be an object',
  },
  'root: a string': {
    refused: 'Snapshot must be an object',
  },
  'root: a number': {
    refused: 'Snapshot must be an object',
  },
  'missing datasets': {
    accepted: '4f8024364e3dcd91b9fc13259cc360bca510b813de738694f4cfa55667c19429',
  },
  'missing facets': {
    accepted: '3fa09b3a2ef5c2a43e6a72eb848c88f63ce3221d34fff25f3c7affce96e0d37c',
  },
  'missing generatedAt': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'missing machine': {
    refused: 'Snapshot missing machine',
  },
  'missing rows': {
    refused: 'Snapshot missing rows',
  },
  'missing schemaVersion': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'missing snapshotId': {
    refused: 'Snapshot missing snapshotId',
  },
  'missing source': {
    refused: 'Snapshot contains an invalid source',
  },
  'missing warnings': {
    accepted: '1791c6b543a5852e5e13983cdd87d48fc691f755abc2403c4d446815945e973e',
  },
  'an extra top-level key': {
    refused: 'Snapshot contains unknown fields',
  },
  'an extra key in machine': {
    refused: 'Snapshot missing machine',
  },
  'datasets is null': {
    refused: 'Snapshot contains invalid datasets',
  },
  'datasets is a number': {
    refused: 'Snapshot contains invalid datasets',
  },
  'datasets is a string': {
    refused: 'Snapshot contains invalid datasets',
  },
  'datasets is an array': {
    refused: 'Snapshot contains invalid datasets',
  },
  'datasets is an object': {
    accepted: '8998b801e3f42ea8357a341325345d9bc6bafbdc22cb2486b817cb6ee40268c1',
  },
  'facets is null': {
    refused: 'Snapshot contains invalid facets',
  },
  'facets is a number': {
    refused: 'Snapshot contains invalid facets',
  },
  'facets is a string': {
    refused: 'Snapshot contains invalid facets',
  },
  'facets is an array': {
    refused: 'Snapshot contains invalid facets',
  },
  'facets is an object': {
    accepted: '85510f0b7014dfe19628b8d0cd958dd7a76c81d1649fc1f887aff3a6e4082beb',
  },
  'generatedAt is null': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'generatedAt is a number': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'generatedAt is a string': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'generatedAt is an array': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'generatedAt is an object': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'machine is null': {
    refused: 'Snapshot missing machine',
  },
  'machine is a number': {
    refused: 'Snapshot missing machine',
  },
  'machine is a string': {
    refused: 'Snapshot missing machine',
  },
  'machine is an array': {
    refused: 'Snapshot missing machine',
  },
  'machine is an object': {
    refused: 'Snapshot missing machine',
  },
  'rows is null': {
    refused: 'Snapshot missing rows',
  },
  'rows is a number': {
    refused: 'Snapshot missing rows',
  },
  'rows is a string': {
    refused: 'Snapshot missing rows',
  },
  'rows is an array': {
    accepted: '9fe608125ef3ee160b5c202ecce8d4bece50f6b462f2458b5498134d00c62262',
  },
  'rows is an object': {
    refused: 'Snapshot missing rows',
  },
  'schemaVersion is null': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion is a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion is a string': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion is an array': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion is an object': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'snapshotId is null': {
    refused: 'Snapshot missing snapshotId',
  },
  'snapshotId is a number': {
    refused: 'Snapshot missing snapshotId',
  },
  'snapshotId is a string': {
    accepted: '68423dfe8bfb88c65cb47c99f0ee47a34e4968495e3909c89cf974f5470f8a1b',
  },
  'snapshotId is an array': {
    refused: 'Snapshot missing snapshotId',
  },
  'snapshotId is an object': {
    refused: 'Snapshot missing snapshotId',
  },
  'source is null': {
    refused: 'Snapshot contains an invalid source',
  },
  'source is a number': {
    refused: 'Snapshot contains an invalid source',
  },
  'source is a string': {
    refused: 'Snapshot contains an invalid source',
  },
  'source is an array': {
    refused: 'Snapshot contains an invalid source',
  },
  'source is an object': {
    refused: 'Snapshot contains an invalid source',
  },
  'warnings is null': {
    refused: 'Snapshot contains invalid warnings',
  },
  'warnings is a number': {
    refused: 'Snapshot contains invalid warnings',
  },
  'warnings is a string': {
    refused: 'Snapshot contains invalid warnings',
  },
  'warnings is an array': {
    accepted: 'c437ff5b99f3eacb22615842d780e470dd23eabbcfb6dcc75778fedead2f86fc',
  },
  'warnings is an object': {
    refused: 'Snapshot contains invalid warnings',
  },
  'schemaVersion 0': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  // Plan 148 decision 4: a present, unsupported version is reported first (recorded: 'Snapshot contains unknown fields').
  'schemaVersion 0 with an extra key': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion 0 with machine a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion 4': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  // Plan 148 decision 4: a present, unsupported version is reported first (recorded: 'Snapshot contains unknown fields').
  'schemaVersion 4 with an extra key': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion 4 with machine a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  "schemaVersion '3'": {
    refused: 'Unsupported snapshot schemaVersion',
  },
  // Plan 148 decision 4: a present, unsupported version is reported first (recorded: 'Snapshot contains unknown fields').
  "schemaVersion '3' with an extra key": {
    refused: 'Unsupported snapshot schemaVersion',
  },
  "schemaVersion '3' with machine a number": {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion null': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  // Plan 148 decision 4: a present, unsupported version is reported first (recorded: 'Snapshot contains unknown fields').
  'schemaVersion null with an extra key': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion null with machine a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion absent with an extra key': {
    refused: 'Snapshot contains unknown fields',
  },
  'schemaVersion absent with machine a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'machine id empty': {
    refused: 'Snapshot missing machine',
  },
  'generatedAt not canonical': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'snapshotId empty': {
    refused: 'Snapshot missing snapshotId',
  },
  'an extra key in source': {
    refused: 'Snapshot contains an invalid source',
  },
  'source appVersion empty': {
    refused: 'Snapshot contains an invalid source',
  },
  'source appVersion a number': {
    refused: 'Snapshot contains an invalid source',
  },
  'source appVersion absent': {
    refused: 'Snapshot contains an invalid source',
  },
  'source hostname a number': {
    refused: 'Snapshot contains an invalid source',
  },
  'source hostname absent': {
    accepted: '0f0450653526e5778d5f1754862d89095d981535187746561200fd22e8dccece',
  },
  'source platform unknown': {
    refused: 'Snapshot contains an invalid source',
  },
  'source platform absent': {
    refused: 'Snapshot contains an invalid source',
  },
  'a warning with an extra key': {
    refused: 'Snapshot contains invalid warnings',
  },
  'datasets with an invalid providerStatus': {
    refused: 'Snapshot contains invalid datasets',
  },
  'datasets with only a future dataset': {
    accepted: '32832e29b2031e5e8de0f95091ff5fee61c5e4ae7c5cf6b2f994e04e40433cb0',
  },
  'facets with only the retired cursor facet': {
    accepted: '3fa09b3a2ef5c2a43e6a72eb848c88f63ce3221d34fff25f3c7affce96e0d37c',
  },
  'schemaVersion 1 over the version 3 rows': {
    refused: 'Snapshot legacy v1 rows cannot contain modelSegments',
  },
  'schemaVersion 2 over the version 3 rows': {
    refused: 'Snapshot legacy v2 rows cannot contain source.vcs',
  },
  'schemaVersion 1 over rows without modelSegments but with source.vcs': {
    refused: 'Snapshot legacy v1 rows cannot contain source.vcs',
  },
  'a row machine id that differs': {
    refused: 'Snapshot row machineId does not match snapshot machine',
  },
  'a row machine label that differs': {
    refused: 'Snapshot row machineLabel does not match snapshot machine',
  },
  'an extra key and machine a number': {
    refused: 'Snapshot contains unknown fields',
  },
  'an extra key and generatedAt a number': {
    refused: 'Snapshot contains unknown fields',
  },
  'an extra key and rows a number': {
    refused: 'Snapshot contains unknown fields',
  },
  'an extra key and an invalid row': {
    refused: 'Snapshot contains unknown fields',
  },
  'an extra key and warnings a number': {
    refused: 'Snapshot contains unknown fields',
  },
  'an extra key and a row machine label that differs': {
    refused: 'Snapshot contains unknown fields',
  },
  // Plan 148 decision 4: a present, unsupported version is reported first (recorded: 'Snapshot contains unknown fields').
  'an extra key and schemaVersion a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'an extra key and snapshotId a number': {
    refused: 'Snapshot contains unknown fields',
  },
  'an extra key and source a number': {
    refused: 'Snapshot contains unknown fields',
  },
  'an extra key and datasets a number': {
    refused: 'Snapshot contains unknown fields',
  },
  'an extra key and facets a number': {
    refused: 'Snapshot contains unknown fields',
  },
  'machine a number and generatedAt a number': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'machine a number and rows a number': {
    refused: 'Snapshot missing machine',
  },
  'machine a number and an invalid row': {
    refused: 'Snapshot missing machine',
  },
  'machine a number and warnings a number': {
    refused: 'Snapshot missing machine',
  },
  'machine a number and schemaVersion a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'machine a number and snapshotId a number': {
    refused: 'Snapshot missing snapshotId',
  },
  'machine a number and source a number': {
    refused: 'Snapshot missing machine',
  },
  'machine a number and datasets a number': {
    refused: 'Snapshot missing machine',
  },
  'machine a number and facets a number': {
    refused: 'Snapshot missing machine',
  },
  'generatedAt a number and rows a number': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'generatedAt a number and an invalid row': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'generatedAt a number and warnings a number': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'generatedAt a number and a row machine label that differs': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'generatedAt a number and schemaVersion a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'generatedAt a number and snapshotId a number': {
    refused: 'Snapshot missing snapshotId',
  },
  'generatedAt a number and source a number': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'generatedAt a number and datasets a number': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'generatedAt a number and facets a number': {
    refused: 'Snapshot contains an invalid generatedAt',
  },
  'rows a number and warnings a number': {
    refused: 'Snapshot missing rows',
  },
  'rows a number and a row machine label that differs': {
    refused: 'Snapshot missing rows',
  },
  'rows a number and schemaVersion a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'rows a number and snapshotId a number': {
    refused: 'Snapshot missing snapshotId',
  },
  'rows a number and source a number': {
    refused: 'Snapshot contains an invalid source',
  },
  'rows a number and datasets a number': {
    refused: 'Snapshot missing rows',
  },
  'rows a number and facets a number': {
    refused: 'Snapshot missing rows',
  },
  'an invalid row and warnings a number': {
    refused: 'Snapshot contains invalid row',
  },
  'an invalid row and a row machine label that differs': {
    refused: 'Snapshot contains invalid row',
  },
  'an invalid row and schemaVersion a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'an invalid row and snapshotId a number': {
    refused: 'Snapshot missing snapshotId',
  },
  'an invalid row and source a number': {
    refused: 'Snapshot contains an invalid source',
  },
  'an invalid row and datasets a number': {
    refused: 'Snapshot contains invalid row',
  },
  'an invalid row and facets a number': {
    refused: 'Snapshot contains invalid row',
  },
  'warnings a number and a row machine label that differs': {
    refused: 'Snapshot row machineLabel does not match snapshot machine',
  },
  'warnings a number and schemaVersion a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'warnings a number and snapshotId a number': {
    refused: 'Snapshot missing snapshotId',
  },
  'warnings a number and source a number': {
    refused: 'Snapshot contains an invalid source',
  },
  'warnings a number and datasets a number': {
    refused: 'Snapshot contains invalid warnings',
  },
  'warnings a number and facets a number': {
    refused: 'Snapshot contains invalid warnings',
  },
  'a row machine label that differs and schemaVersion a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'a row machine label that differs and snapshotId a number': {
    refused: 'Snapshot missing snapshotId',
  },
  'a row machine label that differs and source a number': {
    refused: 'Snapshot contains an invalid source',
  },
  'a row machine label that differs and datasets a number': {
    refused: 'Snapshot row machineLabel does not match snapshot machine',
  },
  'a row machine label that differs and facets a number': {
    refused: 'Snapshot row machineLabel does not match snapshot machine',
  },
  'schemaVersion a number and snapshotId a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion a number and source a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion a number and datasets a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'schemaVersion a number and facets a number': {
    refused: 'Unsupported snapshot schemaVersion',
  },
  'snapshotId a number and source a number': {
    refused: 'Snapshot missing snapshotId',
  },
  'snapshotId a number and datasets a number': {
    refused: 'Snapshot missing snapshotId',
  },
  'snapshotId a number and facets a number': {
    refused: 'Snapshot missing snapshotId',
  },
  'source a number and datasets a number': {
    refused: 'Snapshot contains an invalid source',
  },
  'source a number and facets a number': {
    refused: 'Snapshot contains an invalid source',
  },
  'datasets a number and facets a number': {
    refused: 'Snapshot contains invalid datasets',
  },
  'datasets holding a number that is not finite': {
    refused: 'Snapshot contains invalid datasets',
  },
  'rows at the bound': {
    refused: 'Snapshot contains invalid row',
  },
  'rows over the bound': {
    refused: 'Snapshot contains 50001 rows; maximum is 50000',
  },
};

describe('portable document envelopes (characterization recorded on f9f963c1)', () => {
  test('every merge bundle envelope case keeps its recorded outcome and message', () => {
    expect(outcomesOf(mergeBundleCases)).toStrictEqual(MERGE_BUNDLE_OUTCOMES);
  });

  test('every snapshot envelope case keeps its recorded outcome and message', () => {
    expect(outcomesOf(snapshotCases)).toStrictEqual(SNAPSHOT_OUTCOMES);
  });
});
