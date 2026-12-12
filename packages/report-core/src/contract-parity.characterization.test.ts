/**
 * The web contract exposes these schemas as `contractSchema(XSchema.annotate({}))` (plan 148, packet C2).
 * On every characterization input, the schema read through its Standard Schema interface (the one oRPC
 * calls) accepts exactly what the parser accepts and returns a value strictly deep-equal to the parser's
 * (keys holding `undefined` and array holes included, not only the same JSON text).
 */
import { describe, expect, test } from 'bun:test';
import {
  FocusedBreakdownRequestSchema,
  FocusedOverviewRequestSchema,
  FocusedRevisionRequestSchema,
  parseFocusedBreakdownRequest,
  parseFocusedOverviewRequest,
  parseFocusedRevisionRequest,
} from './focused-report-query';
import { focusedRequestContractInputs } from './focused-report-query.characterization.test-fixture';
import { contractSchema } from './schema-boundary';
import { parseSessionDetailResponse, SessionDetailResponseSchema } from './session-detail';
import { sessionDetailResponseContractInputs } from './session-detail.characterization.test-fixture';
import { parseSessionDetailRequest, SessionDetailRequestSchema } from './session-detail-request';
import { sessionDetailRequestContractInputs } from './session-detail-request.characterization.test-fixture';
import {
  parseSessionCampaignChildrenRequest,
  parseSessionLookupRequest,
  parseSessionNeighborRequest,
  parseSessionQueryRequest,
  SessionCampaignChildrenRequestSchema,
  SessionLookupRequestSchema,
  SessionNeighborRequestSchema,
  SessionQueryRequestSchema,
} from './session-query';
import { sessionQueryRequestContractInputs } from './session-query.characterization.test-fixture';
import {
  parseSessionVcsResolveRequest,
  parseSessionVcsResolveResponse,
  SessionVcsResolveRequestSchema,
  SessionVcsResolveResponseSchema,
} from './session-vcs';
import { sessionVcsContractInputs } from './session-vcs.characterization.test-fixture';

type Outcome = { readonly ok: false } | { readonly ok: true; readonly value: unknown };

const parserOutcome = (parse: (input: unknown) => unknown, input: unknown): Outcome => {
  try {
    return { ok: true, value: parse(input) };
  } catch {
    return { ok: false };
  }
};

interface StandardContract {
  readonly '~standard': {
    readonly validate: (
      value: unknown,
    ) =>
      | { readonly issues?: undefined; readonly value: unknown }
      | { readonly issues: readonly unknown[] }
      | Promise<unknown>;
  };
}

const contractOutcome = (contract: StandardContract, input: unknown): Outcome => {
  const result = contract['~standard'].validate(input);
  if (result instanceof Promise) {
    throw new Error('A contract schema must validate synchronously');
  }
  return result.issues === undefined ? { ok: true, value: result.value } : { ok: false };
};

const surfaces: readonly {
  readonly inputs: () => readonly (readonly [string, unknown])[];
  readonly name: string;
  readonly parse: (input: unknown) => unknown;
  /** The contract as the web contract builds it: `contractSchema` over a copy of the report-core schema. */
  readonly contract: () => StandardContract;
}[] = [
  {
    inputs: () => sessionQueryRequestContractInputs().query,
    name: 'Session page request',
    parse: parseSessionQueryRequest,
    contract: () => contractSchema(SessionQueryRequestSchema.annotate({})),
  },
  {
    inputs: () => sessionQueryRequestContractInputs().children,
    name: 'Session campaign-children request',
    parse: parseSessionCampaignChildrenRequest,
    contract: () => contractSchema(SessionCampaignChildrenRequestSchema.annotate({})),
  },
  {
    inputs: () => sessionQueryRequestContractInputs().neighbor,
    name: 'Session neighbor request',
    parse: parseSessionNeighborRequest,
    contract: () => contractSchema(SessionNeighborRequestSchema.annotate({})),
  },
  {
    inputs: () => sessionQueryRequestContractInputs().lookup,
    name: 'Session lookup request',
    parse: parseSessionLookupRequest,
    contract: () => contractSchema(SessionLookupRequestSchema.annotate({})),
  },
  {
    inputs: sessionDetailRequestContractInputs,
    name: 'Session detail request',
    parse: parseSessionDetailRequest,
    contract: () => contractSchema(SessionDetailRequestSchema.annotate({})),
  },
  {
    inputs: sessionDetailResponseContractInputs,
    name: 'Session detail response',
    parse: parseSessionDetailResponse,
    contract: () => contractSchema(SessionDetailResponseSchema.annotate({})),
  },
  {
    inputs: () => sessionVcsContractInputs().request,
    name: 'Session VCS request',
    parse: parseSessionVcsResolveRequest,
    contract: () => contractSchema(SessionVcsResolveRequestSchema.annotate({})),
  },
  {
    inputs: () => sessionVcsContractInputs().response,
    name: 'Session VCS response',
    parse: parseSessionVcsResolveResponse,
    contract: () => contractSchema(SessionVcsResolveResponseSchema.annotate({})),
  },
  {
    inputs: () => focusedRequestContractInputs().overview,
    name: 'focused overview request',
    parse: parseFocusedOverviewRequest,
    contract: () => contractSchema(FocusedOverviewRequestSchema.annotate({})),
  },
  {
    inputs: () => focusedRequestContractInputs().breakdown,
    name: 'focused breakdown request',
    parse: parseFocusedBreakdownRequest,
    contract: () => contractSchema(FocusedBreakdownRequestSchema.annotate({})),
  },
  {
    inputs: () => focusedRequestContractInputs().revision,
    name: 'focused revision request',
    parse: parseFocusedRevisionRequest,
    contract: () => contractSchema(FocusedRevisionRequestSchema.annotate({})),
  },
];

describe('contract schemas over the converted parsers', () => {
  for (const surface of surfaces) {
    test(`the ${surface.name} contract accepts exactly what its parser accepts, with the same value`, () => {
      const inputs = surface.inputs();
      const contract = surface.contract();
      expect(inputs.length).toBeGreaterThan(0);
      for (const [name, input] of inputs) {
        const expected = parserOutcome(surface.parse, input);
        const actual = contractOutcome(contract, input);
        expect({ name, ok: actual.ok }).toEqual({ name, ok: expected.ok });
        if (expected.ok && actual.ok) {
          expect({ name, value: actual.value }).toStrictEqual({ name, value: expected.value });
        }
      }
    });
  }
});
