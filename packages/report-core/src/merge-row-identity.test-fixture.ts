// Literal merge bundles, one per bundle version, each with one row carrying the identity and hashes the
// writer of that version stored. v1 and v2 rows predate VCS: their source fingerprint covers the legacy
// identity field set (no `vcs`), and v1 rows carry no `modelSegments`. Recorded once from the
// implementation at plan 142; they are history now and must never be regenerated. A change that makes
// one of them fail to parse, or migrate to other values, changes the identity of rows already stored:
// see `docs/local-store-upgrade.md` and ADR 0089 (collector-declared row retirement) before moving any.

export const GOLDEN_V1_BUNDLE_TEXT = `{
  "generatedAt": "2026-05-04T09:00:00.000Z",
  "machine": {
    "id": "golden-machine",
    "label": "Golden machine"
  },
  "rows": [
    {
      "calls": 3,
      "costActual": null,
      "costApprox": 0.125,
      "costKnown": true,
      "date": "2026-05-04T08:00:00.000Z",
      "durationMs": 1800000,
      "endDate": "2026-05-04T08:30:00.000Z",
      "harness": "Codex",
      "linesAdded": 12,
      "linesDeleted": 4,
      "model": "gpt-5",
      "name": "Golden session",
      "project": "golden-project",
      "provider": "OpenAI",
      "tokCr": 400,
      "tokCw": 0,
      "tokIn": 1000,
      "tokOut": 250,
      "tools": 2,
      "turns": 4,
      "source": {
        "harnessKey": "codex",
        "sourceSessionId": "golden-v1",
        "sourcePath": "/fixture/golden/v1.jsonl",
        "machineId": "golden-machine",
        "machineLabel": "Golden machine"
      },
      "activeDate": "2026-05-04T08:30:00.000Z",
      "sessionLabel": "Golden session",
      "tokenTotal": 1650,
      "freshTokens": 1250,
      "lineDelta": 16,
      "rowKey": "v1:golden-machine:codex:golden-v1",
      "status": "active",
      "sourceFingerprint": "2fc63df0c28a82b23f8954882d8b6832857748f6afa3e7cee9269ab08f47b3c2",
      "contentHash": "fd38118191ca845bf4c91cb10b2bdeb3b5190bc7d498e01ee53d89e91698be8a"
    }
  ],
  "version": 1,
  "warnings": []
}`;

export const GOLDEN_V2_BUNDLE_TEXT = `{
  "generatedAt": "2026-05-04T09:00:00.000Z",
  "machine": {
    "id": "golden-machine",
    "label": "Golden machine"
  },
  "rows": [
    {
      "calls": 3,
      "costActual": null,
      "costApprox": 0.125,
      "costKnown": true,
      "date": "2026-05-04T08:00:00.000Z",
      "durationMs": 1800000,
      "endDate": "2026-05-04T08:30:00.000Z",
      "harness": "Codex",
      "linesAdded": 12,
      "linesDeleted": 4,
      "model": "gpt-5",
      "modelSegments": [
        {
          "costApprox": 0.09375,
          "costKnown": true,
          "model": "gpt-5",
          "tokCr": 300,
          "tokCw": 0,
          "tokIn": 700,
          "tokOut": 200
        },
        {
          "costApprox": 0.03125,
          "costKnown": true,
          "model": "gpt-5-mini",
          "tokCr": 100,
          "tokCw": 0,
          "tokIn": 300,
          "tokOut": 50
        }
      ],
      "models": [
        "gpt-5",
        "gpt-5-mini"
      ],
      "name": "Golden session",
      "project": "golden-project",
      "provider": "OpenAI",
      "tokCr": 400,
      "tokCw": 0,
      "tokIn": 1000,
      "tokOut": 250,
      "tools": 2,
      "turns": 4,
      "source": {
        "harnessKey": "codex",
        "sourceSessionId": "golden-v2",
        "sourcePath": "/fixture/golden/v2.jsonl",
        "machineId": "golden-machine",
        "machineLabel": "Golden machine"
      },
      "activeDate": "2026-05-04T08:30:00.000Z",
      "sessionLabel": "Golden session",
      "tokenTotal": 1650,
      "freshTokens": 1250,
      "lineDelta": 16,
      "rowKey": "v1:golden-machine:codex:golden-v2",
      "status": "active",
      "sourceFingerprint": "46788f5fbef9bb7a3302e7ef7b29604e87b375566bf374640b616a2d55c8dabd",
      "contentHash": "a683a92674daafed2ffba3c5f69bad9da09fee5e646de3cffe40343fba068134"
    }
  ],
  "version": 2,
  "warnings": []
}`;

