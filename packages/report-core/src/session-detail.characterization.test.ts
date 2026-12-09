/**
 * Characterization of the session detail parsers, recorded on 0833f005, before their conversion to Effect Schema
 * (plan 148, packet C2). Each case (inputs in `session-detail.characterization.test-fixture.ts`) is accepted with a digest of its exact
 * output (key order, `undefined` keys, holes and `-0` included) or refused with its thrown class and exact
 * message. The table must pass unchanged on the converted parsers: a changed line is a changed answer.
 */
import { describe, expect, test } from 'bun:test';
import { outcomesOf } from './parser-characterization.test-fixture';
import {
  listedCoverageReasonOutcomes,
  sessionDetailCharacterizationCases,
  unlistedCoverageReasonOutcome,
} from './session-detail.characterization.test-fixture';

// recorded on 0833f005, 2026-12-07
const SESSION_DETAIL_OUTCOMES: Readonly<Record<string, string>> = {
  'parseSessionDetail | the detail': 'accepted 6d5ff207bdec1d94625378ea',
  'parseSessionDetail | unavailable timing': 'accepted 8046c5a0d13734324b3f2247',
  'parseSessionDetail | partial timing': 'accepted 1b0d98596fa5c6184adb24ee',
  'parseSessionDetail | a detail at the result budget (exact: true)':
    'refused SessionDetailValidationError: Session detail.turns[0] references an unknown prompt',
  'parseSessionDetail | a detail one byte over the result budget (exact: true)':
    'refused SessionDetailValidationError: Session detail exceeds its result budget',
  'parseSessionDetail | a prompt text at 32768': 'accepted 616ce5c3cc4ccbca1ee59d38',
  'parseSessionDetail | a prompt text at 32769':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | a prompt text of astral characters at the UTF-16 bound': 'accepted 9c7eb42f089ebfac60abbeb9',
  'parseSessionDetail | an empty prompt text not truncated':
    'refused SessionDetailValidationError: session detail.prompts[1].text may be empty only when its body was not retained',
  'parseSessionDetail | a model of 256': 'accepted b603cc4bf5d7c706597b5bf1',
  'parseSessionDetail | a model of 257':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | a model of astral characters at 256 units': 'accepted 720152281f4912a48e41926b',
  'parseSessionDetail | a sourceSessionId of 512': 'accepted 4c113a58483b53ec13f359f2',
  'parseSessionDetail | a sourceSessionId of 513':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | 257 efforts':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | an unknown coverage reason':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[0] is invalid',
  'parseSessionDetail | repeated coverage reasons':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be unique',
  'parseSessionDetail | 17 coverage reasons':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | complete coverage with a reason':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery complete coverage cannot carry reasons or omissions',
  'parseSessionDetail | complete coverage with an unknown omission':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery complete coverage cannot carry reasons or omissions',
  'parseSessionDetail | partial coverage without a reason':
    'refused SessionDetailValidationError: session detail.coverage.grouping incomplete coverage must name a reason',
  'parseSessionDetail | ends before it starts':
    'refused SessionDetailValidationError: Session detail ends before it starts',
  'parseSessionDetail | an elapsed duration off by one':
    'refused SessionDetailValidationError: Session detail elapsed duration does not match its timestamps',
  'parseSessionDetail | repeated prompt identities':
    'refused SessionDetailValidationError: Session detail.prompts must have unique identities',
  'parseSessionDetail | a repeated turn index':
    'refused SessionDetailValidationError: Session detail.turns[1] repeats a turn index',
  'parseSessionDetail | a turn naming an unknown prompt':
    'refused SessionDetailValidationError: Session detail.turns[0] references an unknown prompt',
  'parseSessionDetail | two turns owning one prompt':
    'refused SessionDetailValidationError: Session detail.turns[1] re-owns prompt prompt-1',
  'parseSessionDetail | a repeated child':
    'refused SessionDetailValidationError: Session detail.children[1] repeats a child session',
  'parseSessionDetail | a child naming an unknown turn':
    'refused SessionDetailValidationError: Session detail.children[0] names an unknown spawning turn',
  'parseSessionDetail | an interaction outside the session':
    'refused SessionDetailValidationError: Session detail.interactions[0] falls outside the session',
  'parseSessionDetail | an interaction naming an unknown turn':
    'refused SessionDetailValidationError: Session detail.interactions[0] names an unknown turn',
  'parseSessionDetail | an interaction naming an unlisted child':
    'refused SessionDetailValidationError: Session detail.interactions[0] names an unlisted child',
  'parseSessionDetail | a phase ending before it starts':
    'refused SessionDetailValidationError: Session detail.phases[0] ends before it starts',
  'parseSessionDetail | a phase outside the session':
    'refused SessionDetailValidationError: Session detail.phases[0] falls outside its enclosing interval',
  'parseSessionDetail | an interval outside its turn':
    'refused SessionDetailValidationError: Session detail.turns[0].intervals[0] falls outside its enclosing interval',
  'parseSessionDetail | an interval ending before it starts':
    'refused SessionDetailValidationError: Session detail.turns[0].intervals[0] ends before it starts',
  'parseSessionDetail | a turn duration not matching its intervals':
    'refused SessionDetailValidationError: Session detail.turns[0] duration does not match its intervals',
  'parseSessionDetail | recorded timing with an unavailable turn':
    'refused SessionDetailValidationError: Session detail active duration does not match its recorded intervals',
  'parseSessionDetail | partial timing without an outside bound':
    'refused SessionDetailValidationError: Session detail partial timing requires recorded activity and an outside bound',
  'parseSessionDetail | unavailable timing claiming active time':
    'refused SessionDetailValidationError: Session detail unavailable timing must not claim active or idle time',
  'parseSessionDetail | recorded timing without idle time':
    'refused SessionDetailValidationError: Session detail recorded or partial timing requires active and idle time',
  'parseSessionDetail | active and idle not adding up':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetail | active time not matching intervals':
    'refused SessionDetailValidationError: Session detail active duration does not match its recorded intervals',
  'parseSessionDetail | a cost null with a known kind':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be null exactly when its kind is unknown',
  'parseSessionDetail | an effort without a recorded kind':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be present exactly when it was recorded',
  'parseSessionDetail | token parts not adding up':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.total does not match its token parts',
  'parseSessionDetail | recorded turn timing without intervals':
    'refused SessionDetailValidationError: session detail.turns[0] recorded timing requires a duration and interval',
  'parseSessionDetail | unavailable turn timing with a duration':
    'refused SessionDetailValidationError: session detail.turns[0] unavailable timing cannot contain a duration or interval',
  'parseSessionDetail | several faults: keys and an item budget':
    'refused SessionDetailValidationError: Session detail contains unknown fields',
  'parseSessionDetail | several faults: two item budgets':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | several faults: a bad child and a bad interaction':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | several faults: a bad timestamp and a bad coverage':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | a class instance': 'accepted 6d5ff207bdec1d94625378ea',
  'parseSessionDetail | detail: (root) = null':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = undefined':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = true':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = 0': 'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = -0': 'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = -1': 'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = 1.5': 'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = NaN': 'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = Infinity':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = the empty string':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = "x"': 'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = " padded "':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = an empty array':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetail | detail: (root) = an empty object':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: (root) + unknown key':
    'refused SessionDetailValidationError: Session detail contains unknown fields',
  'parseSessionDetail | detail: (root) + own __proto__ key':
    'refused SessionDetailValidationError: Session detail contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null':
    'refused SessionDetailValidationError: Session detail recorded or partial timing requires active and idle time',
  'parseSessionDetail | detail: activeDurationMs = undefined':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: activeDurationMs = true':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: activeDurationMs = 0':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetail | detail: activeDurationMs = -0':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetail | detail: activeDurationMs = -1':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: activeDurationMs = 1.5':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetail | detail: activeDurationMs = NaN':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: activeDurationMs = Infinity':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: activeDurationMs = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetail | detail: activeDurationMs = the empty string':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: activeDurationMs = "x"':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: activeDurationMs = " padded "':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: activeDurationMs = an empty array':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: activeDurationMs = an empty object':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: activeDurationMs removed':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: children = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = undefined':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = true':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = 0':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = -0':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = -1':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = 1.5':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = NaN':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = Infinity':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = the empty string':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = "x"':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = " padded "':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = an empty array':
    'refused SessionDetailValidationError: Session detail.interactions[0] names an unlisted child',
  'parseSessionDetail | detail: children = an empty object':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children removed':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'child.sourceSessionId')",
  'parseSessionDetail | detail: children with its first element repeated':
    'refused SessionDetailValidationError: Session detail.children[2] repeats a child session',
  'parseSessionDetail | detail: children.0 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = undefined':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = true':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = 0':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = -0':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = -1':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = 1.5':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = NaN':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = Infinity':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = the empty string':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = "x"':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = " padded "':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = an empty array':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = an empty object':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0 + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] contains unknown fields',
  'parseSessionDetail | detail: children.0 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.children[0] contains unknown fields',
  'parseSessionDetail | detail: children.0.agentType = null': 'accepted 3984b0dfe9ed7bd1293ddd52',
  'parseSessionDetail | detail: children.0.agentType = undefined':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType = true':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType = 0':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType = -0':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType = -1':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType = 1.5':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType = NaN':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType = Infinity':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType = the empty string':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType = "x"': 'accepted f0884bfef08cc5deae6ec5af',
  'parseSessionDetail | detail: children.0.agentType = " padded "': 'accepted 9839421a036f718f4f616330',
  'parseSessionDetail | detail: children.0.agentType = an empty array':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType = an empty object':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.agentType removed':
    'refused SessionDetailValidationError: session detail.children[0].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.evidence = null':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = undefined':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = true':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = 0':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = -0':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = -1':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = 1.5':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = NaN':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = Infinity':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = the empty string':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = "x"':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = " padded "':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = an empty array':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence = an empty object':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.evidence removed':
    'refused SessionDetailValidationError: session detail.children[0].evidence is invalid',
  'parseSessionDetail | detail: children.0.label = null': 'accepted 47798ab59a27ae9bbdad4d09',
  'parseSessionDetail | detail: children.0.label = undefined':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label = true':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label = 0':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label = -0':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label = -1':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label = 1.5':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label = NaN':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label = Infinity':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label = the empty string':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label = "x"': 'accepted 2782d57b184dc03698481039',
  'parseSessionDetail | detail: children.0.label = " padded "': 'accepted bd748ce2a0c1f3f339306e1d',
  'parseSessionDetail | detail: children.0.label = an empty array':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label = an empty object':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.label removed':
    'refused SessionDetailValidationError: session detail.children[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = null':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = undefined':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = true':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = 0':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = -0':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = -1':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = 1.5':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = NaN':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = Infinity':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = the empty string':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = "x"':
    'refused SessionDetailValidationError: Session detail.interactions[0] names an unlisted child',
  'parseSessionDetail | detail: children.0.sourceSessionId = " padded "':
    'refused SessionDetailValidationError: Session detail.interactions[0] names an unlisted child',
  'parseSessionDetail | detail: children.0.sourceSessionId = an empty array':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId = an empty object':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.sourceSessionId removed':
    'refused SessionDetailValidationError: session detail.children[0].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = null': 'accepted 67cbf852e0cd90b1e54d45a6',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = undefined':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = true':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = -0': 'accepted fa3a68d76c261d27a5cc8168',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = -1':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = 1.5':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = NaN':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = Infinity':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = the empty string':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = "x"':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = " padded "':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = an empty array':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex = an empty object':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.0.spawnTurnIndex removed':
    'refused SessionDetailValidationError: session detail.children[0].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = undefined':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = true':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = 0':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = -0':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = -1':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = 1.5':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = NaN':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = Infinity':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = the empty string':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = "x"':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = " padded "':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = an empty array':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = an empty object':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1 + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] contains unknown fields',
  'parseSessionDetail | detail: children.1 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.children[1] contains unknown fields',
  'parseSessionDetail | detail: children.1.agentType = undefined':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType = true':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType = 0':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType = -0':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType = -1':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType = 1.5':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType = NaN':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType = Infinity':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType = the empty string':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType = "x"': 'accepted 643bc98950edfab631e2ced6',
  'parseSessionDetail | detail: children.1.agentType = " padded "': 'accepted e82510b002b26c164e650baa',
  'parseSessionDetail | detail: children.1.agentType = an empty array':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType = an empty object':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.agentType removed':
    'refused SessionDetailValidationError: session detail.children[1].agentType must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.evidence = null':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = undefined':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = true':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = 0':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = -0':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = -1':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = 1.5':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = NaN':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = Infinity':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = the empty string':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = "x"':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = " padded "':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = an empty array':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence = an empty object':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.evidence removed':
    'refused SessionDetailValidationError: session detail.children[1].evidence is invalid',
  'parseSessionDetail | detail: children.1.label = undefined':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label = true':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label = 0':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label = -0':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label = -1':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label = 1.5':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label = NaN':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label = Infinity':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label = the empty string':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label = "x"': 'accepted c76157e5cd4be954a9791eac',
  'parseSessionDetail | detail: children.1.label = " padded "': 'accepted bcf7df24ee435d3bf83f6138',
  'parseSessionDetail | detail: children.1.label = an empty array':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label = an empty object':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.label removed':
    'refused SessionDetailValidationError: session detail.children[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = null':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = undefined':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = true':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = 0':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = -0':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = -1':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = 1.5':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = NaN':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = Infinity':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = the empty string':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = "x"': 'accepted d14dc46af4657ef379d4d910',
  'parseSessionDetail | detail: children.1.sourceSessionId = " padded "': 'accepted 6abf31af8a330151ded361e1',
  'parseSessionDetail | detail: children.1.sourceSessionId = an empty array':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId = an empty object':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.sourceSessionId removed':
    'refused SessionDetailValidationError: session detail.children[1].sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = undefined':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = true':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = 0': 'accepted 9a27180363b7959ac5924a7a',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = -0': 'accepted 3021d04df84de2788a4a57c5',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = -1':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = 1.5':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = NaN':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = Infinity':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = the empty string':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = "x"':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = " padded "':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = an empty array':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex = an empty object':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: children.1.spawnTurnIndex removed':
    'refused SessionDetailValidationError: session detail.children[1].spawnTurnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage = null':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = undefined':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = true':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = 0':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = -0':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = -1':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = 1.5':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = NaN':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = Infinity':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = the empty string':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = "x"':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = " padded "':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = an empty array':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage removed':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage + unknown key':
    'refused SessionDetailValidationError: session detail.coverage contains unknown fields',
  'parseSessionDetail | detail: coverage + own __proto__ key':
    'refused SessionDetailValidationError: session detail.coverage contains unknown fields',
  'parseSessionDetail | detail: coverage.childDiscovery = null':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = undefined':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = true':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = 0':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = -0':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = -1':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = NaN':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = "x"':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery removed':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: coverage.childDiscovery + unknown key':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery contains unknown fields',
  'parseSessionDetail | detail: coverage.childDiscovery + own __proto__ key':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery contains unknown fields',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = null':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery complete coverage cannot carry reasons or omissions',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = undefined':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = true':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = -0': 'accepted cfd87ccff9a96bd794311352',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = -1':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = NaN':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = "x"':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.omittedCount removed':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = null':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = undefined':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = true':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = 0':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = -0':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = -1':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = NaN':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = "x"':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons removed':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.childDiscovery.reasons with a leading hole':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery complete coverage cannot carry reasons or omissions',
  'parseSessionDetail | detail: coverage.childDiscovery.status = null':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = undefined':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = true':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = 0':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = -0':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = -1':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = NaN':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = "x"':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.childDiscovery.status removed':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery.status is invalid',
  'parseSessionDetail | detail: coverage.grouping = null':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = undefined':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = true':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = 0':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = -0':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = -1':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = NaN':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = "x"':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping removed':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: coverage.grouping + unknown key':
    'refused SessionDetailValidationError: session detail.coverage.grouping contains unknown fields',
  'parseSessionDetail | detail: coverage.grouping + own __proto__ key':
    'refused SessionDetailValidationError: session detail.coverage.grouping contains unknown fields',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = null': 'accepted bd81f32a4213bccaf67139fc',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = undefined':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = true':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = 0': 'accepted 93c48f1f1ff1504a15ff6790',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = -0': 'accepted b28633b1e66ead2e78c51f23',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = -1':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = NaN':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = "x"':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.omittedCount removed':
    'refused SessionDetailValidationError: session detail.coverage.grouping.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.grouping.reasons = null':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = undefined':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = true':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = 0':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = -0':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = -1':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = NaN':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = "x"':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.grouping incomplete coverage must name a reason',
  'parseSessionDetail | detail: coverage.grouping.reasons = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons removed':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.grouping.reasons with a leading hole': 'accepted 46f109bc041d6bbf9006f57c',
  'parseSessionDetail | detail: coverage.grouping.reasons with its first element repeated':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons must be unique',
  'parseSessionDetail | detail: coverage.grouping.status = null':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = undefined':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = true':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = 0':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = -0':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = -1':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = NaN':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = "x"':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.grouping.status removed':
    'refused SessionDetailValidationError: session detail.coverage.grouping.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution = null':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = undefined':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = true':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = 0':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = -0':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = -1':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = NaN':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = "x"':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution removed':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: coverage.interactionAttribution + unknown key':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution contains unknown fields',
  'parseSessionDetail | detail: coverage.interactionAttribution + own __proto__ key':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution contains unknown fields',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = undefined':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = true':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = 0': 'accepted 06fa1407e1c2b093acfcbd96',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = -0': 'accepted e63442838d0cd10af8e76f53',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = -1':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = NaN':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = "x"':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.omittedCount removed':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = null':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = undefined':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = true':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = 0':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = -0':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = -1':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = NaN':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = "x"':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution incomplete coverage must name a reason',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons removed':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons with a leading hole':
    'accepted 9e93dcd517c1c7f4579f8741',
  'parseSessionDetail | detail: coverage.interactionAttribution.reasons with its first element repeated':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons must be unique',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = null':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = undefined':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = true':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = 0':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = -0':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = -1':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = NaN':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = "x"':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.interactionAttribution.status removed':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies = null':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = undefined':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = true':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = 0':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = -0':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = -1':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = NaN':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = "x"':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies removed':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: coverage.promptBodies + unknown key':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies contains unknown fields',
  'parseSessionDetail | detail: coverage.promptBodies + own __proto__ key':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies contains unknown fields',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = null':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies complete coverage cannot carry reasons or omissions',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = undefined':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = true':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = -0': 'accepted 1e443c6b518248dbc1264235',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = -1':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = NaN':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = "x"':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.omittedCount removed':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = null':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = undefined':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = true':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = 0':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = -0':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = -1':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = NaN':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = "x"':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons removed':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.promptBodies.reasons with a leading hole':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies complete coverage cannot carry reasons or omissions',
  'parseSessionDetail | detail: coverage.promptBodies.status = null':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = undefined':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = true':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = 0':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = -0':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = -1':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = NaN':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = "x"':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.promptBodies.status removed':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming = null':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = undefined':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = true':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = 0':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = -0':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = -1':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = NaN':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = "x"':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming removed':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: coverage.recordedTiming + unknown key':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming contains unknown fields',
  'parseSessionDetail | detail: coverage.recordedTiming + own __proto__ key':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming contains unknown fields',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = null':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming complete coverage cannot carry reasons or omissions',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = undefined':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = true':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = -0': 'accepted 5aca65e8592be395239583c3',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = -1':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = NaN':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = "x"':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.omittedCount removed':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.omittedCount must be a non-negative safe integer',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = null':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = undefined':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = true':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = 0':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = -0':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = -1':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = NaN':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = "x"':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons removed':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.reasons must be a bounded array',
  'parseSessionDetail | detail: coverage.recordedTiming.reasons with a leading hole':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming complete coverage cannot carry reasons or omissions',
  'parseSessionDetail | detail: coverage.recordedTiming.status = null':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = undefined':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = true':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = 0':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = -0':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = -1':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = NaN':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = Infinity':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = the empty string':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = "x"':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = " padded "':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = an empty array':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: coverage.recordedTiming.status removed':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming.status is invalid',
  'parseSessionDetail | detail: durationStatus = null':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = undefined':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = true':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = 0':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = -0':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = -1':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = 1.5':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = NaN':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = Infinity':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = the empty string':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = "x"':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = " padded "':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = an empty array':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus = an empty object':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: durationStatus removed':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: efforts = null':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = undefined':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = true':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = 0':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = -0':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = -1':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = 1.5':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = NaN':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = Infinity':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = the empty string':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = "x"':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = " padded "':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts = an empty array': 'accepted 8ed064f252a6d3e7e184bff6',
  'parseSessionDetail | detail: efforts = an empty object':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts removed':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: efforts with a leading hole': 'accepted b6bd1fcb7fa4e189a63a009f',
  'parseSessionDetail | detail: efforts with its first element repeated': 'accepted 9802965efd732dbbb7959181',
  'parseSessionDetail | detail: efforts.0 = null':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = undefined':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = true':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = 0':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = -0':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = -1':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = 1.5':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = NaN':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = Infinity':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = the empty string':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = "x"': 'accepted 79635944d0eeff4f0cf64ae4',
  'parseSessionDetail | detail: efforts.0 = " padded "': 'accepted ad0a83b97373582dfdfdb7a3',
  'parseSessionDetail | detail: efforts.0 = an empty array':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.0 = an empty object':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = null':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = undefined':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = true':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = 0':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = -0':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = -1':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = 1.5':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = NaN':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = Infinity':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = the empty string':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = "x"': 'accepted b110e0788b36d039173d4ee5',
  'parseSessionDetail | detail: efforts.1 = " padded "': 'accepted 0cf19b25f07996a64e6a7d46',
  'parseSessionDetail | detail: efforts.1 = an empty array':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: efforts.1 = an empty object':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: elapsedDurationMs = null':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: elapsedDurationMs = undefined':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: elapsedDurationMs = true':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: elapsedDurationMs = 0':
    'refused SessionDetailValidationError: Session detail elapsed duration does not match its timestamps',
  'parseSessionDetail | detail: elapsedDurationMs = -0':
    'refused SessionDetailValidationError: Session detail elapsed duration does not match its timestamps',
  'parseSessionDetail | detail: elapsedDurationMs = -1':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: elapsedDurationMs = 1.5':
    'refused SessionDetailValidationError: Session detail elapsed duration does not match its timestamps',
  'parseSessionDetail | detail: elapsedDurationMs = NaN':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: elapsedDurationMs = Infinity':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: elapsedDurationMs = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail elapsed duration does not match its timestamps',
  'parseSessionDetail | detail: elapsedDurationMs = the empty string':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: elapsedDurationMs = "x"':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: elapsedDurationMs = " padded "':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: elapsedDurationMs = an empty array':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: elapsedDurationMs = an empty object':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: elapsedDurationMs removed':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: endedAt = null':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = undefined':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = true':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = 0':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = -0':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = -1':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = 1.5':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = NaN':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = Infinity':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = the empty string':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = "x"':
    'refused SessionDetailValidationError: Session detail.endedAt must be an ISO timestamp',
  'parseSessionDetail | detail: endedAt = " padded "':
    'refused SessionDetailValidationError: Session detail.endedAt must be an ISO timestamp',
  'parseSessionDetail | detail: endedAt = an empty array':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt = an empty object':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: endedAt removed':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: idleDurationMs = null':
    'refused SessionDetailValidationError: Session detail recorded or partial timing requires active and idle time',
  'parseSessionDetail | detail: idleDurationMs = undefined':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: idleDurationMs = true':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: idleDurationMs = 0':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetail | detail: idleDurationMs = -0':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetail | detail: idleDurationMs = -1':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: idleDurationMs = 1.5':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetail | detail: idleDurationMs = NaN':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: idleDurationMs = Infinity':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: idleDurationMs = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetail | detail: idleDurationMs = the empty string':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: idleDurationMs = "x"':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: idleDurationMs = " padded "':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: idleDurationMs = an empty array':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: idleDurationMs = an empty object':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: idleDurationMs removed':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: interactions = null':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = undefined':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = true':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = 0':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = -0':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = -1':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = 1.5':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = NaN':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = Infinity':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = the empty string':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = "x"':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = " padded "':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions = an empty array': 'accepted 06e757494ea54f14b5f0f847',
  'parseSessionDetail | detail: interactions = an empty object':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions removed':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: interactions with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'interaction.at')",
  'parseSessionDetail | detail: interactions with its first element repeated': 'accepted 90f9b3108ba70cd4ac5e6971',
  'parseSessionDetail | detail: interactions.0 = null':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = undefined':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = true':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = 0':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = -0':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = -1':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = NaN':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = "x"':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = " padded "':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: interactions.0 = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0 + unknown key':
    'refused SessionDetailValidationError: session detail.interactions[0] contains unknown fields',
  'parseSessionDetail | detail: interactions.0 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.interactions[0] contains unknown fields',
  'parseSessionDetail | detail: interactions.0.at = null':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = undefined':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = true':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = 0':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = -0':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = -1':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = NaN':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = "x"':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be an ISO timestamp',
  'parseSessionDetail | detail: interactions.0.at = " padded "':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be an ISO timestamp',
  'parseSessionDetail | detail: interactions.0.at = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.at removed':
    'refused SessionDetailValidationError: session detail.interactions[0].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = null': 'accepted d112c6d2591eb4098d09b031',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = undefined':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = true':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = 0':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = -0':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = -1':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = NaN':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = "x"':
    'refused SessionDetailValidationError: Session detail.interactions[0] names an unlisted child',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = " padded "':
    'refused SessionDetailValidationError: Session detail.interactions[0] names an unlisted child',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.childSourceSessionId removed':
    'refused SessionDetailValidationError: session detail.interactions[0].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.kind = null':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = undefined':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = true':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = 0':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = -0':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = -1':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = NaN':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = "x"':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = " padded "':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.kind removed':
    'refused SessionDetailValidationError: session detail.interactions[0].kind is invalid',
  'parseSessionDetail | detail: interactions.0.label = null': 'accepted c4914f0a67a1c334089e1403',
  'parseSessionDetail | detail: interactions.0.label = undefined':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label = true':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label = 0':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label = -0':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label = -1':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label = NaN':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label = "x"': 'accepted af5c1a40686f7b775720f443',
  'parseSessionDetail | detail: interactions.0.label = " padded "': 'accepted 9fd3dad61faeb7df4e8da2c1',
  'parseSessionDetail | detail: interactions.0.label = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.label removed':
    'refused SessionDetailValidationError: session detail.interactions[0].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = null':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = undefined':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = true':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = 0':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = -0':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = -1':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = NaN':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = "x"': 'accepted 8c8c468d4ef9494eece4e2ef',
  'parseSessionDetail | detail: interactions.0.toolUseId = " padded "': 'accepted fdfe1ef61be1d97b5c8e8e38',
  'parseSessionDetail | detail: interactions.0.toolUseId = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.toolUseId removed':
    'refused SessionDetailValidationError: session detail.interactions[0].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.0.turnIndex = null': 'accepted 10782546e44fa7fd2e754d88',
  'parseSessionDetail | detail: interactions.0.turnIndex = undefined':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex = true':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex = -0': 'accepted 6241e4d870c3296d3dbcc3d9',
  'parseSessionDetail | detail: interactions.0.turnIndex = -1':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex = NaN':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex = "x"':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex = " padded "':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.0.turnIndex removed':
    'refused SessionDetailValidationError: session detail.interactions[0].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1 = null':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = undefined':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = true':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = 0':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = -0':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = -1':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = NaN':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = "x"':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = " padded "':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: interactions.1 = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1 + unknown key':
    'refused SessionDetailValidationError: session detail.interactions[1] contains unknown fields',
  'parseSessionDetail | detail: interactions.1 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.interactions[1] contains unknown fields',
  'parseSessionDetail | detail: interactions.1.at = null':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = undefined':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = true':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = 0':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = -0':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = -1':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = NaN':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = "x"':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be an ISO timestamp',
  'parseSessionDetail | detail: interactions.1.at = " padded "':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be an ISO timestamp',
  'parseSessionDetail | detail: interactions.1.at = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.at removed':
    'refused SessionDetailValidationError: session detail.interactions[1].at must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = undefined':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = true':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = 0':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = -0':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = -1':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = NaN':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = "x"':
    'refused SessionDetailValidationError: Session detail.interactions[1] names an unlisted child',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = " padded "':
    'refused SessionDetailValidationError: Session detail.interactions[1] names an unlisted child',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.childSourceSessionId removed':
    'refused SessionDetailValidationError: session detail.interactions[1].childSourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.kind = null':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = undefined':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = true':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = 0':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = -0':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = -1':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = NaN':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = "x"':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = " padded "':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.kind removed':
    'refused SessionDetailValidationError: session detail.interactions[1].kind is invalid',
  'parseSessionDetail | detail: interactions.1.label = undefined':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label = true':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label = 0':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label = -0':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label = -1':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label = NaN':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label = "x"': 'accepted 208dadb911e944e68d261f77',
  'parseSessionDetail | detail: interactions.1.label = " padded "': 'accepted d63fd016150aeaecd8446c96',
  'parseSessionDetail | detail: interactions.1.label = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.label removed':
    'refused SessionDetailValidationError: session detail.interactions[1].label must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = null':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = undefined':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = true':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = 0':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = -0':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = -1':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = NaN':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = "x"': 'accepted b02ed155e8d007f80867a8e7',
  'parseSessionDetail | detail: interactions.1.toolUseId = " padded "': 'accepted 704cd184051f70854101dcee',
  'parseSessionDetail | detail: interactions.1.toolUseId = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.toolUseId removed':
    'refused SessionDetailValidationError: session detail.interactions[1].toolUseId must be a non-empty bounded string',
  'parseSessionDetail | detail: interactions.1.turnIndex = undefined':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex = true':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex = 0': 'accepted 3c0150bc9aedbc19f3f00d29',
  'parseSessionDetail | detail: interactions.1.turnIndex = -0': 'accepted dc731237e6cde582714a5ff2',
  'parseSessionDetail | detail: interactions.1.turnIndex = -1':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex = 1.5':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex = NaN':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex = Infinity':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex = the empty string':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex = "x"':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex = " padded "':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex = an empty array':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex = an empty object':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: interactions.1.turnIndex removed':
    'refused SessionDetailValidationError: session detail.interactions[1].turnIndex must be a non-negative safe integer',
  'parseSessionDetail | detail: models = null':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = undefined':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = true':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = 0':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = -0':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = -1':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = 1.5':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = NaN':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = Infinity':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = the empty string':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = "x"':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = " padded "':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models = an empty array': 'accepted bee4210aa15e9ccc6010c08d',
  'parseSessionDetail | detail: models = an empty object':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models removed':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: models with a leading hole': 'accepted 122f3a2eda46f1faf0b9e210',
  'parseSessionDetail | detail: models with its first element repeated': 'accepted cfb1c8cac0bd8b3f3ddbae04',
  'parseSessionDetail | detail: models.0 = null':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = undefined':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = true':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = 0':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = -0':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = -1':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = 1.5':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = NaN':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = Infinity':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = the empty string':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = "x"': 'accepted cb8f694e488b12cc3b7f8bd1',
  'parseSessionDetail | detail: models.0 = " padded "': 'accepted e81443a0d766d60d52c7d681',
  'parseSessionDetail | detail: models.0 = an empty array':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.0 = an empty object':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = null':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = undefined':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = true':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = 0':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = -0':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = -1':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = 1.5':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = NaN':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = Infinity':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = the empty string':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = "x"': 'accepted dbf874a575f4321c6b0234ea',
  'parseSessionDetail | detail: models.1 = " padded "': 'accepted dbd751ae2a3faf6884cc796e',
  'parseSessionDetail | detail: models.1 = an empty array':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: models.1 = an empty object':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = null':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = undefined':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = true':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = 0':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = -0':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = -1':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = 1.5':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = NaN':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = Infinity':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = the empty string':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = "x"':
    'refused SessionDetailValidationError: Session detail.observedAt must be an ISO timestamp',
  'parseSessionDetail | detail: observedAt = " padded "':
    'refused SessionDetailValidationError: Session detail.observedAt must be an ISO timestamp',
  'parseSessionDetail | detail: observedAt = an empty array':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt = an empty object':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: observedAt removed':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases = null':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = undefined':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = true':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = 0':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = -0':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = -1':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = 1.5':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = NaN':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = Infinity':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = the empty string':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = "x"':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = " padded "':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases = an empty array': 'accepted c4c41abf6e8a43b4119a2cf5',
  'parseSessionDetail | detail: phases = an empty object':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases removed':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: phases with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'phase.startAt')",
  'parseSessionDetail | detail: phases with its first element repeated': 'accepted 680eb888628e64d392fe1602',
  'parseSessionDetail | detail: phases.0 = null':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = undefined':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = true':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = 0':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = -0':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = -1':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = NaN':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = Infinity':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = the empty string':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = "x"':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = " padded "':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = an empty array':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: phases.0 = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0 + unknown key':
    'refused SessionDetailValidationError: session detail.phases[0] contains unknown fields',
  'parseSessionDetail | detail: phases.0 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.phases[0] contains unknown fields',
  'parseSessionDetail | detail: phases.0.cost = null':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be null exactly when its kind is unknown',
  'parseSessionDetail | detail: phases.0.cost = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0.cost = true':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0.cost = 0': 'accepted b4e4b201ae37e023b036c6e5',
  'parseSessionDetail | detail: phases.0.cost = -0': 'accepted c886b117d7c5b7b866d7a717',
  'parseSessionDetail | detail: phases.0.cost = -1':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0.cost = 1.5': 'accepted 1670bdd944a13bd4f3f72ecf',
  'parseSessionDetail | detail: phases.0.cost = NaN':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0.cost = Infinity':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0.cost = MAX_SAFE_INTEGER + 1': 'accepted dce2a56c9e36507afe026d59',
  'parseSessionDetail | detail: phases.0.cost = the empty string':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0.cost = "x"':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0.cost = " padded "':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0.cost = an empty array':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0.cost = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0.cost removed':
    'refused SessionDetailValidationError: session detail.phases[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.0.costKind = null':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = true':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = 0':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = -0':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = -1':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = NaN':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = Infinity':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = the empty string':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = "x"':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = " padded "':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = an empty array':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.costKind removed':
    'refused SessionDetailValidationError: session detail.phases[0].costKind is invalid',
  'parseSessionDetail | detail: phases.0.effort = null':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be present exactly when it was recorded',
  'parseSessionDetail | detail: phases.0.effort = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort = true':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort = 0':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort = -0':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort = -1':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort = NaN':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort = Infinity':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort = the empty string':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort = "x"': 'accepted 49eb234011f36131330d0c63',
  'parseSessionDetail | detail: phases.0.effort = " padded "': 'accepted 8d63b727f88a2672194db1b9',
  'parseSessionDetail | detail: phases.0.effort = an empty array':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effort removed':
    'refused SessionDetailValidationError: session detail.phases[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.effortKind = null':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = true':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = 0':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = -0':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = -1':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = NaN':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = Infinity':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = the empty string':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = "x"':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = " padded "':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = an empty array':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.effortKind removed':
    'refused SessionDetailValidationError: session detail.phases[0].effortKind is invalid',
  'parseSessionDetail | detail: phases.0.endAt = null':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = true':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = 0':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = -0':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = -1':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = NaN':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = Infinity':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = the empty string':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = "x"':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be an ISO timestamp',
  'parseSessionDetail | detail: phases.0.endAt = " padded "':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be an ISO timestamp',
  'parseSessionDetail | detail: phases.0.endAt = an empty array':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.endAt removed':
    'refused SessionDetailValidationError: session detail.phases[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = null':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = true':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = 0':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = -0':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = -1':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = NaN':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = Infinity':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = the empty string':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = "x"': 'accepted e32d726daac1ff9c0d946f3c',
  'parseSessionDetail | detail: phases.0.model = " padded "': 'accepted ee1fa24cacdd6adda73936d9',
  'parseSessionDetail | detail: phases.0.model = an empty array':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.model removed':
    'refused SessionDetailValidationError: session detail.phases[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = null':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = true':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = 0':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = -0':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = -1':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = NaN':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = Infinity':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = the empty string':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = "x"':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be an ISO timestamp',
  'parseSessionDetail | detail: phases.0.startAt = " padded "':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be an ISO timestamp',
  'parseSessionDetail | detail: phases.0.startAt = an empty array':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.startAt removed':
    'refused SessionDetailValidationError: session detail.phases[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.0.tokens = null':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = true':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = 0':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = -0':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = -1':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = NaN':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = Infinity':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = the empty string':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = "x"':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = " padded "':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = an empty array':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail: phases.0.tokens removed':
    'refused SessionDetailValidationError: session detail.phases[0].tokens must be an object',
  'parseSessionDetail | detail: phases.0.tokens + unknown key':
    'refused SessionDetailValidationError: session detail.phases[0].tokens contains unknown fields',
  'parseSessionDetail | detail: phases.0.tokens + own __proto__ key':
    'refused SessionDetailValidationError: session detail.phases[0].tokens contains unknown fields',
  'parseSessionDetail | detail: phases.1 = null':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = undefined':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = true':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = 0':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = -0':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = -1':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = NaN':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = Infinity':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = the empty string':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = "x"':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = " padded "':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = an empty array':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: phases.1 = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1 + unknown key':
    'refused SessionDetailValidationError: session detail.phases[1] contains unknown fields',
  'parseSessionDetail | detail: phases.1 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.phases[1] contains unknown fields',
  'parseSessionDetail | detail: phases.1.cost = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1.cost = true':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1.cost = 0':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be null exactly when its kind is unknown',
  'parseSessionDetail | detail: phases.1.cost = -0':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be null exactly when its kind is unknown',
  'parseSessionDetail | detail: phases.1.cost = -1':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1.cost = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be null exactly when its kind is unknown',
  'parseSessionDetail | detail: phases.1.cost = NaN':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1.cost = Infinity':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1.cost = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be null exactly when its kind is unknown',
  'parseSessionDetail | detail: phases.1.cost = the empty string':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1.cost = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1.cost = " padded "':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1.cost = an empty array':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1.cost = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1.cost removed':
    'refused SessionDetailValidationError: session detail.phases[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: phases.1.costKind = null':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = true':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = 0':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = -0':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = -1':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = NaN':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = Infinity':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = the empty string':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = " padded "':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = an empty array':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.costKind removed':
    'refused SessionDetailValidationError: session detail.phases[1].costKind is invalid',
  'parseSessionDetail | detail: phases.1.effort = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort = true':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort = 0':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort = -0':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort = -1':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort = NaN':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort = Infinity':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort = the empty string':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be present exactly when it was recorded',
  'parseSessionDetail | detail: phases.1.effort = " padded "':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be present exactly when it was recorded',
  'parseSessionDetail | detail: phases.1.effort = an empty array':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effort removed':
    'refused SessionDetailValidationError: session detail.phases[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.effortKind = null':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = true':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = 0':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = -0':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = -1':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = NaN':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = Infinity':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = the empty string':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = " padded "':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = an empty array':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.effortKind removed':
    'refused SessionDetailValidationError: session detail.phases[1].effortKind is invalid',
  'parseSessionDetail | detail: phases.1.endAt = null':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = true':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = 0':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = -0':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = -1':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = NaN':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = Infinity':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = the empty string':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be an ISO timestamp',
  'parseSessionDetail | detail: phases.1.endAt = " padded "':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be an ISO timestamp',
  'parseSessionDetail | detail: phases.1.endAt = an empty array':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.endAt removed':
    'refused SessionDetailValidationError: session detail.phases[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = null':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = true':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = 0':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = -0':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = -1':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = NaN':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = Infinity':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = the empty string':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = "x"': 'accepted 21aae33d30a242732d5f0059',
  'parseSessionDetail | detail: phases.1.model = " padded "': 'accepted fc35baf466e0840ad0a71744',
  'parseSessionDetail | detail: phases.1.model = an empty array':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.model removed':
    'refused SessionDetailValidationError: session detail.phases[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = null':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = true':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = 0':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = -0':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = -1':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = NaN':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = Infinity':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = the empty string':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be an ISO timestamp',
  'parseSessionDetail | detail: phases.1.startAt = " padded "':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be an ISO timestamp',
  'parseSessionDetail | detail: phases.1.startAt = an empty array':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.startAt removed':
    'refused SessionDetailValidationError: session detail.phases[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: phases.1.tokens = null':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = true':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = 0':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = -0':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = -1':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = NaN':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = Infinity':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = the empty string':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = " padded "':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = an empty array':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail: phases.1.tokens removed':
    'refused SessionDetailValidationError: session detail.phases[1].tokens must be an object',
  'parseSessionDetail | detail: phases.1.tokens + unknown key':
    'refused SessionDetailValidationError: session detail.phases[1].tokens contains unknown fields',
  'parseSessionDetail | detail: phases.1.tokens + own __proto__ key':
    'refused SessionDetailValidationError: session detail.phases[1].tokens contains unknown fields',
  'parseSessionDetail | detail: prompts = null':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = undefined':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = true':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = 0':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = -0':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = -1':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = 1.5':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = NaN':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = Infinity':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = the empty string':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = "x"':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = " padded "':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts = an empty array':
    'refused SessionDetailValidationError: Session detail.turns[0] references an unknown prompt',
  'parseSessionDetail | detail: prompts = an empty object':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts removed':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: prompts with a leading hole': 'accepted 9f0e0eb89fd0d6cbba54232d',
  'parseSessionDetail | detail: prompts with its first element repeated':
    'refused SessionDetailValidationError: Session detail.prompts must have unique identities',
  'parseSessionDetail | detail: prompts.0 = null':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = undefined':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = true':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = 0':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = -0':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = -1':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = 1.5':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = NaN':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = Infinity':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = the empty string':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = "x"':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = " padded "':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = an empty array':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: prompts.0 = an empty object':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0 + unknown key':
    'refused SessionDetailValidationError: session detail.prompts[0] contains unknown fields',
  'parseSessionDetail | detail: prompts.0 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.prompts[0] contains unknown fields',
  'parseSessionDetail | detail: prompts.0.id = null':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = undefined':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = true':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = 0':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = -0':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = -1':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = 1.5':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = NaN':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = Infinity':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = the empty string':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = "x"':
    'refused SessionDetailValidationError: Session detail.turns[0] references an unknown prompt',
  'parseSessionDetail | detail: prompts.0.id = " padded "':
    'refused SessionDetailValidationError: Session detail.turns[0] references an unknown prompt',
  'parseSessionDetail | detail: prompts.0.id = an empty array':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id = an empty object':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.id removed':
    'refused SessionDetailValidationError: session detail.prompts[0].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.text = null':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text = undefined':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text = true':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text = 0':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text = -0':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text = -1':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text = 1.5':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text = NaN':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text = Infinity':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text = the empty string':
    'refused SessionDetailValidationError: session detail.prompts[0].text may be empty only when its body was not retained',
  'parseSessionDetail | detail: prompts.0.text = "x"': 'accepted 33143aa75a249f5b23b05d6d',
  'parseSessionDetail | detail: prompts.0.text = " padded "': 'accepted 45e47a1586c7ae83b000188f',
  'parseSessionDetail | detail: prompts.0.text = an empty array':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text = an empty object':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.text removed':
    'refused SessionDetailValidationError: session detail.prompts[0].text must be a bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = null':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = undefined':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = true':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = 0':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = -0':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = -1':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = 1.5':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = NaN':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = Infinity':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = the empty string':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = "x"':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be an ISO timestamp',
  'parseSessionDetail | detail: prompts.0.timestamp = " padded "':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be an ISO timestamp',
  'parseSessionDetail | detail: prompts.0.timestamp = an empty array':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp = an empty object':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.timestamp removed':
    'refused SessionDetailValidationError: session detail.prompts[0].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.0.truncated = null':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = undefined':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = true': 'accepted c36dc2ec7f1fe46d051d0c8c',
  'parseSessionDetail | detail: prompts.0.truncated = 0':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = -0':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = -1':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = 1.5':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = NaN':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = Infinity':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = the empty string':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = "x"':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = " padded "':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = an empty array':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated = an empty object':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.0.truncated removed':
    'refused SessionDetailValidationError: session detail.prompts[0].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1 = null':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = undefined':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = true':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = 0':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = -0':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = -1':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = 1.5':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = NaN':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = Infinity':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = the empty string':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = "x"':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = " padded "':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = an empty array':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: prompts.1 = an empty object':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1 + unknown key':
    'refused SessionDetailValidationError: session detail.prompts[1] contains unknown fields',
  'parseSessionDetail | detail: prompts.1 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.prompts[1] contains unknown fields',
  'parseSessionDetail | detail: prompts.1.id = null':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = undefined':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = true':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = 0':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = -0':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = -1':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = 1.5':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = NaN':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = Infinity':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = the empty string':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = "x"':
    'refused SessionDetailValidationError: Session detail.turns[1] references an unknown prompt',
  'parseSessionDetail | detail: prompts.1.id = " padded "':
    'refused SessionDetailValidationError: Session detail.turns[1] references an unknown prompt',
  'parseSessionDetail | detail: prompts.1.id = an empty array':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id = an empty object':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.id removed':
    'refused SessionDetailValidationError: session detail.prompts[1].id must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.text = null':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text = undefined':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text = true':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text = 0':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text = -0':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text = -1':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text = 1.5':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text = NaN':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text = Infinity':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text = "x"': 'accepted 08cb56c85c39876de3948127',
  'parseSessionDetail | detail: prompts.1.text = " padded "': 'accepted 0a05818840790199656994bc',
  'parseSessionDetail | detail: prompts.1.text = an empty array':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text = an empty object':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.text removed':
    'refused SessionDetailValidationError: session detail.prompts[1].text must be a bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = null':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = undefined':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = true':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = 0':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = -0':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = -1':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = 1.5':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = NaN':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = Infinity':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = the empty string':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = "x"':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be an ISO timestamp',
  'parseSessionDetail | detail: prompts.1.timestamp = " padded "':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be an ISO timestamp',
  'parseSessionDetail | detail: prompts.1.timestamp = an empty array':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp = an empty object':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.timestamp removed':
    'refused SessionDetailValidationError: session detail.prompts[1].timestamp must be a non-empty bounded string',
  'parseSessionDetail | detail: prompts.1.truncated = null':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = undefined':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = 0':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = -0':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = -1':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = 1.5':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = NaN':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = Infinity':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = the empty string':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = "x"':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = " padded "':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = an empty array':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated = an empty object':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: prompts.1.truncated removed':
    'refused SessionDetailValidationError: session detail.prompts[1].truncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = null':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = undefined':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = 0':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = -0':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = -1':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = 1.5':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = NaN':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = Infinity':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = the empty string':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = "x"':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = " padded "':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = an empty array':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated = an empty object':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: promptsTruncated removed':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: sourceSessionId = null':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = undefined':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = true':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = 0':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = -0':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = -1':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = 1.5':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = NaN':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = Infinity':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = the empty string':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = "x"': 'accepted 58671457a1d3d213b46bca0c',
  'parseSessionDetail | detail: sourceSessionId = " padded "': 'accepted a6336fc934d83e6117eee77f',
  'parseSessionDetail | detail: sourceSessionId = an empty array':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId = an empty object':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: sourceSessionId removed':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = null':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = undefined':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = true':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = 0':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = -0':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = -1':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = 1.5':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = NaN':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = Infinity':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = the empty string':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = "x"':
    'refused SessionDetailValidationError: Session detail.startedAt must be an ISO timestamp',
  'parseSessionDetail | detail: startedAt = " padded "':
    'refused SessionDetailValidationError: Session detail.startedAt must be an ISO timestamp',
  'parseSessionDetail | detail: startedAt = an empty array':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt = an empty object':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: startedAt removed':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns = null':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = undefined':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = true':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = 0':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = -0':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = -1':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = 1.5':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = NaN':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = Infinity':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = the empty string':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = "x"':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = " padded "':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns = an empty array':
    'refused SessionDetailValidationError: Session detail.children[0] names an unknown spawning turn',
  'parseSessionDetail | detail: turns = an empty object':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns removed':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: turns with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'turn.index')",
  'parseSessionDetail | detail: turns with its first element repeated':
    'refused SessionDetailValidationError: Session detail.turns[2] repeats a turn index',
  'parseSessionDetail | detail: turns.0 = null':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = undefined':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = true':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = 0':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = -0':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = -1':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = NaN':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = "x"':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: turns.0 = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0 + unknown key':
    'refused SessionDetailValidationError: session detail.turns[0] contains unknown fields',
  'parseSessionDetail | detail: turns.0 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.turns[0] contains unknown fields',
  'parseSessionDetail | detail: turns.0.calls = null': 'accepted fe7e5cc83410d7c0cfadca86',
  'parseSessionDetail | detail: turns.0.calls = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls = true':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls = 0': 'accepted 51c6b988d5aa6938d122569c',
  'parseSessionDetail | detail: turns.0.calls = -0': 'accepted 8e364504912fed032097e789',
  'parseSessionDetail | detail: turns.0.calls = -1':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.calls removed':
    'refused SessionDetailValidationError: session detail.turns[0].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.cost = null':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be null exactly when its kind is unknown',
  'parseSessionDetail | detail: turns.0.cost = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.cost = true':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.cost = 0': 'accepted de10b12fb76e1a884c03fe33',
  'parseSessionDetail | detail: turns.0.cost = -0': 'accepted 934f12f600fedbbfbff3d90b',
  'parseSessionDetail | detail: turns.0.cost = -1':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.cost = 1.5': 'accepted 517a2a55777ec957cd08c21f',
  'parseSessionDetail | detail: turns.0.cost = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.cost = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.cost = MAX_SAFE_INTEGER + 1': 'accepted a02e3cdd10afec609225cd05',
  'parseSessionDetail | detail: turns.0.cost = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.cost = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.cost = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.cost = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.cost = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.cost removed':
    'refused SessionDetailValidationError: session detail.turns[0].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.costKind = null':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = true':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = 0':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = -0':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = -1':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.costKind removed':
    'refused SessionDetailValidationError: session detail.turns[0].costKind is invalid',
  'parseSessionDetail | detail: turns.0.durationMs = null':
    'refused SessionDetailValidationError: session detail.turns[0] recorded timing requires a duration and interval',
  'parseSessionDetail | detail: turns.0.durationMs = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.durationMs = true':
    'refused SessionDetailValidationError: session detail.turns[0].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.durationMs = 0':
    'refused SessionDetailValidationError: Session detail.turns[0] duration does not match its intervals',
  'parseSessionDetail | detail: turns.0.durationMs = -0':
    'refused SessionDetailValidationError: Session detail.turns[0] duration does not match its intervals',
  'parseSessionDetail | detail: turns.0.durationMs = -1':
    'refused SessionDetailValidationError: session detail.turns[0].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.durationMs = 1.5':
    'refused SessionDetailValidationError: Session detail.turns[0] duration does not match its intervals',
  'parseSessionDetail | detail: turns.0.durationMs = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.durationMs = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.durationMs = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.turns[0] duration does not match its intervals',
  'parseSessionDetail | detail: turns.0.durationMs = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.durationMs = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.durationMs = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.durationMs = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.durationMs = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.durationMs removed':
    'refused SessionDetailValidationError: session detail.turns[0].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.0.effort = null':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be present exactly when it was recorded',
  'parseSessionDetail | detail: turns.0.effort = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort = true':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort = 0':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort = -0':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort = -1':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort = "x"': 'accepted 034c263e0bd698bcaa0a3817',
  'parseSessionDetail | detail: turns.0.effort = " padded "': 'accepted ee86849805a80180f973608a',
  'parseSessionDetail | detail: turns.0.effort = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effort removed':
    'refused SessionDetailValidationError: session detail.turns[0].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.effortKind = null':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = true':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = 0':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = -0':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = -1':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.effortKind removed':
    'refused SessionDetailValidationError: session detail.turns[0].effortKind is invalid',
  'parseSessionDetail | detail: turns.0.endAt = null':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = true':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = 0':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = -0':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = -1':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be an ISO timestamp',
  'parseSessionDetail | detail: turns.0.endAt = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be an ISO timestamp',
  'parseSessionDetail | detail: turns.0.endAt = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.endAt removed':
    'refused SessionDetailValidationError: session detail.turns[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.index = null':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = true':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = -0': 'accepted 7606d65fdecdc677483387ef',
  'parseSessionDetail | detail: turns.0.index = -1':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.index removed':
    'refused SessionDetailValidationError: session detail.turns[0].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.intervals = null':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = true':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = 0':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = -0':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = -1':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0] recorded timing requires a duration and interval',
  'parseSessionDetail | detail: turns.0.intervals = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals removed':
    'refused SessionDetailValidationError: session detail.turns[0].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.0.intervals with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'interval.startAt')",
  'parseSessionDetail | detail: turns.0.intervals with its first element repeated': 'accepted 57919a6f061e5645ba7025e9',
  'parseSessionDetail | detail: turns.0.model = null':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = true':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = 0':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = -0':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = -1':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = "x"': 'accepted 0205abc1fcd72488b82f2bd9',
  'parseSessionDetail | detail: turns.0.model = " padded "': 'accepted 6c663dd954a622d04f207c12',
  'parseSessionDetail | detail: turns.0.model = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.model removed':
    'refused SessionDetailValidationError: session detail.turns[0].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.promptIds = null':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = true':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = 0':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = -0':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = -1':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds = an empty array': 'accepted cf6d01476b1997712a44fd84',
  'parseSessionDetail | detail: turns.0.promptIds = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds removed':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.0.promptIds with a leading hole':
    'refused SessionDetailValidationError: Session detail.turns[0] references an unknown prompt',
  'parseSessionDetail | detail: turns.0.promptIds with its first element repeated':
    'refused SessionDetailValidationError: Session detail.turns[0] re-owns prompt prompt-1',
  'parseSessionDetail | detail: turns.0.startAt = null':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = true':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = 0':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = -0':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = -1':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be an ISO timestamp',
  'parseSessionDetail | detail: turns.0.startAt = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be an ISO timestamp',
  'parseSessionDetail | detail: turns.0.startAt = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.startAt removed':
    'refused SessionDetailValidationError: session detail.turns[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.0.timingStatus = null':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = true':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = 0':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = -0':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = -1':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.timingStatus removed':
    'refused SessionDetailValidationError: session detail.turns[0].timingStatus is invalid',
  'parseSessionDetail | detail: turns.0.tokens = null':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = true':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = 0':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = -0':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = -1':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tokens removed':
    'refused SessionDetailValidationError: session detail.turns[0].tokens must be an object',
  'parseSessionDetail | detail: turns.0.tokens + unknown key':
    'refused SessionDetailValidationError: session detail.turns[0].tokens contains unknown fields',
  'parseSessionDetail | detail: turns.0.tokens + own __proto__ key':
    'refused SessionDetailValidationError: session detail.turns[0].tokens contains unknown fields',
  'parseSessionDetail | detail: turns.0.tools = null':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = true':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = 0': 'accepted 8591d2a9af8b690b101a13f2',
  'parseSessionDetail | detail: turns.0.tools = -0': 'accepted 975e6ecc46ed33969046ba4c',
  'parseSessionDetail | detail: turns.0.tools = -1':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = NaN':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = Infinity':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = the empty string':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = " padded "':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = an empty array':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.0.tools removed':
    'refused SessionDetailValidationError: session detail.turns[0].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1 = null':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = undefined':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = true':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = 0':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = -0':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = -1':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = NaN':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = "x"':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: turns.1 = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1 + unknown key':
    'refused SessionDetailValidationError: session detail.turns[1] contains unknown fields',
  'parseSessionDetail | detail: turns.1 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.turns[1] contains unknown fields',
  'parseSessionDetail | detail: turns.1.calls = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls = true':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls = 0': 'accepted 4b1b2b62eecce04cd62064b9',
  'parseSessionDetail | detail: turns.1.calls = -0': 'accepted de27bc409a9a2d1bffdea048',
  'parseSessionDetail | detail: turns.1.calls = -1':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.calls removed':
    'refused SessionDetailValidationError: session detail.turns[1].calls must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.cost = null':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be null exactly when its kind is unknown',
  'parseSessionDetail | detail: turns.1.cost = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.cost = true':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.cost = 0': 'accepted f4b7df42f04717af60254a3c',
  'parseSessionDetail | detail: turns.1.cost = -0': 'accepted bc4a561ecdc26693292a56b7',
  'parseSessionDetail | detail: turns.1.cost = -1':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.cost = 1.5': 'accepted 0bdbfecd4cb7686bfb822c32',
  'parseSessionDetail | detail: turns.1.cost = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.cost = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.cost = MAX_SAFE_INTEGER + 1': 'accepted 52aeb09337c48a4694992425',
  'parseSessionDetail | detail: turns.1.cost = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.cost = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.cost = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.cost = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.cost = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.cost removed':
    'refused SessionDetailValidationError: session detail.turns[1].cost must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.costKind = null':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = true':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = 0':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = -0':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = -1':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.costKind removed':
    'refused SessionDetailValidationError: session detail.turns[1].costKind is invalid',
  'parseSessionDetail | detail: turns.1.durationMs = null':
    'refused SessionDetailValidationError: session detail.turns[1] recorded timing requires a duration and interval',
  'parseSessionDetail | detail: turns.1.durationMs = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.durationMs = true':
    'refused SessionDetailValidationError: session detail.turns[1].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.durationMs = 0':
    'refused SessionDetailValidationError: Session detail.turns[1] duration does not match its intervals',
  'parseSessionDetail | detail: turns.1.durationMs = -0':
    'refused SessionDetailValidationError: Session detail.turns[1] duration does not match its intervals',
  'parseSessionDetail | detail: turns.1.durationMs = -1':
    'refused SessionDetailValidationError: session detail.turns[1].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.durationMs = 1.5':
    'refused SessionDetailValidationError: Session detail.turns[1] duration does not match its intervals',
  'parseSessionDetail | detail: turns.1.durationMs = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.durationMs = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.durationMs = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.turns[1] duration does not match its intervals',
  'parseSessionDetail | detail: turns.1.durationMs = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.durationMs = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.durationMs = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.durationMs = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.durationMs = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.durationMs removed':
    'refused SessionDetailValidationError: session detail.turns[1].durationMs must be a non-negative finite number',
  'parseSessionDetail | detail: turns.1.effort = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort = true':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort = 0':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort = -0':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort = -1':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be present exactly when it was recorded',
  'parseSessionDetail | detail: turns.1.effort = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be present exactly when it was recorded',
  'parseSessionDetail | detail: turns.1.effort = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effort removed':
    'refused SessionDetailValidationError: session detail.turns[1].effort must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.effortKind = null':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = true':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = 0':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = -0':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = -1':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.effortKind removed':
    'refused SessionDetailValidationError: session detail.turns[1].effortKind is invalid',
  'parseSessionDetail | detail: turns.1.endAt = null':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = true':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = 0':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = -0':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = -1':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be an ISO timestamp',
  'parseSessionDetail | detail: turns.1.endAt = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be an ISO timestamp',
  'parseSessionDetail | detail: turns.1.endAt = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.endAt removed':
    'refused SessionDetailValidationError: session detail.turns[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.index = null':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = true':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = 0':
    'refused SessionDetailValidationError: Session detail.turns[1] repeats a turn index',
  'parseSessionDetail | detail: turns.1.index = -0':
    'refused SessionDetailValidationError: Session detail.turns[1] repeats a turn index',
  'parseSessionDetail | detail: turns.1.index = -1':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.index removed':
    'refused SessionDetailValidationError: session detail.turns[1].index must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.intervals = null':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = true':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = 0':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = -0':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = -1':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1] recorded timing requires a duration and interval',
  'parseSessionDetail | detail: turns.1.intervals = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals removed':
    'refused SessionDetailValidationError: session detail.turns[1].intervals must be a bounded array',
  'parseSessionDetail | detail: turns.1.intervals with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'interval.startAt')",
  'parseSessionDetail | detail: turns.1.intervals with its first element repeated': 'accepted 43e851b9ec7b0d0353abe471',
  'parseSessionDetail | detail: turns.1.model = null':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = true':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = 0':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = -0':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = -1':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = "x"': 'accepted 8d66325bd75856da6ef3f265',
  'parseSessionDetail | detail: turns.1.model = " padded "': 'accepted 64f214b32c277324d51bb511',
  'parseSessionDetail | detail: turns.1.model = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.model removed':
    'refused SessionDetailValidationError: session detail.turns[1].model must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.promptIds = null':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = true':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = 0':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = -0':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = -1':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds = an empty array': 'accepted 0d4fb960723fa7587c91ba3f',
  'parseSessionDetail | detail: turns.1.promptIds = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds removed':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds must be a bounded string array',
  'parseSessionDetail | detail: turns.1.promptIds with a leading hole':
    'refused SessionDetailValidationError: Session detail.turns[1] references an unknown prompt',
  'parseSessionDetail | detail: turns.1.promptIds with its first element repeated':
    'refused SessionDetailValidationError: Session detail.turns[1] re-owns prompt prompt-2',
  'parseSessionDetail | detail: turns.1.startAt = null':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = true':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = 0':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = -0':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = -1':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be an ISO timestamp',
  'parseSessionDetail | detail: turns.1.startAt = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be an ISO timestamp',
  'parseSessionDetail | detail: turns.1.startAt = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.startAt removed':
    'refused SessionDetailValidationError: session detail.turns[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail: turns.1.timingStatus = null':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = true':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = 0':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = -0':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = -1':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.timingStatus removed':
    'refused SessionDetailValidationError: session detail.turns[1].timingStatus is invalid',
  'parseSessionDetail | detail: turns.1.tokens = null':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = true':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = 0':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = -0':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = -1':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tokens removed':
    'refused SessionDetailValidationError: session detail.turns[1].tokens must be an object',
  'parseSessionDetail | detail: turns.1.tokens + unknown key':
    'refused SessionDetailValidationError: session detail.turns[1].tokens contains unknown fields',
  'parseSessionDetail | detail: turns.1.tokens + own __proto__ key':
    'refused SessionDetailValidationError: session detail.turns[1].tokens contains unknown fields',
  'parseSessionDetail | detail: turns.1.tools = null':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = true':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = -0': 'accepted a66f3fd87080b4aa912a1e20',
  'parseSessionDetail | detail: turns.1.tools = -1':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = NaN':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = Infinity':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = the empty string':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = " padded "':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = an empty array':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turns.1.tools removed':
    'refused SessionDetailValidationError: session detail.turns[1].tools must be a non-negative safe integer',
  'parseSessionDetail | detail: turnsStatus = null':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = undefined':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = true':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = 0':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = -0':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = -1':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = 1.5':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = NaN':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = Infinity':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = the empty string':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = "x"':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = " padded "':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = an empty array':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus = an empty object':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: turnsStatus removed':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.0 = null':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.0 = undefined':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.0 = -1':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.0 = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.0 = "x"':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.0 = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.1 = null':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[1] is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.1 = undefined':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[1] is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.1 = -1':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[1] is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.1 = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[1] is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.1 = "x"':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[1] is invalid',
  'parseSessionDetail | detail (deep): coverage.grouping.reasons.1 = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[1] is invalid',
  'parseSessionDetail | detail (deep): coverage.interactionAttribution.reasons.0 = null':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): coverage.interactionAttribution.reasons.0 = undefined':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): coverage.interactionAttribution.reasons.0 = -1':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): coverage.interactionAttribution.reasons.0 = 1.5':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): coverage.interactionAttribution.reasons.0 = "x"':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): coverage.interactionAttribution.reasons.0 = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution.reasons[0] is invalid',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheRead = null':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheRead = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheRead = -1':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheRead = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheRead = "x"':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheRead = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheRead removed':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheWrite = null':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheWrite = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheWrite = -1':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheWrite = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheWrite = "x"':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheWrite = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.cacheWrite removed':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.input = null':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.input = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.input = -1':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.input = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.input = "x"':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.input = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.input removed':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.output = null':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.output = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.output = -1':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.output = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.output = "x"':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.output = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.output removed':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.total = null':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.total = undefined':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.total = -1':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.total = 1.5':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.total = "x"':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.total = an empty object':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.0.tokens.total removed':
    'refused SessionDetailValidationError: session detail.phases[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheRead = null':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheRead = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheRead = -1':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheRead = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheRead = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheRead = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheRead removed':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheWrite = null':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheWrite = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheWrite = -1':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheWrite = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheWrite = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheWrite = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.cacheWrite removed':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.input = null':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.input = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.input = -1':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.input = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.input = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.input = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.input removed':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.output = null':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.output = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.output = -1':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.output = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.output = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.output = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.output removed':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.total = null':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.total = undefined':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.total = -1':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.total = 1.5':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.total = "x"':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.total = an empty object':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): phases.1.tokens.total removed':
    'refused SessionDetailValidationError: session detail.phases[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.intervals.0 = null':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0] must be an object',
  'parseSessionDetail | detail (deep): turns.0.intervals.0 = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0] must be an object',
  'parseSessionDetail | detail (deep): turns.0.intervals.0 = -1':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0] must be an object',
  'parseSessionDetail | detail (deep): turns.0.intervals.0 = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0] must be an object',
  'parseSessionDetail | detail (deep): turns.0.intervals.0 = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0] must be an object',
  'parseSessionDetail | detail (deep): turns.0.intervals.0 = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0 + unknown key':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0] contains unknown fields',
  'parseSessionDetail | detail (deep): turns.0.intervals.0 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0] contains unknown fields',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.endAt = null':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.endAt = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.endAt = -1':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.endAt = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.endAt = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].endAt must be an ISO timestamp',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.endAt = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.endAt removed':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.startAt = null':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.startAt = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.startAt = -1':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.startAt = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.startAt = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].startAt must be an ISO timestamp',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.startAt = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.intervals.0.startAt removed':
    'refused SessionDetailValidationError: session detail.turns[0].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.promptIds.0 = null':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds[0] must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.promptIds.0 = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds[0] must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.promptIds.0 = -1':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds[0] must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.promptIds.0 = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds[0] must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.promptIds.0 = "x"':
    'refused SessionDetailValidationError: Session detail.turns[0] references an unknown prompt',
  'parseSessionDetail | detail (deep): turns.0.promptIds.0 = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].promptIds[0] must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheRead = null':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheRead = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheRead = -1':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheRead = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheRead = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheRead = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheRead removed':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheWrite = null':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheWrite = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheWrite = -1':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheWrite = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheWrite = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheWrite = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.cacheWrite removed':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.input = null':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.input = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.input = -1':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.input = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.input = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.input = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.input removed':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.output = null':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.output = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.output = -1':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.output = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.output = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.output = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.output removed':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.total = null':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.total = undefined':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.total = -1':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.total = 1.5':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.total = "x"':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.total = an empty object':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.0.tokens.total removed':
    'refused SessionDetailValidationError: session detail.turns[0].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.intervals.0 = null':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0] must be an object',
  'parseSessionDetail | detail (deep): turns.1.intervals.0 = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0] must be an object',
  'parseSessionDetail | detail (deep): turns.1.intervals.0 = -1':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0] must be an object',
  'parseSessionDetail | detail (deep): turns.1.intervals.0 = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0] must be an object',
  'parseSessionDetail | detail (deep): turns.1.intervals.0 = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0] must be an object',
  'parseSessionDetail | detail (deep): turns.1.intervals.0 = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0 + unknown key':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0] contains unknown fields',
  'parseSessionDetail | detail (deep): turns.1.intervals.0 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0] contains unknown fields',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.endAt = null':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.endAt = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.endAt = -1':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.endAt = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.endAt = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].endAt must be an ISO timestamp',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.endAt = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.endAt removed':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.startAt = null':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.startAt = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.startAt = -1':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.startAt = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.startAt = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].startAt must be an ISO timestamp',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.startAt = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.0.startAt removed':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[0].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1 = null':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1] must be an object',
  'parseSessionDetail | detail (deep): turns.1.intervals.1 = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1] must be an object',
  'parseSessionDetail | detail (deep): turns.1.intervals.1 = -1':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1] must be an object',
  'parseSessionDetail | detail (deep): turns.1.intervals.1 = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1] must be an object',
  'parseSessionDetail | detail (deep): turns.1.intervals.1 = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1] must be an object',
  'parseSessionDetail | detail (deep): turns.1.intervals.1 = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1 + unknown key':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1] contains unknown fields',
  'parseSessionDetail | detail (deep): turns.1.intervals.1 + own __proto__ key':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1] contains unknown fields',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.endAt = null':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.endAt = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.endAt = -1':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.endAt = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.endAt = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].endAt must be an ISO timestamp',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.endAt = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.endAt removed':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].endAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.startAt = null':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.startAt = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.startAt = -1':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.startAt = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.startAt = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].startAt must be an ISO timestamp',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.startAt = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.intervals.1.startAt removed':
    'refused SessionDetailValidationError: session detail.turns[1].intervals[1].startAt must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.promptIds.0 = null':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds[0] must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.promptIds.0 = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds[0] must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.promptIds.0 = -1':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds[0] must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.promptIds.0 = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds[0] must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.promptIds.0 = "x"':
    'refused SessionDetailValidationError: Session detail.turns[1] references an unknown prompt',
  'parseSessionDetail | detail (deep): turns.1.promptIds.0 = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].promptIds[0] must be a non-empty bounded string',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheRead = null':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheRead = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheRead = -1':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheRead = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheRead = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheRead = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheRead removed':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheWrite = null':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheWrite = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheWrite = -1':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheWrite = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheWrite = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheWrite = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.cacheWrite removed':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.input = null':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.input = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.input = -1':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.input = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.input = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.input = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.input removed':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.input must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.output = null':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.output = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.output = -1':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.output = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.output = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.output = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.output removed':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.output must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.total = null':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.total = undefined':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.total = -1':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.total = 1.5':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.total = "x"':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.total = an empty object':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail (deep): turns.1.tokens.total removed':
    'refused SessionDetailValidationError: session detail.turns[1].tokens.total must be a non-negative safe integer',
  'parseSessionDetail | detail: activeDurationMs = null and children = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: activeDurationMs = null and children.0 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and children.0 + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and children.1 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and children.1 + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and coverage = null':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and coverage + unknown key':
    'refused SessionDetailValidationError: session detail.coverage contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and coverage.childDiscovery = null':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and coverage.childDiscovery + unknown key':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and coverage.grouping = null':
    'refused SessionDetailValidationError: session detail.coverage.grouping must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and coverage.grouping + unknown key':
    'refused SessionDetailValidationError: session detail.coverage.grouping contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and coverage.interactionAttribution = null':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and coverage.interactionAttribution + unknown key':
    'refused SessionDetailValidationError: session detail.coverage.interactionAttribution contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and coverage.promptBodies = null':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and coverage.promptBodies + unknown key':
    'refused SessionDetailValidationError: session detail.coverage.promptBodies contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and coverage.recordedTiming = null':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and coverage.recordedTiming + unknown key':
    'refused SessionDetailValidationError: session detail.coverage.recordedTiming contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and durationStatus = null':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetail | detail: activeDurationMs = null and efforts = null':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetail | detail: activeDurationMs = null and efforts.0 = null':
    'refused SessionDetailValidationError: Session detail.efforts[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: activeDurationMs = null and efforts.1 = null':
    'refused SessionDetailValidationError: Session detail.efforts[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: activeDurationMs = null and elapsedDurationMs = null':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetail | detail: activeDurationMs = null and endedAt = null':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: activeDurationMs = null and idleDurationMs = null':
    'refused SessionDetailValidationError: Session detail recorded or partial timing requires active and idle time',
  'parseSessionDetail | detail: activeDurationMs = null and interactions = null':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: activeDurationMs = null and interactions.0 = null':
    'refused SessionDetailValidationError: session detail.interactions[0] must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and interactions.0 + unknown key':
    'refused SessionDetailValidationError: session detail.interactions[0] contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and interactions.1 = null':
    'refused SessionDetailValidationError: session detail.interactions[1] must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and interactions.1 + unknown key':
    'refused SessionDetailValidationError: session detail.interactions[1] contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and models = null':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetail | detail: activeDurationMs = null and models.0 = null':
    'refused SessionDetailValidationError: Session detail.models[0] must be a non-empty bounded string',
  'parseSessionDetail | detail: activeDurationMs = null and models.1 = null':
    'refused SessionDetailValidationError: Session detail.models[1] must be a non-empty bounded string',
  'parseSessionDetail | detail: activeDurationMs = null and observedAt = null':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: activeDurationMs = null and phases = null':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: activeDurationMs = null and phases.0 = null':
    'refused SessionDetailValidationError: session detail.phases[0] must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and phases.0 + unknown key':
    'refused SessionDetailValidationError: session detail.phases[0] contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and phases.1 = null':
    'refused SessionDetailValidationError: session detail.phases[1] must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and phases.1 + unknown key':
    'refused SessionDetailValidationError: session detail.phases[1] contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and prompts = null':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: activeDurationMs = null and prompts.0 = null':
    'refused SessionDetailValidationError: session detail.prompts[0] must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and prompts.0 + unknown key':
    'refused SessionDetailValidationError: session detail.prompts[0] contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and prompts.1 = null':
    'refused SessionDetailValidationError: session detail.prompts[1] must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and prompts.1 + unknown key':
    'refused SessionDetailValidationError: session detail.prompts[1] contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and promptsTruncated = null':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: activeDurationMs = null and sourceSessionId = null':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetail | detail: activeDurationMs = null and startedAt = null':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetail | detail: activeDurationMs = null and turns = null':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: activeDurationMs = null and turns.0 = null':
    'refused SessionDetailValidationError: session detail.turns[0] must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and turns.0 + unknown key':
    'refused SessionDetailValidationError: session detail.turns[0] contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and turns.1 = null':
    'refused SessionDetailValidationError: session detail.turns[1] must be an object',
  'parseSessionDetail | detail: activeDurationMs = null and turns.1 + unknown key':
    'refused SessionDetailValidationError: session detail.turns[1] contains unknown fields',
  'parseSessionDetail | detail: activeDurationMs = null and turnsStatus = null':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetail | detail: children = null and coverage = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and coverage + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and coverage.childDiscovery = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and coverage.childDiscovery + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and coverage.grouping = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and coverage.grouping + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and coverage.interactionAttribution = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and coverage.interactionAttribution + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and coverage.promptBodies = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and coverage.promptBodies + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and coverage.recordedTiming = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and coverage.recordedTiming + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and durationStatus = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and efforts = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and efforts.0 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and efforts.1 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and elapsedDurationMs = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and endedAt = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and idleDurationMs = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and interactions = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and interactions.0 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and interactions.0 + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and interactions.1 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and interactions.1 + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and models = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and models.0 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and models.1 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and observedAt = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and phases = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and phases.0 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and phases.0 + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and phases.1 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and phases.1 + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and prompts = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and prompts.0 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and prompts.0 + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and prompts.1 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and prompts.1 + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and promptsTruncated = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and sourceSessionId = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and startedAt = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and turns = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and turns.0 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and turns.0 + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and turns.1 = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and turns.1 + unknown key':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children = null and turnsStatus = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetail | detail: children.0 = null and children.1 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and children.1 + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage.childDiscovery = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage.childDiscovery + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage.grouping = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage.grouping + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage.interactionAttribution = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage.interactionAttribution + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage.promptBodies = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage.promptBodies + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage.recordedTiming = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and coverage.recordedTiming + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and durationStatus = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and efforts = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and efforts.0 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and efforts.1 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and elapsedDurationMs = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and endedAt = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and idleDurationMs = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and interactions = null':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: children.0 = null and interactions.0 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and interactions.0 + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and interactions.1 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and interactions.1 + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and models = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and models.0 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and models.1 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and observedAt = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and phases = null':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: children.0 = null and phases.0 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and phases.0 + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and phases.1 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and phases.1 + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and prompts = null':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: children.0 = null and prompts.0 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and prompts.0 + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and prompts.1 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and prompts.1 + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and promptsTruncated = null':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: children.0 = null and sourceSessionId = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and startedAt = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and turns = null':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: children.0 = null and turns.0 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and turns.0 + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and turns.1 = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and turns.1 + unknown key':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.0 = null and turnsStatus = null':
    'refused SessionDetailValidationError: session detail.children[0] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage.childDiscovery = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage.childDiscovery + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage.grouping = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage.grouping + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage.interactionAttribution = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage.interactionAttribution + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage.promptBodies = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage.promptBodies + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage.recordedTiming = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and coverage.recordedTiming + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and durationStatus = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and efforts = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and efforts.0 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and efforts.1 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and elapsedDurationMs = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and endedAt = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and idleDurationMs = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and interactions = null':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetail | detail: children.1 = null and interactions.0 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and interactions.0 + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and interactions.1 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and interactions.1 + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and models = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and models.0 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and models.1 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and observedAt = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and phases = null':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetail | detail: children.1 = null and phases.0 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and phases.0 + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and phases.1 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and phases.1 + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and prompts = null':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetail | detail: children.1 = null and prompts.0 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and prompts.0 + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and prompts.1 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and prompts.1 + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and promptsTruncated = null':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetail | detail: children.1 = null and sourceSessionId = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and startedAt = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and turns = null':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetail | detail: children.1 = null and turns.0 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and turns.0 + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and turns.1 = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and turns.1 + unknown key':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: children.1 = null and turnsStatus = null':
    'refused SessionDetailValidationError: session detail.children[1] must be an object',
  'parseSessionDetail | detail: coverage = null and durationStatus = null':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = null and efforts = null':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = null and efforts.0 = null':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = null and efforts.1 = null':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetail | detail: coverage = null and elapsedDurationMs = null':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available': 'accepted d8dceeaf30783dd1275261c9',
  'parseSessionDetailResponse | consistency 0': 'accepted d8dceeaf30783dd1275261c9',
  'parseSessionDetailResponse | consistency 1': 'accepted 0ce19bce4cc92131b2255f35',
  'parseSessionDetailResponse | consistency 2': 'accepted 182c3b3a720adccc77a7456a',
  'parseSessionDetailResponse | consistency out of order':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must use deterministic field order without duplicates',
  'parseSessionDetailResponse | consistency with a repeated field':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must use deterministic field order without duplicates',
  'parseSessionDetailResponse | consistency with an unknown field':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differing fields not checked':
    'refused SessionDetailValidationError: Session detail consistency has invalid differing fields',
  'parseSessionDetailResponse | differing fields empty':
    'refused SessionDetailValidationError: Session detail consistency has invalid differing fields',
  'parseSessionDetailResponse | consistency of an unknown status':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | consistency as an array':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | unavailable': 'accepted 8ae0cef58aed218d92f5f5a6',
  'parseSessionDetailResponse | unavailable: history-unavailable': 'accepted 1e13c5934aa554522b66530a',
  'parseSessionDetailResponse | unavailable: not-found': 'accepted bdabaed03c58203792192a1c',
  'parseSessionDetailResponse | unavailable: not-local': 'accepted 1494ea460ee1871fd8c13cb2',
  'parseSessionDetailResponse | unavailable: report-provenance-unavailable': 'accepted 1b4b326b8b1a075b5d1efc67',
  'parseSessionDetailResponse | unavailable: report-row-not-found': 'accepted 9ac9e7ece6563fc7a72ef624',
  'parseSessionDetailResponse | unavailable: revision-expired': 'accepted 836c1fbb420a37ecfd6fcc6c',
  'parseSessionDetailResponse | unavailable: unsupported': 'accepted e8bc965e56c553bccca2e3e7',
  'parseSessionDetailResponse | unavailable: other':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | a last read date beside another reason':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt requires not-found',
  'parseSessionDetailResponse | a last read date undefined': 'accepted 47b213f7ad254e7529fcf7fb',
  'parseSessionDetailResponse | a message of 1024': 'accepted 53c402884f4c7d87978eb5fe',
  'parseSessionDetailResponse | a message of 1025':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | a message of astral characters': 'accepted 0e9edb686c33ee42892b100d',
  'parseSessionDetailResponse | an unknown status':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: (root) = null':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = undefined':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = true':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = 0':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = -0':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = -1':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = 1.5':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = NaN':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = Infinity':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = the empty string':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = "x"':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = " padded "':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = an empty array':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | available: (root) = an empty object':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: (root) + unknown key':
    'refused SessionDetailValidationError: Session detail response contains unknown fields',
  'parseSessionDetailResponse | available: (root) + own __proto__ key':
    'refused SessionDetailValidationError: Session detail response contains unknown fields',
  'parseSessionDetailResponse | available: consistency = null':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = undefined':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = true':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = 0':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = -0':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = -1':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = 1.5':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = NaN':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = Infinity':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = the empty string':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = "x"':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = " padded "':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = an empty array':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = an empty object':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency removed':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency + unknown key':
    'refused SessionDetailValidationError: Session detail consistency contains unknown fields',
  'parseSessionDetailResponse | available: consistency + own __proto__ key':
    'refused SessionDetailValidationError: Session detail consistency contains unknown fields',
  'parseSessionDetailResponse | available: consistency.checkedFields = null':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = undefined':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = true':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = 0':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = -0':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = -1':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = 1.5':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = NaN':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = Infinity':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = the empty string':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = "x"':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = " padded "':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields = an empty array':
    'accepted 1ba1d702aec7e7223d40e2fb',
  'parseSessionDetailResponse | available: consistency.checkedFields = an empty object':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields removed':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | available: consistency.checkedFields with a leading hole':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must use deterministic field order without duplicates',
  'parseSessionDetailResponse | available: consistency.checkedFields with its first element repeated':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must use deterministic field order without duplicates',
  'parseSessionDetailResponse | available: consistency.status = null':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = undefined':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = true':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = 0':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = -0':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = -1':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = 1.5':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = NaN':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = Infinity':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = the empty string':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = "x"':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = " padded "':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = an empty array':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status = an empty object':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: consistency.status removed':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | available: detail = null':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = undefined':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = true':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = 0':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = -0':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = -1':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = 1.5':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = NaN':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = Infinity':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = the empty string':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = "x"':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = " padded "':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = an empty array':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = an empty object':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail removed':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail + unknown key':
    'refused SessionDetailValidationError: Session detail contains unknown fields',
  'parseSessionDetailResponse | available: detail + own __proto__ key':
    'refused SessionDetailValidationError: Session detail contains unknown fields',
  'parseSessionDetailResponse | available: detail.activeDurationMs = null':
    'refused SessionDetailValidationError: Session detail recorded or partial timing requires active and idle time',
  'parseSessionDetailResponse | available: detail.activeDurationMs = undefined':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.activeDurationMs = true':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.activeDurationMs = 0':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetailResponse | available: detail.activeDurationMs = -0':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetailResponse | available: detail.activeDurationMs = -1':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.activeDurationMs = 1.5':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetailResponse | available: detail.activeDurationMs = NaN':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.activeDurationMs = Infinity':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.activeDurationMs = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetailResponse | available: detail.activeDurationMs = the empty string':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.activeDurationMs = "x"':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.activeDurationMs = " padded "':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.activeDurationMs = an empty array':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.activeDurationMs = an empty object':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.activeDurationMs removed':
    'refused SessionDetailValidationError: Session detail.activeDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.children = null':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = undefined':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = true':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = 0':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = -0':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = -1':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = 1.5':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = NaN':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = Infinity':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = the empty string':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = "x"':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = " padded "':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children = an empty array':
    'refused SessionDetailValidationError: Session detail.interactions[0] names an unlisted child',
  'parseSessionDetailResponse | available: detail.children = an empty object':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children removed':
    'refused SessionDetailValidationError: Session detail.children exceeds its item budget',
  'parseSessionDetailResponse | available: detail.children with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'child.sourceSessionId')",
  'parseSessionDetailResponse | available: detail.children with its first element repeated':
    'refused SessionDetailValidationError: Session detail.children[2] repeats a child session',
  'parseSessionDetailResponse | available: detail.coverage = null':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = undefined':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = true':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = 0':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = -0':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = -1':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = 1.5':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = NaN':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = Infinity':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = the empty string':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = "x"':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = " padded "':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = an empty array':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage = an empty object':
    'refused SessionDetailValidationError: session detail.coverage.childDiscovery must be an object',
  'parseSessionDetailResponse | available: detail.coverage removed':
    'refused SessionDetailValidationError: session detail.coverage must be an object',
  'parseSessionDetailResponse | available: detail.coverage + unknown key':
    'refused SessionDetailValidationError: session detail.coverage contains unknown fields',
  'parseSessionDetailResponse | available: detail.coverage + own __proto__ key':
    'refused SessionDetailValidationError: session detail.coverage contains unknown fields',
  'parseSessionDetailResponse | available: detail.durationStatus = null':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = undefined':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = true':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = 0':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = -0':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = -1':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = 1.5':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = NaN':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = Infinity':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = the empty string':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = "x"':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = " padded "':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = an empty array':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus = an empty object':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.durationStatus removed':
    'refused SessionDetailValidationError: Session detail.durationStatus is invalid',
  'parseSessionDetailResponse | available: detail.efforts = null':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = undefined':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = true':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = 0':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = -0':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = -1':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = 1.5':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = NaN':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = Infinity':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = the empty string':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = "x"':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = " padded "':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts = an empty array': 'accepted bdd9aee1c5edfae6fbd19f45',
  'parseSessionDetailResponse | available: detail.efforts = an empty object':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts removed':
    'refused SessionDetailValidationError: Session detail.efforts must be a bounded string array',
  'parseSessionDetailResponse | available: detail.efforts with a leading hole': 'accepted 0a5ca009502dfa25b32ab1fc',
  'parseSessionDetailResponse | available: detail.efforts with its first element repeated':
    'accepted db347c63dbff0af693ee97f8',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = null':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = undefined':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = true':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = 0':
    'refused SessionDetailValidationError: Session detail elapsed duration does not match its timestamps',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = -0':
    'refused SessionDetailValidationError: Session detail elapsed duration does not match its timestamps',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = -1':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = 1.5':
    'refused SessionDetailValidationError: Session detail elapsed duration does not match its timestamps',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = NaN':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = Infinity':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail elapsed duration does not match its timestamps',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = the empty string':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = "x"':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = " padded "':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = an empty array':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs = an empty object':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.elapsedDurationMs removed':
    'refused SessionDetailValidationError: Session detail.elapsedDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.endedAt = null':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = undefined':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = true':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = 0':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = -0':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = -1':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = 1.5':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = NaN':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = Infinity':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = the empty string':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = "x"':
    'refused SessionDetailValidationError: Session detail.endedAt must be an ISO timestamp',
  'parseSessionDetailResponse | available: detail.endedAt = " padded "':
    'refused SessionDetailValidationError: Session detail.endedAt must be an ISO timestamp',
  'parseSessionDetailResponse | available: detail.endedAt = an empty array':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt = an empty object':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.endedAt removed':
    'refused SessionDetailValidationError: Session detail.endedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.idleDurationMs = null':
    'refused SessionDetailValidationError: Session detail recorded or partial timing requires active and idle time',
  'parseSessionDetailResponse | available: detail.idleDurationMs = undefined':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.idleDurationMs = true':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.idleDurationMs = 0':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetailResponse | available: detail.idleDurationMs = -0':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetailResponse | available: detail.idleDurationMs = -1':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.idleDurationMs = 1.5':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetailResponse | available: detail.idleDurationMs = NaN':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.idleDurationMs = Infinity':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.idleDurationMs = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail active and idle durations do not match elapsed duration',
  'parseSessionDetailResponse | available: detail.idleDurationMs = the empty string':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.idleDurationMs = "x"':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.idleDurationMs = " padded "':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.idleDurationMs = an empty array':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.idleDurationMs = an empty object':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.idleDurationMs removed':
    'refused SessionDetailValidationError: Session detail.idleDurationMs must be a non-negative finite number',
  'parseSessionDetailResponse | available: detail.interactions = null':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = undefined':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = true':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = 0':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = -0':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = -1':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = 1.5':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = NaN':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = Infinity':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = the empty string':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = "x"':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = " padded "':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions = an empty array': 'accepted 0db4e5703fe5546d9fc99d25',
  'parseSessionDetailResponse | available: detail.interactions = an empty object':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions removed':
    'refused SessionDetailValidationError: Session detail.interactions exceeds its item budget',
  'parseSessionDetailResponse | available: detail.interactions with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'interaction.at')",
  'parseSessionDetailResponse | available: detail.interactions with its first element repeated':
    'accepted 5b67c0a581af19dc96a3ecbc',
  'parseSessionDetailResponse | available: detail.models = null':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = undefined':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = true':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = 0':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = -0':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = -1':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = 1.5':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = NaN':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = Infinity':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = the empty string':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = "x"':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = " padded "':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models = an empty array': 'accepted 8e3f48bdfc0c18aa2e540cf0',
  'parseSessionDetailResponse | available: detail.models = an empty object':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models removed':
    'refused SessionDetailValidationError: Session detail.models must be a bounded string array',
  'parseSessionDetailResponse | available: detail.models with a leading hole': 'accepted 00161781a9de0258cb7b6a80',
  'parseSessionDetailResponse | available: detail.models with its first element repeated':
    'accepted ee3d853697c140efcbc07175',
  'parseSessionDetailResponse | available: detail.observedAt = null':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = undefined':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = true':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = 0':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = -0':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = -1':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = 1.5':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = NaN':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = Infinity':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = the empty string':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = "x"':
    'refused SessionDetailValidationError: Session detail.observedAt must be an ISO timestamp',
  'parseSessionDetailResponse | available: detail.observedAt = " padded "':
    'refused SessionDetailValidationError: Session detail.observedAt must be an ISO timestamp',
  'parseSessionDetailResponse | available: detail.observedAt = an empty array':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt = an empty object':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.observedAt removed':
    'refused SessionDetailValidationError: Session detail.observedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.phases = null':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = undefined':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = true':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = 0':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = -0':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = -1':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = 1.5':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = NaN':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = Infinity':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = the empty string':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = "x"':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = " padded "':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases = an empty array': 'accepted 7b9bbcc2fbbf42d004f2b33d',
  'parseSessionDetailResponse | available: detail.phases = an empty object':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases removed':
    'refused SessionDetailValidationError: Session detail.phases exceeds its item budget',
  'parseSessionDetailResponse | available: detail.phases with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'phase.startAt')",
  'parseSessionDetailResponse | available: detail.phases with its first element repeated':
    'accepted 5db6eb4076265d5f1ae73f63',
  'parseSessionDetailResponse | available: detail.prompts = null':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = undefined':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = true':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = 0':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = -0':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = -1':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = 1.5':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = NaN':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = Infinity':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = the empty string':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = "x"':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = " padded "':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts = an empty array':
    'refused SessionDetailValidationError: Session detail.turns[0] references an unknown prompt',
  'parseSessionDetailResponse | available: detail.prompts = an empty object':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts removed':
    'refused SessionDetailValidationError: Session detail.prompts exceeds its item budget',
  'parseSessionDetailResponse | available: detail.prompts with a leading hole': 'accepted d73d15c85e2f28a51760b45c',
  'parseSessionDetailResponse | available: detail.prompts with its first element repeated':
    'refused SessionDetailValidationError: Session detail.prompts must have unique identities',
  'parseSessionDetailResponse | available: detail.promptsTruncated = null':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = undefined':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = 0':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = -0':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = -1':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = 1.5':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = NaN':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = Infinity':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = the empty string':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = "x"':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = " padded "':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = an empty array':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated = an empty object':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.promptsTruncated removed':
    'refused SessionDetailValidationError: Session detail.promptsTruncated must be a boolean',
  'parseSessionDetailResponse | available: detail.sourceSessionId = null':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = undefined':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = true':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = 0':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = -0':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = -1':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = 1.5':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = NaN':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = Infinity':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = the empty string':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = "x"': 'accepted e5e2aa492133cf8a3d3989d4',
  'parseSessionDetailResponse | available: detail.sourceSessionId = " padded "': 'accepted 3c99888ee1df341af5d439f5',
  'parseSessionDetailResponse | available: detail.sourceSessionId = an empty array':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId = an empty object':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.sourceSessionId removed':
    'refused SessionDetailValidationError: Session detail.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = null':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = undefined':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = true':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = 0':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = -0':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = -1':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = 1.5':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = NaN':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = Infinity':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = the empty string':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = "x"':
    'refused SessionDetailValidationError: Session detail.startedAt must be an ISO timestamp',
  'parseSessionDetailResponse | available: detail.startedAt = " padded "':
    'refused SessionDetailValidationError: Session detail.startedAt must be an ISO timestamp',
  'parseSessionDetailResponse | available: detail.startedAt = an empty array':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt = an empty object':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.startedAt removed':
    'refused SessionDetailValidationError: Session detail.startedAt must be a non-empty bounded string',
  'parseSessionDetailResponse | available: detail.turns = null':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = undefined':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = true':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = 0':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = -0':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = -1':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = 1.5':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = NaN':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = Infinity':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = the empty string':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = "x"':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = " padded "':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns = an empty array':
    'refused SessionDetailValidationError: Session detail.children[0] names an unknown spawning turn',
  'parseSessionDetailResponse | available: detail.turns = an empty object':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns removed':
    'refused SessionDetailValidationError: Session detail.turns exceeds its item budget',
  'parseSessionDetailResponse | available: detail.turns with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'turn.index')",
  'parseSessionDetailResponse | available: detail.turns with its first element repeated':
    'refused SessionDetailValidationError: Session detail.turns[2] repeats a turn index',
  'parseSessionDetailResponse | available: detail.turnsStatus = null':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = undefined':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = true':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = 0':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = -0':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = -1':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = 1.5':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = NaN':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = Infinity':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = the empty string':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = "x"':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = " padded "':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = an empty array':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus = an empty object':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: detail.turnsStatus removed':
    'refused SessionDetailValidationError: Session detail.turnsStatus is invalid',
  'parseSessionDetailResponse | available: revision = null':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = undefined':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = true':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = 0':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = -0':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = -1':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = 1.5':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = NaN':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = Infinity':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = MAX_SAFE_INTEGER + 1':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = the empty string':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = "x"': 'accepted a42b4eb5f17e0c852a65c047',
  'parseSessionDetailResponse | available: revision = " padded "':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = an empty array':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision = an empty object':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: revision removed':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | available: status = null':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = undefined':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = true':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = 0':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = -0':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = -1':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = 1.5':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = NaN':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = Infinity':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = the empty string':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = "x"':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = " padded "':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = an empty array':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status = an empty object':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: status removed':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: (root) = null':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = undefined':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = true':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = 0':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = -0':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = -1':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = 1.5':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = NaN':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = Infinity':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = the empty string':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = "x"':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = " padded "':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = an empty array':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | differs: (root) = an empty object':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: (root) + unknown key':
    'refused SessionDetailValidationError: Session detail response contains unknown fields',
  'parseSessionDetailResponse | differs: (root) + own __proto__ key':
    'refused SessionDetailValidationError: Session detail response contains unknown fields',
  'parseSessionDetailResponse | differs: consistency = null':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = undefined':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = true':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = 0':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = -0':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = -1':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = 1.5':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = NaN':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = Infinity':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = the empty string':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = "x"':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = " padded "':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = an empty array':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency = an empty object':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency removed':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | differs: consistency + unknown key':
    'refused SessionDetailValidationError: Session detail consistency contains unknown fields',
  'parseSessionDetailResponse | differs: consistency + own __proto__ key':
    'refused SessionDetailValidationError: Session detail consistency contains unknown fields',
  'parseSessionDetailResponse | differs: consistency.checkedFields = null':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = undefined':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = true':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = 0':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = -0':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = -1':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = 1.5':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = NaN':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = Infinity':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = the empty string':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = "x"':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = " padded "':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields = an empty array':
    'refused SessionDetailValidationError: Session detail consistency has invalid differing fields',
  'parseSessionDetailResponse | differs: consistency.checkedFields = an empty object':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields removed':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must be an array',
  'parseSessionDetailResponse | differs: consistency.checkedFields with a leading hole':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must use deterministic field order without duplicates',
  'parseSessionDetailResponse | differs: consistency.checkedFields with its first element repeated':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields must use deterministic field order without duplicates',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = null':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = undefined':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = true':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = 0':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = -0':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = -1':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = 1.5':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = NaN':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = Infinity':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = the empty string':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = "x"':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = " padded "':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = an empty array':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.0 = an empty object':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = null':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = undefined':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = true':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = 0':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = -0':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = -1':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = 1.5':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = NaN':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = Infinity':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = the empty string':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = "x"':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = " padded "':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = an empty array':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.checkedFields.1 = an empty object':
    'refused SessionDetailValidationError: Session detail consistency.checkedFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields = null':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = undefined':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = true':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = 0':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = -0':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = -1':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = 1.5':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = NaN':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = Infinity':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = the empty string':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = "x"':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = " padded "':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields = an empty array':
    'refused SessionDetailValidationError: Session detail consistency has invalid differing fields',
  'parseSessionDetailResponse | differs: consistency.differingFields = an empty object':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields removed':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must be an array',
  'parseSessionDetailResponse | differs: consistency.differingFields with a leading hole':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must use deterministic field order without duplicates',
  'parseSessionDetailResponse | differs: consistency.differingFields with its first element repeated':
    'refused SessionDetailValidationError: Session detail consistency.differingFields must use deterministic field order without duplicates',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = null':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = undefined':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = true':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = 0':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = -0':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = -1':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = 1.5':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = NaN':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = Infinity':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = the empty string':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = "x"':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = " padded "':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = an empty array':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.differingFields.0 = an empty object':
    'refused SessionDetailValidationError: Session detail consistency.differingFields contains an invalid field',
  'parseSessionDetailResponse | differs: consistency.status = null':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = undefined':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = true':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = 0':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = -0':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = -1':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = 1.5':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = NaN':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = Infinity':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = the empty string':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = "x"':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = " padded "':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = an empty array':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status = an empty object':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: consistency.status removed':
    'refused SessionDetailValidationError: Session detail consistency.status is invalid',
  'parseSessionDetailResponse | differs: revision = null':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = undefined':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = true':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = 0':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = -0':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = -1':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = 1.5':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = NaN':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = Infinity':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = MAX_SAFE_INTEGER + 1':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = the empty string':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = "x"': 'accepted e09b70eaaf54cd854a1a68f4',
  'parseSessionDetailResponse | differs: revision = " padded "':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = an empty array':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision = an empty object':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: revision removed':
    'refused Error: Session detail response.revision must be a canonical opaque identifier',
  'parseSessionDetailResponse | differs: status = null':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = undefined':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = true':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = 0':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = -0':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = -1':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = 1.5':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = NaN':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = Infinity':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = the empty string':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = "x"':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = " padded "':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = an empty array':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status = an empty object':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | differs: status removed':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: (root) = null':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = undefined':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = true':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = 0':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = -0':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = -1':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = 1.5':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = NaN':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = Infinity':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = the empty string':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = "x"':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = " padded "':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = an empty array':
    'refused SessionDetailValidationError: Session detail response must be an object',
  'parseSessionDetailResponse | unavailable: (root) = an empty object':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: (root) + unknown key':
    'refused SessionDetailValidationError: Session detail response contains unknown fields',
  'parseSessionDetailResponse | unavailable: (root) + own __proto__ key':
    'refused SessionDetailValidationError: Session detail response contains unknown fields',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = null':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = undefined':
    'accepted 47b213f7ad254e7529fcf7fb',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = true':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = 0':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = -0':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = -1':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = 1.5':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = NaN':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = Infinity':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = the empty string':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = "x"':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be an ISO timestamp',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = " padded "':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be an ISO timestamp',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = an empty array':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = an empty object':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt removed': 'accepted 47b213f7ad254e7529fcf7fb',
  'parseSessionDetailResponse | unavailable: message = null':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = undefined':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = true':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = 0':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = -0':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = -1':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = 1.5':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = NaN':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = Infinity':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = the empty string':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = "x"': 'accepted 08be42911289b11d8731edb9',
  'parseSessionDetailResponse | unavailable: message = " padded "': 'accepted 76f806dd5c2cd2e01fce0519',
  'parseSessionDetailResponse | unavailable: message = an empty array':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message = an empty object':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: message removed':
    'refused SessionDetailValidationError: Session detail response.message must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: reason = null':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = undefined':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = true':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = 0':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = -0':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = -1':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = 1.5':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = NaN':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = Infinity':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = the empty string':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = "x"':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = " padded "':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = an empty array':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason = an empty object':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: reason removed':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: status = null':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = undefined':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = true':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = 0':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = -0':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = -1':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = 1.5':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = NaN':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = Infinity':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = the empty string':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = "x"':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = " padded "':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = an empty array':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status = an empty object':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: status removed':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: consistency = null and detail = null':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = null and detail + unknown key':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = null and revision = null':
    'refused SessionDetailValidationError: Session detail response.consistency must be an object',
  'parseSessionDetailResponse | available: consistency = null and status = null':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: detail = null and revision = null':
    'refused SessionDetailValidationError: Session detail must be an object',
  'parseSessionDetailResponse | available: detail = null and status = null':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | available: revision = null and status = null':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = null and message = null':
    'refused SessionDetailValidationError: Session detail response.lastReadFromLocalHistoryAt must be a non-empty bounded string',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = null and reason = null':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: lastReadFromLocalHistoryAt = null and status = null':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: message = null and reason = null':
    'refused SessionDetailValidationError: Session detail response.reason is invalid',
  'parseSessionDetailResponse | unavailable: message = null and status = null':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailResponse | unavailable: reason = null and status = null':
    'refused SessionDetailValidationError: Session detail response.status is invalid',
  'parseSessionDetailAnchorResult | the anchor': 'accepted 0bdf4a23260667f8aabd9cec',
  'parseSessionDetailAnchorResult | a null anchor': 'accepted 3e9f41a18e41d1dc4fd21ab9',
  'parseSessionDetailAnchorResult | a portable anchor': 'accepted f09b120b55f77d29acd80bec',
  'parseSessionDetailAnchorResult | a plain projection': 'accepted c7e55c90d22842ea32460957',
  'parseSessionDetailAnchorResult | a projection without tokens': 'accepted 71cd2102224ac36fcca22847',
  'parseSessionDetailAnchorResult | a projection without segments': 'accepted c3d2442e87c4072434c469f8',
  'parseSessionDetailAnchorResult | segments out of order':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be canonically ordered and unique',
  'parseSessionDetailAnchorResult | 257 segments':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | a mismatched fingerprint':
    'refused SessionDetailValidationError: Session detail anchor result does not match its request',
  'parseSessionDetailAnchorResult | a mismatched revision':
    'refused SessionDetailValidationError: Session detail anchor result does not match its request',
  'parseSessionDetailAnchorResult | an invalid vcs': 'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | a vcs with a mismatched branch URL':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionDetailAnchorResult | a harnessKey of 257':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | a machineId of 512': 'accepted 8466a032217f936ad5b104e0',
  'parseSessionDetailAnchorResult | a machineId of 513':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: (root) = null':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = undefined':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = true':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = 0':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = -0':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = -1':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = NaN':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = "x"':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result must be an object',
  'parseSessionDetailAnchorResult | anchor: (root) = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: (root) + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: (root) + own __proto__ key':
    'refused SessionDetailValidationError: Session detail anchor result contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor = null': 'accepted 3e9f41a18e41d1dc4fd21ab9',
  'parseSessionDetailAnchorResult | anchor: anchor = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor must be an object or null',
  'parseSessionDetailAnchorResult | anchor: anchor + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor + own __proto__ key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null': 'accepted cac9028ed528b5a32c6b2663',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = "x"': 'accepted f550436f9b63eb82eb1c3016',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = " padded "': 'accepted a86abe37ddce11c51c2856ef',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.harnessKey must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null': 'accepted 575a1960979702fb85f31f2f',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = "x"': 'accepted 5e5c3d422a61ec1eea359f56',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = " padded "': 'accepted 82f54fa61f669772eafa300a',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.machineId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.projection + own __proto__ key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = 0': 'accepted dab7aecd95a3f2cc5ef37f52',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = -0': 'accepted c92bbc3717a7f10d36c275dd',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null': 'accepted ce28550c01c91e9b9b2339e5',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.durationMs must be a non-negative finite number',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.durationMs must be a non-negative finite number',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = 0': 'accepted 1f98d5eb1f9ee7125018ed1c',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = -0': 'accepted 6a1ae3fb1103d98ce4eb997b',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.durationMs must be a non-negative finite number',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = 1.5': 'accepted 7010a9ca8652e4ae3052cc9f',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.durationMs must be a non-negative finite number',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.durationMs must be a non-negative finite number',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = MAX_SAFE_INTEGER + 1':
    'accepted 5de7aca0afabe4935baa0ce6',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.durationMs must be a non-negative finite number',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.durationMs must be a non-negative finite number',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.durationMs must be a non-negative finite number',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.durationMs must be a non-negative finite number',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.durationMs must be a non-negative finite number',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.durationMs must be a non-negative finite number',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null':
    'accepted c3d2442e87c4072434c469f8',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = an empty array':
    'accepted 278c2369fee0aa3498189216',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be a bounded array or null',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments with a leading hole':
    "refused TypeError: undefined is not an object (evaluating 'modelSegments[index - 1].model')",
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments with its first element repeated':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments must be canonically ordered and unique',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0].model must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.0 + own __proto__ key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[0] contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1].model must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments.1 + own __proto__ key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.modelSegments[1] contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null': 'accepted 71cd2102224ac36fcca22847',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens + own __proto__ key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total does not match its token parts',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total does not match its token parts',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheRead removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheRead must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total does not match its token parts',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total does not match its token parts',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.cacheWrite removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.cacheWrite must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total does not match its token parts',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total does not match its token parts',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.input removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.input must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total does not match its token parts',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total does not match its token parts',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.output removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.output must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total does not match its token parts',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total does not match its token parts',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens.total removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens.total must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = 0': 'accepted 16a9ff7a6e871ebe8db87847',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = -0': 'accepted 985ff575e55763bf967367e6',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = 0': 'accepted e05aaa69f20e73f28f25d42d',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = -0': 'accepted 5d08c1f866a175ad91e2d269',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.turns removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = "x"':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceAuthority removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = null': 'accepted 374426fde60f132d11ec2010',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = true':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = 0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = -0':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = -1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = "x"': 'accepted c19a237bc025d0cf68efbd96',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = " padded "': 'accepted 703b3d117e9a7d99d21ebde7',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.sourceSessionId removed':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceSessionId must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = null': 'accepted 09d11ca63a3e999851df61a7',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = undefined': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = true': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = 0': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = -0': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = -1': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = 1.5': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = NaN': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = Infinity': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = MAX_SAFE_INTEGER + 1':
    'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = the empty string':
    'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = "x"': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = " padded "': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = an empty array':
    'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs = an empty object':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs removed': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs + unknown key': 'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.vcs + own __proto__ key':
    'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = null':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = true':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = 0':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = -0':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = -1':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = "x"':
    'refused SessionDetailValidationError: Session detail anchor result does not match its request',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result does not match its request',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: requestFingerprint removed':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = null':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = undefined':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = true':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = 0':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = -0':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = -1':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = 1.5':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = NaN':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = Infinity':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = the empty string':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = "x"':
    'refused SessionDetailValidationError: Session detail anchor result does not match its request',
  'parseSessionDetailAnchorResult | anchor: revision = " padded "':
    'refused SessionDetailValidationError: Session detail anchor result does not match its request',
  'parseSessionDetailAnchorResult | anchor: revision = an empty array':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision = an empty object':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: revision removed':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor = null and requestFingerprint = null':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor = null and revision = null':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.machineId = null':
    'accepted ac4272dc76e93320b88205cd',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.projection = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.projection + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.projection.calls = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.projection.durationMs = null':
    'accepted 09c04489c8f4d18743d41400',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.projection.modelSegments = null':
    'accepted 2fee55de09a9f4ea075d7366',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.projection.partial = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.projection.tokens = null':
    'accepted 6ad4eb5715d399bae4c228f1',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.projection.tokens + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.projection.tools = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.projection.turns = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.sourceAuthority = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.sourceSessionId = null':
    'accepted d00a1ba16bdca02b23863371',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.vcs = null':
    'accepted 8f40059a7d02a82dc0e278bb',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.vcs + unknown key':
    'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.vcs.branches = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.vcs.headCommit = null':
    'accepted cac9028ed528b5a32c6b2663',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.vcs.partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.vcs.pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.vcs.repository = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and anchor.vcs.repository + unknown key':
    'refused Error: Session VCS repository is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and requestFingerprint = null':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.harnessKey = null and revision = null':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.projection = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.projection + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.projection.calls = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.projection.durationMs = null':
    'accepted 5fa42eaa0f1b87e0a38b7d9a',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.projection.modelSegments = null':
    'accepted f26e84e782a6e944a4f3ba3e',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.projection.partial = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.projection.tokens = null':
    'accepted 093547ce3c5784856193a8e8',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.projection.tokens + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.projection.tools = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.projection.turns = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.sourceAuthority = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.sourceSessionId = null':
    'accepted 41c43f0cb4adf0b8e8dc634e',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.vcs = null':
    'accepted dc8fe3988dc3a2967a4c53b9',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.vcs + unknown key':
    'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.vcs.branches = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.vcs.headCommit = null':
    'accepted 575a1960979702fb85f31f2f',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.vcs.partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.vcs.pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.vcs.repository = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and anchor.vcs.repository + unknown key':
    'refused Error: Session VCS repository is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and requestFingerprint = null':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.machineId = null and revision = null':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and anchor.sourceAuthority = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and anchor.sourceSessionId = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and anchor.vcs = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and anchor.vcs + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and anchor.vcs.branches = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and anchor.vcs.headCommit = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and anchor.vcs.partial = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and anchor.vcs.pullRequests = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and anchor.vcs.repository = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and anchor.vcs.repository + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection must be an object',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and requestFingerprint = null':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection = null and revision = null':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.projection.durationMs = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.projection.modelSegments = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.projection.partial = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.projection.tokens = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.projection.tokens + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.projection.tools = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.projection.turns = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.sourceAuthority = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.sourceSessionId = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.vcs = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.vcs + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.vcs.branches = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.vcs.headCommit = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.vcs.partial = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.vcs.pullRequests = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.vcs.repository = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and anchor.vcs.repository + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.calls must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and requestFingerprint = null':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.calls = null and revision = null':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.projection.modelSegments = null':
    'accepted 41843b94bb8b2c85f24ba040',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.projection.partial = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.projection.tokens = null':
    'accepted 5bbb4fad094633e84c62ad3b',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.projection.tokens + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.projection.tools = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.projection.turns = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.sourceAuthority = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.sourceSessionId = null':
    'accepted ae7992ed30840ab1daa50329',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.vcs = null':
    'accepted c19a856fafc4a8b99e0df301',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.vcs + unknown key':
    'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.vcs.branches = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.vcs.headCommit = null':
    'accepted ce28550c01c91e9b9b2339e5',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.vcs.partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.vcs.pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.vcs.repository = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and anchor.vcs.repository + unknown key':
    'refused Error: Session VCS repository is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and requestFingerprint = null':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.durationMs = null and revision = null':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.projection.partial = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.projection.tokens = null':
    'accepted 28b0a52165e89dc1c8d211b3',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.projection.tokens + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tokens contains unknown fields',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.projection.tools = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.projection.turns = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.sourceAuthority = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.sourceSessionId = null':
    'accepted cbba57911c9c6efdee58e1b4',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.vcs = null':
    'accepted 8cb2260b3909bbc278099a23',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.vcs + unknown key':
    'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.vcs.branches = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.vcs.headCommit = null':
    'accepted c3d2442e87c4072434c469f8',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.vcs.partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.vcs.pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.vcs.repository = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and anchor.vcs.repository + unknown key':
    'refused Error: Session VCS repository is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and requestFingerprint = null':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.modelSegments = null and revision = null':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.projection.tokens = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.projection.tokens + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.projection.tools = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.projection.turns = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.sourceAuthority = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.sourceSessionId = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.vcs = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.vcs + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.vcs.branches = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.vcs.headCommit = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.vcs.partial = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.vcs.pullRequests = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.vcs.repository = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and anchor.vcs.repository + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.partial must be a boolean',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and requestFingerprint = null':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.partial = null and revision = null':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.projection.tools = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.projection.turns = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.turns must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.sourceAuthority = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.sourceSessionId = null':
    'accepted 895e1a8308c8f02689d1168c',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.vcs = null':
    'accepted 493d94e3ed23f8a2794761e6',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.vcs + unknown key':
    'refused Error: Session VCS context is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.vcs.branches = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.vcs.headCommit = null':
    'accepted 71cd2102224ac36fcca22847',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.vcs.partial = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.vcs.pullRequests = null':
    'refused Error: Session VCS context exceeds its item budget',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.vcs.repository = null':
    'refused Error: Session VCS branch URL does not match its repository',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and anchor.vcs.repository + unknown key':
    'refused Error: Session VCS repository is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and requestFingerprint = null':
    'refused SessionDetailValidationError: Session detail anchor result.requestFingerprint must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tokens = null and revision = null':
    'refused SessionDetailValidationError: Session detail anchor result.revision must be a non-empty bounded string',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = null and anchor.projection.turns = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = null and anchor.sourceAuthority = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.sourceAuthority is invalid',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = null and anchor.sourceSessionId = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = null and anchor.vcs = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = null and anchor.vcs + unknown key':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = null and anchor.vcs.branches = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
  'parseSessionDetailAnchorResult | anchor: anchor.projection.tools = null and anchor.vcs.headCommit = null':
    'refused SessionDetailValidationError: Session detail anchor result.anchor.projection.tools must be a non-negative safe integer',
};

describe('session detail parsers (characterization recorded on 0833f005)', () => {
  test('every case keeps its recorded outcome, class and message', () => {
    expect(outcomesOf(sessionDetailCharacterizationCases())).toStrictEqual(SESSION_DETAIL_OUTCOMES);
  });

  test('every coverage reason the module lists parses as a reason, and an unlisted one is refused', () => {
    const listed = listedCoverageReasonOutcomes();
    expect(listed.length).toBeGreaterThan(0);
    for (const [reason, outcome] of listed) {
      expect([reason, outcome.startsWith('accepted ')]).toStrictEqual([reason, true]);
    }
    expect(unlistedCoverageReasonOutcome()).toBe(
      'refused SessionDetailValidationError: session detail.coverage.grouping.reasons[0] is invalid',
    );
  });
});