export const GOLDEN_V3_BUNDLE_TEXT = `{
  "generatedAt": "2026-05-04T09:00:00.000Z",
  "machine": {
    "id": "golden-machine",
    "label": "Golden machine"
  },
  "rows": [
    {
      "calls": 3,
      "costActual": null,
      "costApprox": 0.125,
      "costKnown": true,
      "date": "2026-05-04T08:00:00.000Z",
      "durationMs": 1800000,
      "endDate": "2026-05-04T08:30:00.000Z",
      "harness": "Codex",
      "linesAdded": 12,
      "linesDeleted": 4,
      "model": "gpt-5",
      "modelSegments": [
        {
          "costApprox": 0.09375,
          "costKnown": true,
          "model": "gpt-5",
          "tokCr": 300,
          "tokCw": 0,
          "tokIn": 700,
          "tokOut": 200
        },
        {
          "costApprox": 0.03125,
          "costKnown": true,
          "model": "gpt-5-mini",
          "tokCr": 100,
          "tokCw": 0,
          "tokIn": 300,
          "tokOut": 50
        }
      ],
      "models": [
        "gpt-5",
        "gpt-5-mini"
      ],
      "name": "Golden session",
      "project": "golden-project",
      "provider": "OpenAI",
      "tokCr": 400,
      "tokCw": 0,
      "tokIn": 1000,
      "tokOut": 250,
      "tools": 2,
      "turns": 4,
      "source": {
        "harnessKey": "codex",
        "sourceSessionId": "golden-v3",
        "sourcePath": "/fixture/golden/v3.jsonl",
        "vcs": {
          "branches": [
            {
              "firstObservedAt": "2026-05-04T08:00:00.000Z",
              "lastObservedAt": "2026-05-04T08:30:00.000Z",
              "name": "feature/golden",
              "provenance": "harness-recorded",
              "webUrl": "https://github.com/example/golden/tree/feature/golden"
            }
          ],
          "headCommit": {
            "hash": "0123456789abcdef0123456789abcdef01234567",
            "observedAt": "2026-05-04T08:30:00.000Z",
            "provenance": "local-derived",
            "webUrl": "https://github.com/example/golden/commit/0123456789abcdef0123456789abcdef01234567"
          },
          "partial": false,
          "pullRequests": [],
          "repository": {
            "host": "github.com",
            "ownerPath": "example/golden",
            "provenance": "harness-recorded",
            "webUrl": "https://github.com/example/golden"
          }
        },
        "machineId": "golden-machine",
        "machineLabel": "Golden machine"
      },
      "activeDate": "2026-05-04T08:30:00.000Z",
      "sessionLabel": "Golden session",
      "tokenTotal": 1650,
      "freshTokens": 1250,
      "lineDelta": 16,
      "sourceFingerprint": "df2ba859591e107383029d417c147137a9526a8ed1a0ad0fcb8de2f4f84d0481",
      "rowKey": "v1:golden-machine:codex:golden-v3",
      "contentHash": "4f94aac7d52f91dae0da900e773cff9bd9f35767d71041fed11602c9479682f7",
      "status": "active"
    }
  ],
  "version": 3,
  "warnings": []
}`;
