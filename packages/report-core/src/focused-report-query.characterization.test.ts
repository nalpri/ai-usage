/**
 * Characterization of the focused report query parsers, recorded on 0833f005, before their conversion to Effect Schema
 * (plan 148, packet C2). Each case (inputs in `focused-report-query.characterization.test-fixture.ts`) is accepted with a digest of its exact
 * output (key order, `undefined` keys, holes and `-0` included) or refused with its thrown class and exact
 * message. The table must pass unchanged on the converted parsers: a changed line is a changed answer.
 */
import { describe, expect, test } from 'bun:test';
import { focusedReportQueryCharacterizationCases } from './focused-report-query.characterization.test-fixture';
import { outcomesOf } from './parser-characterization.test-fixture';

// recorded on 0833f005, 2026-12-07
const FOCUSED_REPORT_QUERY_OUTCOMES: Readonly<Record<string, string>> = {
  'parseFocusedReportQueryScope | the scope': 'accepted 6abac87310521b7530512fe5',
  // recorded on 0df382d8 (the parsers of 0833f005), 2026-12-07, after review round 1
  'parseFocusedReportQueryScope | a query that lengthens when lower-cased': 'accepted ac66a79daf412bca052991a8',
  'parseFocusedReportQueryScope | the full scope': 'accepted 1300832b3b7c01524fd743ca',
  'parseFocusedReportQueryScope | keys in another order': 'accepted f7b08d957c34c0139e5aceb6',
  'parseFocusedReportQueryScope | an extra key': 'refused Error: focused report query has unknown or missing fields',
  'parseFocusedReportQueryScope | a reversed range':
    'refused SessionQueryValidationError: range.from must not be after range.to',
  'parseFocusedReportQueryScope | full scope: (root) = null': 'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = undefined':
    'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = true': 'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = 0': 'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = -0': 'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = -1': 'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = 1.5': 'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = NaN': 'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = Infinity':
    'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = the empty string':
    'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = "x"': 'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = " padded "':
    'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = an empty array':
    'refused Error: focused report query must be an object',
  'parseFocusedReportQueryScope | full scope: (root) = an empty object':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: (root) + unknown key':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: (root) + own __proto__ key':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = undefined':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = true':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = 0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = -0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = -1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = 1.5':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = NaN':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = Infinity':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = the empty string':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = "x"':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = " padded "':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = an empty array':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = an empty object':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters removed':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters + unknown key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters + own __proto__ key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters.fields = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = undefined':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = true':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = 0':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = -0':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = -1':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = 1.5':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = NaN':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = Infinity':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = the empty string':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = "x"':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = " padded "':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = an empty array':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = an empty object': 'accepted ece0fdbc546eb99fc8f2a655',
  'parseFocusedReportQueryScope | full scope: filters.fields removed':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters.fields + unknown key':
    'refused SessionQueryValidationError: Unknown session field filter: unexpected',
  'parseFocusedReportQueryScope | full scope: filters.fields + own __proto__ key':
    'refused SessionQueryValidationError: Unknown session field filter: __proto__',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = null':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = undefined':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = true':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = 0':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = -0':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = -1':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = 1.5':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = NaN':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = Infinity':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = the empty string':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = "x"': 'accepted 189b3712e3daeadb466a53e2',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = " padded "':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = an empty array':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model = an empty object':
    'refused SessionQueryValidationError: filters.fields.model must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.model removed': 'accepted 8c861ff76e9b23794c0c77e4',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = null':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = undefined':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = true':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = 0':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = -0':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = -1':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = 1.5':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = NaN':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = Infinity':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = the empty string':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = "x"': 'accepted 7f4618ea12cb993a42b57799',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = " padded "':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = an empty array':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project = an empty object':
    'refused SessionQueryValidationError: filters.fields.project must be a non-empty trimmed string',
  'parseFocusedReportQueryScope | full scope: filters.fields.project removed': 'accepted 7953e378e33e5563188afc18',
  'parseFocusedReportQueryScope | full scope: filters.harness = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = undefined':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = true':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = 0':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = -0':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = -1':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = 1.5':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = NaN':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = Infinity':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = the empty string':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = "x"':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = " padded "':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = an empty array': 'accepted 5abb937d264fa6d7c79a26aa',
  'parseFocusedReportQueryScope | full scope: filters.harness = an empty object':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness removed':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters.harness with a leading hole':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness with its first element repeated':
    'accepted 1300832b3b7c01524fd743ca',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = null':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = undefined':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = true':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = 0':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = -0':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = -1':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = 1.5':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = NaN':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = Infinity':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = the empty string':
    'refused SessionQueryValidationError: filters.harness contains an invalid string',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = "x"': 'accepted 9537242866d90f2a08f4dcc5',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = " padded "': 'accepted 422439deea90d6e41eee219a',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = an empty array':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.0 = an empty object':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = null':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = undefined':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = true':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = 0':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = -0':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = -1':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = 1.5':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = NaN':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = Infinity':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = the empty string':
    'refused SessionQueryValidationError: filters.harness contains an invalid string',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = "x"': 'accepted 6beb8770ceffbe3a6eec0ddb',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = " padded "': 'accepted b3fa7a855c7c7af341db6208',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = an empty array':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.harness.1 = an empty object':
    'refused SessionQueryValidationError: filters.harness must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = undefined':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = true':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = 0':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = -0':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = -1':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = 1.5':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = NaN':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = Infinity':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = the empty string':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = "x"':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = " padded "':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = an empty array':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = an empty object':
    'refused SessionQueryValidationError: filters.localTimeCell has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell removed': 'accepted 7648f3d1a26e24f78bf90399',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell + unknown key':
    'refused SessionQueryValidationError: filters.localTimeCell has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell + own __proto__ key':
    'refused SessionQueryValidationError: filters.localTimeCell has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = null':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = undefined':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = true':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = 0': 'accepted 258e6c513b6a060a769128c4',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = -0': 'accepted 4b70460d6cb5bce0a6c25c3a',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = -1':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = 1.5':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = NaN':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = Infinity':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = the empty string':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = "x"':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = " padded "':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = an empty array':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour = an empty object':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.hour removed':
    'refused SessionQueryValidationError: filters.localTimeCell has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = null':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = undefined':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = true':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = 0': 'accepted 9e8c186714c02bd04f0a9c3b',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = -0': 'accepted d97f854ac57d1c9c72a65397',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = -1':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = 1.5':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = NaN':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = Infinity':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = the empty string':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = "x"':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = " padded "':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = an empty array':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday = an empty object':
    'refused SessionQueryValidationError: filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell.weekday removed':
    'refused SessionQueryValidationError: filters.localTimeCell has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters.machine = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = undefined':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = true':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = 0':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = -0':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = -1':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = 1.5':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = NaN':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = Infinity':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = the empty string':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = "x"':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = " padded "':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = an empty array': 'accepted e3d0f83c61ab8740ca7b7535',
  'parseFocusedReportQueryScope | full scope: filters.machine = an empty object':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine removed':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters.machine with a leading hole':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine with its first element repeated':
    'accepted 1300832b3b7c01524fd743ca',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = null':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = undefined':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = true':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = 0':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = -0':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = -1':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = 1.5':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = NaN':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = Infinity':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = the empty string':
    'refused SessionQueryValidationError: filters.machine contains an invalid string',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = "x"': 'accepted 009def35abe1ab25b3240557',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = " padded "': 'accepted 216012b61d95a1d0fc1bec4c',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = an empty array':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.machine.0 = an empty object':
    'refused SessionQueryValidationError: filters.machine must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = undefined':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters.origin = true':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = 0':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = -0':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = -1':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = 1.5':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = NaN':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = Infinity':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = the empty string':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = "x"':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = " padded "':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = an empty array': 'accepted 25fcf0deb3ae6e0422f8999f',
  'parseFocusedReportQueryScope | full scope: filters.origin = an empty object':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin removed': 'accepted 25fcf0deb3ae6e0422f8999f',
  'parseFocusedReportQueryScope | full scope: filters.origin with a leading hole':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin with its first element repeated':
    'accepted 1300832b3b7c01524fd743ca',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = null':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = undefined':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = true':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = 0':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = -0':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = -1':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = 1.5':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = NaN':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = Infinity':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = the empty string':
    'refused SessionQueryValidationError: filters.origin contains an invalid string',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = "x"':
    'refused SessionQueryValidationError: filters.origin contains an invalid origin',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = " padded "':
    'refused SessionQueryValidationError: filters.origin contains an invalid origin',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = an empty array':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.origin.0 = an empty object':
    'refused SessionQueryValidationError: filters.origin must contain only strings',
  'parseFocusedReportQueryScope | full scope: filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = undefined':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = true':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = 0':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = -0':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = -1':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = 1.5':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = NaN':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = Infinity':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = the empty string': 'accepted ac76b64ee5e370ae9db8e3ba',
  'parseFocusedReportQueryScope | full scope: filters.query = "x"': 'accepted 24ead9568caf76f25aa43a1c',
  'parseFocusedReportQueryScope | full scope: filters.query = " padded "': 'accepted f4cf7dafd1f7dd01c8c07d72',
  'parseFocusedReportQueryScope | full scope: filters.query = an empty array':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = an empty object':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query removed':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: range = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = undefined':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = true':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = 0':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = -0':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = -1':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = 1.5':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = NaN':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = Infinity':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = the empty string':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = "x"':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = " padded "':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = an empty array':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range = an empty object':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: range removed':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: range + unknown key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: range + own __proto__ key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: range.from = null': 'accepted 907466bf5c221dd141b70df4',
  'parseFocusedReportQueryScope | full scope: range.from = undefined':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.from = true':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.from = 0':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.from = -0':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.from = -1':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.from = 1.5':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.from = NaN':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.from = Infinity':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.from = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.from = the empty string':
    'refused SessionQueryValidationError: range.from must be a canonical ISO timestamp',
  'parseFocusedReportQueryScope | full scope: range.from = "x"':
    'refused SessionQueryValidationError: range.from must be a canonical ISO timestamp',
  'parseFocusedReportQueryScope | full scope: range.from = " padded "':
    'refused SessionQueryValidationError: range.from must be a canonical ISO timestamp',
  'parseFocusedReportQueryScope | full scope: range.from = an empty array':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.from = an empty object':
    'refused SessionQueryValidationError: range.from must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.from removed':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: range.to = null': 'accepted 6d3f8270cba91b05a9897047',
  'parseFocusedReportQueryScope | full scope: range.to = undefined':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.to = true':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.to = 0':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.to = -0':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.to = -1':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.to = 1.5':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.to = NaN':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.to = Infinity':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.to = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.to = the empty string':
    'refused SessionQueryValidationError: range.to must be a canonical ISO timestamp',
  'parseFocusedReportQueryScope | full scope: range.to = "x"':
    'refused SessionQueryValidationError: range.to must be a canonical ISO timestamp',
  'parseFocusedReportQueryScope | full scope: range.to = " padded "':
    'refused SessionQueryValidationError: range.to must be a canonical ISO timestamp',
  'parseFocusedReportQueryScope | full scope: range.to = an empty array':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.to = an empty object':
    'refused SessionQueryValidationError: range.to must be an ISO timestamp or null',
  'parseFocusedReportQueryScope | full scope: range.to removed':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = undefined':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = true':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = 0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = -0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = -1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = 1.5':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = NaN':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = Infinity':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = the empty string':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = "x"': 'accepted 605a668516cbfe05681b0777',
  'parseFocusedReportQueryScope | full scope: revision = " padded "':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = an empty array':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision = an empty object':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: revision removed':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedReportQueryScope | full scope: filters = null and range = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = null and range + unknown key':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = null and range.from = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = null and range.to = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters = null and revision = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = null and filters.harness = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = null and filters.localTimeCell = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = null and filters.localTimeCell + unknown key':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = null and filters.machine = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = null and filters.origin = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.fields = null and filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.fields = null and range = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = null and range + unknown key':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = null and range.from = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = null and range.to = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.fields = null and revision = null':
    'refused SessionQueryValidationError: filters.fields must be an object',
  'parseFocusedReportQueryScope | full scope: filters.harness = null and filters.localTimeCell = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = null and filters.localTimeCell + unknown key':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = null and filters.machine = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = null and filters.origin = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = null and filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.harness = null and range = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = null and range + unknown key':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = null and range.from = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = null and range.to = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.harness = null and revision = null':
    'refused SessionQueryValidationError: filters.harness must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = null and filters.machine = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = null and filters.origin = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = null and filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = null and range = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = null and range + unknown key':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = null and range.from = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = null and range.to = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.localTimeCell = null and revision = null':
    'refused SessionQueryValidationError: filters.localTimeCell must be an object',
  'parseFocusedReportQueryScope | full scope: filters.machine = null and filters.origin = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = null and filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.machine = null and range = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = null and range + unknown key':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = null and range.from = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = null and range.to = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.machine = null and revision = null':
    'refused SessionQueryValidationError: filters.machine must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = null and filters.query = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.origin = null and range = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = null and range + unknown key':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = null and range.from = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = null and range.to = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.origin = null and revision = null':
    'refused SessionQueryValidationError: filters.origin must be a bounded string array',
  'parseFocusedReportQueryScope | full scope: filters.query = null and range = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = null and range + unknown key':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = null and range.from = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = null and range.to = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: filters.query = null and revision = null':
    'refused SessionQueryValidationError: filters.query must be a bounded string',
  'parseFocusedReportQueryScope | full scope: range = null and revision = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedReportQueryScope | full scope: range.from = null and range.to = null':
    'accepted 932647cfff0880b7a8bc6232',
  'parseFocusedReportQueryScope | full scope: range.from = null and revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedReportQueryScope | full scope: range.to = null and revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | the request': 'accepted ec457fbdf56c400ef79ff790',
  'parseFocusedOverviewRequest | with the full scope': 'accepted f25e89913e04035156d58e2d',
  // recorded on 0df382d8 (the parsers of 0833f005), 2026-12-07, after review round 1
  'parseFocusedOverviewRequest | a query that lengthens when lower-cased': 'accepted d33f37e2e1c4e1051add9691',
  'parseFocusedOverviewRequest | every dimension and granularity': 'accepted ec457fbdf56c400ef79ff790',
  'parseFocusedOverviewRequest | timeline harness/day': 'accepted 2b7ad64f4f4481bb3e23a619',
  'parseFocusedOverviewRequest | timeline harness/week': 'accepted d88a46a19fd0f20c9a689c4b',
  'parseFocusedOverviewRequest | timeline harness/month': 'accepted a81bf4af18e75bf7613e57a8',
  'parseFocusedOverviewRequest | timeline harness/year':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | timeline model/day': 'accepted ec457fbdf56c400ef79ff790',
  'parseFocusedOverviewRequest | timeline model/week': 'accepted 4b753a4141a7ea94b490799b',
  'parseFocusedOverviewRequest | timeline model/month': 'accepted 3f192a130b878f5dea086b41',
  'parseFocusedOverviewRequest | timeline model/year':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | timeline provider/day': 'accepted 1f7e4758d7cd7af6f9d2308f',
  'parseFocusedOverviewRequest | timeline provider/week': 'accepted c7c98a1cd55e66572094a149',
  'parseFocusedOverviewRequest | timeline provider/month': 'accepted 9df3b2a86530269410cdbad6',
  'parseFocusedOverviewRequest | timeline provider/year':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | timeline project/day': 'accepted 39e71cc57302015d9bcb7a76',
  'parseFocusedOverviewRequest | timeline project/week': 'accepted 8b88d5e971c69f73a462227d',
  'parseFocusedOverviewRequest | timeline project/month': 'accepted 3b0b2a691e870874fc3c2be0',
  'parseFocusedOverviewRequest | timeline project/year':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | timeline machine/day': 'accepted 4dee3265291b1116457d41b7',
  'parseFocusedOverviewRequest | timeline machine/week': 'accepted 35723f8ab3a4daecc147881c',
  'parseFocusedOverviewRequest | timeline machine/month': 'accepted 5e3f6cb340dc005621cc174f',
  'parseFocusedOverviewRequest | timeline machine/year':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | timeline origin/day': 'accepted 28d16c27c0e29c4fccaaf29b',
  'parseFocusedOverviewRequest | timeline origin/week': 'accepted a10faa3cdfc2a8ddc16bc8c4',
  'parseFocusedOverviewRequest | timeline origin/month': 'accepted 62426e46d1a29d2f6e844c9c',
  'parseFocusedOverviewRequest | timeline origin/year':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | timeline nonexistent/day':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | timeline nonexistent/week':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | timeline nonexistent/month':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | timeline nonexistent/year':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | timeline keys reversed': 'accepted ec457fbdf56c400ef79ff790',
  'parseFocusedOverviewRequest | request: (root) = null': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = undefined': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = true': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = 0': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = -0': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = -1': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = 1.5': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = NaN': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = Infinity': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = the empty string':
    'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = "x"': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = " padded "': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = an empty array': 'refused Error: overview request must be an object',
  'parseFocusedOverviewRequest | request: (root) = an empty object':
    'refused Error: overview request has unknown or missing fields',
  'parseFocusedOverviewRequest | request: (root) + unknown key':
    'refused Error: overview request has unknown or missing fields',
  'parseFocusedOverviewRequest | request: (root) + own __proto__ key':
    'refused Error: overview request has unknown or missing fields',
  'parseFocusedOverviewRequest | request: includeAdvanced = null':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = undefined':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = 0':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = -0':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = -1':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = 1.5':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = NaN':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = Infinity':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = MAX_SAFE_INTEGER + 1':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = the empty string':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = "x"':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = " padded "':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = an empty array':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = an empty object':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced removed':
    'refused Error: overview request has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query = null': 'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = undefined': 'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = true': 'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = 0': 'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = -0': 'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = -1': 'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = 1.5': 'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = NaN': 'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = Infinity': 'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = MAX_SAFE_INTEGER + 1':
    'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = the empty string':
    'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = "x"': 'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = " padded "': 'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = an empty array':
    'refused Error: focused report query must be an object',
  'parseFocusedOverviewRequest | request: query = an empty object':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query removed':
    'refused Error: overview request has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query + unknown key':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query + own __proto__ key':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.filters = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = undefined':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = true':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = 0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = -0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = -1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = 1.5':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = NaN':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = Infinity':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = the empty string':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = "x"':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = " padded "':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = an empty array':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = an empty object':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.filters removed':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.filters + unknown key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.filters + own __proto__ key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.range = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = undefined':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = true':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = 0':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = -0':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = -1':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = 1.5':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = NaN':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = Infinity':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = the empty string':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = "x"':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = " padded "':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = an empty array':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = an empty object':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.range removed':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.range + unknown key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.range + own __proto__ key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = undefined':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = true':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = 0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = -0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = -1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = 1.5':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = NaN':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = Infinity':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = the empty string':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = "x"': 'accepted 49debf661d40681b942e32ea',
  'parseFocusedOverviewRequest | request: query.revision = " padded "':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = an empty array':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision = an empty object':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedOverviewRequest | request: query.revision removed':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedOverviewRequest | request: timeline = null': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = undefined': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = true': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = 0': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = -0': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = -1': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = 1.5': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = NaN': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = Infinity': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = MAX_SAFE_INTEGER + 1': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = the empty string': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = "x"': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = " padded "': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = an empty array': 'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: timeline = an empty object':
    'refused Error: timeline has unknown or missing fields',
  'parseFocusedOverviewRequest | request: timeline removed':
    'refused Error: overview request has unknown or missing fields',
  'parseFocusedOverviewRequest | request: timeline + unknown key':
    'refused Error: timeline has unknown or missing fields',
  'parseFocusedOverviewRequest | request: timeline + own __proto__ key':
    'refused Error: timeline has unknown or missing fields',
  'parseFocusedOverviewRequest | request: timeline.dimension = null':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = undefined':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = true':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = 0':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = -0':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = -1':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = 1.5':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = NaN':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = Infinity':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = MAX_SAFE_INTEGER + 1':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = the empty string':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = "x"':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = " padded "':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = an empty array':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = an empty object':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension removed':
    'refused Error: timeline has unknown or missing fields',
  'parseFocusedOverviewRequest | request: timeline.granularity = null':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = undefined':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = true':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = 0':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = -0':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = -1':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = 1.5':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = NaN':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = Infinity':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = MAX_SAFE_INTEGER + 1':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = the empty string':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = "x"':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = " padded "':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = an empty array':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity = an empty object':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.granularity removed':
    'refused Error: timeline has unknown or missing fields',
  'parseFocusedOverviewRequest | request: includeAdvanced = null and query = null':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = null and query + unknown key':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = null and query.filters = null':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = null and query.filters + unknown key':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = null and query.range = null':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = null and query.range + unknown key':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = null and query.revision = null':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = null and timeline = null':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = null and timeline + unknown key':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = null and timeline.dimension = null':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: includeAdvanced = null and timeline.granularity = null':
    'refused Error: overview request includeAdvanced must be a boolean',
  'parseFocusedOverviewRequest | request: query = null and timeline = null':
    'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: query = null and timeline + unknown key':
    'refused Error: timeline has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query = null and timeline.dimension = null':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: query = null and timeline.granularity = null':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: query.filters = null and query.range = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = null and query.range + unknown key':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = null and query.revision = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedOverviewRequest | request: query.filters = null and timeline = null':
    'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: query.filters = null and timeline + unknown key':
    'refused Error: timeline has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.filters = null and timeline.dimension = null':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: query.filters = null and timeline.granularity = null':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: query.range = null and query.revision = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedOverviewRequest | request: query.range = null and timeline = null':
    'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: query.range = null and timeline + unknown key':
    'refused Error: timeline has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.range = null and timeline.dimension = null':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: query.range = null and timeline.granularity = null':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: query.revision = null and timeline = null':
    'refused Error: timeline must be an object',
  'parseFocusedOverviewRequest | request: query.revision = null and timeline + unknown key':
    'refused Error: timeline has unknown or missing fields',
  'parseFocusedOverviewRequest | request: query.revision = null and timeline.dimension = null':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: query.revision = null and timeline.granularity = null':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedOverviewRequest | request: timeline.dimension = null and timeline.granularity = null':
    'refused Error: timeline contains an unsupported dimension or granularity',
  'parseFocusedBreakdownRequest | the request': 'accepted 2f61d09908417abf91d5c712',
  'parseFocusedBreakdownRequest | with the observatory': 'accepted b0373e54dceabeb53b379247',
  'parseFocusedBreakdownRequest | includeObservatory undefined': 'accepted 2f61d09908417abf91d5c712',
  'parseFocusedBreakdownRequest | includeObservatory false': 'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | includeObservatory first': 'accepted b0373e54dceabeb53b379247',
  // recorded on 0df382d8 (the parsers of 0833f005), 2026-12-07, after review round 1
  'parseFocusedBreakdownRequest | a query that lengthens when lower-cased': 'accepted b61e7254157bc81da9c4fec0',
  'parseFocusedBreakdownRequest | request: (root) = null': 'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = undefined': 'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = true': 'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = 0': 'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = -0': 'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = -1': 'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = 1.5': 'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = NaN': 'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = Infinity': 'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = the empty string':
    'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = "x"': 'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = " padded "': 'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = an empty array':
    'refused Error: breakdown request must be an object',
  'parseFocusedBreakdownRequest | request: (root) = an empty object':
    'refused Error: breakdown request has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: (root) + unknown key':
    'refused Error: breakdown request has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: (root) + own __proto__ key':
    'refused Error: breakdown request has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: includeObservatory = null': 'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = undefined': 'accepted 2f61d09908417abf91d5c712',
  'parseFocusedBreakdownRequest | request: includeObservatory = 0': 'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = -0': 'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = -1': 'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = 1.5': 'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = NaN': 'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = Infinity': 'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = MAX_SAFE_INTEGER + 1':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = the empty string':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = "x"': 'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = " padded "':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = an empty array':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = an empty object':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory removed': 'accepted 2f61d09908417abf91d5c712',
  'parseFocusedBreakdownRequest | request: query = null': 'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = undefined': 'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = true': 'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = 0': 'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = -0': 'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = -1': 'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = 1.5': 'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = NaN': 'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = Infinity': 'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = MAX_SAFE_INTEGER + 1':
    'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = the empty string':
    'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = "x"': 'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = " padded "': 'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = an empty array':
    'refused Error: focused report query must be an object',
  'parseFocusedBreakdownRequest | request: query = an empty object':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query removed':
    'refused Error: breakdown request has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query + unknown key':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query + own __proto__ key':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query.filters = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = undefined':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = true':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = 0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = -0':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = -1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = 1.5':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = NaN':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = Infinity':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = the empty string':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = "x"':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = " padded "':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = an empty array':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = an empty object':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query.filters removed':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query.filters + unknown key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query.filters + own __proto__ key':
    'refused SessionQueryValidationError: filters has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query.range = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = undefined':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = true':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = 0':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = -0':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = -1':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = 1.5':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = NaN':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = Infinity':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = the empty string':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = "x"':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = " padded "':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = an empty array':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedBreakdownRequest | request: query.range = an empty object':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query.range removed':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query.range + unknown key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query.range + own __proto__ key':
    'refused SessionQueryValidationError: range has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: query.revision = null':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = undefined':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = true':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = 0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = -0':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = -1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = 1.5':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = NaN':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = Infinity':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = MAX_SAFE_INTEGER + 1':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = the empty string':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = "x"': 'accepted 81128fd57fe5fe886e874f75',
  'parseFocusedBreakdownRequest | request: query.revision = " padded "':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = an empty array':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision = an empty object':
    'refused SessionQueryValidationError: revision must be a canonical opaque identifier',
  'parseFocusedBreakdownRequest | request: query.revision removed':
    'refused Error: focused report query has unknown or missing fields',
  'parseFocusedBreakdownRequest | request: includeObservatory = null and query = null':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = null and query + unknown key':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = null and query.filters = null':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = null and query.filters + unknown key':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = null and query.range = null':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = null and query.range + unknown key':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: includeObservatory = null and query.revision = null':
    'refused Error: Invalid observatory request',
  'parseFocusedBreakdownRequest | request: query.filters = null and query.range = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = null and query.range + unknown key':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.filters = null and query.revision = null':
    'refused SessionQueryValidationError: filters must be an object',
  'parseFocusedBreakdownRequest | request: query.range = null and query.revision = null':
    'refused SessionQueryValidationError: range must be an object',
  'parseFocusedRevisionRequest | the request': 'accepted c75141a8d15b43257510ed4b',
  'parseFocusedRevisionRequest | revision at 160': 'accepted 1678ca8764d18d7afde87709',
  'parseFocusedRevisionRequest | revision at 161': 'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: (root) = null': 'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = undefined':
    'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = true': 'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = 0': 'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = -0': 'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = -1': 'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = 1.5': 'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = NaN': 'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = Infinity':
    'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = the empty string':
    'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = "x"': 'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = " padded "':
    'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = an empty array':
    'refused Error: focused revision request must be an object',
  'parseFocusedRevisionRequest | request: (root) = an empty object':
    'refused Error: focused revision request has unknown or missing fields',
  'parseFocusedRevisionRequest | request: (root) + unknown key':
    'refused Error: focused revision request has unknown or missing fields',
  'parseFocusedRevisionRequest | request: (root) + own __proto__ key':
    'refused Error: focused revision request has unknown or missing fields',
  'parseFocusedRevisionRequest | request: revision = null':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = undefined':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = true':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = 0':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = -0':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = -1':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = 1.5':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = NaN':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = Infinity':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = MAX_SAFE_INTEGER + 1':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = the empty string':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = "x"': 'accepted 1f056b4cac104f41966ff3bf',
  'parseFocusedRevisionRequest | request: revision = " padded "':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = an empty array':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision = an empty object':
    'refused Error: revision must be a canonical opaque identifier',
  'parseFocusedRevisionRequest | request: revision removed':
    'refused Error: focused revision request has unknown or missing fields',
  'parseFocusedReportSupport | the support': 'accepted 9ebc74745847bc813284a211',
  'parseFocusedReportSupport | the stored support': 'accepted 55781f7093f092c1d482b1b4',
  'parseFocusedReportSupport | with rows': 'refused Error: Focused report support must not contain report rows',
  'parseFocusedReportSupport | with table rows': 'refused Error: Focused report support must not contain report rows',
  'parseFocusedReportSupport | with a non-object facets':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | with available freshness': 'accepted 49b45f4272c93e8448a62121',
  'parseFocusedReportSupport | freshness of an unknown kind':
    'refused Error: support machine freshness.kind is invalid',
  'parseFocusedReportSupport | stored support: (root) = null':
    'refused Error: focused report support must be an object',
  'parseFocusedReportSupport | stored support: (root) = undefined':
    'refused Error: focused report support must be an object',
  'parseFocusedReportSupport | stored support: (root) = -1': 'refused Error: focused report support must be an object',
  'parseFocusedReportSupport | stored support: (root) = 1.5': 'refused Error: focused report support must be an object',
  'parseFocusedReportSupport | stored support: (root) = "x"': 'refused Error: focused report support must be an object',
  'parseFocusedReportSupport | stored support: (root) = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: (root) + unknown key':
    'refused Error: Report payload must be an object with supported fields',
  'parseFocusedReportSupport | stored support: (root) + own __proto__ key':
    'refused Error: Report payload must be an object with supported fields',
  'parseFocusedReportSupport | stored support: analytics = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics + own __proto__ key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.averageDurationMs = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.averageDurationMs = -1': 'accepted f723987c6a33fcbf8d680ff5',
  'parseFocusedReportSupport | stored support: analytics.averageDurationMs = 1.5': 'accepted af32af0a21c775976f56e7cc',
  'parseFocusedReportSupport | stored support: analytics.averageDurationMs = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.averageDurationMs = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.averageDurationMs removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byHarness = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byHarness = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byHarness = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byHarness = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byHarness = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byHarness = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byHarness removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byHarness with a leading hole':
    'accepted d76dce2c4df74fd16d23b7fc',
  'parseFocusedReportSupport | stored support: analytics.byModel = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byModel = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byModel = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byModel = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byModel = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byModel = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byModel removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byModel with a leading hole':
    'accepted 546b2ed5caa35d52319932bf',
  'parseFocusedReportSupport | stored support: analytics.byProvider = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byProvider = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byProvider = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byProvider = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byProvider = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byProvider = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byProvider removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.byProvider with a leading hole':
    'accepted 59896eb346ccccff7ec9ad7c',
  'parseFocusedReportSupport | stored support: analytics.costPer100Lines = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.costPer100Lines = -1': 'accepted 881d5328658b399e16ce5aec',
  'parseFocusedReportSupport | stored support: analytics.costPer100Lines = 1.5': 'accepted b11d4bf9da91a9b51bc31a39',
  'parseFocusedReportSupport | stored support: analytics.costPer100Lines = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.costPer100Lines = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.costPer100Lines removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationMs = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationMs = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationMs = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationMs = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationMs = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationMs = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationMs removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationRows = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationRows = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationRows = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationRows = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationRows = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationRows = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.durationRows removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.lineCount = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.lineCount = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.lineCount = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.lineCount = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.lineCount = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.lineCount = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.lineCount removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesA = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesA = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesA = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesA = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesA = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesA = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesA removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesD = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesD = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesD = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesD = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesD = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesD = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.linesD removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.meanCost = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.meanCost = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.meanCost = -1': 'accepted d780c49fb7d8ad1258e16d41',
  'parseFocusedReportSupport | stored support: analytics.meanCost = 1.5': 'accepted 5da0f640fa729ee0bd2bab9c',
  'parseFocusedReportSupport | stored support: analytics.meanCost = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.meanCost = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.meanCost removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.medianCost = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.medianCost = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.medianCost = -1': 'accepted aec6c8fbe4e6ade52bd86a15',
  'parseFocusedReportSupport | stored support: analytics.medianCost = 1.5': 'accepted 72be3679c918f467548a77bf',
  'parseFocusedReportSupport | stored support: analytics.medianCost = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.medianCost = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.medianCost removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.pricedCount = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.pricedCount = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.pricedCount = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.pricedCount = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.pricedCount = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.pricedCount = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.pricedCount removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.recentSessions = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.recentSessions = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.recentSessions = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.recentSessions = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.recentSessions = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.recentSessions = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.recentSessions removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.sessionCount = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.sessionCount = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.sessionCount = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.sessionCount = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.sessionCount = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.sessionCount = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.sessionCount removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.tools = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.tools = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.tools = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.tools = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.tools = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.tools = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.tools removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.totalCost = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.totalCost = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.totalCost = -1': 'accepted 1043a02c8903f996ee455ad2',
  'parseFocusedReportSupport | stored support: analytics.totalCost = 1.5': 'accepted 8e086ea89ac80063ef49fb7a',
  'parseFocusedReportSupport | stored support: analytics.totalCost = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.totalCost = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.totalCost removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.turns = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.turns = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.turns = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.turns = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.turns = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.turns = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.turns removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.unpricedCount = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.unpricedCount = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.unpricedCount = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.unpricedCount = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.unpricedCount = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.unpricedCount = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics.unpricedCount removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters + own __proto__ key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.limit = null': 'accepted fbf2887cf199209c1331eaa4',
  'parseFocusedReportSupport | stored support: filters.limit = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.limit = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.limit = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.limit = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.limit = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.limit removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.minTokens = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.minTokens = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.minTokens = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.minTokens = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.minTokens = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.minTokens = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.minTokens removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.project = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.project = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.project = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.project = "x"': 'accepted a4fbf2974a84f67a69fa06ec',
  'parseFocusedReportSupport | stored support: filters.project = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.project removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.since = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.since = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.since = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.since = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.since = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.since removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.sort = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.sort = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.sort = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.sort = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.sort = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.sort = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters.sort removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = undefined': 'accepted fe50e5344e3978f3826fa048',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs removed': 'accepted e7c2f572be80d2eaa0c2b901',
  'parseFocusedReportSupport | stored support: projectGroupConfigs with a leading hole':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs with its first element repeated':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0 = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0 = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0 = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0 = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0 = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0 = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0 + unknown key':
    'accepted 3c29293d3edb670ef1674f3d',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0 + own __proto__ key':
    'accepted ab3a0c9f6db3e93c466a37b7',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.id = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.id = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.id = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.id = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.id = "x"': 'accepted 0effd7dcbf871f47759448ac',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.id = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.id removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.name = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.name = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.name = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.name = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.name = "x"': 'accepted de586120e603fe8552c71340',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.name = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.name removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.sources = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.sources = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.sources = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.sources = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.sources = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.sources = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.sources removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.sources with a leading hole':
    'accepted 4ea1ee45bf1559c505b3adc1',
  'parseFocusedReportSupport | stored support: projectGroupConfigs.0.sources with its first element repeated':
    'accepted 66b396502a0e5d83eb4d1c80',
  'parseFocusedReportSupport | stored support: projectGroups = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = undefined': 'accepted 693ff42867bedd538ecbeef6',
  'parseFocusedReportSupport | stored support: projectGroups = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups removed': 'accepted 3b5cee078418375c4628dd90',
  'parseFocusedReportSupport | stored support: projectGroups with a leading hole': 'accepted 9f56a8bd6bf1cf8679a3e175',
  'parseFocusedReportSupport | stored support: timeZone = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings = undefined': 'accepted 7ab388d772dea6be4fa074b6',
  'parseFocusedReportSupport | stored support: warnings = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings removed': 'accepted 8e3b0242c65d1fca75b419c9',
  'parseFocusedReportSupport | stored support: warnings with a leading hole': 'accepted 02639d658e1ffb2c371b34cf',
  'parseFocusedReportSupport | stored support: warnings with its first element repeated':
    'accepted 9293d1ac5d5d82a19b31742d',
  'parseFocusedReportSupport | stored support: warnings.0 = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0 = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0 = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0 = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0 = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0 = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0 + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0 + own __proto__ key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0.message = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0.message = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0.message = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0.message = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0.message = "x"': 'accepted f5d2ec054b73fde17c47adf5',
  'parseFocusedReportSupport | stored support: warnings.0.message = an empty object':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings.0.message removed':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets = undefined': 'accepted d7d14a8d2e550ce574432a77',
  'parseFocusedReportSupport | stored support: datasets = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets = an empty object': 'accepted 5db9e2d3daeec86a3996aef7',
  'parseFocusedReportSupport | stored support: datasets removed': 'accepted 21cdd0a4f5b2975ebc375bfd',
  'parseFocusedReportSupport | stored support: datasets + unknown key': 'accepted dc8650321b43de509466107f',
  'parseFocusedReportSupport | stored support: datasets + own __proto__ key': 'accepted 285f97e5335ac3601a75d6a5',
  'parseFocusedReportSupport | stored support: datasets.futureDataset = null': 'accepted 31576aa47ade185cf3b3681f',
  'parseFocusedReportSupport | stored support: datasets.futureDataset = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets.futureDataset = -1': 'accepted 062b11ecb6ba13729fe57f0e',
  'parseFocusedReportSupport | stored support: datasets.futureDataset = 1.5': 'accepted 6f98d0ead05cc989450461de',
  'parseFocusedReportSupport | stored support: datasets.futureDataset = "x"': 'accepted 413035e604df5a93f886d0d0',
  'parseFocusedReportSupport | stored support: datasets.futureDataset = an empty object':
    'accepted 42d7fa034dfa23e1613cc8dc',
  'parseFocusedReportSupport | stored support: datasets.futureDataset removed': 'accepted 5db9e2d3daeec86a3996aef7',
  'parseFocusedReportSupport | stored support: datasets.futureDataset + unknown key':
    'accepted 3f5a6f0300b48691c39470a5',
  'parseFocusedReportSupport | stored support: datasets.futureDataset + own __proto__ key':
    'accepted 27f8bfa5177847feabecb887',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.payload = null':
    'accepted 75b7199c70a7286889d38e4c',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.payload = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.payload = -1':
    'accepted c0f8cbc624030bd74dbd2c87',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.payload = 1.5':
    'accepted 2736621266ed9f006d75f7c1',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.payload = "x"':
    'accepted 62d349ec55c44d2b6dc4d912',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.payload = an empty object':
    'accepted 33f987391f35b292c50032a8',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.payload removed':
    'accepted 4451796c6fc5a97278f0153a',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.payload with a leading hole':
    'accepted e72a830bdae9d7594b45c09a',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.payload with its first element repeated':
    'accepted a885174b30fc53212985244b',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.schemaVersion = null':
    'accepted 1674f9c416efc5976ee17cc5',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.schemaVersion = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.schemaVersion = -1':
    'accepted 37ec271f38e347096bdab9fe',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.schemaVersion = 1.5':
    'accepted 02983671a239927de9cc946f',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.schemaVersion = "x"':
    'accepted 5aa251a9a003962445809cae',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.schemaVersion = an empty object':
    'accepted f13757ac4ab0a87cdce61459',
  'parseFocusedReportSupport | stored support: datasets.futureDataset.schemaVersion removed':
    'accepted 94d4225af6c2c8fc9c08eb3c',
  'parseFocusedReportSupport | stored support: facets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: facets = undefined': 'accepted 24eae29f55e7746f8132e29b',
  'parseFocusedReportSupport | stored support: facets = -1':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: facets = 1.5':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: facets = "x"':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: facets = an empty object': 'accepted 10dceb16b420b04c44e9f1a0',
  'parseFocusedReportSupport | stored support: facets removed': 'accepted f879819bdd66abe33d15971e',
  'parseFocusedReportSupport | stored support: facets + unknown key': 'accepted 625b99140acac58a4b2996d5',
  'parseFocusedReportSupport | stored support: facets + own __proto__ key': 'accepted 144acac9337b53981d9121ea',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution = null':
    'accepted 874ca2b2d1ccac861548b3a9',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution = -1':
    'accepted 5406abc909d14a2213a57dc5',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution = 1.5':
    'accepted 4686f030fd50bb9558cf7e50',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution = "x"':
    'accepted b0d8870af573cbcba9c2fa9f',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution = an empty object':
    'accepted 636b14ff9ca82434ede24c8e',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution removed':
    'accepted 4d71a192ea8c1935f34f7f4c',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution + unknown key':
    'accepted 03d6de1f0e1498823b61215c',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution + own __proto__ key':
    'accepted f227202fd402562521a08d66',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution.retired = null':
    'accepted 1b7c81bacb011de74b6cb31e',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution.retired = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution.retired = -1':
    'accepted 92eba9a0a42db1300f837ed1',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution.retired = 1.5':
    'accepted 1ca5f966e702df13dde129df',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution.retired = "x"':
    'accepted ced073b4159338420307d41f',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution.retired = an empty object':
    'accepted ab9d52254ca0eac8550a2235',
  'parseFocusedReportSupport | stored support: facets.cursorCommitAttribution.retired removed':
    'accepted 636b14ff9ca82434ede24c8e',
  'parseFocusedReportSupport | stored support: facets.retained = null': 'accepted 0dac8788e0b498aafe766454',
  'parseFocusedReportSupport | stored support: facets.retained = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: facets.retained = -1': 'accepted 078232b7f51705fb937ca7d4',
  'parseFocusedReportSupport | stored support: facets.retained = 1.5': 'accepted 74047073c1c04e9834e924b5',
  'parseFocusedReportSupport | stored support: facets.retained = "x"': 'accepted 156448d47da259324b91abfe',
  'parseFocusedReportSupport | stored support: facets.retained = an empty object': 'accepted 2f14556000e41b95931998c3',
  'parseFocusedReportSupport | stored support: facets.retained removed': 'accepted 8cb05d89c42cb4b52d6f699f',
  'parseFocusedReportSupport | stored support: facets.retained + unknown key': 'accepted 5d1b54cd5db9bc916a5a5a2a',
  'parseFocusedReportSupport | stored support: facets.retained + own __proto__ key':
    'accepted ed87550ff0f55576a2c95a96',
  'parseFocusedReportSupport | stored support: facets.retained.ok = null': 'accepted e9df085fe985194a9c75aef2',
  'parseFocusedReportSupport | stored support: facets.retained.ok = undefined':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: facets.retained.ok = -1': 'accepted 389c4e7c85c2457d071daf47',
  'parseFocusedReportSupport | stored support: facets.retained.ok = 1.5': 'accepted 093806f0798cba47e5f52859',
  'parseFocusedReportSupport | stored support: facets.retained.ok = "x"': 'accepted ba1700173a5c5fbd596a876b',
  'parseFocusedReportSupport | stored support: facets.retained.ok = an empty object':
    'accepted 6d4e5ea6274eef2b8b749252',
  'parseFocusedReportSupport | stored support: facets.retained.ok removed': 'accepted 2f14556000e41b95931998c3',
  'parseFocusedReportSupport | stored support: machineFreshness = null':
    'refused Error: support machine freshness must be an object',
  'parseFocusedReportSupport | stored support: machineFreshness = undefined': 'accepted 905268b2c43f2b286da691a7',
  'parseFocusedReportSupport | stored support: machineFreshness = -1':
    'refused Error: support machine freshness must be an object',
  'parseFocusedReportSupport | stored support: machineFreshness = 1.5':
    'refused Error: support machine freshness must be an object',
  'parseFocusedReportSupport | stored support: machineFreshness = "x"':
    'refused Error: support machine freshness must be an object',
  'parseFocusedReportSupport | stored support: machineFreshness = an empty object':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'parseFocusedReportSupport | stored support: machineFreshness removed': 'accepted bd13788e64b46f6db8a281f9',
  'parseFocusedReportSupport | stored support: machineFreshness + unknown key':
    'refused Error: support machine freshness has unknown or missing fields',
  'parseFocusedReportSupport | stored support: machineFreshness + own __proto__ key':
    'refused Error: support machine freshness has unknown or missing fields',
  'parseFocusedReportSupport | stored support: machineFreshness.kind = null':
    'refused Error: support machine freshness.kind is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.kind = undefined':
    'refused Error: support machine freshness.kind is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.kind = -1':
    'refused Error: support machine freshness.kind is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.kind = 1.5':
    'refused Error: support machine freshness.kind is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.kind = "x"':
    'refused Error: support machine freshness.kind is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.kind = an empty object':
    'refused Error: support machine freshness.kind is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.kind removed':
    'refused Error: support machine freshness.kind is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.observedAt = null':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'parseFocusedReportSupport | stored support: machineFreshness.observedAt = undefined':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'parseFocusedReportSupport | stored support: machineFreshness.observedAt = -1':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'parseFocusedReportSupport | stored support: machineFreshness.observedAt = 1.5':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'parseFocusedReportSupport | stored support: machineFreshness.observedAt = "x"':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'parseFocusedReportSupport | stored support: machineFreshness.observedAt = an empty object':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'parseFocusedReportSupport | stored support: machineFreshness.observedAt removed':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'parseFocusedReportSupport | stored support: machineFreshness.omittedMachines = null':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.omittedMachines = undefined':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.omittedMachines = -1':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.omittedMachines = 1.5':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.omittedMachines = "x"':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.omittedMachines = an empty object':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.omittedMachines removed':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.reason = null':
    'refused Error: support machine freshness.reason is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.reason = undefined':
    'refused Error: support machine freshness.reason is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.reason = -1':
    'refused Error: support machine freshness.reason is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.reason = 1.5':
    'refused Error: support machine freshness.reason is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.reason = "x"':
    'refused Error: support machine freshness.reason is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.reason = an empty object':
    'refused Error: support machine freshness.reason is invalid',
  'parseFocusedReportSupport | stored support: machineFreshness.reason removed':
    'refused Error: support machine freshness has unknown or missing fields',
  'parseFocusedReportSupport | stored support: machineFreshness.skippedRows = null':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.skippedRows = undefined':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.skippedRows = -1':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.skippedRows = 1.5':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.skippedRows = "x"':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.skippedRows = an empty object':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: machineFreshness.skippedRows removed':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'parseFocusedReportSupport | stored support: analytics = null and filters = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and filters + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and generatedAt = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and omittedRows = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and projectGroupConfigs = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and projectGroups = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and timeZone = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and warnings = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and datasets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and datasets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and facets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and facets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and machineFreshness = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: analytics = null and machineFreshness + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and generatedAt = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and omittedRows = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and projectGroupConfigs = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and projectGroups = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and timeZone = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and warnings = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and datasets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and datasets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and facets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and facets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and machineFreshness = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: filters = null and machineFreshness + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null and omittedRows = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null and projectGroupConfigs = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null and projectGroups = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null and timeZone = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null and warnings = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null and datasets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null and datasets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null and facets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null and facets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null and machineFreshness = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: generatedAt = null and machineFreshness + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = null and projectGroupConfigs = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = null and projectGroups = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = null and timeZone = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = null and warnings = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = null and datasets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = null and datasets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = null and facets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = null and facets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = null and machineFreshness = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: omittedRows = null and machineFreshness + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = null and projectGroups = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = null and timeZone = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = null and warnings = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = null and datasets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = null and datasets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = null and facets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = null and facets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = null and machineFreshness = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroupConfigs = null and machineFreshness + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = null and timeZone = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = null and warnings = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = null and datasets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = null and datasets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = null and facets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = null and facets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = null and machineFreshness = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: projectGroups = null and machineFreshness + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = null and warnings = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = null and datasets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = null and datasets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = null and facets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = null and facets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = null and machineFreshness = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: timeZone = null and machineFreshness + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings = null and datasets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings = null and datasets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings = null and facets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings = null and facets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings = null and machineFreshness = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: warnings = null and machineFreshness + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets = null and facets = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets = null and facets + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets = null and machineFreshness = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: datasets = null and machineFreshness + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: facets = null and machineFreshness = null':
    'refused Error: Report payload contains invalid required fields',
  'parseFocusedReportSupport | stored support: facets = null and machineFreshness + unknown key':
    'refused Error: Report payload contains invalid required fields',
  'overview result | the overview': 'accepted 0ba4904bbac06f1efba2a84a',
  'overview result | the empty overview': 'accepted 002b93dc494ce1322bf1fafb',
  'overview result | the basic overview':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | a wrong fingerprint':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | a non-JSON value':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | a reversed date domain':
    'refused Error: overview dateDomain.first must not be later than overview dateDomain.last',
  'overview result | a timeline of another dimension':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | a null timeline': 'accepted ffa4de49a5b725013a2325bd',
  'overview result | advanced analyses in a basic overview':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | advanced flags not matching':
    'refused Error: overview advanced summary flags do not match the included analyses',
  'overview result | an advanced summary missing':
    'refused Error: overview advanced summary is missing for included analyses',
  'overview result | a heatmap level 5':
    'refused Error: overview heatmap day.level must be a finite number between 0 and 4',
  'overview result | an executive group with a padded key':
    'refused Error: overview executive.harnesses keys must be non-empty, trimmed, and unique',
  'overview result | executive groups with duplicate keys':
    'refused Error: overview executive.harnesses keys must be non-empty, trimmed, and unique',
  'overview result | a series priceMeasurement disagreeing with its total':
    'refused Error: overview timeline series.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | duplicate series keys': 'refused Error: overview timeline series keys must be unique',
  'overview result | an unknown series key in a bucket':
    'refused Error: overview timeline bucket contains an unknown series key',
  'overview result | range totals days out of order':
    'refused Error: overview timeline.rangeTotals days are out of order',
  'overview result | a summary priceMeasurement disagreeing':
    'refused Error: overview summary.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | a gap with repeated causes':
    'refused Error: overview timeline.unclassified.causes[].kind is invalid',
  'overview result | an axis domain reversed': 'refused Error: overview session shape.xDomain minimum exceeds maximum',
  'overview result | overview: (root) = null': 'refused Error: focused report result must be an object',
  'overview result | overview: (root) = undefined': 'refused Error: focused report result must be an object',
  'overview result | overview: (root) = -1': 'refused Error: focused report result must be an object',
  'overview result | overview: (root) = 1.5': 'refused Error: focused report result must be an object',
  'overview result | overview: (root) = "x"': 'refused Error: focused report result must be an object',
  'overview result | overview: (root) = an empty object':
    'refused Error: focused report result has unknown or missing fields',
  'overview result | overview: (root) + unknown key':
    'refused Error: focused report result has unknown or missing fields',
  'overview result | overview: (root) + own __proto__ key':
    'refused Error: focused report result has unknown or missing fields',
  'overview result | overview: dateDomain = null': 'accepted 804aba83a66f07568f74f7a4',
  'overview result | overview: dateDomain = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: dateDomain = -1': 'refused Error: overview dateDomain must be an object',
  'overview result | overview: dateDomain = 1.5': 'refused Error: overview dateDomain must be an object',
  'overview result | overview: dateDomain = "x"': 'refused Error: overview dateDomain must be an object',
  'overview result | overview: dateDomain = an empty object':
    'refused Error: overview dateDomain has unknown or missing fields',
  'overview result | overview: dateDomain removed':
    'refused Error: focused report result has unknown or missing fields',
  'overview result | overview: dateDomain + unknown key':
    'refused Error: overview dateDomain has unknown or missing fields',
  'overview result | overview: dateDomain + own __proto__ key':
    'refused Error: overview dateDomain has unknown or missing fields',
  'overview result | overview: dateDomain.first = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: dateDomain.first = -1':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = 1.5':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = "x"':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = an empty object':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first removed':
    'refused Error: overview dateDomain has unknown or missing fields',
  'overview result | overview: dateDomain.last = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: dateDomain.last = -1':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = 1.5':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = "x"':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = an empty object':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last removed':
    'refused Error: overview dateDomain has unknown or missing fields',
  'overview result | overview: metadata = null': 'refused Error: overview metadata must be an object',
  'overview result | overview: metadata = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: metadata = -1': 'refused Error: overview metadata must be an object',
  'overview result | overview: metadata = 1.5': 'refused Error: overview metadata must be an object',
  'overview result | overview: metadata = "x"': 'refused Error: overview metadata must be an object',
  'overview result | overview: metadata = an empty object':
    'refused Error: overview metadata has unknown or missing fields',
  'overview result | overview: metadata removed': 'refused Error: focused report result has unknown or missing fields',
  'overview result | overview: metadata + unknown key':
    'refused Error: overview metadata has unknown or missing fields',
  'overview result | overview: metadata + own __proto__ key':
    'refused Error: overview metadata has unknown or missing fields',
  'overview result | overview: metadata.filters = null': 'refused Error: overview metadata.filters must be an object',
  'overview result | overview: metadata.filters = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: metadata.filters = -1': 'refused Error: overview metadata.filters must be an object',
  'overview result | overview: metadata.filters = 1.5': 'refused Error: overview metadata.filters must be an object',
  'overview result | overview: metadata.filters = "x"': 'refused Error: overview metadata.filters must be an object',
  'overview result | overview: metadata.filters = an empty object':
    'refused Error: overview metadata.filters has unknown or missing fields',
  'overview result | overview: metadata.filters removed':
    'refused Error: overview metadata has unknown or missing fields',
  'overview result | overview: metadata.filters + unknown key':
    'refused Error: overview metadata.filters has unknown or missing fields',
  'overview result | overview: metadata.filters + own __proto__ key':
    'refused Error: overview metadata.filters has unknown or missing fields',
  'overview result | overview: metadata.filters.limit = null': 'accepted bae9e39cfc098dd4241f1431',
  'overview result | overview: metadata.filters.limit = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: metadata.filters.limit = -1':
    'refused Error: overview metadata.filters.limit must be a non-negative safe integer',
  'overview result | overview: metadata.filters.limit = 1.5':
    'refused Error: overview metadata.filters.limit must be a non-negative safe integer',
  'overview result | overview: metadata.filters.limit = "x"':
    'refused Error: overview metadata.filters.limit must be a non-negative safe integer',
  'overview result | overview: metadata.filters.limit = an empty object':
    'refused Error: overview metadata.filters.limit must be a non-negative safe integer',
  'overview result | overview: metadata.filters.limit removed':
    'refused Error: overview metadata.filters has unknown or missing fields',
  'overview result | overview: metadata.filters.minTokens = null':
    'refused Error: overview metadata.filters.minTokens must be a non-negative safe integer',
  'overview result | overview: metadata.filters.minTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: metadata.filters.minTokens = -1':
    'refused Error: overview metadata.filters.minTokens must be a non-negative safe integer',
  'overview result | overview: metadata.filters.minTokens = 1.5':
    'refused Error: overview metadata.filters.minTokens must be a non-negative safe integer',
  'overview result | overview: metadata.filters.minTokens = "x"':
    'refused Error: overview metadata.filters.minTokens must be a non-negative safe integer',
  'overview result | overview: metadata.filters.minTokens = an empty object':
    'refused Error: overview metadata.filters.minTokens must be a non-negative safe integer',
  'overview result | overview: metadata.filters.minTokens removed':
    'refused Error: overview metadata.filters has unknown or missing fields',
  'overview result | overview: metadata.filters.project = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: metadata.filters.project = -1':
    'refused Error: overview metadata.filters.project must be a string',
  'overview result | overview: metadata.filters.project = 1.5':
    'refused Error: overview metadata.filters.project must be a string',
  'overview result | overview: metadata.filters.project = "x"': 'accepted 1377f9dc90f824831766f3d0',
  'overview result | overview: metadata.filters.project = an empty object':
    'refused Error: overview metadata.filters.project must be a string',
  'overview result | overview: metadata.filters.project removed':
    'refused Error: overview metadata.filters has unknown or missing fields',
  'overview result | overview: metadata.filters.since = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: metadata.filters.since = -1':
    'refused Error: overview metadata.filters.since must be a strict ISO timestamp',
  'overview result | overview: metadata.filters.since = 1.5':
    'refused Error: overview metadata.filters.since must be a strict ISO timestamp',
  'overview result | overview: metadata.filters.since = "x"':
    'refused Error: overview metadata.filters.since must be a strict ISO timestamp',
  'overview result | overview: metadata.filters.since = an empty object':
    'refused Error: overview metadata.filters.since must be a strict ISO timestamp',
  'overview result | overview: metadata.filters.since removed':
    'refused Error: overview metadata.filters has unknown or missing fields',
  'overview result | overview: metadata.filters.sort = null':
    'refused Error: overview metadata.filters.sort is invalid',
  'overview result | overview: metadata.filters.sort = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: metadata.filters.sort = -1': 'refused Error: overview metadata.filters.sort is invalid',
  'overview result | overview: metadata.filters.sort = 1.5': 'refused Error: overview metadata.filters.sort is invalid',
  'overview result | overview: metadata.filters.sort = "x"': 'refused Error: overview metadata.filters.sort is invalid',
  'overview result | overview: metadata.filters.sort = an empty object':
    'refused Error: overview metadata.filters.sort is invalid',
  'overview result | overview: metadata.filters.sort removed':
    'refused Error: overview metadata.filters has unknown or missing fields',
  'overview result | overview: metadata.generatedAt = null':
    'refused Error: overview metadata.generatedAt must be a strict ISO timestamp',
  'overview result | overview: metadata.generatedAt = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: metadata.generatedAt = -1':
    'refused Error: overview metadata.generatedAt must be a strict ISO timestamp',
  'overview result | overview: metadata.generatedAt = 1.5':
    'refused Error: overview metadata.generatedAt must be a strict ISO timestamp',
  'overview result | overview: metadata.generatedAt = "x"':
    'refused Error: overview metadata.generatedAt must be a strict ISO timestamp',
  'overview result | overview: metadata.generatedAt = an empty object':
    'refused Error: overview metadata.generatedAt must be a strict ISO timestamp',
  'overview result | overview: metadata.generatedAt removed':
    'refused Error: overview metadata has unknown or missing fields',
  'overview result | overview: metadata.omittedRows = null':
    'refused Error: overview metadata.omittedRows must be a non-negative safe integer',
  'overview result | overview: metadata.omittedRows = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: metadata.omittedRows = -1':
    'refused Error: overview metadata.omittedRows must be a non-negative safe integer',
  'overview result | overview: metadata.omittedRows = 1.5':
    'refused Error: overview metadata.omittedRows must be a non-negative safe integer',
  'overview result | overview: metadata.omittedRows = "x"':
    'refused Error: overview metadata.omittedRows must be a non-negative safe integer',
  'overview result | overview: metadata.omittedRows = an empty object':
    'refused Error: overview metadata.omittedRows must be a non-negative safe integer',
  'overview result | overview: metadata.omittedRows removed':
    'refused Error: overview metadata has unknown or missing fields',
  'overview result | overview: metadata.timeZone = null': 'refused Error: overview metadata.timeZone is invalid',
  'overview result | overview: metadata.timeZone = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: metadata.timeZone = -1': 'refused Error: overview metadata.timeZone is invalid',
  'overview result | overview: metadata.timeZone = 1.5': 'refused Error: overview metadata.timeZone is invalid',
  'overview result | overview: metadata.timeZone = "x"': 'refused Error: overview metadata.timeZone is invalid',
  'overview result | overview: metadata.timeZone = an empty object':
    'refused Error: overview metadata.timeZone is invalid',
  'overview result | overview: metadata.timeZone removed':
    'refused Error: overview metadata has unknown or missing fields',
  'overview result | overview: requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: requestFingerprint = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: requestFingerprint = -1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: requestFingerprint = 1.5':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: requestFingerprint = "x"':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: requestFingerprint = an empty object':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: requestFingerprint removed':
    'refused Error: focused report result has unknown or missing fields',
  'overview result | overview: revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: revision = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: revision = -1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: revision = 1.5':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: revision = "x"':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: revision = an empty object':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: revision removed': 'refused Error: focused report result has unknown or missing fields',
  'overview result | overview: summary = null': 'refused Error: overview summary must be an object',
  'overview result | overview: summary = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary = -1': 'refused Error: overview summary must be an object',
  'overview result | overview: summary = 1.5': 'refused Error: overview summary must be an object',
  'overview result | overview: summary = "x"': 'refused Error: overview summary must be an object',
  'overview result | overview: summary = an empty object':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary removed': 'refused Error: focused report result has unknown or missing fields',
  'overview result | overview: summary + unknown key': 'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary + own __proto__ key':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.actualCost = null':
    'refused Error: overview summary.actualCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.actualCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.actualCost = -1':
    'refused Error: overview summary.actualCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.actualCost = 1.5': 'accepted 22d0e078186e6417ea3af569',
  'overview result | overview: summary.actualCost = "x"':
    'refused Error: overview summary.actualCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.actualCost = an empty object':
    'refused Error: overview summary.actualCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.actualCost removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.cacheRead = null':
    'refused Error: overview summary.cacheRead must be a finite number between 0 and Infinity',
  'overview result | overview: summary.cacheRead = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.cacheRead = -1':
    'refused Error: overview summary.cacheRead must be a finite number between 0 and Infinity',
  'overview result | overview: summary.cacheRead = 1.5': 'accepted 5f7544149e0c81bd7d0ed1d3',
  'overview result | overview: summary.cacheRead = "x"':
    'refused Error: overview summary.cacheRead must be a finite number between 0 and Infinity',
  'overview result | overview: summary.cacheRead = an empty object':
    'refused Error: overview summary.cacheRead must be a finite number between 0 and Infinity',
  'overview result | overview: summary.cacheRead removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.cacheWrite = null':
    'refused Error: overview summary.cacheWrite must be a finite number between 0 and Infinity',
  'overview result | overview: summary.cacheWrite = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.cacheWrite = -1':
    'refused Error: overview summary.cacheWrite must be a finite number between 0 and Infinity',
  'overview result | overview: summary.cacheWrite = 1.5': 'accepted b446edc66dc94ba72faa1494',
  'overview result | overview: summary.cacheWrite = "x"':
    'refused Error: overview summary.cacheWrite must be a finite number between 0 and Infinity',
  'overview result | overview: summary.cacheWrite = an empty object':
    'refused Error: overview summary.cacheWrite must be a finite number between 0 and Infinity',
  'overview result | overview: summary.cacheWrite removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.costQuota = null':
    'refused Error: overview summary.costQuota must be a finite number between 0 and Infinity',
  'overview result | overview: summary.costQuota = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.costQuota = -1':
    'refused Error: overview summary.costQuota must be a finite number between 0 and Infinity',
  'overview result | overview: summary.costQuota = 1.5': 'accepted 57c0647b65822609da3d43e0',
  'overview result | overview: summary.costQuota = "x"':
    'refused Error: overview summary.costQuota must be a finite number between 0 and Infinity',
  'overview result | overview: summary.costQuota = an empty object':
    'refused Error: overview summary.costQuota must be a finite number between 0 and Infinity',
  'overview result | overview: summary.costQuota removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.fresh = null':
    'refused Error: overview summary.fresh must be a finite number between 0 and Infinity',
  'overview result | overview: summary.fresh = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.fresh = -1':
    'refused Error: overview summary.fresh must be a finite number between 0 and Infinity',
  'overview result | overview: summary.fresh = 1.5': 'accepted 8f7ceb085affc1e82d3dcc40',
  'overview result | overview: summary.fresh = "x"':
    'refused Error: overview summary.fresh must be a finite number between 0 and Infinity',
  'overview result | overview: summary.fresh = an empty object':
    'refused Error: overview summary.fresh must be a finite number between 0 and Infinity',
  'overview result | overview: summary.fresh removed': 'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.meanCost = null':
    'refused Error: overview summary.meanCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.meanCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.meanCost = -1':
    'refused Error: overview summary.meanCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.meanCost = 1.5': 'accepted a4db384a66eb28bf29cfe8f2',
  'overview result | overview: summary.meanCost = "x"':
    'refused Error: overview summary.meanCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.meanCost = an empty object':
    'refused Error: overview summary.meanCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.meanCost removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.priceMeasurement = null':
    'refused Error: overview summary.priceMeasurement: API price measurement must be an object',
  'overview result | overview: summary.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.priceMeasurement = -1':
    'refused Error: overview summary.priceMeasurement: API price measurement must be an object',
  'overview result | overview: summary.priceMeasurement = 1.5':
    'refused Error: overview summary.priceMeasurement: API price measurement must be an object',
  'overview result | overview: summary.priceMeasurement = "x"':
    'refused Error: overview summary.priceMeasurement: API price measurement must be an object',
  'overview result | overview: summary.priceMeasurement = an empty object':
    'refused Error: overview summary.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: summary.priceMeasurement removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.priceMeasurement + unknown key':
    'refused Error: overview summary.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: summary.priceMeasurement + own __proto__ key':
    'refused Error: overview summary.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: summary.priceMeasurement.knownCost = null':
    'refused Error: overview summary.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: summary.priceMeasurement.knownCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.priceMeasurement.knownCost = -1':
    'refused Error: overview summary.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: summary.priceMeasurement.knownCost = 1.5':
    'refused Error: overview summary.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | overview: summary.priceMeasurement.knownCost = "x"':
    'refused Error: overview summary.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: summary.priceMeasurement.knownCost = an empty object':
    'refused Error: overview summary.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: summary.priceMeasurement.knownCost removed':
    'refused Error: overview summary.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: summary.priceMeasurement.state = null':
    'refused Error: overview summary.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: summary.priceMeasurement.state = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.priceMeasurement.state = -1':
    'refused Error: overview summary.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: summary.priceMeasurement.state = 1.5':
    'refused Error: overview summary.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: summary.priceMeasurement.state = "x"':
    'refused Error: overview summary.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: summary.priceMeasurement.state = an empty object':
    'refused Error: overview summary.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: summary.priceMeasurement.state removed':
    'refused Error: overview summary.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: summary.priceMeasurement.unpricedFreshTokens = null':
    'refused Error: overview summary.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: summary.priceMeasurement.unpricedFreshTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.priceMeasurement.unpricedFreshTokens = -1':
    'refused Error: overview summary.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: summary.priceMeasurement.unpricedFreshTokens = 1.5':
    'refused Error: overview summary.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: summary.priceMeasurement.unpricedFreshTokens = "x"':
    'refused Error: overview summary.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: summary.priceMeasurement.unpricedFreshTokens = an empty object':
    'refused Error: overview summary.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: summary.priceMeasurement.unpricedFreshTokens removed':
    'refused Error: overview summary.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: summary.pricedSessions = null':
    'refused Error: overview summary.pricedSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.pricedSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.pricedSessions = -1':
    'refused Error: overview summary.pricedSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.pricedSessions = 1.5':
    'refused Error: overview summary.pricedSessions must be a non-negative safe integer',
  'overview result | overview: summary.pricedSessions = "x"':
    'refused Error: overview summary.pricedSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.pricedSessions = an empty object':
    'refused Error: overview summary.pricedSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.pricedSessions removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.rtkInput = null':
    'refused Error: overview summary.rtkInput must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkInput = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.rtkInput = -1':
    'refused Error: overview summary.rtkInput must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkInput = 1.5': 'accepted b4eaa7c83bbede98b14fdaca',
  'overview result | overview: summary.rtkInput = "x"':
    'refused Error: overview summary.rtkInput must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkInput = an empty object':
    'refused Error: overview summary.rtkInput must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkInput removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.rtkOutput = null':
    'refused Error: overview summary.rtkOutput must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkOutput = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.rtkOutput = -1':
    'refused Error: overview summary.rtkOutput must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkOutput = 1.5': 'accepted 47cbddb46c572968bb6d25d7',
  'overview result | overview: summary.rtkOutput = "x"':
    'refused Error: overview summary.rtkOutput must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkOutput = an empty object':
    'refused Error: overview summary.rtkOutput must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkOutput removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.rtkSaved = null':
    'refused Error: overview summary.rtkSaved must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkSaved = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.rtkSaved = -1':
    'refused Error: overview summary.rtkSaved must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkSaved = 1.5': 'accepted 6917754d9a870478c46e6866',
  'overview result | overview: summary.rtkSaved = "x"':
    'refused Error: overview summary.rtkSaved must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkSaved = an empty object':
    'refused Error: overview summary.rtkSaved must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkSaved removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.rtkSessions = null':
    'refused Error: overview summary.rtkSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.rtkSessions = -1':
    'refused Error: overview summary.rtkSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkSessions = 1.5':
    'refused Error: overview summary.rtkSessions must be a non-negative safe integer',
  'overview result | overview: summary.rtkSessions = "x"':
    'refused Error: overview summary.rtkSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkSessions = an empty object':
    'refused Error: overview summary.rtkSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.rtkSessions removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.sessionCount = null':
    'refused Error: overview summary.sessionCount must be a finite number between 0 and Infinity',
  'overview result | overview: summary.sessionCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.sessionCount = -1':
    'refused Error: overview summary.sessionCount must be a finite number between 0 and Infinity',
  'overview result | overview: summary.sessionCount = 1.5':
    'refused Error: overview summary.sessionCount must be a non-negative safe integer',
  'overview result | overview: summary.sessionCount = "x"':
    'refused Error: overview summary.sessionCount must be a finite number between 0 and Infinity',
  'overview result | overview: summary.sessionCount = an empty object':
    'refused Error: overview summary.sessionCount must be a finite number between 0 and Infinity',
  'overview result | overview: summary.sessionCount removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.tokIn = null':
    'refused Error: overview summary.tokIn must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tokIn = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.tokIn = -1':
    'refused Error: overview summary.tokIn must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tokIn = 1.5': 'accepted c361382d78a1576178d24774',
  'overview result | overview: summary.tokIn = "x"':
    'refused Error: overview summary.tokIn must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tokIn = an empty object':
    'refused Error: overview summary.tokIn must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tokIn removed': 'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.tokOut = null':
    'refused Error: overview summary.tokOut must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tokOut = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.tokOut = -1':
    'refused Error: overview summary.tokOut must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tokOut = 1.5': 'accepted 9a1230c45b9c7de6e759fdf9',
  'overview result | overview: summary.tokOut = "x"':
    'refused Error: overview summary.tokOut must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tokOut = an empty object':
    'refused Error: overview summary.tokOut must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tokOut removed': 'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.tools = null':
    'refused Error: overview summary.tools must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.tools = -1':
    'refused Error: overview summary.tools must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tools = 1.5': 'accepted 0a643780757f7b3d819364d8',
  'overview result | overview: summary.tools = "x"':
    'refused Error: overview summary.tools must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tools = an empty object':
    'refused Error: overview summary.tools must be a finite number between 0 and Infinity',
  'overview result | overview: summary.tools removed': 'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.totalCost = null':
    'refused Error: overview summary.totalCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.totalCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.totalCost = -1':
    'refused Error: overview summary.totalCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.totalCost = 1.5':
    'refused Error: overview summary.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | overview: summary.totalCost = "x"':
    'refused Error: overview summary.totalCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.totalCost = an empty object':
    'refused Error: overview summary.totalCost must be a finite number between 0 and Infinity',
  'overview result | overview: summary.totalCost removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.turns = null':
    'refused Error: overview summary.turns must be a finite number between 0 and Infinity',
  'overview result | overview: summary.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.turns = -1':
    'refused Error: overview summary.turns must be a finite number between 0 and Infinity',
  'overview result | overview: summary.turns = 1.5': 'accepted 3b6b0d263f54d7a356ab31d7',
  'overview result | overview: summary.turns = "x"':
    'refused Error: overview summary.turns must be a finite number between 0 and Infinity',
  'overview result | overview: summary.turns = an empty object':
    'refused Error: overview summary.turns must be a finite number between 0 and Infinity',
  'overview result | overview: summary.turns removed': 'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: summary.unknownActual = null':
    'refused Error: overview summary.unknownActual must be a finite number between 0 and Infinity',
  'overview result | overview: summary.unknownActual = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.unknownActual = -1':
    'refused Error: overview summary.unknownActual must be a finite number between 0 and Infinity',
  'overview result | overview: summary.unknownActual = 1.5':
    'refused Error: overview summary.unknownActual must be a non-negative safe integer',
  'overview result | overview: summary.unknownActual = "x"':
    'refused Error: overview summary.unknownActual must be a finite number between 0 and Infinity',
  'overview result | overview: summary.unknownActual = an empty object':
    'refused Error: overview summary.unknownActual must be a finite number between 0 and Infinity',
  'overview result | overview: summary.unknownActual removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: timeline = null': 'accepted ffa4de49a5b725013a2325bd',
  'overview result | overview: timeline = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline = -1': 'refused Error: overview timeline must be an object',
  'overview result | overview: timeline = 1.5': 'refused Error: overview timeline must be an object',
  'overview result | overview: timeline = "x"': 'refused Error: overview timeline must be an object',
  'overview result | overview: timeline = an empty object':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline removed': 'refused Error: focused report result has unknown or missing fields',
  'overview result | overview: timeline + unknown key':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline + own __proto__ key':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.buckets = null': 'refused Error: overview timeline.buckets must be an array',
  'overview result | overview: timeline.buckets = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets = -1': 'refused Error: overview timeline.buckets must be an array',
  'overview result | overview: timeline.buckets = 1.5': 'refused Error: overview timeline.buckets must be an array',
  'overview result | overview: timeline.buckets = "x"': 'refused Error: overview timeline.buckets must be an array',
  'overview result | overview: timeline.buckets = an empty object':
    'refused Error: overview timeline.buckets must be an array',
  'overview result | overview: timeline.buckets removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.buckets with a leading hole':
    'refused Error: overview timeline.buckets[0] must be an object',
  'overview result | overview: timeline.buckets with its first element repeated': 'accepted 26d761acfbd83877e70f2d3a',
  'overview result | overview: timeline.buckets.0 = null':
    'refused Error: overview timeline.buckets[0] must be an object',
  'overview result | overview: timeline.buckets.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.0 = -1':
    'refused Error: overview timeline.buckets[0] must be an object',
  'overview result | overview: timeline.buckets.0 = 1.5':
    'refused Error: overview timeline.buckets[0] must be an object',
  'overview result | overview: timeline.buckets.0 = "x"':
    'refused Error: overview timeline.buckets[0] must be an object',
  'overview result | overview: timeline.buckets.0 = an empty object':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.0 + unknown key':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.0 + own __proto__ key':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.0.byKey = null':
    'refused Error: overview timeline bucket.byKey must be an object',
  'overview result | overview: timeline.buckets.0.byKey = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.0.byKey = -1':
    'refused Error: overview timeline bucket.byKey must be an object',
  'overview result | overview: timeline.buckets.0.byKey = 1.5':
    'refused Error: overview timeline bucket.byKey must be an object',
  'overview result | overview: timeline.buckets.0.byKey = "x"':
    'refused Error: overview timeline bucket.byKey must be an object',
  'overview result | overview: timeline.buckets.0.byKey = an empty object': 'accepted 77843a4ade04b7b17cc416a2',
  'overview result | overview: timeline.buckets.0.byKey removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.0.byKey + unknown key':
    'refused Error: overview timeline bucket contains an unknown series key',
  'overview result | overview: timeline.buckets.0.byKey + own __proto__ key':
    'refused Error: overview timeline bucket contains an unknown series key',
  'overview result | overview: timeline.buckets.0.date = null':
    'refused Error: overview timeline bucket.date must be a strict ISO timestamp',
  'overview result | overview: timeline.buckets.0.date = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.0.date = -1':
    'refused Error: overview timeline bucket.date must be a strict ISO timestamp',
  'overview result | overview: timeline.buckets.0.date = 1.5':
    'refused Error: overview timeline bucket.date must be a strict ISO timestamp',
  'overview result | overview: timeline.buckets.0.date = "x"':
    'refused Error: overview timeline bucket.date must be a strict ISO timestamp',
  'overview result | overview: timeline.buckets.0.date = an empty object':
    'refused Error: overview timeline bucket.date must be a strict ISO timestamp',
  'overview result | overview: timeline.buckets.0.date removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.0.priceMeasurement = null':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.buckets.0.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.0.priceMeasurement = -1':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.buckets.0.priceMeasurement = 1.5':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.buckets.0.priceMeasurement = "x"':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.buckets.0.priceMeasurement = an empty object':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.buckets.0.priceMeasurement removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.0.priceMeasurement + unknown key':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.buckets.0.priceMeasurement + own __proto__ key':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.buckets.0.sessions = null':
    'refused Error: overview timeline bucket.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.0.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.0.sessions = -1':
    'refused Error: overview timeline bucket.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.0.sessions = 1.5':
    'refused Error: overview timeline bucket.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.0.sessions = "x"':
    'refused Error: overview timeline bucket.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.0.sessions = an empty object':
    'refused Error: overview timeline bucket.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.0.sessions removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.0.tokens = null':
    'refused Error: overview timeline bucket.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.0.tokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.0.tokens = -1':
    'refused Error: overview timeline bucket.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.0.tokens = 1.5':
    'refused Error: overview timeline bucket.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.0.tokens = "x"':
    'refused Error: overview timeline bucket.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.0.tokens = an empty object':
    'refused Error: overview timeline bucket.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.0.tokens removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.0.total = null':
    'refused Error: overview timeline bucket.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.buckets.0.total = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.0.total = -1':
    'refused Error: overview timeline bucket.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.buckets.0.total = 1.5':
    'refused Error: overview timeline bucket.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | overview: timeline.buckets.0.total = "x"':
    'refused Error: overview timeline bucket.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.buckets.0.total = an empty object':
    'refused Error: overview timeline bucket.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.buckets.0.total removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.0.unclassified = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.0.unclassified = -1':
    'refused Error: overview timeline bucket.unclassified must be an object',
  'overview result | overview: timeline.buckets.0.unclassified = 1.5':
    'refused Error: overview timeline bucket.unclassified must be an object',
  'overview result | overview: timeline.buckets.0.unclassified = "x"':
    'refused Error: overview timeline bucket.unclassified must be an object',
  'overview result | overview: timeline.buckets.0.unclassified = an empty object':
    'refused Error: overview timeline bucket.unclassified has unknown or missing fields',
  'overview result | overview: timeline.buckets.0.unclassified removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.3 = null':
    'refused Error: overview timeline.buckets[3] must be an object',
  'overview result | overview: timeline.buckets.3 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.3 = -1':
    'refused Error: overview timeline.buckets[3] must be an object',
  'overview result | overview: timeline.buckets.3 = 1.5':
    'refused Error: overview timeline.buckets[3] must be an object',
  'overview result | overview: timeline.buckets.3 = "x"':
    'refused Error: overview timeline.buckets[3] must be an object',
  'overview result | overview: timeline.buckets.3 = an empty object':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.3 + unknown key':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.3 + own __proto__ key':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.3.byKey = null':
    'refused Error: overview timeline bucket.byKey must be an object',
  'overview result | overview: timeline.buckets.3.byKey = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.3.byKey = -1':
    'refused Error: overview timeline bucket.byKey must be an object',
  'overview result | overview: timeline.buckets.3.byKey = 1.5':
    'refused Error: overview timeline bucket.byKey must be an object',
  'overview result | overview: timeline.buckets.3.byKey = "x"':
    'refused Error: overview timeline bucket.byKey must be an object',
  'overview result | overview: timeline.buckets.3.byKey = an empty object': 'accepted 8e45635c85a5ff49d0d17419',
  'overview result | overview: timeline.buckets.3.byKey removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.3.byKey + unknown key':
    'refused Error: overview timeline bucket contains an unknown series key',
  'overview result | overview: timeline.buckets.3.byKey + own __proto__ key':
    'refused Error: overview timeline bucket contains an unknown series key',
  'overview result | overview: timeline.buckets.3.date = null':
    'refused Error: overview timeline bucket.date must be a strict ISO timestamp',
  'overview result | overview: timeline.buckets.3.date = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.3.date = -1':
    'refused Error: overview timeline bucket.date must be a strict ISO timestamp',
  'overview result | overview: timeline.buckets.3.date = 1.5':
    'refused Error: overview timeline bucket.date must be a strict ISO timestamp',
  'overview result | overview: timeline.buckets.3.date = "x"':
    'refused Error: overview timeline bucket.date must be a strict ISO timestamp',
  'overview result | overview: timeline.buckets.3.date = an empty object':
    'refused Error: overview timeline bucket.date must be a strict ISO timestamp',
  'overview result | overview: timeline.buckets.3.date removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.3.priceMeasurement = null':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.buckets.3.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.3.priceMeasurement = -1':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.buckets.3.priceMeasurement = 1.5':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.buckets.3.priceMeasurement = "x"':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.buckets.3.priceMeasurement = an empty object':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.buckets.3.priceMeasurement removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.3.priceMeasurement + unknown key':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.buckets.3.priceMeasurement + own __proto__ key':
    'refused Error: overview timeline bucket.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.buckets.3.sessions = null':
    'refused Error: overview timeline bucket.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.3.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.3.sessions = -1':
    'refused Error: overview timeline bucket.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.3.sessions = 1.5':
    'refused Error: overview timeline bucket.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.3.sessions = "x"':
    'refused Error: overview timeline bucket.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.3.sessions = an empty object':
    'refused Error: overview timeline bucket.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.3.sessions removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.3.tokens = null':
    'refused Error: overview timeline bucket.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.3.tokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.3.tokens = -1':
    'refused Error: overview timeline bucket.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.3.tokens = 1.5':
    'refused Error: overview timeline bucket.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.3.tokens = "x"':
    'refused Error: overview timeline bucket.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.3.tokens = an empty object':
    'refused Error: overview timeline bucket.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.buckets.3.tokens removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.3.total = null':
    'refused Error: overview timeline bucket.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.buckets.3.total = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.3.total = -1':
    'refused Error: overview timeline bucket.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.buckets.3.total = 1.5':
    'refused Error: overview timeline bucket.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | overview: timeline.buckets.3.total = "x"':
    'refused Error: overview timeline bucket.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.buckets.3.total = an empty object':
    'refused Error: overview timeline bucket.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.buckets.3.total removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.buckets.3.unclassified = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.buckets.3.unclassified = -1':
    'refused Error: overview timeline bucket.unclassified must be an object',
  'overview result | overview: timeline.buckets.3.unclassified = 1.5':
    'refused Error: overview timeline bucket.unclassified must be an object',
  'overview result | overview: timeline.buckets.3.unclassified = "x"':
    'refused Error: overview timeline bucket.unclassified must be an object',
  'overview result | overview: timeline.buckets.3.unclassified = an empty object':
    'refused Error: overview timeline bucket.unclassified has unknown or missing fields',
  'overview result | overview: timeline.buckets.3.unclassified removed':
    'refused Error: overview timeline bucket has unknown or missing fields',
  'overview result | overview: timeline.dimension = null':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: timeline.dimension = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.dimension = -1':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: timeline.dimension = 1.5':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: timeline.dimension = "x"':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: timeline.dimension = an empty object':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: timeline.dimension removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.first = null':
    'refused Error: overview timeline.first must be a strict ISO timestamp',
  'overview result | overview: timeline.first = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.first = -1':
    'refused Error: overview timeline.first must be a strict ISO timestamp',
  'overview result | overview: timeline.first = 1.5':
    'refused Error: overview timeline.first must be a strict ISO timestamp',
  'overview result | overview: timeline.first = "x"':
    'refused Error: overview timeline.first must be a strict ISO timestamp',
  'overview result | overview: timeline.first = an empty object':
    'refused Error: overview timeline.first must be a strict ISO timestamp',
  'overview result | overview: timeline.first removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.grandSessions = null':
    'refused Error: overview timeline.grandSessions must be a non-negative safe integer',
  'overview result | overview: timeline.grandSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.grandSessions = -1':
    'refused Error: overview timeline.grandSessions must be a non-negative safe integer',
  'overview result | overview: timeline.grandSessions = 1.5':
    'refused Error: overview timeline.grandSessions must be a non-negative safe integer',
  'overview result | overview: timeline.grandSessions = "x"':
    'refused Error: overview timeline.grandSessions must be a non-negative safe integer',
  'overview result | overview: timeline.grandSessions = an empty object':
    'refused Error: overview timeline.grandSessions must be a non-negative safe integer',
  'overview result | overview: timeline.grandSessions removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.grandTokens = null':
    'refused Error: overview timeline.grandTokens must be a non-negative safe integer',
  'overview result | overview: timeline.grandTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.grandTokens = -1':
    'refused Error: overview timeline.grandTokens must be a non-negative safe integer',
  'overview result | overview: timeline.grandTokens = 1.5':
    'refused Error: overview timeline.grandTokens must be a non-negative safe integer',
  'overview result | overview: timeline.grandTokens = "x"':
    'refused Error: overview timeline.grandTokens must be a non-negative safe integer',
  'overview result | overview: timeline.grandTokens = an empty object':
    'refused Error: overview timeline.grandTokens must be a non-negative safe integer',
  'overview result | overview: timeline.grandTokens removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.grandTotal = null':
    'refused Error: overview timeline.grandTotal must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.grandTotal = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.grandTotal = -1':
    'refused Error: overview timeline.grandTotal must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.grandTotal = 1.5':
    'refused Error: overview timeline.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | overview: timeline.grandTotal = "x"':
    'refused Error: overview timeline.grandTotal must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.grandTotal = an empty object':
    'refused Error: overview timeline.grandTotal must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.grandTotal removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.granularity = null':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: timeline.granularity = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.granularity = -1':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: timeline.granularity = 1.5':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: timeline.granularity = "x"':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: timeline.granularity = an empty object':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: timeline.granularity removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.last = null':
    'refused Error: overview timeline.last must be a strict ISO timestamp',
  'overview result | overview: timeline.last = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.last = -1':
    'refused Error: overview timeline.last must be a strict ISO timestamp',
  'overview result | overview: timeline.last = 1.5':
    'refused Error: overview timeline.last must be a strict ISO timestamp',
  'overview result | overview: timeline.last = "x"':
    'refused Error: overview timeline.last must be a strict ISO timestamp',
  'overview result | overview: timeline.last = an empty object':
    'refused Error: overview timeline.last must be a strict ISO timestamp',
  'overview result | overview: timeline.last removed': 'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.maxBucketSessions = null':
    'refused Error: overview timeline.maxBucketSessions must be a non-negative safe integer',
  'overview result | overview: timeline.maxBucketSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.maxBucketSessions = -1':
    'refused Error: overview timeline.maxBucketSessions must be a non-negative safe integer',
  'overview result | overview: timeline.maxBucketSessions = 1.5':
    'refused Error: overview timeline.maxBucketSessions must be a non-negative safe integer',
  'overview result | overview: timeline.maxBucketSessions = "x"':
    'refused Error: overview timeline.maxBucketSessions must be a non-negative safe integer',
  'overview result | overview: timeline.maxBucketSessions = an empty object':
    'refused Error: overview timeline.maxBucketSessions must be a non-negative safe integer',
  'overview result | overview: timeline.maxBucketSessions removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.maxBucketTokens = null':
    'refused Error: overview timeline.maxBucketTokens must be a non-negative safe integer',
  'overview result | overview: timeline.maxBucketTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.maxBucketTokens = -1':
    'refused Error: overview timeline.maxBucketTokens must be a non-negative safe integer',
  'overview result | overview: timeline.maxBucketTokens = 1.5':
    'refused Error: overview timeline.maxBucketTokens must be a non-negative safe integer',
  'overview result | overview: timeline.maxBucketTokens = "x"':
    'refused Error: overview timeline.maxBucketTokens must be a non-negative safe integer',
  'overview result | overview: timeline.maxBucketTokens = an empty object':
    'refused Error: overview timeline.maxBucketTokens must be a non-negative safe integer',
  'overview result | overview: timeline.maxBucketTokens removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.maxBucketTotal = null':
    'refused Error: overview timeline.maxBucketTotal must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.maxBucketTotal = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.maxBucketTotal = -1':
    'refused Error: overview timeline.maxBucketTotal must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.maxBucketTotal = 1.5': 'accepted 7825c9e3da869b525ed51898',
  'overview result | overview: timeline.maxBucketTotal = "x"':
    'refused Error: overview timeline.maxBucketTotal must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.maxBucketTotal = an empty object':
    'refused Error: overview timeline.maxBucketTotal must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.maxBucketTotal removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.priceMeasurement = null':
    'refused Error: overview timeline.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.priceMeasurement = -1':
    'refused Error: overview timeline.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.priceMeasurement = 1.5':
    'refused Error: overview timeline.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.priceMeasurement = "x"':
    'refused Error: overview timeline.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.priceMeasurement = an empty object':
    'refused Error: overview timeline.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.priceMeasurement removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.priceMeasurement + unknown key':
    'refused Error: overview timeline.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.priceMeasurement + own __proto__ key':
    'refused Error: overview timeline.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.priceMeasurement.knownCost = null':
    'refused Error: overview timeline.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: timeline.priceMeasurement.knownCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.priceMeasurement.knownCost = -1':
    'refused Error: overview timeline.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: timeline.priceMeasurement.knownCost = 1.5':
    'refused Error: overview timeline.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | overview: timeline.priceMeasurement.knownCost = "x"':
    'refused Error: overview timeline.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: timeline.priceMeasurement.knownCost = an empty object':
    'refused Error: overview timeline.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: timeline.priceMeasurement.knownCost removed':
    'refused Error: overview timeline.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.priceMeasurement.state = null':
    'refused Error: overview timeline.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: timeline.priceMeasurement.state = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.priceMeasurement.state = -1':
    'refused Error: overview timeline.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: timeline.priceMeasurement.state = 1.5':
    'refused Error: overview timeline.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: timeline.priceMeasurement.state = "x"':
    'refused Error: overview timeline.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: timeline.priceMeasurement.state = an empty object':
    'refused Error: overview timeline.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: timeline.priceMeasurement.state removed':
    'refused Error: overview timeline.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.priceMeasurement.unpricedFreshTokens = null':
    'refused Error: overview timeline.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: timeline.priceMeasurement.unpricedFreshTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.priceMeasurement.unpricedFreshTokens = -1':
    'refused Error: overview timeline.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: timeline.priceMeasurement.unpricedFreshTokens = 1.5':
    'refused Error: overview timeline.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: timeline.priceMeasurement.unpricedFreshTokens = "x"':
    'refused Error: overview timeline.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: timeline.priceMeasurement.unpricedFreshTokens = an empty object':
    'refused Error: overview timeline.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: timeline.priceMeasurement.unpricedFreshTokens removed':
    'refused Error: overview timeline.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.rangeTotals = null': 'accepted 829d6a68d2baa46b74fed46d',
  'overview result | overview: timeline.rangeTotals = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals = -1':
    'refused Error: overview timeline.rangeTotals must be an object',
  'overview result | overview: timeline.rangeTotals = 1.5':
    'refused Error: overview timeline.rangeTotals must be an object',
  'overview result | overview: timeline.rangeTotals = "x"':
    'refused Error: overview timeline.rangeTotals must be an object',
  'overview result | overview: timeline.rangeTotals = an empty object':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals + unknown key':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals + own __proto__ key':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.byKey = null':
    'refused Error: overview timeline.rangeTotals.byKey must be an object',
  'overview result | overview: timeline.rangeTotals.byKey = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.byKey = -1':
    'refused Error: overview timeline.rangeTotals.byKey must be an object',
  'overview result | overview: timeline.rangeTotals.byKey = 1.5':
    'refused Error: overview timeline.rangeTotals.byKey must be an object',
  'overview result | overview: timeline.rangeTotals.byKey = "x"':
    'refused Error: overview timeline.rangeTotals.byKey must be an object',
  'overview result | overview: timeline.rangeTotals.byKey = an empty object': 'accepted dcab931f8d31c0b8ce873bac',
  'overview result | overview: timeline.rangeTotals.byKey removed':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.byKey + unknown key':
    'refused Error: overview timeline.rangeTotals contains an unknown series key',
  'overview result | overview: timeline.rangeTotals.byKey + own __proto__ key':
    'refused Error: overview timeline.rangeTotals contains an unknown series key',
  'overview result | overview: timeline.rangeTotals.byKey.gpt-5.4 = null':
    'refused Error: overview timeline.rangeTotals.byKey.gpt-5.4 must be an object',
  'overview result | overview: timeline.rangeTotals.byKey.gpt-5.4 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.byKey.gpt-5.4 = -1':
    'refused Error: overview timeline.rangeTotals.byKey.gpt-5.4 must be an object',
  'overview result | overview: timeline.rangeTotals.byKey.gpt-5.4 = 1.5':
    'refused Error: overview timeline.rangeTotals.byKey.gpt-5.4 must be an object',
  'overview result | overview: timeline.rangeTotals.byKey.gpt-5.4 = "x"':
    'refused Error: overview timeline.rangeTotals.byKey.gpt-5.4 must be an object',
  'overview result | overview: timeline.rangeTotals.byKey.gpt-5.4 = an empty object':
    'refused Error: overview timeline.rangeTotals entry has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.byKey.gpt-5.4 removed': 'accepted 3c30fe27a1bf9867f8d4a724',
  'overview result | overview: timeline.rangeTotals.byKey.gpt-5.4 + unknown key':
    'refused Error: overview timeline.rangeTotals entry has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.byKey.gpt-5.4 + own __proto__ key':
    'refused Error: overview timeline.rangeTotals entry has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.byKey.claude-opus-4-6 = null':
    'refused Error: overview timeline.rangeTotals.byKey.claude-opus-4-6 must be an object',
  'overview result | overview: timeline.rangeTotals.byKey.claude-opus-4-6 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.byKey.claude-opus-4-6 = -1':
    'refused Error: overview timeline.rangeTotals.byKey.claude-opus-4-6 must be an object',
  'overview result | overview: timeline.rangeTotals.byKey.claude-opus-4-6 = 1.5':
    'refused Error: overview timeline.rangeTotals.byKey.claude-opus-4-6 must be an object',
  'overview result | overview: timeline.rangeTotals.byKey.claude-opus-4-6 = "x"':
    'refused Error: overview timeline.rangeTotals.byKey.claude-opus-4-6 must be an object',
  'overview result | overview: timeline.rangeTotals.byKey.claude-opus-4-6 = an empty object':
    'refused Error: overview timeline.rangeTotals entry has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.byKey.claude-opus-4-6 removed': 'accepted 9fe8735e22e21377ba1fbee0',
  'overview result | overview: timeline.rangeTotals.byKey.claude-opus-4-6 + unknown key':
    'refused Error: overview timeline.rangeTotals entry has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.byKey.claude-opus-4-6 + own __proto__ key':
    'refused Error: overview timeline.rangeTotals entry has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.firstDay = null':
    'refused Error: overview timeline.rangeTotals.firstDay must be a YYYY-MM-DD local day',
  'overview result | overview: timeline.rangeTotals.firstDay = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.firstDay = -1':
    'refused Error: overview timeline.rangeTotals.firstDay must be a YYYY-MM-DD local day',
  'overview result | overview: timeline.rangeTotals.firstDay = 1.5':
    'refused Error: overview timeline.rangeTotals.firstDay must be a YYYY-MM-DD local day',
  'overview result | overview: timeline.rangeTotals.firstDay = "x"':
    'refused Error: overview timeline.rangeTotals.firstDay must be a YYYY-MM-DD local day',
  'overview result | overview: timeline.rangeTotals.firstDay = an empty object':
    'refused Error: overview timeline.rangeTotals.firstDay must be a YYYY-MM-DD local day',
  'overview result | overview: timeline.rangeTotals.firstDay removed':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.lastDay = null':
    'refused Error: overview timeline.rangeTotals.lastDay must be a YYYY-MM-DD local day',
  'overview result | overview: timeline.rangeTotals.lastDay = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.lastDay = -1':
    'refused Error: overview timeline.rangeTotals.lastDay must be a YYYY-MM-DD local day',
  'overview result | overview: timeline.rangeTotals.lastDay = 1.5':
    'refused Error: overview timeline.rangeTotals.lastDay must be a YYYY-MM-DD local day',
  'overview result | overview: timeline.rangeTotals.lastDay = "x"':
    'refused Error: overview timeline.rangeTotals.lastDay must be a YYYY-MM-DD local day',
  'overview result | overview: timeline.rangeTotals.lastDay = an empty object':
    'refused Error: overview timeline.rangeTotals.lastDay must be a YYYY-MM-DD local day',
  'overview result | overview: timeline.rangeTotals.lastDay removed':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.priceMeasurement = null':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.rangeTotals.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.priceMeasurement = -1':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.rangeTotals.priceMeasurement = 1.5':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.rangeTotals.priceMeasurement = "x"':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.rangeTotals.priceMeasurement = an empty object':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.priceMeasurement removed':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.priceMeasurement + unknown key':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.priceMeasurement + own __proto__ key':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.knownCost = null':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.knownCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.knownCost = -1':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.knownCost = 1.5':
    'refused Error: overview timeline.rangeTotals.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.knownCost = "x"':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.knownCost = an empty object':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement known cost must be non-negative and finite',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.knownCost removed':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.state = null':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.state = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.state = -1':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.state = 1.5':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.state = "x"':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.state = an empty object':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement state is invalid',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.state removed':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.unpricedFreshTokens = null':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.unpricedFreshTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.unpricedFreshTokens = -1':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.unpricedFreshTokens = 1.5':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.unpricedFreshTokens = "x"':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.unpricedFreshTokens = an empty object':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement unpriced tokens must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.priceMeasurement.unpricedFreshTokens removed':
    'refused Error: overview timeline.rangeTotals.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.sessions = null':
    'refused Error: overview timeline.rangeTotals.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.sessions = -1':
    'refused Error: overview timeline.rangeTotals.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.sessions = 1.5':
    'refused Error: overview timeline.rangeTotals.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.sessions = "x"':
    'refused Error: overview timeline.rangeTotals.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.sessions = an empty object':
    'refused Error: overview timeline.rangeTotals.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.sessions removed':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.tokens = null':
    'refused Error: overview timeline.rangeTotals.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.tokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.tokens = -1':
    'refused Error: overview timeline.rangeTotals.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.tokens = 1.5':
    'refused Error: overview timeline.rangeTotals.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.tokens = "x"':
    'refused Error: overview timeline.rangeTotals.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.tokens = an empty object':
    'refused Error: overview timeline.rangeTotals.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.rangeTotals.tokens removed':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.total = null':
    'refused Error: overview timeline.rangeTotals.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.rangeTotals.total = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.total = -1':
    'refused Error: overview timeline.rangeTotals.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.rangeTotals.total = 1.5':
    'refused Error: overview timeline.rangeTotals.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | overview: timeline.rangeTotals.total = "x"':
    'refused Error: overview timeline.rangeTotals.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.rangeTotals.total = an empty object':
    'refused Error: overview timeline.rangeTotals.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.rangeTotals.total removed':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.unclassified = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.rangeTotals.unclassified = -1':
    'refused Error: overview timeline.rangeTotals.unclassified must be an object',
  'overview result | overview: timeline.rangeTotals.unclassified = 1.5':
    'refused Error: overview timeline.rangeTotals.unclassified must be an object',
  'overview result | overview: timeline.rangeTotals.unclassified = "x"':
    'refused Error: overview timeline.rangeTotals.unclassified must be an object',
  'overview result | overview: timeline.rangeTotals.unclassified = an empty object':
    'refused Error: overview timeline.rangeTotals.unclassified has unknown or missing fields',
  'overview result | overview: timeline.rangeTotals.unclassified removed':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: timeline.series = null':
    'refused Error: overview timeline.series exceeds its presentation bound',
  'overview result | overview: timeline.series = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series = -1':
    'refused Error: overview timeline.series exceeds its presentation bound',
  'overview result | overview: timeline.series = 1.5':
    'refused Error: overview timeline.series exceeds its presentation bound',
  'overview result | overview: timeline.series = "x"':
    'refused Error: overview timeline.series exceeds its presentation bound',
  'overview result | overview: timeline.series = an empty object':
    'refused Error: overview timeline.series exceeds its presentation bound',
  'overview result | overview: timeline.series removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: timeline.series with a leading hole':
    'refused Error: overview timeline.series[0] must be an object',
  'overview result | overview: timeline.series with its first element repeated':
    'refused Error: overview timeline series keys must be unique',
  'overview result | overview: timeline.series.0 = null':
    'refused Error: overview timeline.series[0] must be an object',
  'overview result | overview: timeline.series.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.0 = -1': 'refused Error: overview timeline.series[0] must be an object',
  'overview result | overview: timeline.series.0 = 1.5': 'refused Error: overview timeline.series[0] must be an object',
  'overview result | overview: timeline.series.0 = "x"': 'refused Error: overview timeline.series[0] must be an object',
  'overview result | overview: timeline.series.0 = an empty object':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.0 + unknown key':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.0 + own __proto__ key':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.0.key = null':
    'refused Error: overview timeline series.key must be a string',
  'overview result | overview: timeline.series.0.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.0.key = -1':
    'refused Error: overview timeline series.key must be a string',
  'overview result | overview: timeline.series.0.key = 1.5':
    'refused Error: overview timeline series.key must be a string',
  'overview result | overview: timeline.series.0.key = "x"':
    'refused Error: overview timeline bucket contains an unknown series key',
  'overview result | overview: timeline.series.0.key = an empty object':
    'refused Error: overview timeline series.key must be a string',
  'overview result | overview: timeline.series.0.key removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.0.label = null':
    'refused Error: overview timeline series.label must be a string',
  'overview result | overview: timeline.series.0.label = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.0.label = -1':
    'refused Error: overview timeline series.label must be a string',
  'overview result | overview: timeline.series.0.label = 1.5':
    'refused Error: overview timeline series.label must be a string',
  'overview result | overview: timeline.series.0.label = "x"': 'accepted 44edc13f848b1e97033dac29',
  'overview result | overview: timeline.series.0.label = an empty object':
    'refused Error: overview timeline series.label must be a string',
  'overview result | overview: timeline.series.0.label removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.0.priceMeasurement = null':
    'refused Error: overview timeline series.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.series.0.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.0.priceMeasurement = -1':
    'refused Error: overview timeline series.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.series.0.priceMeasurement = 1.5':
    'refused Error: overview timeline series.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.series.0.priceMeasurement = "x"':
    'refused Error: overview timeline series.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.series.0.priceMeasurement = an empty object':
    'refused Error: overview timeline series.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.series.0.priceMeasurement removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.0.priceMeasurement + unknown key':
    'refused Error: overview timeline series.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.series.0.priceMeasurement + own __proto__ key':
    'refused Error: overview timeline series.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.series.0.sessions = null':
    'refused Error: overview timeline series.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.series.0.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.0.sessions = -1':
    'refused Error: overview timeline series.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.series.0.sessions = 1.5':
    'refused Error: overview timeline series.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.series.0.sessions = "x"':
    'refused Error: overview timeline series.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.series.0.sessions = an empty object':
    'refused Error: overview timeline series.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.series.0.sessions removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.0.tokens = null':
    'refused Error: overview timeline series.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.series.0.tokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.0.tokens = -1':
    'refused Error: overview timeline series.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.series.0.tokens = 1.5':
    'refused Error: overview timeline series.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.series.0.tokens = "x"':
    'refused Error: overview timeline series.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.series.0.tokens = an empty object':
    'refused Error: overview timeline series.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.series.0.tokens removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.0.total = null':
    'refused Error: overview timeline series.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.series.0.total = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.0.total = -1':
    'refused Error: overview timeline series.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.series.0.total = 1.5':
    'refused Error: overview timeline series.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | overview: timeline.series.0.total = "x"':
    'refused Error: overview timeline series.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.series.0.total = an empty object':
    'refused Error: overview timeline series.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.series.0.total removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.1 = null':
    'refused Error: overview timeline.series[1] must be an object',
  'overview result | overview: timeline.series.1 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.1 = -1': 'refused Error: overview timeline.series[1] must be an object',
  'overview result | overview: timeline.series.1 = 1.5': 'refused Error: overview timeline.series[1] must be an object',
  'overview result | overview: timeline.series.1 = "x"': 'refused Error: overview timeline.series[1] must be an object',
  'overview result | overview: timeline.series.1 = an empty object':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.1 + unknown key':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.1 + own __proto__ key':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.1.key = null':
    'refused Error: overview timeline series.key must be a string',
  'overview result | overview: timeline.series.1.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.1.key = -1':
    'refused Error: overview timeline series.key must be a string',
  'overview result | overview: timeline.series.1.key = 1.5':
    'refused Error: overview timeline series.key must be a string',
  'overview result | overview: timeline.series.1.key = "x"':
    'refused Error: overview timeline bucket contains an unknown series key',
  'overview result | overview: timeline.series.1.key = an empty object':
    'refused Error: overview timeline series.key must be a string',
  'overview result | overview: timeline.series.1.key removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.1.label = null':
    'refused Error: overview timeline series.label must be a string',
  'overview result | overview: timeline.series.1.label = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.1.label = -1':
    'refused Error: overview timeline series.label must be a string',
  'overview result | overview: timeline.series.1.label = 1.5':
    'refused Error: overview timeline series.label must be a string',
  'overview result | overview: timeline.series.1.label = "x"': 'accepted 21473f500107e934d6c5654f',
  'overview result | overview: timeline.series.1.label = an empty object':
    'refused Error: overview timeline series.label must be a string',
  'overview result | overview: timeline.series.1.label removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.1.priceMeasurement = null':
    'refused Error: overview timeline series.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.series.1.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.1.priceMeasurement = -1':
    'refused Error: overview timeline series.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.series.1.priceMeasurement = 1.5':
    'refused Error: overview timeline series.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.series.1.priceMeasurement = "x"':
    'refused Error: overview timeline series.priceMeasurement: API price measurement must be an object',
  'overview result | overview: timeline.series.1.priceMeasurement = an empty object':
    'refused Error: overview timeline series.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.series.1.priceMeasurement removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.1.priceMeasurement + unknown key':
    'refused Error: overview timeline series.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.series.1.priceMeasurement + own __proto__ key':
    'refused Error: overview timeline series.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: timeline.series.1.sessions = null':
    'refused Error: overview timeline series.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.series.1.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.1.sessions = -1':
    'refused Error: overview timeline series.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.series.1.sessions = 1.5':
    'refused Error: overview timeline series.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.series.1.sessions = "x"':
    'refused Error: overview timeline series.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.series.1.sessions = an empty object':
    'refused Error: overview timeline series.sessions must be a non-negative safe integer',
  'overview result | overview: timeline.series.1.sessions removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.1.tokens = null':
    'refused Error: overview timeline series.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.series.1.tokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.1.tokens = -1':
    'refused Error: overview timeline series.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.series.1.tokens = 1.5':
    'refused Error: overview timeline series.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.series.1.tokens = "x"':
    'refused Error: overview timeline series.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.series.1.tokens = an empty object':
    'refused Error: overview timeline series.tokens must be a non-negative safe integer',
  'overview result | overview: timeline.series.1.tokens removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.series.1.total = null':
    'refused Error: overview timeline series.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.series.1.total = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.series.1.total = -1':
    'refused Error: overview timeline series.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.series.1.total = 1.5':
    'refused Error: overview timeline series.priceMeasurement.knownCost must match its aggregate cost',
  'overview result | overview: timeline.series.1.total = "x"':
    'refused Error: overview timeline series.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.series.1.total = an empty object':
    'refused Error: overview timeline series.total must be a finite number between 0 and Infinity',
  'overview result | overview: timeline.series.1.total removed':
    'refused Error: overview timeline series has unknown or missing fields',
  'overview result | overview: timeline.unclassified = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: timeline.unclassified = -1':
    'refused Error: overview timeline.unclassified must be an object',
  'overview result | overview: timeline.unclassified = 1.5':
    'refused Error: overview timeline.unclassified must be an object',
  'overview result | overview: timeline.unclassified = "x"':
    'refused Error: overview timeline.unclassified must be an object',
  'overview result | overview: timeline.unclassified = an empty object':
    'refused Error: overview timeline.unclassified has unknown or missing fields',
  'overview result | overview: timeline.unclassified removed':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: view = null': 'refused Error: overview view must be an object',
  'overview result | overview: view = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view = -1': 'refused Error: overview view must be an object',
  'overview result | overview: view = 1.5': 'refused Error: overview view must be an object',
  'overview result | overview: view = "x"': 'refused Error: overview view must be an object',
  'overview result | overview: view = an empty object': 'refused Error: overview view has unknown or missing fields',
  'overview result | overview: view removed': 'refused Error: focused report result has unknown or missing fields',
  'overview result | overview: view + unknown key': 'refused Error: overview view has unknown or missing fields',
  'overview result | overview: view + own __proto__ key': 'refused Error: overview view has unknown or missing fields',
  'overview result | overview: view.advancedSummary = null':
    'refused Error: overview advanced summary is missing for included analyses',
  'overview result | overview: view.advancedSummary = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.advancedSummary = -1': 'refused Error: overview advanced summary must be an object',
  'overview result | overview: view.advancedSummary = 1.5':
    'refused Error: overview advanced summary must be an object',
  'overview result | overview: view.advancedSummary = "x"':
    'refused Error: overview advanced summary must be an object',
  'overview result | overview: view.advancedSummary = an empty object':
    'refused Error: overview advanced summary has unknown or missing fields',
  'overview result | overview: view.advancedSummary removed':
    'refused Error: overview view has unknown or missing fields',
  'overview result | overview: view.advancedSummary + unknown key':
    'refused Error: overview advanced summary has unknown or missing fields',
  'overview result | overview: view.advancedSummary + own __proto__ key':
    'refused Error: overview advanced summary has unknown or missing fields',
  'overview result | overview: view.advancedSummary.hasPunchcard = null':
    'refused Error: overview advanced summary flags must be booleans',
  'overview result | overview: view.advancedSummary.hasPunchcard = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.advancedSummary.hasPunchcard = -1':
    'refused Error: overview advanced summary flags must be booleans',
  'overview result | overview: view.advancedSummary.hasPunchcard = 1.5':
    'refused Error: overview advanced summary flags must be booleans',
  'overview result | overview: view.advancedSummary.hasPunchcard = "x"':
    'refused Error: overview advanced summary flags must be booleans',
  'overview result | overview: view.advancedSummary.hasPunchcard = an empty object':
    'refused Error: overview advanced summary flags must be booleans',
  'overview result | overview: view.advancedSummary.hasPunchcard removed':
    'refused Error: overview advanced summary has unknown or missing fields',
  'overview result | overview: view.advancedSummary.hasSessionShape = null':
    'refused Error: overview advanced summary flags must be booleans',
  'overview result | overview: view.advancedSummary.hasSessionShape = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.advancedSummary.hasSessionShape = -1':
    'refused Error: overview advanced summary flags must be booleans',
  'overview result | overview: view.advancedSummary.hasSessionShape = 1.5':
    'refused Error: overview advanced summary flags must be booleans',
  'overview result | overview: view.advancedSummary.hasSessionShape = "x"':
    'refused Error: overview advanced summary flags must be booleans',
  'overview result | overview: view.advancedSummary.hasSessionShape = an empty object':
    'refused Error: overview advanced summary flags must be booleans',
  'overview result | overview: view.advancedSummary.hasSessionShape removed':
    'refused Error: overview advanced summary has unknown or missing fields',
  'overview result | overview: view.advancedSummary.summary = null':
    'refused Error: overview advanced summary.summary must be a string',
  'overview result | overview: view.advancedSummary.summary = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.advancedSummary.summary = -1':
    'refused Error: overview advanced summary.summary must be a string',
  'overview result | overview: view.advancedSummary.summary = 1.5':
    'refused Error: overview advanced summary.summary must be a string',
  'overview result | overview: view.advancedSummary.summary = "x"': 'accepted 3514c78a5c376653d515974d',
  'overview result | overview: view.advancedSummary.summary = an empty object':
    'refused Error: overview advanced summary.summary must be a string',
  'overview result | overview: view.advancedSummary.summary removed':
    'refused Error: overview advanced summary has unknown or missing fields',
  'overview result | overview: view.executive = null': 'refused Error: overview executive must be an object',
  'overview result | overview: view.executive = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.executive = -1': 'refused Error: overview executive must be an object',
  'overview result | overview: view.executive = 1.5': 'refused Error: overview executive must be an object',
  'overview result | overview: view.executive = "x"': 'refused Error: overview executive must be an object',
  'overview result | overview: view.executive = an empty object':
    'refused Error: overview executive has unknown or missing fields',
  'overview result | overview: view.executive removed': 'refused Error: overview view has unknown or missing fields',
  'overview result | overview: view.executive + unknown key':
    'refused Error: overview executive has unknown or missing fields',
  'overview result | overview: view.executive + own __proto__ key':
    'refused Error: overview executive has unknown or missing fields',
  'overview result | overview: view.executive.harnesses = null':
    'refused Error: overview executive.harnesses must be an array of at most 5 groups',
  'overview result | overview: view.executive.harnesses = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.executive.harnesses = -1':
    'refused Error: overview executive.harnesses must be an array of at most 5 groups',
  'overview result | overview: view.executive.harnesses = 1.5':
    'refused Error: overview executive.harnesses must be an array of at most 5 groups',
  'overview result | overview: view.executive.harnesses = "x"':
    'refused Error: overview executive.harnesses must be an array of at most 5 groups',
  'overview result | overview: view.executive.harnesses = an empty object':
    'refused Error: overview executive.harnesses must be an array of at most 5 groups',
  'overview result | overview: view.executive.harnesses removed':
    'refused Error: overview executive has unknown or missing fields',
  'overview result | overview: view.executive.harnesses with a leading hole':
    'refused Error: overview executive.harnesses[0] must be an object',
  'overview result | overview: view.executive.harnesses with its first element repeated':
    'refused Error: overview executive.harnesses keys must be non-empty, trimmed, and unique',
  'overview result | overview: view.executive.harnesses.0 = null':
    'refused Error: overview executive.harnesses[0] must be an object',
  'overview result | overview: view.executive.harnesses.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.executive.harnesses.0 = -1':
    'refused Error: overview executive.harnesses[0] must be an object',
  'overview result | overview: view.executive.harnesses.0 = 1.5':
    'refused Error: overview executive.harnesses[0] must be an object',
  'overview result | overview: view.executive.harnesses.0 = "x"':
    'refused Error: overview executive.harnesses[0] must be an object',
  'overview result | overview: view.executive.harnesses.0 = an empty object':
    'refused Error: overview executive.harnesses[0] has unknown or missing fields',
  'overview result | overview: view.executive.harnesses.0 + unknown key':
    'refused Error: overview executive.harnesses[0] has unknown or missing fields',
  'overview result | overview: view.executive.harnesses.0 + own __proto__ key':
    'refused Error: overview executive.harnesses[0] has unknown or missing fields',
  'overview result | overview: view.executive.harnesses.1 = null':
    'refused Error: overview executive.harnesses[1] must be an object',
  'overview result | overview: view.executive.harnesses.1 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.executive.harnesses.1 = -1':
    'refused Error: overview executive.harnesses[1] must be an object',
  'overview result | overview: view.executive.harnesses.1 = 1.5':
    'refused Error: overview executive.harnesses[1] must be an object',
  'overview result | overview: view.executive.harnesses.1 = "x"':
    'refused Error: overview executive.harnesses[1] must be an object',
  'overview result | overview: view.executive.harnesses.1 = an empty object':
    'refused Error: overview executive.harnesses[1] has unknown or missing fields',
  'overview result | overview: view.executive.harnesses.1 + unknown key':
    'refused Error: overview executive.harnesses[1] has unknown or missing fields',
  'overview result | overview: view.executive.harnesses.1 + own __proto__ key':
    'refused Error: overview executive.harnesses[1] has unknown or missing fields',
  'overview result | overview: view.executive.models = null':
    'refused Error: overview executive.models must be an array of at most 5 groups',
  'overview result | overview: view.executive.models = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.executive.models = -1':
    'refused Error: overview executive.models must be an array of at most 5 groups',
  'overview result | overview: view.executive.models = 1.5':
    'refused Error: overview executive.models must be an array of at most 5 groups',
  'overview result | overview: view.executive.models = "x"':
    'refused Error: overview executive.models must be an array of at most 5 groups',
  'overview result | overview: view.executive.models = an empty object':
    'refused Error: overview executive.models must be an array of at most 5 groups',
  'overview result | overview: view.executive.models removed':
    'refused Error: overview executive has unknown or missing fields',
  'overview result | overview: view.executive.models with a leading hole':
    'refused Error: overview executive.models[0] must be an object',
  'overview result | overview: view.executive.models with its first element repeated':
    'refused Error: overview executive.models keys must be non-empty, trimmed, and unique',
  'overview result | overview: view.executive.models.0 = null':
    'refused Error: overview executive.models[0] must be an object',
  'overview result | overview: view.executive.models.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.executive.models.0 = -1':
    'refused Error: overview executive.models[0] must be an object',
  'overview result | overview: view.executive.models.0 = 1.5':
    'refused Error: overview executive.models[0] must be an object',
  'overview result | overview: view.executive.models.0 = "x"':
    'refused Error: overview executive.models[0] must be an object',
  'overview result | overview: view.executive.models.0 = an empty object':
    'refused Error: overview executive.models[0] has unknown or missing fields',
  'overview result | overview: view.executive.models.0 + unknown key':
    'refused Error: overview executive.models[0] has unknown or missing fields',
  'overview result | overview: view.executive.models.0 + own __proto__ key':
    'refused Error: overview executive.models[0] has unknown or missing fields',
  'overview result | overview: view.executive.models.1 = null':
    'refused Error: overview executive.models[1] must be an object',
  'overview result | overview: view.executive.models.1 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.executive.models.1 = -1':
    'refused Error: overview executive.models[1] must be an object',
  'overview result | overview: view.executive.models.1 = 1.5':
    'refused Error: overview executive.models[1] must be an object',
  'overview result | overview: view.executive.models.1 = "x"':
    'refused Error: overview executive.models[1] must be an object',
  'overview result | overview: view.executive.models.1 = an empty object':
    'refused Error: overview executive.models[1] has unknown or missing fields',
  'overview result | overview: view.executive.models.1 + unknown key':
    'refused Error: overview executive.models[1] has unknown or missing fields',
  'overview result | overview: view.executive.models.1 + own __proto__ key':
    'refused Error: overview executive.models[1] has unknown or missing fields',
  'overview result | overview: view.heatmap = null': 'accepted 1e44d1b7d843c02f42cfffc8',
  'overview result | overview: view.heatmap = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.heatmap = -1': 'refused Error: overview heatmap must be an object',
  'overview result | overview: view.heatmap = 1.5': 'refused Error: overview heatmap must be an object',
  'overview result | overview: view.heatmap = "x"': 'refused Error: overview heatmap must be an object',
  'overview result | overview: view.heatmap = an empty object':
    'refused Error: overview heatmap has unknown or missing fields',
  'overview result | overview: view.heatmap removed': 'refused Error: overview view has unknown or missing fields',
  'overview result | overview: view.heatmap + unknown key':
    'refused Error: overview heatmap has unknown or missing fields',
  'overview result | overview: view.heatmap + own __proto__ key':
    'refused Error: overview heatmap has unknown or missing fields',
  'overview result | overview: view.heatmap.monthLabels = null':
    'refused Error: overview heatmap.monthLabels must be a bounded string array',
  'overview result | overview: view.heatmap.monthLabels = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.heatmap.monthLabels = -1':
    'refused Error: overview heatmap.monthLabels must be a bounded string array',
  'overview result | overview: view.heatmap.monthLabels = 1.5':
    'refused Error: overview heatmap.monthLabels must be a bounded string array',
  'overview result | overview: view.heatmap.monthLabels = "x"':
    'refused Error: overview heatmap.monthLabels must be a bounded string array',
  'overview result | overview: view.heatmap.monthLabels = an empty object':
    'refused Error: overview heatmap.monthLabels must be a bounded string array',
  'overview result | overview: view.heatmap.monthLabels removed':
    'refused Error: overview heatmap has unknown or missing fields',
  'overview result | overview: view.heatmap.monthLabels with a leading hole':
    'refused Error: overview heatmap weeks exceed their presentation bound',
  'overview result | overview: view.heatmap.monthLabels with its first element repeated':
    'refused Error: overview heatmap weeks exceed their presentation bound',
  'overview result | overview: view.heatmap.monthLabels.0 = null':
    'refused Error: overview heatmap.monthLabels must be a bounded string array',
  'overview result | overview: view.heatmap.monthLabels.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.heatmap.monthLabels.0 = -1':
    'refused Error: overview heatmap.monthLabels must be a bounded string array',
  'overview result | overview: view.heatmap.monthLabels.0 = 1.5':
    'refused Error: overview heatmap.monthLabels must be a bounded string array',
  'overview result | overview: view.heatmap.monthLabels.0 = "x"': 'accepted 507d4afb41ca2f1bbfc39682',
  'overview result | overview: view.heatmap.monthLabels.0 = an empty object':
    'refused Error: overview heatmap.monthLabels must be a bounded string array',
  'overview result | overview: view.heatmap.todayKey = null':
    'refused Error: overview heatmap.todayKey must be a string',
  'overview result | overview: view.heatmap.todayKey = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.heatmap.todayKey = -1': 'refused Error: overview heatmap.todayKey must be a string',
  'overview result | overview: view.heatmap.todayKey = 1.5':
    'refused Error: overview heatmap.todayKey must be a string',
  'overview result | overview: view.heatmap.todayKey = "x"': 'accepted 083b94647eed0da3fc652a00',
  'overview result | overview: view.heatmap.todayKey = an empty object':
    'refused Error: overview heatmap.todayKey must be a string',
  'overview result | overview: view.heatmap.todayKey removed':
    'refused Error: overview heatmap has unknown or missing fields',
  'overview result | overview: view.heatmap.weeks = null':
    'refused Error: overview heatmap weeks exceed their presentation bound',
  'overview result | overview: view.heatmap.weeks = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.heatmap.weeks = -1':
    'refused Error: overview heatmap weeks exceed their presentation bound',
  'overview result | overview: view.heatmap.weeks = 1.5':
    'refused Error: overview heatmap weeks exceed their presentation bound',
  'overview result | overview: view.heatmap.weeks = "x"':
    'refused Error: overview heatmap weeks exceed their presentation bound',
  'overview result | overview: view.heatmap.weeks = an empty object':
    'refused Error: overview heatmap weeks exceed their presentation bound',
  'overview result | overview: view.heatmap.weeks removed':
    'refused Error: overview heatmap has unknown or missing fields',
  'overview result | overview: view.heatmap.weeks with a leading hole':
    'refused Error: overview heatmap weeks exceed their presentation bound',
  'overview result | overview: view.heatmap.weeks with its first element repeated':
    'refused Error: overview heatmap weeks exceed their presentation bound',
  'overview result | overview: view.heatmap.weeks.0 = null':
    'refused Error: overview heatmap.weeks[0] must be an object',
  'overview result | overview: view.heatmap.weeks.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.heatmap.weeks.0 = -1': 'refused Error: overview heatmap.weeks[0] must be an object',
  'overview result | overview: view.heatmap.weeks.0 = 1.5':
    'refused Error: overview heatmap.weeks[0] must be an object',
  'overview result | overview: view.heatmap.weeks.0 = "x"':
    'refused Error: overview heatmap.weeks[0] must be an object',
  'overview result | overview: view.heatmap.weeks.0 = an empty object':
    'refused Error: overview heatmap week has unknown or missing fields',
  'overview result | overview: view.heatmap.weeks.0 + unknown key':
    'refused Error: overview heatmap week has unknown or missing fields',
  'overview result | overview: view.heatmap.weeks.0 + own __proto__ key':
    'refused Error: overview heatmap week has unknown or missing fields',
  'overview result | overview: view.previousSummary = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.previousSummary = -1': 'refused Error: overview previous summary must be an object',
  'overview result | overview: view.previousSummary = 1.5':
    'refused Error: overview previous summary must be an object',
  'overview result | overview: view.previousSummary = "x"':
    'refused Error: overview previous summary must be an object',
  'overview result | overview: view.previousSummary = an empty object':
    'refused Error: overview previous summary has unknown or missing fields',
  'overview result | overview: view.previousSummary removed':
    'refused Error: overview view has unknown or missing fields',
  'overview result | overview: view.punchcard = null':
    'refused Error: overview advanced summary flags do not match the included analyses',
  'overview result | overview: view.punchcard = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.punchcard = -1': 'refused Error: overview punchcard must be an object',
  'overview result | overview: view.punchcard = 1.5': 'refused Error: overview punchcard must be an object',
  'overview result | overview: view.punchcard = "x"': 'refused Error: overview punchcard must be an object',
  'overview result | overview: view.punchcard = an empty object':
    'refused Error: overview punchcard has unknown or missing fields',
  'overview result | overview: view.punchcard removed': 'refused Error: overview view has unknown or missing fields',
  'overview result | overview: view.punchcard + unknown key':
    'refused Error: overview punchcard has unknown or missing fields',
  'overview result | overview: view.punchcard + own __proto__ key':
    'refused Error: overview punchcard has unknown or missing fields',
  'overview result | overview: view.punchcard.cells = null':
    'refused Error: overview punchcard must contain seven days',
  'overview result | overview: view.punchcard.cells = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.punchcard.cells = -1': 'refused Error: overview punchcard must contain seven days',
  'overview result | overview: view.punchcard.cells = 1.5': 'refused Error: overview punchcard must contain seven days',
  'overview result | overview: view.punchcard.cells = "x"': 'refused Error: overview punchcard must contain seven days',
  'overview result | overview: view.punchcard.cells = an empty object':
    'refused Error: overview punchcard must contain seven days',
  'overview result | overview: view.punchcard.cells removed':
    'refused Error: overview punchcard has unknown or missing fields',
  'overview result | overview: view.punchcard.cells with a leading hole':
    'refused Error: overview punchcard must contain seven days',
  'overview result | overview: view.punchcard.cells with its first element repeated':
    'refused Error: overview punchcard must contain seven days',
  'overview result | overview: view.punchcard.cells.0 = null':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.punchcard.cells.0 = -1':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.0 = 1.5':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.0 = "x"':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.0 = an empty object':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.0 with a leading hole':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.0 with its first element repeated':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.6 = null':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.6 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.punchcard.cells.6 = -1':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.6 = 1.5':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.6 = "x"':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.6 = an empty object':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.6 with a leading hole':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.cells.6 with its first element repeated':
    'refused Error: overview punchcard days must contain 24 hours',
  'overview result | overview: view.punchcard.maxSessions = null':
    'refused Error: overview punchcard.maxSessions must be a non-negative safe integer',
  'overview result | overview: view.punchcard.maxSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.punchcard.maxSessions = -1':
    'refused Error: overview punchcard.maxSessions must be a non-negative safe integer',
  'overview result | overview: view.punchcard.maxSessions = 1.5':
    'refused Error: overview punchcard.maxSessions must be a non-negative safe integer',
  'overview result | overview: view.punchcard.maxSessions = "x"':
    'refused Error: overview punchcard.maxSessions must be a non-negative safe integer',
  'overview result | overview: view.punchcard.maxSessions = an empty object':
    'refused Error: overview punchcard.maxSessions must be a non-negative safe integer',
  'overview result | overview: view.punchcard.maxSessions removed':
    'refused Error: overview punchcard has unknown or missing fields',
  'overview result | overview: view.records = null': 'accepted 6420ff379693711654cb962e',
  'overview result | overview: view.records = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records = -1': 'refused Error: overview records must be an object',
  'overview result | overview: view.records = 1.5': 'refused Error: overview records must be an object',
  'overview result | overview: view.records = "x"': 'refused Error: overview records must be an object',
  'overview result | overview: view.records = an empty object':
    'refused Error: overview records has unknown or missing fields',
  'overview result | overview: view.records removed': 'refused Error: overview view has unknown or missing fields',
  'overview result | overview: view.records + unknown key':
    'refused Error: overview records has unknown or missing fields',
  'overview result | overview: view.records + own __proto__ key':
    'refused Error: overview records has unknown or missing fields',
  'overview result | overview: view.records.busiest = null': 'accepted 727139e0023c1c3608d8e4ae',
  'overview result | overview: view.records.busiest = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.busiest = -1': 'refused Error: overview records.busiest must be an object',
  'overview result | overview: view.records.busiest = 1.5': 'refused Error: overview records.busiest must be an object',
  'overview result | overview: view.records.busiest = "x"': 'refused Error: overview records.busiest must be an object',
  'overview result | overview: view.records.busiest = an empty object':
    'refused Error: overview records.busiest has unknown or missing fields',
  'overview result | overview: view.records.busiest removed':
    'refused Error: overview records has unknown or missing fields',
  'overview result | overview: view.records.busiest + unknown key':
    'refused Error: overview records.busiest has unknown or missing fields',
  'overview result | overview: view.records.busiest + own __proto__ key':
    'refused Error: overview records.busiest has unknown or missing fields',
  'overview result | overview: view.records.busiest.cost = null':
    'refused Error: overview records.busiest.cost must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.busiest.cost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.busiest.cost = -1':
    'refused Error: overview records.busiest.cost must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.busiest.cost = 1.5': 'accepted 2cc754bbc1b133264a1791d2',
  'overview result | overview: view.records.busiest.cost = "x"':
    'refused Error: overview records.busiest.cost must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.busiest.cost = an empty object':
    'refused Error: overview records.busiest.cost must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.busiest.cost removed':
    'refused Error: overview records.busiest has unknown or missing fields',
  'overview result | overview: view.records.busiest.date = null':
    'refused Error: overview records.busiest.date must be a strict ISO timestamp',
  'overview result | overview: view.records.busiest.date = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.busiest.date = -1':
    'refused Error: overview records.busiest.date must be a strict ISO timestamp',
  'overview result | overview: view.records.busiest.date = 1.5':
    'refused Error: overview records.busiest.date must be a strict ISO timestamp',
  'overview result | overview: view.records.busiest.date = "x"':
    'refused Error: overview records.busiest.date must be a strict ISO timestamp',
  'overview result | overview: view.records.busiest.date = an empty object':
    'refused Error: overview records.busiest.date must be a strict ISO timestamp',
  'overview result | overview: view.records.busiest.date removed':
    'refused Error: overview records.busiest has unknown or missing fields',
  'overview result | overview: view.records.busiest.sessions = null':
    'refused Error: overview records.busiest.sessions must be a positive safe integer',
  'overview result | overview: view.records.busiest.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.busiest.sessions = -1':
    'refused Error: overview records.busiest.sessions must be a positive safe integer',
  'overview result | overview: view.records.busiest.sessions = 1.5':
    'refused Error: overview records.busiest.sessions must be a positive safe integer',
  'overview result | overview: view.records.busiest.sessions = "x"':
    'refused Error: overview records.busiest.sessions must be a positive safe integer',
  'overview result | overview: view.records.busiest.sessions = an empty object':
    'refused Error: overview records.busiest.sessions must be a positive safe integer',
  'overview result | overview: view.records.busiest.sessions removed':
    'refused Error: overview records.busiest has unknown or missing fields',
  'overview result | overview: view.records.longest = null': 'accepted 342c599317af9abfbd1b5f73',
  'overview result | overview: view.records.longest = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.longest = -1': 'refused Error: overview records.longest must be an object',
  'overview result | overview: view.records.longest = 1.5': 'refused Error: overview records.longest must be an object',
  'overview result | overview: view.records.longest = "x"': 'refused Error: overview records.longest must be an object',
  'overview result | overview: view.records.longest = an empty object':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.longest removed':
    'refused Error: overview records has unknown or missing fields',
  'overview result | overview: view.records.longest + unknown key':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.longest + own __proto__ key':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.longest.costApprox = null':
    'refused Error: overview records.longest.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.longest.costApprox = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.longest.costApprox = -1':
    'refused Error: overview records.longest.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.longest.costApprox = 1.5': 'accepted 633666061c1cc86b256cdeb5',
  'overview result | overview: view.records.longest.costApprox = "x"':
    'refused Error: overview records.longest.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.longest.costApprox = an empty object':
    'refused Error: overview records.longest.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.longest.costApprox removed':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.longest.costKnown = null':
    'refused Error: overview records.longest.costKnown must be a boolean',
  'overview result | overview: view.records.longest.costKnown = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.longest.costKnown = -1':
    'refused Error: overview records.longest.costKnown must be a boolean',
  'overview result | overview: view.records.longest.costKnown = 1.5':
    'refused Error: overview records.longest.costKnown must be a boolean',
  'overview result | overview: view.records.longest.costKnown = "x"':
    'refused Error: overview records.longest.costKnown must be a boolean',
  'overview result | overview: view.records.longest.costKnown = an empty object':
    'refused Error: overview records.longest.costKnown must be a boolean',
  'overview result | overview: view.records.longest.costKnown removed':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.longest.durationMs = null': 'accepted e43a626065e4eef87b97d2b8',
  'overview result | overview: view.records.longest.durationMs = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.longest.durationMs = -1':
    'refused Error: overview records.longest.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.longest.durationMs = 1.5': 'accepted 42d964d122ea3f1dcf4fc607',
  'overview result | overview: view.records.longest.durationMs = "x"':
    'refused Error: overview records.longest.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.longest.durationMs = an empty object':
    'refused Error: overview records.longest.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.longest.durationMs removed':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.longest.harness = null':
    'refused Error: overview records.longest.harness must be a string',
  'overview result | overview: view.records.longest.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.longest.harness = -1':
    'refused Error: overview records.longest.harness must be a string',
  'overview result | overview: view.records.longest.harness = 1.5':
    'refused Error: overview records.longest.harness must be a string',
  'overview result | overview: view.records.longest.harness = "x"': 'accepted 47019ff403276882767d718b',
  'overview result | overview: view.records.longest.harness = an empty object':
    'refused Error: overview records.longest.harness must be a string',
  'overview result | overview: view.records.longest.harness removed':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.longest.kind = null':
    'refused Error: overview records.longest.kind is invalid',
  'overview result | overview: view.records.longest.kind = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.longest.kind = -1':
    'refused Error: overview records.longest.kind is invalid',
  'overview result | overview: view.records.longest.kind = 1.5':
    'refused Error: overview records.longest.kind is invalid',
  'overview result | overview: view.records.longest.kind = "x"':
    'refused Error: overview records.longest.kind is invalid',
  'overview result | overview: view.records.longest.kind = an empty object':
    'refused Error: overview records.longest.kind is invalid',
  'overview result | overview: view.records.longest.kind removed':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.longest.label = null':
    'refused Error: overview records.longest.label must be a string',
  'overview result | overview: view.records.longest.label = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.longest.label = -1':
    'refused Error: overview records.longest.label must be a string',
  'overview result | overview: view.records.longest.label = 1.5':
    'refused Error: overview records.longest.label must be a string',
  'overview result | overview: view.records.longest.label = "x"': 'accepted 67084766005ec39d86a357b5',
  'overview result | overview: view.records.longest.label = an empty object':
    'refused Error: overview records.longest.label must be a string',
  'overview result | overview: view.records.longest.label removed':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.longest.row = null':
    'refused SessionQueryValidationError: overview records.longest.row must be an object',
  'overview result | overview: view.records.longest.row = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.longest.row = -1':
    'refused SessionQueryValidationError: overview records.longest.row must be an object',
  'overview result | overview: view.records.longest.row = 1.5':
    'refused SessionQueryValidationError: overview records.longest.row must be an object',
  'overview result | overview: view.records.longest.row = "x"':
    'refused SessionQueryValidationError: overview records.longest.row must be an object',
  'overview result | overview: view.records.longest.row = an empty object':
    'refused SessionQueryValidationError: overview records.longest.row contains an invalid serialized usage row',
  'overview result | overview: view.records.longest.row removed':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.longest.row + unknown key':
    'refused SessionQueryValidationError: overview records.longest.row contains an invalid serialized usage row',
  'overview result | overview: view.records.longest.row + own __proto__ key':
    'refused SessionQueryValidationError: overview records.longest.row contains an invalid serialized usage row',
  'overview result | overview: view.records.longest.sessionCount = null':
    'refused Error: overview records.longest.sessionCount must be a positive safe integer',
  'overview result | overview: view.records.longest.sessionCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.longest.sessionCount = -1':
    'refused Error: overview records.longest.sessionCount must be a positive safe integer',
  'overview result | overview: view.records.longest.sessionCount = 1.5':
    'refused Error: overview records.longest.sessionCount must be a positive safe integer',
  'overview result | overview: view.records.longest.sessionCount = "x"':
    'refused Error: overview records.longest.sessionCount must be a positive safe integer',
  'overview result | overview: view.records.longest.sessionCount = an empty object':
    'refused Error: overview records.longest.sessionCount must be a positive safe integer',
  'overview result | overview: view.records.longest.sessionCount removed':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.streak = null':
    'refused Error: overview records.streak must be a non-negative safe integer',
  'overview result | overview: view.records.streak = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.streak = -1':
    'refused Error: overview records.streak must be a non-negative safe integer',
  'overview result | overview: view.records.streak = 1.5':
    'refused Error: overview records.streak must be a non-negative safe integer',
  'overview result | overview: view.records.streak = "x"':
    'refused Error: overview records.streak must be a non-negative safe integer',
  'overview result | overview: view.records.streak = an empty object':
    'refused Error: overview records.streak must be a non-negative safe integer',
  'overview result | overview: view.records.streak removed':
    'refused Error: overview records has unknown or missing fields',
  'overview result | overview: view.records.streakEnd = null': 'accepted f6d9fb3858c055035894aa72',
  'overview result | overview: view.records.streakEnd = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.streakEnd = -1':
    'refused Error: overview records.streakEnd must be a strict ISO timestamp',
  'overview result | overview: view.records.streakEnd = 1.5':
    'refused Error: overview records.streakEnd must be a strict ISO timestamp',
  'overview result | overview: view.records.streakEnd = "x"':
    'refused Error: overview records.streakEnd must be a strict ISO timestamp',
  'overview result | overview: view.records.streakEnd = an empty object':
    'refused Error: overview records.streakEnd must be a strict ISO timestamp',
  'overview result | overview: view.records.streakEnd removed':
    'refused Error: overview records has unknown or missing fields',
  'overview result | overview: view.records.topCost = null': 'accepted 99eaeba09dbab2cde6f2a33e',
  'overview result | overview: view.records.topCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.topCost = -1': 'refused Error: overview records.topCost must be an object',
  'overview result | overview: view.records.topCost = 1.5': 'refused Error: overview records.topCost must be an object',
  'overview result | overview: view.records.topCost = "x"': 'refused Error: overview records.topCost must be an object',
  'overview result | overview: view.records.topCost = an empty object':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.records.topCost removed':
    'refused Error: overview records has unknown or missing fields',
  'overview result | overview: view.records.topCost + unknown key':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.records.topCost + own __proto__ key':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.records.topCost.costApprox = null':
    'refused Error: overview records.topCost.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.topCost.costApprox = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.topCost.costApprox = -1':
    'refused Error: overview records.topCost.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.topCost.costApprox = 1.5': 'accepted 42585eafbc6fb892d01910c0',
  'overview result | overview: view.records.topCost.costApprox = "x"':
    'refused Error: overview records.topCost.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.topCost.costApprox = an empty object':
    'refused Error: overview records.topCost.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.topCost.costApprox removed':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.records.topCost.costKnown = null':
    'refused Error: overview records.topCost.costKnown must be a boolean',
  'overview result | overview: view.records.topCost.costKnown = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.topCost.costKnown = -1':
    'refused Error: overview records.topCost.costKnown must be a boolean',
  'overview result | overview: view.records.topCost.costKnown = 1.5':
    'refused Error: overview records.topCost.costKnown must be a boolean',
  'overview result | overview: view.records.topCost.costKnown = "x"':
    'refused Error: overview records.topCost.costKnown must be a boolean',
  'overview result | overview: view.records.topCost.costKnown = an empty object':
    'refused Error: overview records.topCost.costKnown must be a boolean',
  'overview result | overview: view.records.topCost.costKnown removed':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.records.topCost.durationMs = null': 'accepted 3613b701dc60a9cef4a39a46',
  'overview result | overview: view.records.topCost.durationMs = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.topCost.durationMs = -1':
    'refused Error: overview records.topCost.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.topCost.durationMs = 1.5': 'accepted 49105021ef06995eb67b6ee6',
  'overview result | overview: view.records.topCost.durationMs = "x"':
    'refused Error: overview records.topCost.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.topCost.durationMs = an empty object':
    'refused Error: overview records.topCost.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.records.topCost.durationMs removed':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.records.topCost.harness = null':
    'refused Error: overview records.topCost.harness must be a string',
  'overview result | overview: view.records.topCost.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.topCost.harness = -1':
    'refused Error: overview records.topCost.harness must be a string',
  'overview result | overview: view.records.topCost.harness = 1.5':
    'refused Error: overview records.topCost.harness must be a string',
  'overview result | overview: view.records.topCost.harness = "x"': 'accepted b701a8ca6133dffce95261d9',
  'overview result | overview: view.records.topCost.harness = an empty object':
    'refused Error: overview records.topCost.harness must be a string',
  'overview result | overview: view.records.topCost.harness removed':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.records.topCost.kind = null':
    'refused Error: overview records.topCost.kind is invalid',
  'overview result | overview: view.records.topCost.kind = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.topCost.kind = -1':
    'refused Error: overview records.topCost.kind is invalid',
  'overview result | overview: view.records.topCost.kind = 1.5':
    'refused Error: overview records.topCost.kind is invalid',
  'overview result | overview: view.records.topCost.kind = "x"':
    'refused Error: overview records.topCost.kind is invalid',
  'overview result | overview: view.records.topCost.kind = an empty object':
    'refused Error: overview records.topCost.kind is invalid',
  'overview result | overview: view.records.topCost.kind removed':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.records.topCost.label = null':
    'refused Error: overview records.topCost.label must be a string',
  'overview result | overview: view.records.topCost.label = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.topCost.label = -1':
    'refused Error: overview records.topCost.label must be a string',
  'overview result | overview: view.records.topCost.label = 1.5':
    'refused Error: overview records.topCost.label must be a string',
  'overview result | overview: view.records.topCost.label = "x"': 'accepted 5e7eaaebe4adde1ba0333137',
  'overview result | overview: view.records.topCost.label = an empty object':
    'refused Error: overview records.topCost.label must be a string',
  'overview result | overview: view.records.topCost.label removed':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.records.topCost.row = null':
    'refused SessionQueryValidationError: overview records.topCost.row must be an object',
  'overview result | overview: view.records.topCost.row = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.topCost.row = -1':
    'refused SessionQueryValidationError: overview records.topCost.row must be an object',
  'overview result | overview: view.records.topCost.row = 1.5':
    'refused SessionQueryValidationError: overview records.topCost.row must be an object',
  'overview result | overview: view.records.topCost.row = "x"':
    'refused SessionQueryValidationError: overview records.topCost.row must be an object',
  'overview result | overview: view.records.topCost.row = an empty object':
    'refused SessionQueryValidationError: overview records.topCost.row contains an invalid serialized usage row',
  'overview result | overview: view.records.topCost.row removed':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.records.topCost.row + unknown key':
    'refused SessionQueryValidationError: overview records.topCost.row contains an invalid serialized usage row',
  'overview result | overview: view.records.topCost.row + own __proto__ key':
    'refused SessionQueryValidationError: overview records.topCost.row contains an invalid serialized usage row',
  'overview result | overview: view.records.topCost.sessionCount = null':
    'refused Error: overview records.topCost.sessionCount must be a positive safe integer',
  'overview result | overview: view.records.topCost.sessionCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.topCost.sessionCount = -1':
    'refused Error: overview records.topCost.sessionCount must be a positive safe integer',
  'overview result | overview: view.records.topCost.sessionCount = 1.5':
    'refused Error: overview records.topCost.sessionCount must be a positive safe integer',
  'overview result | overview: view.records.topCost.sessionCount = "x"':
    'refused Error: overview records.topCost.sessionCount must be a positive safe integer',
  'overview result | overview: view.records.topCost.sessionCount = an empty object':
    'refused Error: overview records.topCost.sessionCount must be a positive safe integer',
  'overview result | overview: view.records.topCost.sessionCount removed':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.sessionShape = null':
    'refused Error: overview advanced summary flags do not match the included analyses',
  'overview result | overview: view.sessionShape = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape = -1': 'refused Error: overview session shape must be an object',
  'overview result | overview: view.sessionShape = 1.5': 'refused Error: overview session shape must be an object',
  'overview result | overview: view.sessionShape = "x"': 'refused Error: overview session shape must be an object',
  'overview result | overview: view.sessionShape = an empty object':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape removed': 'refused Error: overview view has unknown or missing fields',
  'overview result | overview: view.sessionShape + unknown key':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape + own __proto__ key':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape.harnessSummaries = null':
    'refused Error: overview session shape harness summaries exceed their presentation bound',
  'overview result | overview: view.sessionShape.harnessSummaries = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.harnessSummaries = -1':
    'refused Error: overview session shape harness summaries exceed their presentation bound',
  'overview result | overview: view.sessionShape.harnessSummaries = 1.5':
    'refused Error: overview session shape harness summaries exceed their presentation bound',
  'overview result | overview: view.sessionShape.harnessSummaries = "x"':
    'refused Error: overview session shape harness summaries exceed their presentation bound',
  'overview result | overview: view.sessionShape.harnessSummaries = an empty object':
    'refused Error: overview session shape harness summaries exceed their presentation bound',
  'overview result | overview: view.sessionShape.harnessSummaries removed':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape.harnessSummaries with a leading hole':
    'refused Error: overview session shape harness summary must be an object',
  'overview result | overview: view.sessionShape.harnessSummaries with its first element repeated':
    'accepted f6e3e9699894ce13a1d4412d',
  'overview result | overview: view.sessionShape.harnessSummaries.0 = null':
    'refused Error: overview session shape harness summary must be an object',
  'overview result | overview: view.sessionShape.harnessSummaries.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.harnessSummaries.0 = -1':
    'refused Error: overview session shape harness summary must be an object',
  'overview result | overview: view.sessionShape.harnessSummaries.0 = 1.5':
    'refused Error: overview session shape harness summary must be an object',
  'overview result | overview: view.sessionShape.harnessSummaries.0 = "x"':
    'refused Error: overview session shape harness summary must be an object',
  'overview result | overview: view.sessionShape.harnessSummaries.0 = an empty object':
    'refused Error: overview session shape harness summary has unknown or missing fields',
  'overview result | overview: view.sessionShape.harnessSummaries.0 + unknown key':
    'refused Error: overview session shape harness summary has unknown or missing fields',
  'overview result | overview: view.sessionShape.harnessSummaries.0 + own __proto__ key':
    'refused Error: overview session shape harness summary has unknown or missing fields',
  'overview result | overview: view.sessionShape.harnessSummaries.1 = null':
    'refused Error: overview session shape harness summary must be an object',
  'overview result | overview: view.sessionShape.harnessSummaries.1 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.harnessSummaries.1 = -1':
    'refused Error: overview session shape harness summary must be an object',
  'overview result | overview: view.sessionShape.harnessSummaries.1 = 1.5':
    'refused Error: overview session shape harness summary must be an object',
  'overview result | overview: view.sessionShape.harnessSummaries.1 = "x"':
    'refused Error: overview session shape harness summary must be an object',
  'overview result | overview: view.sessionShape.harnessSummaries.1 = an empty object':
    'refused Error: overview session shape harness summary has unknown or missing fields',
  'overview result | overview: view.sessionShape.harnessSummaries.1 + unknown key':
    'refused Error: overview session shape harness summary has unknown or missing fields',
  'overview result | overview: view.sessionShape.harnessSummaries.1 + own __proto__ key':
    'refused Error: overview session shape harness summary has unknown or missing fields',
  'overview result | overview: view.sessionShape.harnesses = null':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.harnesses = -1':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses = 1.5':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses = "x"':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses = an empty object':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses removed':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape.harnesses with a leading hole': 'accepted 6347aa4c6aa14c1da3f21c13',
  'overview result | overview: view.sessionShape.harnesses with its first element repeated':
    'accepted 3e2df1d613d60ccd14f67b0a',
  'overview result | overview: view.sessionShape.harnesses.0 = null':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.harnesses.0 = -1':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses.0 = 1.5':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses.0 = "x"': 'accepted 4165abb2815d17915461c24e',
  'overview result | overview: view.sessionShape.harnesses.0 = an empty object':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses.1 = null':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses.1 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.harnesses.1 = -1':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses.1 = 1.5':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.harnesses.1 = "x"': 'accepted d1da30db954b2918cdc48e71',
  'overview result | overview: view.sessionShape.harnesses.1 = an empty object':
    'refused Error: overview session shape.harnesses must be a bounded string array',
  'overview result | overview: view.sessionShape.outliers = null':
    'refused Error: overview session shape outliers exceed their presentation bound',
  'overview result | overview: view.sessionShape.outliers = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.outliers = -1':
    'refused Error: overview session shape outliers exceed their presentation bound',
  'overview result | overview: view.sessionShape.outliers = 1.5':
    'refused Error: overview session shape outliers exceed their presentation bound',
  'overview result | overview: view.sessionShape.outliers = "x"':
    'refused Error: overview session shape outliers exceed their presentation bound',
  'overview result | overview: view.sessionShape.outliers = an empty object':
    'refused Error: overview session shape outliers exceed their presentation bound',
  'overview result | overview: view.sessionShape.outliers removed':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape.outliers with a leading hole':
    'refused Error: overview session shape outlier must be an object',
  'overview result | overview: view.sessionShape.outliers with its first element repeated':
    'accepted 6a1ed6550b4f41fb3bb284f5',
  'overview result | overview: view.sessionShape.outliers.0 = null':
    'refused Error: overview session shape outlier must be an object',
  'overview result | overview: view.sessionShape.outliers.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.outliers.0 = -1':
    'refused Error: overview session shape outlier must be an object',
  'overview result | overview: view.sessionShape.outliers.0 = 1.5':
    'refused Error: overview session shape outlier must be an object',
  'overview result | overview: view.sessionShape.outliers.0 = "x"':
    'refused Error: overview session shape outlier must be an object',
  'overview result | overview: view.sessionShape.outliers.0 = an empty object':
    'refused Error: overview session shape outlier has unknown or missing fields',
  'overview result | overview: view.sessionShape.outliers.0 + unknown key':
    'refused Error: overview session shape outlier has unknown or missing fields',
  'overview result | overview: view.sessionShape.outliers.0 + own __proto__ key':
    'refused Error: overview session shape outlier has unknown or missing fields',
  'overview result | overview: view.sessionShape.outliers.3 = null':
    'refused Error: overview session shape outlier must be an object',
  'overview result | overview: view.sessionShape.outliers.3 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.outliers.3 = -1':
    'refused Error: overview session shape outlier must be an object',
  'overview result | overview: view.sessionShape.outliers.3 = 1.5':
    'refused Error: overview session shape outlier must be an object',
  'overview result | overview: view.sessionShape.outliers.3 = "x"':
    'refused Error: overview session shape outlier must be an object',
  'overview result | overview: view.sessionShape.outliers.3 = an empty object':
    'refused Error: overview session shape outlier has unknown or missing fields',
  'overview result | overview: view.sessionShape.outliers.3 + unknown key':
    'refused Error: overview session shape outlier has unknown or missing fields',
  'overview result | overview: view.sessionShape.outliers.3 + own __proto__ key':
    'refused Error: overview session shape outlier has unknown or missing fields',
  'overview result | overview: view.sessionShape.points = null':
    'refused Error: overview session shape points exceed their presentation bound',
  'overview result | overview: view.sessionShape.points = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.points = -1':
    'refused Error: overview session shape points exceed their presentation bound',
  'overview result | overview: view.sessionShape.points = 1.5':
    'refused Error: overview session shape points exceed their presentation bound',
  'overview result | overview: view.sessionShape.points = "x"':
    'refused Error: overview session shape points exceed their presentation bound',
  'overview result | overview: view.sessionShape.points = an empty object':
    'refused Error: overview session shape points exceed their presentation bound',
  'overview result | overview: view.sessionShape.points removed':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape.points with a leading hole':
    'refused Error: overview session shape point must be an object',
  'overview result | overview: view.sessionShape.points with its first element repeated':
    'accepted 9529d17056cabe5e151ebaf6',
  'overview result | overview: view.sessionShape.points.0 = null':
    'refused Error: overview session shape point must be an object',
  'overview result | overview: view.sessionShape.points.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.points.0 = -1':
    'refused Error: overview session shape point must be an object',
  'overview result | overview: view.sessionShape.points.0 = 1.5':
    'refused Error: overview session shape point must be an object',
  'overview result | overview: view.sessionShape.points.0 = "x"':
    'refused Error: overview session shape point must be an object',
  'overview result | overview: view.sessionShape.points.0 = an empty object':
    'refused Error: overview session shape point has unknown or missing fields',
  'overview result | overview: view.sessionShape.points.0 + unknown key':
    'refused Error: overview session shape point has unknown or missing fields',
  'overview result | overview: view.sessionShape.points.0 + own __proto__ key':
    'refused Error: overview session shape point has unknown or missing fields',
  'overview result | overview: view.sessionShape.points.3 = null':
    'refused Error: overview session shape point must be an object',
  'overview result | overview: view.sessionShape.points.3 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.points.3 = -1':
    'refused Error: overview session shape point must be an object',
  'overview result | overview: view.sessionShape.points.3 = 1.5':
    'refused Error: overview session shape point must be an object',
  'overview result | overview: view.sessionShape.points.3 = "x"':
    'refused Error: overview session shape point must be an object',
  'overview result | overview: view.sessionShape.points.3 = an empty object':
    'refused Error: overview session shape point has unknown or missing fields',
  'overview result | overview: view.sessionShape.points.3 + unknown key':
    'refused Error: overview session shape point has unknown or missing fields',
  'overview result | overview: view.sessionShape.points.3 + own __proto__ key':
    'refused Error: overview session shape point has unknown or missing fields',
  'overview result | overview: view.sessionShape.totalPoints = null':
    'refused Error: overview session shape.totalPoints must be a non-negative safe integer',
  'overview result | overview: view.sessionShape.totalPoints = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.totalPoints = -1':
    'refused Error: overview session shape.totalPoints must be a non-negative safe integer',
  'overview result | overview: view.sessionShape.totalPoints = 1.5':
    'refused Error: overview session shape.totalPoints must be a non-negative safe integer',
  'overview result | overview: view.sessionShape.totalPoints = "x"':
    'refused Error: overview session shape.totalPoints must be a non-negative safe integer',
  'overview result | overview: view.sessionShape.totalPoints = an empty object':
    'refused Error: overview session shape.totalPoints must be a non-negative safe integer',
  'overview result | overview: view.sessionShape.totalPoints removed':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape.xDomain = null':
    'refused Error: overview session shape.xDomain must be an object',
  'overview result | overview: view.sessionShape.xDomain = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.xDomain = -1':
    'refused Error: overview session shape.xDomain must be an object',
  'overview result | overview: view.sessionShape.xDomain = 1.5':
    'refused Error: overview session shape.xDomain must be an object',
  'overview result | overview: view.sessionShape.xDomain = "x"':
    'refused Error: overview session shape.xDomain must be an object',
  'overview result | overview: view.sessionShape.xDomain = an empty object':
    'refused Error: overview session shape.xDomain has unknown or missing fields',
  'overview result | overview: view.sessionShape.xDomain removed':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape.xDomain + unknown key':
    'refused Error: overview session shape.xDomain has unknown or missing fields',
  'overview result | overview: view.sessionShape.xDomain + own __proto__ key':
    'refused Error: overview session shape.xDomain has unknown or missing fields',
  'overview result | overview: view.sessionShape.xDomain.max = null':
    'refused Error: overview session shape.xDomain.max must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.xDomain.max = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.xDomain.max = -1':
    'refused Error: overview session shape.xDomain minimum exceeds maximum',
  'overview result | overview: view.sessionShape.xDomain.max = 1.5':
    'refused Error: overview session shape.xDomain minimum exceeds maximum',
  'overview result | overview: view.sessionShape.xDomain.max = "x"':
    'refused Error: overview session shape.xDomain.max must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.xDomain.max = an empty object':
    'refused Error: overview session shape.xDomain.max must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.xDomain.max removed':
    'refused Error: overview session shape.xDomain has unknown or missing fields',
  'overview result | overview: view.sessionShape.xDomain.min = null':
    'refused Error: overview session shape.xDomain.min must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.xDomain.min = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.xDomain.min = -1': 'accepted 8ee4623673fc40e909ac7bec',
  'overview result | overview: view.sessionShape.xDomain.min = 1.5': 'accepted 9da48fd1b8bae7ba471d4424',
  'overview result | overview: view.sessionShape.xDomain.min = "x"':
    'refused Error: overview session shape.xDomain.min must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.xDomain.min = an empty object':
    'refused Error: overview session shape.xDomain.min must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.xDomain.min removed':
    'refused Error: overview session shape.xDomain has unknown or missing fields',
  'overview result | overview: view.sessionShape.xTicks = null':
    'refused Error: overview session shape.xTicks exceeds its presentation bound',
  'overview result | overview: view.sessionShape.xTicks = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.xTicks = -1':
    'refused Error: overview session shape.xTicks exceeds its presentation bound',
  'overview result | overview: view.sessionShape.xTicks = 1.5':
    'refused Error: overview session shape.xTicks exceeds its presentation bound',
  'overview result | overview: view.sessionShape.xTicks = "x"':
    'refused Error: overview session shape.xTicks exceeds its presentation bound',
  'overview result | overview: view.sessionShape.xTicks = an empty object':
    'refused Error: overview session shape.xTicks exceeds its presentation bound',
  'overview result | overview: view.sessionShape.xTicks removed':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape.xTicks with a leading hole':
    'refused Error: overview session shape.xTicks must be an object',
  'overview result | overview: view.sessionShape.xTicks with its first element repeated':
    'accepted f5080ded982218bf80c9fa30',
  'overview result | overview: view.sessionShape.xTicks.0 = null':
    'refused Error: overview session shape.xTicks must be an object',
  'overview result | overview: view.sessionShape.xTicks.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.xTicks.0 = -1':
    'refused Error: overview session shape.xTicks must be an object',
  'overview result | overview: view.sessionShape.xTicks.0 = 1.5':
    'refused Error: overview session shape.xTicks must be an object',
  'overview result | overview: view.sessionShape.xTicks.0 = "x"':
    'refused Error: overview session shape.xTicks must be an object',
  'overview result | overview: view.sessionShape.xTicks.0 = an empty object':
    'refused Error: overview session shape.xTicks has unknown or missing fields',
  'overview result | overview: view.sessionShape.xTicks.0 + unknown key':
    'refused Error: overview session shape.xTicks has unknown or missing fields',
  'overview result | overview: view.sessionShape.xTicks.0 + own __proto__ key':
    'refused Error: overview session shape.xTicks has unknown or missing fields',
  'overview result | overview: view.sessionShape.yDomain = null':
    'refused Error: overview session shape.yDomain must be an object',
  'overview result | overview: view.sessionShape.yDomain = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.yDomain = -1':
    'refused Error: overview session shape.yDomain must be an object',
  'overview result | overview: view.sessionShape.yDomain = 1.5':
    'refused Error: overview session shape.yDomain must be an object',
  'overview result | overview: view.sessionShape.yDomain = "x"':
    'refused Error: overview session shape.yDomain must be an object',
  'overview result | overview: view.sessionShape.yDomain = an empty object':
    'refused Error: overview session shape.yDomain has unknown or missing fields',
  'overview result | overview: view.sessionShape.yDomain removed':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape.yDomain + unknown key':
    'refused Error: overview session shape.yDomain has unknown or missing fields',
  'overview result | overview: view.sessionShape.yDomain + own __proto__ key':
    'refused Error: overview session shape.yDomain has unknown or missing fields',
  'overview result | overview: view.sessionShape.yDomain.max = null':
    'refused Error: overview session shape.yDomain.max must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.yDomain.max = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.yDomain.max = -1':
    'refused Error: overview session shape.yDomain minimum exceeds maximum',
  'overview result | overview: view.sessionShape.yDomain.max = 1.5': 'accepted 907556413625313379fc002a',
  'overview result | overview: view.sessionShape.yDomain.max = "x"':
    'refused Error: overview session shape.yDomain.max must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.yDomain.max = an empty object':
    'refused Error: overview session shape.yDomain.max must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.yDomain.max removed':
    'refused Error: overview session shape.yDomain has unknown or missing fields',
  'overview result | overview: view.sessionShape.yDomain.min = null':
    'refused Error: overview session shape.yDomain.min must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.yDomain.min = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.yDomain.min = -1': 'accepted eaee877ecea31b55170b6a5b',
  'overview result | overview: view.sessionShape.yDomain.min = 1.5':
    'refused Error: overview session shape.yDomain minimum exceeds maximum',
  'overview result | overview: view.sessionShape.yDomain.min = "x"':
    'refused Error: overview session shape.yDomain.min must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.yDomain.min = an empty object':
    'refused Error: overview session shape.yDomain.min must be a finite number between -Infinity and Infinity',
  'overview result | overview: view.sessionShape.yDomain.min removed':
    'refused Error: overview session shape.yDomain has unknown or missing fields',
  'overview result | overview: view.sessionShape.yTicks = null':
    'refused Error: overview session shape.yTicks exceeds its presentation bound',
  'overview result | overview: view.sessionShape.yTicks = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.yTicks = -1':
    'refused Error: overview session shape.yTicks exceeds its presentation bound',
  'overview result | overview: view.sessionShape.yTicks = 1.5':
    'refused Error: overview session shape.yTicks exceeds its presentation bound',
  'overview result | overview: view.sessionShape.yTicks = "x"':
    'refused Error: overview session shape.yTicks exceeds its presentation bound',
  'overview result | overview: view.sessionShape.yTicks = an empty object':
    'refused Error: overview session shape.yTicks exceeds its presentation bound',
  'overview result | overview: view.sessionShape.yTicks removed':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: view.sessionShape.yTicks with a leading hole':
    'refused Error: overview session shape.yTicks must be an object',
  'overview result | overview: view.sessionShape.yTicks with its first element repeated':
    'accepted a48bbf3efbdd9aee23e47d5b',
  'overview result | overview: view.sessionShape.yTicks.0 = null':
    'refused Error: overview session shape.yTicks must be an object',
  'overview result | overview: view.sessionShape.yTicks.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.sessionShape.yTicks.0 = -1':
    'refused Error: overview session shape.yTicks must be an object',
  'overview result | overview: view.sessionShape.yTicks.0 = 1.5':
    'refused Error: overview session shape.yTicks must be an object',
  'overview result | overview: view.sessionShape.yTicks.0 = "x"':
    'refused Error: overview session shape.yTicks must be an object',
  'overview result | overview: view.sessionShape.yTicks.0 = an empty object':
    'refused Error: overview session shape.yTicks has unknown or missing fields',
  'overview result | overview: view.sessionShape.yTicks.0 + unknown key':
    'refused Error: overview session shape.yTicks has unknown or missing fields',
  'overview result | overview: view.sessionShape.yTicks.0 + own __proto__ key':
    'refused Error: overview session shape.yTicks has unknown or missing fields',
  'overview result | overview: view.topSessions = null': 'refused Error: overview top sessions must be a bounded array',
  'overview result | overview: view.topSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions = -1': 'refused Error: overview top sessions must be a bounded array',
  'overview result | overview: view.topSessions = 1.5': 'refused Error: overview top sessions must be a bounded array',
  'overview result | overview: view.topSessions = "x"': 'refused Error: overview top sessions must be a bounded array',
  'overview result | overview: view.topSessions = an empty object':
    'refused Error: overview top sessions must be a bounded array',
  'overview result | overview: view.topSessions removed': 'refused Error: overview view has unknown or missing fields',
  'overview result | overview: view.topSessions with a leading hole':
    'refused Error: overview top session must be an object',
  'overview result | overview: view.topSessions with its first element repeated': 'accepted 2c108d4a07bbb8caa78fae88',
  'overview result | overview: view.topSessions.0 = null': 'refused Error: overview top session must be an object',
  'overview result | overview: view.topSessions.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.0 = -1': 'refused Error: overview top session must be an object',
  'overview result | overview: view.topSessions.0 = 1.5': 'refused Error: overview top session must be an object',
  'overview result | overview: view.topSessions.0 = "x"': 'refused Error: overview top session must be an object',
  'overview result | overview: view.topSessions.0 = an empty object':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.0 + unknown key':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.0 + own __proto__ key':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.0.costApprox = null':
    'refused Error: overview top session.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.0.costApprox = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.0.costApprox = -1':
    'refused Error: overview top session.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.0.costApprox = 1.5': 'accepted 98750b543e6b04d108570ae7',
  'overview result | overview: view.topSessions.0.costApprox = "x"':
    'refused Error: overview top session.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.0.costApprox = an empty object':
    'refused Error: overview top session.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.0.costApprox removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.0.costKnown = null':
    'refused Error: overview top session.costKnown must be a boolean',
  'overview result | overview: view.topSessions.0.costKnown = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.0.costKnown = -1':
    'refused Error: overview top session.costKnown must be a boolean',
  'overview result | overview: view.topSessions.0.costKnown = 1.5':
    'refused Error: overview top session.costKnown must be a boolean',
  'overview result | overview: view.topSessions.0.costKnown = "x"':
    'refused Error: overview top session.costKnown must be a boolean',
  'overview result | overview: view.topSessions.0.costKnown = an empty object':
    'refused Error: overview top session.costKnown must be a boolean',
  'overview result | overview: view.topSessions.0.costKnown removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.0.durationMs = null': 'accepted 176790922acd79debd676c23',
  'overview result | overview: view.topSessions.0.durationMs = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.0.durationMs = -1':
    'refused Error: overview top session.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.0.durationMs = 1.5': 'accepted f397c9049c5f03d564be1046',
  'overview result | overview: view.topSessions.0.durationMs = "x"':
    'refused Error: overview top session.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.0.durationMs = an empty object':
    'refused Error: overview top session.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.0.durationMs removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.0.harness = null':
    'refused Error: overview top session.harness must be a string',
  'overview result | overview: view.topSessions.0.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.0.harness = -1':
    'refused Error: overview top session.harness must be a string',
  'overview result | overview: view.topSessions.0.harness = 1.5':
    'refused Error: overview top session.harness must be a string',
  'overview result | overview: view.topSessions.0.harness = "x"': 'accepted b6c7690e7bea718090677a7b',
  'overview result | overview: view.topSessions.0.harness = an empty object':
    'refused Error: overview top session.harness must be a string',
  'overview result | overview: view.topSessions.0.harness removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.0.kind = null': 'refused Error: overview top session.kind is invalid',
  'overview result | overview: view.topSessions.0.kind = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.0.kind = -1': 'refused Error: overview top session.kind is invalid',
  'overview result | overview: view.topSessions.0.kind = 1.5': 'refused Error: overview top session.kind is invalid',
  'overview result | overview: view.topSessions.0.kind = "x"': 'refused Error: overview top session.kind is invalid',
  'overview result | overview: view.topSessions.0.kind = an empty object':
    'refused Error: overview top session.kind is invalid',
  'overview result | overview: view.topSessions.0.kind removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.0.label = null':
    'refused Error: overview top session.label must be a string',
  'overview result | overview: view.topSessions.0.label = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.0.label = -1':
    'refused Error: overview top session.label must be a string',
  'overview result | overview: view.topSessions.0.label = 1.5':
    'refused Error: overview top session.label must be a string',
  'overview result | overview: view.topSessions.0.label = "x"': 'accepted 2d6c5489d0e466a7474d9931',
  'overview result | overview: view.topSessions.0.label = an empty object':
    'refused Error: overview top session.label must be a string',
  'overview result | overview: view.topSessions.0.label removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.0.row = null':
    'refused SessionQueryValidationError: overview top session.row must be an object',
  'overview result | overview: view.topSessions.0.row = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.0.row = -1':
    'refused SessionQueryValidationError: overview top session.row must be an object',
  'overview result | overview: view.topSessions.0.row = 1.5':
    'refused SessionQueryValidationError: overview top session.row must be an object',
  'overview result | overview: view.topSessions.0.row = "x"':
    'refused SessionQueryValidationError: overview top session.row must be an object',
  'overview result | overview: view.topSessions.0.row = an empty object':
    'refused SessionQueryValidationError: overview top session.row contains an invalid serialized usage row',
  'overview result | overview: view.topSessions.0.row removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.0.row + unknown key':
    'refused SessionQueryValidationError: overview top session.row contains an invalid serialized usage row',
  'overview result | overview: view.topSessions.0.row + own __proto__ key':
    'refused SessionQueryValidationError: overview top session.row contains an invalid serialized usage row',
  'overview result | overview: view.topSessions.0.sessionCount = null':
    'refused Error: overview top session.sessionCount must be a positive safe integer',
  'overview result | overview: view.topSessions.0.sessionCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.0.sessionCount = -1':
    'refused Error: overview top session.sessionCount must be a positive safe integer',
  'overview result | overview: view.topSessions.0.sessionCount = 1.5':
    'refused Error: overview top session.sessionCount must be a positive safe integer',
  'overview result | overview: view.topSessions.0.sessionCount = "x"':
    'refused Error: overview top session.sessionCount must be a positive safe integer',
  'overview result | overview: view.topSessions.0.sessionCount = an empty object':
    'refused Error: overview top session.sessionCount must be a positive safe integer',
  'overview result | overview: view.topSessions.0.sessionCount removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3 = null': 'refused Error: overview top session must be an object',
  'overview result | overview: view.topSessions.3 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.3 = -1': 'refused Error: overview top session must be an object',
  'overview result | overview: view.topSessions.3 = 1.5': 'refused Error: overview top session must be an object',
  'overview result | overview: view.topSessions.3 = "x"': 'refused Error: overview top session must be an object',
  'overview result | overview: view.topSessions.3 = an empty object':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3 + unknown key':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3 + own __proto__ key':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3.costApprox = null':
    'refused Error: overview top session.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.3.costApprox = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.3.costApprox = -1':
    'refused Error: overview top session.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.3.costApprox = 1.5': 'accepted 0313dfb114fff3cad30eb7cd',
  'overview result | overview: view.topSessions.3.costApprox = "x"':
    'refused Error: overview top session.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.3.costApprox = an empty object':
    'refused Error: overview top session.costApprox must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.3.costApprox removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3.costKnown = null':
    'refused Error: overview top session.costKnown must be a boolean',
  'overview result | overview: view.topSessions.3.costKnown = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.3.costKnown = -1':
    'refused Error: overview top session.costKnown must be a boolean',
  'overview result | overview: view.topSessions.3.costKnown = 1.5':
    'refused Error: overview top session.costKnown must be a boolean',
  'overview result | overview: view.topSessions.3.costKnown = "x"':
    'refused Error: overview top session.costKnown must be a boolean',
  'overview result | overview: view.topSessions.3.costKnown = an empty object':
    'refused Error: overview top session.costKnown must be a boolean',
  'overview result | overview: view.topSessions.3.costKnown removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3.durationMs = null': 'accepted 759b02423171c1c0ca5059aa',
  'overview result | overview: view.topSessions.3.durationMs = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.3.durationMs = -1':
    'refused Error: overview top session.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.3.durationMs = 1.5': 'accepted fb3b8d3cffcfa6b2759fd870',
  'overview result | overview: view.topSessions.3.durationMs = "x"':
    'refused Error: overview top session.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.3.durationMs = an empty object':
    'refused Error: overview top session.durationMs must be a finite number between 0 and Infinity',
  'overview result | overview: view.topSessions.3.durationMs removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3.harness = null':
    'refused Error: overview top session.harness must be a string',
  'overview result | overview: view.topSessions.3.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.3.harness = -1':
    'refused Error: overview top session.harness must be a string',
  'overview result | overview: view.topSessions.3.harness = 1.5':
    'refused Error: overview top session.harness must be a string',
  'overview result | overview: view.topSessions.3.harness = "x"': 'accepted d7b103a58bf7274613f03279',
  'overview result | overview: view.topSessions.3.harness = an empty object':
    'refused Error: overview top session.harness must be a string',
  'overview result | overview: view.topSessions.3.harness removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3.kind = null': 'refused Error: overview top session.kind is invalid',
  'overview result | overview: view.topSessions.3.kind = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.3.kind = -1': 'refused Error: overview top session.kind is invalid',
  'overview result | overview: view.topSessions.3.kind = 1.5': 'refused Error: overview top session.kind is invalid',
  'overview result | overview: view.topSessions.3.kind = "x"': 'refused Error: overview top session.kind is invalid',
  'overview result | overview: view.topSessions.3.kind = an empty object':
    'refused Error: overview top session.kind is invalid',
  'overview result | overview: view.topSessions.3.kind removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3.label = null':
    'refused Error: overview top session.label must be a string',
  'overview result | overview: view.topSessions.3.label = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.3.label = -1':
    'refused Error: overview top session.label must be a string',
  'overview result | overview: view.topSessions.3.label = 1.5':
    'refused Error: overview top session.label must be a string',
  'overview result | overview: view.topSessions.3.label = "x"': 'accepted 38d0706df486356c3efd5588',
  'overview result | overview: view.topSessions.3.label = an empty object':
    'refused Error: overview top session.label must be a string',
  'overview result | overview: view.topSessions.3.label removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3.row = null':
    'refused SessionQueryValidationError: overview top session.row must be an object',
  'overview result | overview: view.topSessions.3.row = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.3.row = -1':
    'refused SessionQueryValidationError: overview top session.row must be an object',
  'overview result | overview: view.topSessions.3.row = 1.5':
    'refused SessionQueryValidationError: overview top session.row must be an object',
  'overview result | overview: view.topSessions.3.row = "x"':
    'refused SessionQueryValidationError: overview top session.row must be an object',
  'overview result | overview: view.topSessions.3.row = an empty object':
    'refused SessionQueryValidationError: overview top session.row contains an invalid serialized usage row',
  'overview result | overview: view.topSessions.3.row removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3.row + unknown key':
    'refused SessionQueryValidationError: overview top session.row contains an invalid serialized usage row',
  'overview result | overview: view.topSessions.3.row + own __proto__ key':
    'refused SessionQueryValidationError: overview top session.row contains an invalid serialized usage row',
  'overview result | overview: view.topSessions.3.sessionCount = null':
    'refused Error: overview top session.sessionCount must be a positive safe integer',
  'overview result | overview: view.topSessions.3.sessionCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.3.sessionCount = -1':
    'refused Error: overview top session.sessionCount must be a positive safe integer',
  'overview result | overview: view.topSessions.3.sessionCount = 1.5':
    'refused Error: overview top session.sessionCount must be a positive safe integer',
  'overview result | overview: view.topSessions.3.sessionCount = "x"':
    'refused Error: overview top session.sessionCount must be a positive safe integer',
  'overview result | overview: view.topSessions.3.sessionCount = an empty object':
    'refused Error: overview top session.sessionCount must be a positive safe integer',
  'overview result | overview: view.topSessions.3.sessionCount removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: dateDomain = null and metadata = null':
    'refused Error: overview metadata must be an object',
  'overview result | overview: dateDomain = null and metadata + unknown key':
    'refused Error: overview metadata has unknown or missing fields',
  'overview result | overview: dateDomain = null and metadata.filters = null':
    'refused Error: overview metadata.filters must be an object',
  'overview result | overview: dateDomain = null and metadata.filters + unknown key':
    'refused Error: overview metadata.filters has unknown or missing fields',
  'overview result | overview: dateDomain = null and metadata.generatedAt = null':
    'refused Error: overview metadata.generatedAt must be a strict ISO timestamp',
  'overview result | overview: dateDomain = null and metadata.omittedRows = null':
    'refused Error: overview metadata.omittedRows must be a non-negative safe integer',
  'overview result | overview: dateDomain = null and metadata.timeZone = null':
    'refused Error: overview metadata.timeZone is invalid',
  'overview result | overview: dateDomain = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: dateDomain = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: dateDomain = null and summary = null':
    'refused Error: overview summary must be an object',
  'overview result | overview: dateDomain = null and summary + unknown key':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: dateDomain = null and summary.actualCost = null':
    'refused Error: overview summary.actualCost must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.cacheRead = null':
    'refused Error: overview summary.cacheRead must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.cacheWrite = null':
    'refused Error: overview summary.cacheWrite must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.costQuota = null':
    'refused Error: overview summary.costQuota must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.fresh = null':
    'refused Error: overview summary.fresh must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.meanCost = null':
    'refused Error: overview summary.meanCost must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.priceMeasurement = null':
    'refused Error: overview summary.priceMeasurement: API price measurement must be an object',
  'overview result | overview: dateDomain = null and summary.priceMeasurement + unknown key':
    'refused Error: overview summary.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: dateDomain = null and summary.pricedSessions = null':
    'refused Error: overview summary.pricedSessions must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.rtkInput = null':
    'refused Error: overview summary.rtkInput must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.rtkOutput = null':
    'refused Error: overview summary.rtkOutput must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.rtkSaved = null':
    'refused Error: overview summary.rtkSaved must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.rtkSessions = null':
    'refused Error: overview summary.rtkSessions must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.sessionCount = null':
    'refused Error: overview summary.sessionCount must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.tokIn = null':
    'refused Error: overview summary.tokIn must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.tokOut = null':
    'refused Error: overview summary.tokOut must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.tools = null':
    'refused Error: overview summary.tools must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.totalCost = null':
    'refused Error: overview summary.totalCost must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.turns = null':
    'refused Error: overview summary.turns must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and summary.unknownActual = null':
    'refused Error: overview summary.unknownActual must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and timeline = null': 'accepted 41b490af929e8b15e722f6f3',
  'overview result | overview: dateDomain = null and timeline + unknown key':
    'refused Error: overview timeline has unknown or missing fields',
  'overview result | overview: dateDomain = null and timeline.buckets = null':
    'refused Error: overview timeline.buckets must be an array',
  'overview result | overview: dateDomain = null and timeline.dimension = null':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: dateDomain = null and timeline.first = null':
    'refused Error: overview timeline.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain = null and timeline.grandSessions = null':
    'refused Error: overview timeline.grandSessions must be a non-negative safe integer',
  'overview result | overview: dateDomain = null and timeline.grandTokens = null':
    'refused Error: overview timeline.grandTokens must be a non-negative safe integer',
  'overview result | overview: dateDomain = null and timeline.grandTotal = null':
    'refused Error: overview timeline.grandTotal must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and timeline.granularity = null':
    'refused Error: overview timeline does not match the requested dimension and granularity',
  'overview result | overview: dateDomain = null and timeline.last = null':
    'refused Error: overview timeline.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain = null and timeline.maxBucketSessions = null':
    'refused Error: overview timeline.maxBucketSessions must be a non-negative safe integer',
  'overview result | overview: dateDomain = null and timeline.maxBucketTokens = null':
    'refused Error: overview timeline.maxBucketTokens must be a non-negative safe integer',
  'overview result | overview: dateDomain = null and timeline.maxBucketTotal = null':
    'refused Error: overview timeline.maxBucketTotal must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain = null and timeline.priceMeasurement = null':
    'refused Error: overview timeline.priceMeasurement: API price measurement must be an object',
  'overview result | overview: dateDomain = null and timeline.priceMeasurement + unknown key':
    'refused Error: overview timeline.priceMeasurement: API price measurement contains unknown or missing fields',
  'overview result | overview: dateDomain = null and timeline.rangeTotals = null': 'accepted 0dd5ed8625ba561ccb16b43a',
  'overview result | overview: dateDomain = null and timeline.rangeTotals + unknown key':
    'refused Error: overview timeline.rangeTotals has unknown or missing fields',
  'overview result | overview: dateDomain = null and timeline.series = null':
    'refused Error: overview timeline.series exceeds its presentation bound',
  'overview result | overview: dateDomain = null and timeline.unclassified = null': 'accepted 804aba83a66f07568f74f7a4',
  'overview result | overview: dateDomain = null and view = null': 'refused Error: overview view must be an object',
  'overview result | overview: dateDomain = null and view + unknown key':
    'refused Error: overview view has unknown or missing fields',
  'overview result | overview: dateDomain = null and view.advancedSummary = null':
    'refused Error: overview advanced summary is missing for included analyses',
  'overview result | overview: dateDomain = null and view.advancedSummary + unknown key':
    'refused Error: overview advanced summary has unknown or missing fields',
  'overview result | overview: dateDomain = null and view.executive = null':
    'refused Error: overview executive must be an object',
  'overview result | overview: dateDomain = null and view.executive + unknown key':
    'refused Error: overview executive has unknown or missing fields',
  'overview result | overview: dateDomain = null and view.heatmap = null': 'accepted a73cf0a1024c1ade3ca455a1',
  'overview result | overview: dateDomain = null and view.heatmap + unknown key':
    'refused Error: overview heatmap has unknown or missing fields',
  'overview result | overview: dateDomain = null and view.previousSummary = null': 'accepted 804aba83a66f07568f74f7a4',
  'overview result | overview: dateDomain = null and view.punchcard = null':
    'refused Error: overview advanced summary flags do not match the included analyses',
  'overview result | overview: dateDomain = null and view.punchcard + unknown key':
    'refused Error: overview punchcard has unknown or missing fields',
  'overview result | overview: dateDomain = null and view.records = null': 'accepted 46e478ab65f804829177148f',
  'overview result | overview: dateDomain = null and view.records + unknown key':
    'refused Error: overview records has unknown or missing fields',
  'overview result | overview: dateDomain = null and view.sessionShape = null':
    'refused Error: overview advanced summary flags do not match the included analyses',
  'overview result | overview: dateDomain = null and view.sessionShape + unknown key':
    'refused Error: overview session shape has unknown or missing fields',
  'overview result | overview: dateDomain = null and view.topSessions = null':
    'refused Error: overview top sessions must be a bounded array',
  'overview result | overview: dateDomain.first = null and dateDomain.last = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and metadata = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and metadata + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and metadata.filters = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and metadata.filters + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and metadata.generatedAt = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and metadata.omittedRows = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and metadata.timeZone = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: dateDomain.first = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: dateDomain.first = null and summary = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.actualCost = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.cacheRead = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.cacheWrite = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.costQuota = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.fresh = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.meanCost = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.priceMeasurement = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.priceMeasurement + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.pricedSessions = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.rtkInput = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.rtkOutput = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.rtkSaved = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.rtkSessions = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.sessionCount = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.tokIn = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.tokOut = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.tools = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.totalCost = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.turns = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and summary.unknownActual = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.buckets = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.dimension = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.first = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.grandSessions = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.grandTokens = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.grandTotal = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.granularity = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.last = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.maxBucketSessions = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.maxBucketTokens = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.maxBucketTotal = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.priceMeasurement = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.priceMeasurement + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.rangeTotals = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.rangeTotals + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.series = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and timeline.unclassified = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.advancedSummary = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.advancedSummary + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.executive = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.executive + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.heatmap = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.heatmap + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.previousSummary = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.punchcard = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.punchcard + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.records = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.records + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.sessionShape = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.sessionShape + unknown key':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.first = null and view.topSessions = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and metadata = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and metadata + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and metadata.filters = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and metadata.filters + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and metadata.generatedAt = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and metadata.omittedRows = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and metadata.timeZone = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: dateDomain.last = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: dateDomain.last = null and summary = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.actualCost = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.cacheRead = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.cacheWrite = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.costQuota = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.fresh = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.meanCost = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.priceMeasurement = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.priceMeasurement + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.pricedSessions = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.rtkInput = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.rtkOutput = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.rtkSaved = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.rtkSessions = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.sessionCount = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.tokIn = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.tokOut = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.tools = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.totalCost = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.turns = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.unknownActual = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.buckets = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.dimension = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.first = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.grandSessions = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.grandTokens = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.grandTotal = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.granularity = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.last = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.maxBucketSessions = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.maxBucketTokens = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.maxBucketTotal = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.priceMeasurement = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.priceMeasurement + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.rangeTotals = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.rangeTotals + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.series = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and timeline.unclassified = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.advancedSummary = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.advancedSummary + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.executive = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.executive + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.heatmap = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.heatmap + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.previousSummary = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.punchcard = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.punchcard + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.records = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.records + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.sessionShape = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.sessionShape + unknown key':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and view.topSessions = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  'overview result | overview: metadata = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'basic overview result | the basic overview': 'accepted f127a3860ace6cf0cf99291e',
  'basic overview result | the advanced overview':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | the breakdown': 'accepted c89d64243e5311dacd0b8689',
  'breakdown result | with retired attribution': 'accepted c89d64243e5311dacd0b8689',
  'breakdown result | with a token flow': 'refused Error: focused report result has unknown or missing fields',
  'breakdown result | unpriced fresh tokens without unpriced sessions':
    'refused Error: breakdown groups.harnesses[0].unpricedFreshTokens requires an unpriced session',
  'breakdown result | a project group with inconsistent line measurement':
    'refused Error: breakdown groups.projects[0].lineMeasurement is inconsistent with sessions',
  'breakdown result | an invalid project group config':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'breakdown result | a project group selector with an unknown key':
    'refused Error: breakdown project group selector has unknown or missing fields',
  'breakdown result | invalid warnings': 'refused Error: breakdown context.warnings is invalid',
  'breakdown result | a cacheHitPct of 101':
    'refused Error: breakdown groups.harnesses[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: (root) = null': 'refused Error: focused report result must be an object',
  'breakdown result | breakdown: (root) = undefined': 'refused Error: focused report result must be an object',
  'breakdown result | breakdown: (root) = -1': 'refused Error: focused report result must be an object',
  'breakdown result | breakdown: (root) = 1.5': 'refused Error: focused report result must be an object',
  'breakdown result | breakdown: (root) = "x"': 'refused Error: focused report result must be an object',
  'breakdown result | breakdown: (root) = an empty object':
    'refused Error: focused report result has unknown or missing fields',
  'breakdown result | breakdown: (root) + unknown key':
    'refused Error: focused report result has unknown or missing fields',
  'breakdown result | breakdown: (root) + own __proto__ key':
    'refused Error: focused report result has unknown or missing fields',
  'breakdown result | breakdown: context = null': 'refused Error: breakdown context must be an object',
  'breakdown result | breakdown: context = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context = -1': 'refused Error: breakdown context must be an object',
  'breakdown result | breakdown: context = 1.5': 'refused Error: breakdown context must be an object',
  'breakdown result | breakdown: context = "x"': 'refused Error: breakdown context must be an object',
  'breakdown result | breakdown: context = an empty object': 'accepted 51b2c24e16e8820c1f893cef',
  'breakdown result | breakdown: context removed': 'refused Error: focused report result has unknown or missing fields',
  'breakdown result | breakdown: context + unknown key':
    'refused Error: breakdown context has unknown or missing fields',
  'breakdown result | breakdown: context + own __proto__ key':
    'refused Error: breakdown context has unknown or missing fields',
  'breakdown result | breakdown: context.projectGroupConfigs = null':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.projectGroupConfigs = -1':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs = 1.5':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs = "x"':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs = an empty object':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs removed': 'accepted 0d3a1aae37fc9f87283dbea1',
  'breakdown result | breakdown: context.projectGroupConfigs with a leading hole':
    'refused Error: breakdown project group config must be an object',
  'breakdown result | breakdown: context.projectGroupConfigs with its first element repeated':
    'refused Error: Invalid project groups: duplicate id "group-a"',
  'breakdown result | breakdown: context.projectGroupConfigs.0 = null':
    'refused Error: breakdown project group config must be an object',
  'breakdown result | breakdown: context.projectGroupConfigs.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.projectGroupConfigs.0 = -1':
    'refused Error: breakdown project group config must be an object',
  'breakdown result | breakdown: context.projectGroupConfigs.0 = 1.5':
    'refused Error: breakdown project group config must be an object',
  'breakdown result | breakdown: context.projectGroupConfigs.0 = "x"':
    'refused Error: breakdown project group config must be an object',
  'breakdown result | breakdown: context.projectGroupConfigs.0 = an empty object':
    'refused Error: breakdown project group config has unknown or missing fields',
  'breakdown result | breakdown: context.projectGroupConfigs.0 + unknown key':
    'refused Error: breakdown project group config has unknown or missing fields',
  'breakdown result | breakdown: context.projectGroupConfigs.0 + own __proto__ key':
    'refused Error: breakdown project group config has unknown or missing fields',
  'breakdown result | breakdown: context.projectGroupConfigs.0.id = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'breakdown result | breakdown: context.projectGroupConfigs.0.id = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.projectGroupConfigs.0.id = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'breakdown result | breakdown: context.projectGroupConfigs.0.id = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'breakdown result | breakdown: context.projectGroupConfigs.0.id = "x"': 'accepted 0eadc60f04ec0bdba071ed9b',
  'breakdown result | breakdown: context.projectGroupConfigs.0.id = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'breakdown result | breakdown: context.projectGroupConfigs.0.id removed':
    'refused Error: breakdown project group config has unknown or missing fields',
  'breakdown result | breakdown: context.projectGroupConfigs.0.name = null':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'breakdown result | breakdown: context.projectGroupConfigs.0.name = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.projectGroupConfigs.0.name = -1':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'breakdown result | breakdown: context.projectGroupConfigs.0.name = 1.5':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'breakdown result | breakdown: context.projectGroupConfigs.0.name = "x"': 'accepted c11ae6259a0564c79ad9cb80',
  'breakdown result | breakdown: context.projectGroupConfigs.0.name = an empty object':
    'refused Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'breakdown result | breakdown: context.projectGroupConfigs.0.name removed':
    'refused Error: breakdown project group config has unknown or missing fields',
  'breakdown result | breakdown: context.projectGroupConfigs.0.sources = null':
    'refused Error: breakdown project group config sources must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs.0.sources = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.projectGroupConfigs.0.sources = -1':
    'refused Error: breakdown project group config sources must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs.0.sources = 1.5':
    'refused Error: breakdown project group config sources must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs.0.sources = "x"':
    'refused Error: breakdown project group config sources must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs.0.sources = an empty object':
    'refused Error: breakdown project group config sources must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs.0.sources removed':
    'refused Error: breakdown project group config has unknown or missing fields',
  'breakdown result | breakdown: context.projectGroupConfigs.0.sources with a leading hole':
    'refused Error: breakdown project group selector must be an object',
  'breakdown result | breakdown: context.projectGroupConfigs.0.sources with its first element repeated':
    'accepted b0a175132cf38127166f698d',
  'breakdown result | breakdown: context.projectGroups = null':
    'refused Error: breakdown context.projectGroups must be an array',
  'breakdown result | breakdown: context.projectGroups = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.projectGroups = -1':
    'refused Error: breakdown context.projectGroups must be an array',
  'breakdown result | breakdown: context.projectGroups = 1.5':
    'refused Error: breakdown context.projectGroups must be an array',
  'breakdown result | breakdown: context.projectGroups = "x"':
    'refused Error: breakdown context.projectGroups must be an array',
  'breakdown result | breakdown: context.projectGroups = an empty object':
    'refused Error: breakdown context.projectGroups must be an array',
  'breakdown result | breakdown: context.projectGroups removed': 'accepted 6dd60a8e7742a15908c0fb56',
  'breakdown result | breakdown: context.projectGroups with a leading hole':
    'refused Error: breakdown context.projectGroups[0] must be an object',
  'breakdown result | breakdown: context.warnings = null': 'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.warnings = -1': 'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings = 1.5': 'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings = "x"': 'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings = an empty object':
    'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings removed': 'accepted 6e9cfc8d58886c2dec1b6b2a',
  'breakdown result | breakdown: context.warnings with a leading hole': 'accepted 149f08e41e479d1baca352d9',
  'breakdown result | breakdown: context.warnings with its first element repeated': 'accepted b461759d9d157f6caf666e3e',
  'breakdown result | breakdown: context.warnings.0 = null': 'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.warnings.0 = -1': 'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings.0 = 1.5': 'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings.0 = "x"': 'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings.0 = an empty object':
    'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings.0 + unknown key':
    'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings.0 + own __proto__ key':
    'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings.0.message = null':
    'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings.0.message = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.warnings.0.message = -1':
    'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings.0.message = 1.5':
    'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings.0.message = "x"': 'accepted 4e945365aac8ff4b7b3bd351',
  'breakdown result | breakdown: context.warnings.0.message = an empty object':
    'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: context.warnings.0.message removed':
    'refused Error: breakdown context.warnings is invalid',
  'breakdown result | breakdown: groups = null': 'refused Error: breakdown groups must be an object',
  'breakdown result | breakdown: groups = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups = -1': 'refused Error: breakdown groups must be an object',
  'breakdown result | breakdown: groups = 1.5': 'refused Error: breakdown groups must be an object',
  'breakdown result | breakdown: groups = "x"': 'refused Error: breakdown groups must be an object',
  'breakdown result | breakdown: groups = an empty object':
    'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: groups removed': 'refused Error: focused report result has unknown or missing fields',
  'breakdown result | breakdown: groups + unknown key': 'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: groups + own __proto__ key':
    'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses = null': 'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: groups.harnesses = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses = -1': 'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: groups.harnesses = 1.5': 'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: groups.harnesses = "x"': 'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: groups.harnesses = an empty object':
    'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: groups.harnesses removed':
    'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses with a leading hole':
    'refused Error: breakdown groups.harnesses[0] must be an object',
  'breakdown result | breakdown: groups.harnesses with its first element repeated': 'accepted dfcbcd49f884e0192b115025',
  'breakdown result | breakdown: groups.harnesses.0 = null':
    'refused Error: breakdown groups.harnesses[0] must be an object',
  'breakdown result | breakdown: groups.harnesses.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0 = -1':
    'refused Error: breakdown groups.harnesses[0] must be an object',
  'breakdown result | breakdown: groups.harnesses.0 = 1.5':
    'refused Error: breakdown groups.harnesses[0] must be an object',
  'breakdown result | breakdown: groups.harnesses.0 = "x"':
    'refused Error: breakdown groups.harnesses[0] must be an object',
  'breakdown result | breakdown: groups.harnesses.0 = an empty object':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0 + unknown key':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0 + own __proto__ key':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.key = null':
    'refused Error: breakdown groups.harnesses[0].key must be a string',
  'breakdown result | breakdown: groups.harnesses.0.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.key = -1':
    'refused Error: breakdown groups.harnesses[0].key must be a string',
  'breakdown result | breakdown: groups.harnesses.0.key = 1.5':
    'refused Error: breakdown groups.harnesses[0].key must be a string',
  'breakdown result | breakdown: groups.harnesses.0.key = "x"': 'accepted 9dac6f34f424f01fa71ced4b',
  'breakdown result | breakdown: groups.harnesses.0.key = an empty object':
    'refused Error: breakdown groups.harnesses[0].key must be a string',
  'breakdown result | breakdown: groups.harnesses.0.key removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.harness = null':
    'refused Error: breakdown groups.harnesses[0].harness must be a string',
  'breakdown result | breakdown: groups.harnesses.0.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.harness = -1':
    'refused Error: breakdown groups.harnesses[0].harness must be a string',
  'breakdown result | breakdown: groups.harnesses.0.harness = 1.5':
    'refused Error: breakdown groups.harnesses[0].harness must be a string',
  'breakdown result | breakdown: groups.harnesses.0.harness = "x"': 'accepted d6798c9efa3058fb365723fa',
  'breakdown result | breakdown: groups.harnesses.0.harness = an empty object':
    'refused Error: breakdown groups.harnesses[0].harness must be a string',
  'breakdown result | breakdown: groups.harnesses.0.harness removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.provider = null':
    'refused Error: breakdown groups.harnesses[0].provider must be a string',
  'breakdown result | breakdown: groups.harnesses.0.provider = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.provider = -1':
    'refused Error: breakdown groups.harnesses[0].provider must be a string',
  'breakdown result | breakdown: groups.harnesses.0.provider = 1.5':
    'refused Error: breakdown groups.harnesses[0].provider must be a string',
  'breakdown result | breakdown: groups.harnesses.0.provider = "x"': 'accepted 70e790c5b06a8e3662112371',
  'breakdown result | breakdown: groups.harnesses.0.provider = an empty object':
    'refused Error: breakdown groups.harnesses[0].provider must be a string',
  'breakdown result | breakdown: groups.harnesses.0.provider removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.sessions = null':
    'refused Error: breakdown groups.harnesses[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.sessions = -1':
    'refused Error: breakdown groups.harnesses[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.sessions = 1.5':
    'refused Error: breakdown groups.harnesses[0].sessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.0.sessions = "x"':
    'refused Error: breakdown groups.harnesses[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.sessions = an empty object':
    'refused Error: breakdown groups.harnesses[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.sessions removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.priced = null':
    'refused Error: breakdown groups.harnesses[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.priced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.priced = -1':
    'refused Error: breakdown groups.harnesses[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.priced = 1.5':
    'refused Error: breakdown groups.harnesses[0].priced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.0.priced = "x"':
    'refused Error: breakdown groups.harnesses[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.priced = an empty object':
    'refused Error: breakdown groups.harnesses[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.priced removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.unpriced = null':
    'refused Error: breakdown groups.harnesses[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.unpriced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.unpriced = -1':
    'refused Error: breakdown groups.harnesses[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.unpriced = 1.5':
    'refused Error: breakdown groups.harnesses[0].unpriced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.0.unpriced = "x"':
    'refused Error: breakdown groups.harnesses[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.unpriced = an empty object':
    'refused Error: breakdown groups.harnesses[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.unpriced removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.usageUnavailable = null':
    'refused Error: breakdown groups.harnesses[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.usageUnavailable = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.usageUnavailable = -1':
    'refused Error: breakdown groups.harnesses[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.usageUnavailable = 1.5':
    'refused Error: breakdown groups.harnesses[0].usageUnavailable must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.0.usageUnavailable = "x"':
    'refused Error: breakdown groups.harnesses[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.usageUnavailable = an empty object':
    'refused Error: breakdown groups.harnesses[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.usageUnavailable removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.ambiguous = null':
    'refused Error: breakdown groups.harnesses[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.ambiguous = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.ambiguous = -1':
    'refused Error: breakdown groups.harnesses[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.ambiguous = 1.5':
    'refused Error: breakdown groups.harnesses[0].ambiguous must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.0.ambiguous = "x"':
    'refused Error: breakdown groups.harnesses[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.ambiguous = an empty object':
    'refused Error: breakdown groups.harnesses[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.ambiguous removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.fresh = null':
    'refused Error: breakdown groups.harnesses[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.fresh = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.fresh = -1':
    'refused Error: breakdown groups.harnesses[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.fresh = 1.5': 'accepted ad6d1ea74b44ab940a5e39be',
  'breakdown result | breakdown: groups.harnesses.0.fresh = "x"':
    'refused Error: breakdown groups.harnesses[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.fresh = an empty object':
    'refused Error: breakdown groups.harnesses[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.fresh removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.inp = null':
    'refused Error: breakdown groups.harnesses[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.inp = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.inp = -1':
    'refused Error: breakdown groups.harnesses[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.inp = 1.5': 'accepted 598d743744a8c948f817eb97',
  'breakdown result | breakdown: groups.harnesses.0.inp = "x"':
    'refused Error: breakdown groups.harnesses[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.inp = an empty object':
    'refused Error: breakdown groups.harnesses[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.inp removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.cache = null':
    'refused Error: breakdown groups.harnesses[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.cache = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.cache = -1':
    'refused Error: breakdown groups.harnesses[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.cache = 1.5': 'accepted c5de90488023d456206cb478',
  'breakdown result | breakdown: groups.harnesses.0.cache = "x"':
    'refused Error: breakdown groups.harnesses[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.cache = an empty object':
    'refused Error: breakdown groups.harnesses[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.cache removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.cacheHitPct = null':
    'refused Error: breakdown groups.harnesses[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.0.cacheHitPct = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.cacheHitPct = -1':
    'refused Error: breakdown groups.harnesses[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.0.cacheHitPct = 1.5': 'accepted daa0636483da7bdd1f089cbc',
  'breakdown result | breakdown: groups.harnesses.0.cacheHitPct = "x"':
    'refused Error: breakdown groups.harnesses[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.0.cacheHitPct = an empty object':
    'refused Error: breakdown groups.harnesses[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.0.cacheHitPct removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.costSum = null':
    'refused Error: breakdown groups.harnesses[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.costSum = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.costSum = -1':
    'refused Error: breakdown groups.harnesses[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.costSum = 1.5':
    'refused Error: breakdown groups.harnesses[0].priceMeasurement.knownCost must match its aggregate cost',
  'breakdown result | breakdown: groups.harnesses.0.costSum = "x"':
    'refused Error: breakdown groups.harnesses[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.costSum = an empty object':
    'refused Error: breakdown groups.harnesses[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.costSum removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.costPerSession = null': 'accepted 2c427ebdfb8a0493fc71674b',
  'breakdown result | breakdown: groups.harnesses.0.costPerSession = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.costPerSession = -1':
    'refused Error: breakdown groups.harnesses[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.costPerSession = 1.5': 'accepted 796066c86a90af29921445b9',
  'breakdown result | breakdown: groups.harnesses.0.costPerSession = "x"':
    'refused Error: breakdown groups.harnesses[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.costPerSession = an empty object':
    'refused Error: breakdown groups.harnesses[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.costPerSession removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.medianCost = null': 'accepted e37f3a9fdceae01ac5175eed',
  'breakdown result | breakdown: groups.harnesses.0.medianCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.medianCost = -1':
    'refused Error: breakdown groups.harnesses[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.medianCost = 1.5': 'accepted 28526d12ed7f25b6ef4e9794',
  'breakdown result | breakdown: groups.harnesses.0.medianCost = "x"':
    'refused Error: breakdown groups.harnesses[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.medianCost = an empty object':
    'refused Error: breakdown groups.harnesses[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.medianCost removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.linesA = null':
    'refused Error: breakdown groups.harnesses[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.linesA = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.linesA = -1':
    'refused Error: breakdown groups.harnesses[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.linesA = 1.5': 'accepted bf5cd6a08d126260e71008fe',
  'breakdown result | breakdown: groups.harnesses.0.linesA = "x"':
    'refused Error: breakdown groups.harnesses[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.linesA = an empty object':
    'refused Error: breakdown groups.harnesses[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.linesA removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.linesD = null':
    'refused Error: breakdown groups.harnesses[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.linesD = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.linesD = -1':
    'refused Error: breakdown groups.harnesses[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.linesD = 1.5': 'accepted fa8a53684491fbfe63e4f505',
  'breakdown result | breakdown: groups.harnesses.0.linesD = "x"':
    'refused Error: breakdown groups.harnesses[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.linesD = an empty object':
    'refused Error: breakdown groups.harnesses[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.linesD removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.lineCount = null':
    'refused Error: breakdown groups.harnesses[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.lineCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.lineCount = -1':
    'refused Error: breakdown groups.harnesses[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.lineCount = 1.5': 'accepted 26b8d4e1088aad6ae0fe6e42',
  'breakdown result | breakdown: groups.harnesses.0.lineCount = "x"':
    'refused Error: breakdown groups.harnesses[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.lineCount = an empty object':
    'refused Error: breakdown groups.harnesses[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.lineCount removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.costPer100Lines = null': 'accepted 33efbeea16a68a16218b57eb',
  'breakdown result | breakdown: groups.harnesses.0.costPer100Lines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.costPer100Lines = -1':
    'refused Error: breakdown groups.harnesses[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.costPer100Lines = 1.5': 'accepted 6c68ec061749ed1e7685f2d2',
  'breakdown result | breakdown: groups.harnesses.0.costPer100Lines = "x"':
    'refused Error: breakdown groups.harnesses[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.costPer100Lines = an empty object':
    'refused Error: breakdown groups.harnesses[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.costPer100Lines removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.costPercent = null':
    'refused Error: breakdown groups.harnesses[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.0.costPercent = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.costPercent = -1':
    'refused Error: breakdown groups.harnesses[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.0.costPercent = 1.5': 'accepted 4b9b2a8a4e6ac26cd760d12c',
  'breakdown result | breakdown: groups.harnesses.0.costPercent = "x"':
    'refused Error: breakdown groups.harnesses[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.0.costPercent = an empty object':
    'refused Error: breakdown groups.harnesses[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.0.costPercent removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.turns = null':
    'refused Error: breakdown groups.harnesses[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.turns = -1':
    'refused Error: breakdown groups.harnesses[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.turns = 1.5': 'accepted 70ef7ef9433c26e3759c048d',
  'breakdown result | breakdown: groups.harnesses.0.turns = "x"':
    'refused Error: breakdown groups.harnesses[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.turns = an empty object':
    'refused Error: breakdown groups.harnesses[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.turns removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.tools = null':
    'refused Error: breakdown groups.harnesses[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.tools = -1':
    'refused Error: breakdown groups.harnesses[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.tools = 1.5': 'accepted 6bbaf4ca42fcdb9bdfbbf1c1',
  'breakdown result | breakdown: groups.harnesses.0.tools = "x"':
    'refused Error: breakdown groups.harnesses[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.tools = an empty object':
    'refused Error: breakdown groups.harnesses[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.tools removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.unpricedFreshTokens = null':
    'refused Error: breakdown groups.harnesses[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.unpricedFreshTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.unpricedFreshTokens = -1':
    'refused Error: breakdown groups.harnesses[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.unpricedFreshTokens = 1.5':
    'refused Error: breakdown groups.harnesses[0].unpricedFreshTokens must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.0.unpricedFreshTokens = "x"':
    'refused Error: breakdown groups.harnesses[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.unpricedFreshTokens = an empty object':
    'refused Error: breakdown groups.harnesses[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.0.unpricedFreshTokens removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1 = null':
    'refused Error: breakdown groups.harnesses[1] must be an object',
  'breakdown result | breakdown: groups.harnesses.1 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1 = -1':
    'refused Error: breakdown groups.harnesses[1] must be an object',
  'breakdown result | breakdown: groups.harnesses.1 = 1.5':
    'refused Error: breakdown groups.harnesses[1] must be an object',
  'breakdown result | breakdown: groups.harnesses.1 = "x"':
    'refused Error: breakdown groups.harnesses[1] must be an object',
  'breakdown result | breakdown: groups.harnesses.1 = an empty object':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1 + unknown key':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1 + own __proto__ key':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.key = null':
    'refused Error: breakdown groups.harnesses[1].key must be a string',
  'breakdown result | breakdown: groups.harnesses.1.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.key = -1':
    'refused Error: breakdown groups.harnesses[1].key must be a string',
  'breakdown result | breakdown: groups.harnesses.1.key = 1.5':
    'refused Error: breakdown groups.harnesses[1].key must be a string',
  'breakdown result | breakdown: groups.harnesses.1.key = "x"': 'accepted ca8b5e73a3ab8b156c20ae0d',
  'breakdown result | breakdown: groups.harnesses.1.key = an empty object':
    'refused Error: breakdown groups.harnesses[1].key must be a string',
  'breakdown result | breakdown: groups.harnesses.1.key removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.harness = null':
    'refused Error: breakdown groups.harnesses[1].harness must be a string',
  'breakdown result | breakdown: groups.harnesses.1.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.harness = -1':
    'refused Error: breakdown groups.harnesses[1].harness must be a string',
  'breakdown result | breakdown: groups.harnesses.1.harness = 1.5':
    'refused Error: breakdown groups.harnesses[1].harness must be a string',
  'breakdown result | breakdown: groups.harnesses.1.harness = "x"': 'accepted 2e84893936afe68e90c94267',
  'breakdown result | breakdown: groups.harnesses.1.harness = an empty object':
    'refused Error: breakdown groups.harnesses[1].harness must be a string',
  'breakdown result | breakdown: groups.harnesses.1.harness removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.provider = null':
    'refused Error: breakdown groups.harnesses[1].provider must be a string',
  'breakdown result | breakdown: groups.harnesses.1.provider = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.provider = -1':
    'refused Error: breakdown groups.harnesses[1].provider must be a string',
  'breakdown result | breakdown: groups.harnesses.1.provider = 1.5':
    'refused Error: breakdown groups.harnesses[1].provider must be a string',
  'breakdown result | breakdown: groups.harnesses.1.provider = "x"': 'accepted 1f12db427b58cf59eafc1be4',
  'breakdown result | breakdown: groups.harnesses.1.provider = an empty object':
    'refused Error: breakdown groups.harnesses[1].provider must be a string',
  'breakdown result | breakdown: groups.harnesses.1.provider removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.sessions = null':
    'refused Error: breakdown groups.harnesses[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.sessions = -1':
    'refused Error: breakdown groups.harnesses[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.sessions = 1.5':
    'refused Error: breakdown groups.harnesses[1].sessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.1.sessions = "x"':
    'refused Error: breakdown groups.harnesses[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.sessions = an empty object':
    'refused Error: breakdown groups.harnesses[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.sessions removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.priced = null':
    'refused Error: breakdown groups.harnesses[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.priced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.priced = -1':
    'refused Error: breakdown groups.harnesses[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.priced = 1.5':
    'refused Error: breakdown groups.harnesses[1].priced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.1.priced = "x"':
    'refused Error: breakdown groups.harnesses[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.priced = an empty object':
    'refused Error: breakdown groups.harnesses[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.priced removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.unpriced = null':
    'refused Error: breakdown groups.harnesses[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.unpriced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.unpriced = -1':
    'refused Error: breakdown groups.harnesses[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.unpriced = 1.5':
    'refused Error: breakdown groups.harnesses[1].unpriced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.1.unpriced = "x"':
    'refused Error: breakdown groups.harnesses[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.unpriced = an empty object':
    'refused Error: breakdown groups.harnesses[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.unpriced removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.usageUnavailable = null':
    'refused Error: breakdown groups.harnesses[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.usageUnavailable = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.usageUnavailable = -1':
    'refused Error: breakdown groups.harnesses[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.usageUnavailable = 1.5':
    'refused Error: breakdown groups.harnesses[1].usageUnavailable must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.1.usageUnavailable = "x"':
    'refused Error: breakdown groups.harnesses[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.usageUnavailable = an empty object':
    'refused Error: breakdown groups.harnesses[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.usageUnavailable removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.ambiguous = null':
    'refused Error: breakdown groups.harnesses[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.ambiguous = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.ambiguous = -1':
    'refused Error: breakdown groups.harnesses[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.ambiguous = 1.5':
    'refused Error: breakdown groups.harnesses[1].ambiguous must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.1.ambiguous = "x"':
    'refused Error: breakdown groups.harnesses[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.ambiguous = an empty object':
    'refused Error: breakdown groups.harnesses[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.ambiguous removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.fresh = null':
    'refused Error: breakdown groups.harnesses[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.fresh = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.fresh = -1':
    'refused Error: breakdown groups.harnesses[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.fresh = 1.5': 'accepted 73b02c20c474c2eaffdb4c4c',
  'breakdown result | breakdown: groups.harnesses.1.fresh = "x"':
    'refused Error: breakdown groups.harnesses[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.fresh = an empty object':
    'refused Error: breakdown groups.harnesses[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.fresh removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.inp = null':
    'refused Error: breakdown groups.harnesses[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.inp = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.inp = -1':
    'refused Error: breakdown groups.harnesses[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.inp = 1.5': 'accepted e7474203f135e1a7d931fe77',
  'breakdown result | breakdown: groups.harnesses.1.inp = "x"':
    'refused Error: breakdown groups.harnesses[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.inp = an empty object':
    'refused Error: breakdown groups.harnesses[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.inp removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.cache = null':
    'refused Error: breakdown groups.harnesses[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.cache = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.cache = -1':
    'refused Error: breakdown groups.harnesses[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.cache = 1.5': 'accepted 14892c6de61544f9cf2082fd',
  'breakdown result | breakdown: groups.harnesses.1.cache = "x"':
    'refused Error: breakdown groups.harnesses[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.cache = an empty object':
    'refused Error: breakdown groups.harnesses[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.cache removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.cacheHitPct = null':
    'refused Error: breakdown groups.harnesses[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.1.cacheHitPct = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.cacheHitPct = -1':
    'refused Error: breakdown groups.harnesses[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.1.cacheHitPct = 1.5': 'accepted 0e80b01c818f9142bf039495',
  'breakdown result | breakdown: groups.harnesses.1.cacheHitPct = "x"':
    'refused Error: breakdown groups.harnesses[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.1.cacheHitPct = an empty object':
    'refused Error: breakdown groups.harnesses[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.1.cacheHitPct removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.costSum = null':
    'refused Error: breakdown groups.harnesses[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.costSum = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.costSum = -1':
    'refused Error: breakdown groups.harnesses[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.costSum = 1.5':
    'refused Error: breakdown groups.harnesses[1].priceMeasurement.knownCost must match its aggregate cost',
  'breakdown result | breakdown: groups.harnesses.1.costSum = "x"':
    'refused Error: breakdown groups.harnesses[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.costSum = an empty object':
    'refused Error: breakdown groups.harnesses[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.costSum removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.costPerSession = null': 'accepted ddfc5fb9817a9c63549c3d67',
  'breakdown result | breakdown: groups.harnesses.1.costPerSession = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.costPerSession = -1':
    'refused Error: breakdown groups.harnesses[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.costPerSession = 1.5': 'accepted 197602a9dc9edc9203fce4a2',
  'breakdown result | breakdown: groups.harnesses.1.costPerSession = "x"':
    'refused Error: breakdown groups.harnesses[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.costPerSession = an empty object':
    'refused Error: breakdown groups.harnesses[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.costPerSession removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.medianCost = null': 'accepted 12ff4fc0fa908ee386cb4ea0',
  'breakdown result | breakdown: groups.harnesses.1.medianCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.medianCost = -1':
    'refused Error: breakdown groups.harnesses[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.medianCost = 1.5': 'accepted cbba632eead40323ba17a884',
  'breakdown result | breakdown: groups.harnesses.1.medianCost = "x"':
    'refused Error: breakdown groups.harnesses[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.medianCost = an empty object':
    'refused Error: breakdown groups.harnesses[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.medianCost removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.linesA = null':
    'refused Error: breakdown groups.harnesses[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.linesA = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.linesA = -1':
    'refused Error: breakdown groups.harnesses[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.linesA = 1.5': 'accepted fac3146e90a05d04ff6d53eb',
  'breakdown result | breakdown: groups.harnesses.1.linesA = "x"':
    'refused Error: breakdown groups.harnesses[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.linesA = an empty object':
    'refused Error: breakdown groups.harnesses[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.linesA removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.linesD = null':
    'refused Error: breakdown groups.harnesses[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.linesD = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.linesD = -1':
    'refused Error: breakdown groups.harnesses[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.linesD = 1.5': 'accepted 26f3e1ce1c8ed5338f4af629',
  'breakdown result | breakdown: groups.harnesses.1.linesD = "x"':
    'refused Error: breakdown groups.harnesses[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.linesD = an empty object':
    'refused Error: breakdown groups.harnesses[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.linesD removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.lineCount = null':
    'refused Error: breakdown groups.harnesses[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.lineCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.lineCount = -1':
    'refused Error: breakdown groups.harnesses[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.lineCount = 1.5': 'accepted 32f4ba317a87f7d13e933dee',
  'breakdown result | breakdown: groups.harnesses.1.lineCount = "x"':
    'refused Error: breakdown groups.harnesses[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.lineCount = an empty object':
    'refused Error: breakdown groups.harnesses[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.lineCount removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.costPer100Lines = null': 'accepted 191b7577349c84578f55e051',
  'breakdown result | breakdown: groups.harnesses.1.costPer100Lines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.costPer100Lines = -1':
    'refused Error: breakdown groups.harnesses[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.costPer100Lines = 1.5': 'accepted cbc2d2f4e430a5be722cc8b2',
  'breakdown result | breakdown: groups.harnesses.1.costPer100Lines = "x"':
    'refused Error: breakdown groups.harnesses[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.costPer100Lines = an empty object':
    'refused Error: breakdown groups.harnesses[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.costPer100Lines removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.costPercent = null':
    'refused Error: breakdown groups.harnesses[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.1.costPercent = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.costPercent = -1':
    'refused Error: breakdown groups.harnesses[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.1.costPercent = 1.5': 'accepted 7e618b133f766e3b9e20caee',
  'breakdown result | breakdown: groups.harnesses.1.costPercent = "x"':
    'refused Error: breakdown groups.harnesses[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.1.costPercent = an empty object':
    'refused Error: breakdown groups.harnesses[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnesses.1.costPercent removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.turns = null':
    'refused Error: breakdown groups.harnesses[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.turns = -1':
    'refused Error: breakdown groups.harnesses[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.turns = 1.5': 'accepted 8a0adbc1a0e25482fb237c06',
  'breakdown result | breakdown: groups.harnesses.1.turns = "x"':
    'refused Error: breakdown groups.harnesses[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.turns = an empty object':
    'refused Error: breakdown groups.harnesses[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.turns removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.tools = null':
    'refused Error: breakdown groups.harnesses[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.tools = -1':
    'refused Error: breakdown groups.harnesses[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.tools = 1.5': 'accepted 9a13110b5df239b2dff0bf46',
  'breakdown result | breakdown: groups.harnesses.1.tools = "x"':
    'refused Error: breakdown groups.harnesses[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.tools = an empty object':
    'refused Error: breakdown groups.harnesses[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.tools removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.unpricedFreshTokens = null':
    'refused Error: breakdown groups.harnesses[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.unpricedFreshTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.unpricedFreshTokens = -1':
    'refused Error: breakdown groups.harnesses[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.unpricedFreshTokens = 1.5':
    'refused Error: breakdown groups.harnesses[1].unpricedFreshTokens must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.1.unpricedFreshTokens = "x"':
    'refused Error: breakdown groups.harnesses[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.unpricedFreshTokens = an empty object':
    'refused Error: breakdown groups.harnesses[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnesses.1.unpricedFreshTokens removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders = null':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: groups.harnessProviders = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders = -1':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: groups.harnessProviders = 1.5':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: groups.harnessProviders = "x"':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: groups.harnessProviders = an empty object':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: groups.harnessProviders removed':
    'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders with a leading hole':
    'refused Error: breakdown groups.harnessProviders[0] must be an object',
  'breakdown result | breakdown: groups.harnessProviders with its first element repeated':
    'accepted a76d7f09c2e757750adb19f3',
  'breakdown result | breakdown: groups.harnessProviders.0 = null':
    'refused Error: breakdown groups.harnessProviders[0] must be an object',
  'breakdown result | breakdown: groups.harnessProviders.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0 = -1':
    'refused Error: breakdown groups.harnessProviders[0] must be an object',
  'breakdown result | breakdown: groups.harnessProviders.0 = 1.5':
    'refused Error: breakdown groups.harnessProviders[0] must be an object',
  'breakdown result | breakdown: groups.harnessProviders.0 = "x"':
    'refused Error: breakdown groups.harnessProviders[0] must be an object',
  'breakdown result | breakdown: groups.harnessProviders.0 = an empty object':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0 + unknown key':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0 + own __proto__ key':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.key = null':
    'refused Error: breakdown groups.harnessProviders[0].key must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.key = -1':
    'refused Error: breakdown groups.harnessProviders[0].key must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.key = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].key must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.key = "x"': 'accepted 55da34c2badc347e3cb4a2f6',
  'breakdown result | breakdown: groups.harnessProviders.0.key = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].key must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.key removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.harness = null':
    'refused Error: breakdown groups.harnessProviders[0].harness must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.harness = -1':
    'refused Error: breakdown groups.harnessProviders[0].harness must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.harness = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].harness must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.harness = "x"': 'accepted 80edf34a7cc2ee12eeb7f967',
  'breakdown result | breakdown: groups.harnessProviders.0.harness = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].harness must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.harness removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.provider = null':
    'refused Error: breakdown groups.harnessProviders[0].provider must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.provider = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.provider = -1':
    'refused Error: breakdown groups.harnessProviders[0].provider must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.provider = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].provider must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.provider = "x"': 'accepted b6c6963ee854aeb3f85657c1',
  'breakdown result | breakdown: groups.harnessProviders.0.provider = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].provider must be a string',
  'breakdown result | breakdown: groups.harnessProviders.0.provider removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.sessions = null':
    'refused Error: breakdown groups.harnessProviders[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.sessions = -1':
    'refused Error: breakdown groups.harnessProviders[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.sessions = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].sessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.0.sessions = "x"':
    'refused Error: breakdown groups.harnessProviders[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.sessions = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.sessions removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.priced = null':
    'refused Error: breakdown groups.harnessProviders[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.priced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.priced = -1':
    'refused Error: breakdown groups.harnessProviders[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.priced = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].priced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.0.priced = "x"':
    'refused Error: breakdown groups.harnessProviders[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.priced = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.priced removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.unpriced = null':
    'refused Error: breakdown groups.harnessProviders[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.unpriced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.unpriced = -1':
    'refused Error: breakdown groups.harnessProviders[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.unpriced = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].unpriced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.0.unpriced = "x"':
    'refused Error: breakdown groups.harnessProviders[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.unpriced = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.unpriced removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.usageUnavailable = null':
    'refused Error: breakdown groups.harnessProviders[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.usageUnavailable = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.usageUnavailable = -1':
    'refused Error: breakdown groups.harnessProviders[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.usageUnavailable = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].usageUnavailable must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.0.usageUnavailable = "x"':
    'refused Error: breakdown groups.harnessProviders[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.usageUnavailable = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.usageUnavailable removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.ambiguous = null':
    'refused Error: breakdown groups.harnessProviders[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.ambiguous = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.ambiguous = -1':
    'refused Error: breakdown groups.harnessProviders[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.ambiguous = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].ambiguous must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.0.ambiguous = "x"':
    'refused Error: breakdown groups.harnessProviders[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.ambiguous = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.ambiguous removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.fresh = null':
    'refused Error: breakdown groups.harnessProviders[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.fresh = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.fresh = -1':
    'refused Error: breakdown groups.harnessProviders[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.fresh = 1.5': 'accepted 03121f5249181fc84bb59108',
  'breakdown result | breakdown: groups.harnessProviders.0.fresh = "x"':
    'refused Error: breakdown groups.harnessProviders[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.fresh = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.fresh removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.inp = null':
    'refused Error: breakdown groups.harnessProviders[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.inp = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.inp = -1':
    'refused Error: breakdown groups.harnessProviders[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.inp = 1.5': 'accepted 35b72260f534e734efd5db5c',
  'breakdown result | breakdown: groups.harnessProviders.0.inp = "x"':
    'refused Error: breakdown groups.harnessProviders[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.inp = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.inp removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.cache = null':
    'refused Error: breakdown groups.harnessProviders[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.cache = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.cache = -1':
    'refused Error: breakdown groups.harnessProviders[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.cache = 1.5': 'accepted 0cb352b9945fda10ab48cebb',
  'breakdown result | breakdown: groups.harnessProviders.0.cache = "x"':
    'refused Error: breakdown groups.harnessProviders[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.cache = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.cache removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.cacheHitPct = null':
    'refused Error: breakdown groups.harnessProviders[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.0.cacheHitPct = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.cacheHitPct = -1':
    'refused Error: breakdown groups.harnessProviders[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.0.cacheHitPct = 1.5': 'accepted 10dde6aef9c2587831d9426f',
  'breakdown result | breakdown: groups.harnessProviders.0.cacheHitPct = "x"':
    'refused Error: breakdown groups.harnessProviders[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.0.cacheHitPct = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.0.cacheHitPct removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.costSum = null':
    'refused Error: breakdown groups.harnessProviders[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.costSum = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.costSum = -1':
    'refused Error: breakdown groups.harnessProviders[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.costSum = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].priceMeasurement.knownCost must match its aggregate cost',
  'breakdown result | breakdown: groups.harnessProviders.0.costSum = "x"':
    'refused Error: breakdown groups.harnessProviders[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.costSum = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.costSum removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.costPerSession = null': 'accepted 5c3b5e6efa193e8e6c022ca7',
  'breakdown result | breakdown: groups.harnessProviders.0.costPerSession = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.costPerSession = -1':
    'refused Error: breakdown groups.harnessProviders[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.costPerSession = 1.5': 'accepted 1960ab21dc94cf783d2eec5f',
  'breakdown result | breakdown: groups.harnessProviders.0.costPerSession = "x"':
    'refused Error: breakdown groups.harnessProviders[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.costPerSession = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.costPerSession removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.medianCost = null': 'accepted b0e06c8f2d4c67ba5f892ff6',
  'breakdown result | breakdown: groups.harnessProviders.0.medianCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.medianCost = -1':
    'refused Error: breakdown groups.harnessProviders[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.medianCost = 1.5': 'accepted ef2719b2b95dd1aee4795d65',
  'breakdown result | breakdown: groups.harnessProviders.0.medianCost = "x"':
    'refused Error: breakdown groups.harnessProviders[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.medianCost = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.medianCost removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.linesA = null':
    'refused Error: breakdown groups.harnessProviders[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.linesA = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.linesA = -1':
    'refused Error: breakdown groups.harnessProviders[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.linesA = 1.5': 'accepted bcca67559c0c241e63cbfba0',
  'breakdown result | breakdown: groups.harnessProviders.0.linesA = "x"':
    'refused Error: breakdown groups.harnessProviders[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.linesA = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.linesA removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.linesD = null':
    'refused Error: breakdown groups.harnessProviders[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.linesD = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.linesD = -1':
    'refused Error: breakdown groups.harnessProviders[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.linesD = 1.5': 'accepted bfa4a04e9dca00ae645a714a',
  'breakdown result | breakdown: groups.harnessProviders.0.linesD = "x"':
    'refused Error: breakdown groups.harnessProviders[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.linesD = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.linesD removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.lineCount = null':
    'refused Error: breakdown groups.harnessProviders[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.lineCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.lineCount = -1':
    'refused Error: breakdown groups.harnessProviders[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.lineCount = 1.5': 'accepted 38faae32dffba1b56aa19b67',
  'breakdown result | breakdown: groups.harnessProviders.0.lineCount = "x"':
    'refused Error: breakdown groups.harnessProviders[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.lineCount = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.lineCount removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.costPer100Lines = null': 'accepted 711b6e39bcb611abe2d0b211',
  'breakdown result | breakdown: groups.harnessProviders.0.costPer100Lines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.costPer100Lines = -1':
    'refused Error: breakdown groups.harnessProviders[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.costPer100Lines = 1.5': 'accepted da746c16ff066b7ad3aa532a',
  'breakdown result | breakdown: groups.harnessProviders.0.costPer100Lines = "x"':
    'refused Error: breakdown groups.harnessProviders[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.costPer100Lines = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.costPer100Lines removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.costPercent = null':
    'refused Error: breakdown groups.harnessProviders[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.0.costPercent = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.costPercent = -1':
    'refused Error: breakdown groups.harnessProviders[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.0.costPercent = 1.5': 'accepted f9f8cbf54693ff36080ffa4f',
  'breakdown result | breakdown: groups.harnessProviders.0.costPercent = "x"':
    'refused Error: breakdown groups.harnessProviders[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.0.costPercent = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.0.costPercent removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.turns = null':
    'refused Error: breakdown groups.harnessProviders[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.turns = -1':
    'refused Error: breakdown groups.harnessProviders[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.turns = 1.5': 'accepted 14d7598207e98f5ff9174b52',
  'breakdown result | breakdown: groups.harnessProviders.0.turns = "x"':
    'refused Error: breakdown groups.harnessProviders[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.turns = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.turns removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.tools = null':
    'refused Error: breakdown groups.harnessProviders[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.tools = -1':
    'refused Error: breakdown groups.harnessProviders[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.tools = 1.5': 'accepted b3c192caee5c517bf92d5772',
  'breakdown result | breakdown: groups.harnessProviders.0.tools = "x"':
    'refused Error: breakdown groups.harnessProviders[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.tools = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.tools removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.unpricedFreshTokens = null':
    'refused Error: breakdown groups.harnessProviders[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.unpricedFreshTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.unpricedFreshTokens = -1':
    'refused Error: breakdown groups.harnessProviders[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.unpricedFreshTokens = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].unpricedFreshTokens must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.0.unpricedFreshTokens = "x"':
    'refused Error: breakdown groups.harnessProviders[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.unpricedFreshTokens = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.0.unpricedFreshTokens removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1 = null':
    'refused Error: breakdown groups.harnessProviders[1] must be an object',
  'breakdown result | breakdown: groups.harnessProviders.1 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1 = -1':
    'refused Error: breakdown groups.harnessProviders[1] must be an object',
  'breakdown result | breakdown: groups.harnessProviders.1 = 1.5':
    'refused Error: breakdown groups.harnessProviders[1] must be an object',
  'breakdown result | breakdown: groups.harnessProviders.1 = "x"':
    'refused Error: breakdown groups.harnessProviders[1] must be an object',
  'breakdown result | breakdown: groups.harnessProviders.1 = an empty object':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1 + unknown key':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1 + own __proto__ key':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.key = null':
    'refused Error: breakdown groups.harnessProviders[1].key must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.key = -1':
    'refused Error: breakdown groups.harnessProviders[1].key must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.key = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].key must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.key = "x"': 'accepted 4e16d8588b4fe80159dd3041',
  'breakdown result | breakdown: groups.harnessProviders.1.key = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].key must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.key removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.harness = null':
    'refused Error: breakdown groups.harnessProviders[1].harness must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.harness = -1':
    'refused Error: breakdown groups.harnessProviders[1].harness must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.harness = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].harness must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.harness = "x"': 'accepted f766210ac51c69f0e89cb908',
  'breakdown result | breakdown: groups.harnessProviders.1.harness = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].harness must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.harness removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.provider = null':
    'refused Error: breakdown groups.harnessProviders[1].provider must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.provider = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.provider = -1':
    'refused Error: breakdown groups.harnessProviders[1].provider must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.provider = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].provider must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.provider = "x"': 'accepted d8407787d8375ac2059c03af',
  'breakdown result | breakdown: groups.harnessProviders.1.provider = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].provider must be a string',
  'breakdown result | breakdown: groups.harnessProviders.1.provider removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.sessions = null':
    'refused Error: breakdown groups.harnessProviders[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.sessions = -1':
    'refused Error: breakdown groups.harnessProviders[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.sessions = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].sessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.1.sessions = "x"':
    'refused Error: breakdown groups.harnessProviders[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.sessions = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.sessions removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.priced = null':
    'refused Error: breakdown groups.harnessProviders[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.priced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.priced = -1':
    'refused Error: breakdown groups.harnessProviders[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.priced = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].priced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.1.priced = "x"':
    'refused Error: breakdown groups.harnessProviders[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.priced = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.priced removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.unpriced = null':
    'refused Error: breakdown groups.harnessProviders[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.unpriced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.unpriced = -1':
    'refused Error: breakdown groups.harnessProviders[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.unpriced = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].unpriced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.1.unpriced = "x"':
    'refused Error: breakdown groups.harnessProviders[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.unpriced = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.unpriced removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.usageUnavailable = null':
    'refused Error: breakdown groups.harnessProviders[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.usageUnavailable = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.usageUnavailable = -1':
    'refused Error: breakdown groups.harnessProviders[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.usageUnavailable = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].usageUnavailable must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.1.usageUnavailable = "x"':
    'refused Error: breakdown groups.harnessProviders[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.usageUnavailable = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.usageUnavailable removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.ambiguous = null':
    'refused Error: breakdown groups.harnessProviders[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.ambiguous = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.ambiguous = -1':
    'refused Error: breakdown groups.harnessProviders[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.ambiguous = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].ambiguous must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.1.ambiguous = "x"':
    'refused Error: breakdown groups.harnessProviders[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.ambiguous = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.ambiguous removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.fresh = null':
    'refused Error: breakdown groups.harnessProviders[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.fresh = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.fresh = -1':
    'refused Error: breakdown groups.harnessProviders[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.fresh = 1.5': 'accepted 195b533b13e19d8789d2c7d8',
  'breakdown result | breakdown: groups.harnessProviders.1.fresh = "x"':
    'refused Error: breakdown groups.harnessProviders[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.fresh = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.fresh removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.inp = null':
    'refused Error: breakdown groups.harnessProviders[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.inp = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.inp = -1':
    'refused Error: breakdown groups.harnessProviders[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.inp = 1.5': 'accepted e800d16ff8ac1a825891a1b2',
  'breakdown result | breakdown: groups.harnessProviders.1.inp = "x"':
    'refused Error: breakdown groups.harnessProviders[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.inp = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.inp removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.cache = null':
    'refused Error: breakdown groups.harnessProviders[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.cache = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.cache = -1':
    'refused Error: breakdown groups.harnessProviders[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.cache = 1.5': 'accepted 8cd3ba375b1dd6ef956352d4',
  'breakdown result | breakdown: groups.harnessProviders.1.cache = "x"':
    'refused Error: breakdown groups.harnessProviders[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.cache = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.cache removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.cacheHitPct = null':
    'refused Error: breakdown groups.harnessProviders[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.1.cacheHitPct = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.cacheHitPct = -1':
    'refused Error: breakdown groups.harnessProviders[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.1.cacheHitPct = 1.5': 'accepted 89b30e9fbf34ad1e41e5693b',
  'breakdown result | breakdown: groups.harnessProviders.1.cacheHitPct = "x"':
    'refused Error: breakdown groups.harnessProviders[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.1.cacheHitPct = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.1.cacheHitPct removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.costSum = null':
    'refused Error: breakdown groups.harnessProviders[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.costSum = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.costSum = -1':
    'refused Error: breakdown groups.harnessProviders[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.costSum = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].priceMeasurement.knownCost must match its aggregate cost',
  'breakdown result | breakdown: groups.harnessProviders.1.costSum = "x"':
    'refused Error: breakdown groups.harnessProviders[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.costSum = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.costSum removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.costPerSession = null': 'accepted 7b266d486e9eb6e7db8cb674',
  'breakdown result | breakdown: groups.harnessProviders.1.costPerSession = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.costPerSession = -1':
    'refused Error: breakdown groups.harnessProviders[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.costPerSession = 1.5': 'accepted cf73da84af77db3c07ebe730',
  'breakdown result | breakdown: groups.harnessProviders.1.costPerSession = "x"':
    'refused Error: breakdown groups.harnessProviders[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.costPerSession = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.costPerSession removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.medianCost = null': 'accepted f917212e1e3ef6d33bc381ab',
  'breakdown result | breakdown: groups.harnessProviders.1.medianCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.medianCost = -1':
    'refused Error: breakdown groups.harnessProviders[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.medianCost = 1.5': 'accepted 47f542c421e48a98ab778535',
  'breakdown result | breakdown: groups.harnessProviders.1.medianCost = "x"':
    'refused Error: breakdown groups.harnessProviders[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.medianCost = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.medianCost removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.linesA = null':
    'refused Error: breakdown groups.harnessProviders[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.linesA = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.linesA = -1':
    'refused Error: breakdown groups.harnessProviders[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.linesA = 1.5': 'accepted 1d3c96568914bdc4c0fa84f0',
  'breakdown result | breakdown: groups.harnessProviders.1.linesA = "x"':
    'refused Error: breakdown groups.harnessProviders[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.linesA = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.linesA removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.linesD = null':
    'refused Error: breakdown groups.harnessProviders[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.linesD = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.linesD = -1':
    'refused Error: breakdown groups.harnessProviders[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.linesD = 1.5': 'accepted c8643b951f572f7b50af498f',
  'breakdown result | breakdown: groups.harnessProviders.1.linesD = "x"':
    'refused Error: breakdown groups.harnessProviders[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.linesD = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.linesD removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.lineCount = null':
    'refused Error: breakdown groups.harnessProviders[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.lineCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.lineCount = -1':
    'refused Error: breakdown groups.harnessProviders[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.lineCount = 1.5': 'accepted b32311851e4ceefb30e16d85',
  'breakdown result | breakdown: groups.harnessProviders.1.lineCount = "x"':
    'refused Error: breakdown groups.harnessProviders[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.lineCount = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.lineCount removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.costPer100Lines = null': 'accepted b6dda78b981fadb0b185c3a6',
  'breakdown result | breakdown: groups.harnessProviders.1.costPer100Lines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.costPer100Lines = -1':
    'refused Error: breakdown groups.harnessProviders[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.costPer100Lines = 1.5': 'accepted b1fb57719632c1c71b835555',
  'breakdown result | breakdown: groups.harnessProviders.1.costPer100Lines = "x"':
    'refused Error: breakdown groups.harnessProviders[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.costPer100Lines = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.costPer100Lines removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.costPercent = null':
    'refused Error: breakdown groups.harnessProviders[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.1.costPercent = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.costPercent = -1':
    'refused Error: breakdown groups.harnessProviders[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.1.costPercent = 1.5': 'accepted c21770687744ad934f002c94',
  'breakdown result | breakdown: groups.harnessProviders.1.costPercent = "x"':
    'refused Error: breakdown groups.harnessProviders[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.1.costPercent = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.harnessProviders.1.costPercent removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.turns = null':
    'refused Error: breakdown groups.harnessProviders[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.turns = -1':
    'refused Error: breakdown groups.harnessProviders[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.turns = 1.5': 'accepted 8802019be3d9bd660fc8fb0b',
  'breakdown result | breakdown: groups.harnessProviders.1.turns = "x"':
    'refused Error: breakdown groups.harnessProviders[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.turns = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.turns removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.tools = null':
    'refused Error: breakdown groups.harnessProviders[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.tools = -1':
    'refused Error: breakdown groups.harnessProviders[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.tools = 1.5': 'accepted a6f2f4f59ff412841ee140a5',
  'breakdown result | breakdown: groups.harnessProviders.1.tools = "x"':
    'refused Error: breakdown groups.harnessProviders[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.tools = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.tools removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.unpricedFreshTokens = null':
    'refused Error: breakdown groups.harnessProviders[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.unpricedFreshTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.unpricedFreshTokens = -1':
    'refused Error: breakdown groups.harnessProviders[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.unpricedFreshTokens = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].unpricedFreshTokens must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.1.unpricedFreshTokens = "x"':
    'refused Error: breakdown groups.harnessProviders[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.unpricedFreshTokens = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.harnessProviders.1.unpricedFreshTokens removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models = null': 'refused Error: breakdown groups.models must be an array',
  'breakdown result | breakdown: groups.models = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models = -1': 'refused Error: breakdown groups.models must be an array',
  'breakdown result | breakdown: groups.models = 1.5': 'refused Error: breakdown groups.models must be an array',
  'breakdown result | breakdown: groups.models = "x"': 'refused Error: breakdown groups.models must be an array',
  'breakdown result | breakdown: groups.models = an empty object':
    'refused Error: breakdown groups.models must be an array',
  'breakdown result | breakdown: groups.models removed':
    'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: groups.models with a leading hole':
    'refused Error: breakdown groups.models[0] must be an object',
  'breakdown result | breakdown: groups.models with its first element repeated': 'accepted bcdfb7b81aee2cc898ceea3a',
  'breakdown result | breakdown: groups.models.0 = null': 'refused Error: breakdown groups.models[0] must be an object',
  'breakdown result | breakdown: groups.models.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0 = -1': 'refused Error: breakdown groups.models[0] must be an object',
  'breakdown result | breakdown: groups.models.0 = 1.5': 'refused Error: breakdown groups.models[0] must be an object',
  'breakdown result | breakdown: groups.models.0 = "x"': 'refused Error: breakdown groups.models[0] must be an object',
  'breakdown result | breakdown: groups.models.0 = an empty object':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0 + unknown key':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0 + own __proto__ key':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.key = null':
    'refused Error: breakdown groups.models[0].key must be a string',
  'breakdown result | breakdown: groups.models.0.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.key = -1':
    'refused Error: breakdown groups.models[0].key must be a string',
  'breakdown result | breakdown: groups.models.0.key = 1.5':
    'refused Error: breakdown groups.models[0].key must be a string',
  'breakdown result | breakdown: groups.models.0.key = "x"': 'accepted aa557a62fa5d8e1f78aafb2c',
  'breakdown result | breakdown: groups.models.0.key = an empty object':
    'refused Error: breakdown groups.models[0].key must be a string',
  'breakdown result | breakdown: groups.models.0.key removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.harness = null':
    'refused Error: breakdown groups.models[0].harness must be a string',
  'breakdown result | breakdown: groups.models.0.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.harness = -1':
    'refused Error: breakdown groups.models[0].harness must be a string',
  'breakdown result | breakdown: groups.models.0.harness = 1.5':
    'refused Error: breakdown groups.models[0].harness must be a string',
  'breakdown result | breakdown: groups.models.0.harness = "x"': 'accepted 064e2a2981a10fd069bb87b7',
  'breakdown result | breakdown: groups.models.0.harness = an empty object':
    'refused Error: breakdown groups.models[0].harness must be a string',
  'breakdown result | breakdown: groups.models.0.harness removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.provider = null':
    'refused Error: breakdown groups.models[0].provider must be a string',
  'breakdown result | breakdown: groups.models.0.provider = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.provider = -1':
    'refused Error: breakdown groups.models[0].provider must be a string',
  'breakdown result | breakdown: groups.models.0.provider = 1.5':
    'refused Error: breakdown groups.models[0].provider must be a string',
  'breakdown result | breakdown: groups.models.0.provider = "x"': 'accepted cd5b5853ae5ba3a48c0a4e80',
  'breakdown result | breakdown: groups.models.0.provider = an empty object':
    'refused Error: breakdown groups.models[0].provider must be a string',
  'breakdown result | breakdown: groups.models.0.provider removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.sessions = null':
    'refused Error: breakdown groups.models[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.sessions = -1':
    'refused Error: breakdown groups.models[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.sessions = 1.5':
    'refused Error: breakdown groups.models[0].sessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.0.sessions = "x"':
    'refused Error: breakdown groups.models[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.sessions = an empty object':
    'refused Error: breakdown groups.models[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.sessions removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.priced = null':
    'refused Error: breakdown groups.models[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.priced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.priced = -1':
    'refused Error: breakdown groups.models[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.priced = 1.5':
    'refused Error: breakdown groups.models[0].priced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.0.priced = "x"':
    'refused Error: breakdown groups.models[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.priced = an empty object':
    'refused Error: breakdown groups.models[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.priced removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.unpriced = null':
    'refused Error: breakdown groups.models[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.unpriced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.unpriced = -1':
    'refused Error: breakdown groups.models[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.unpriced = 1.5':
    'refused Error: breakdown groups.models[0].unpriced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.0.unpriced = "x"':
    'refused Error: breakdown groups.models[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.unpriced = an empty object':
    'refused Error: breakdown groups.models[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.unpriced removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.usageUnavailable = null':
    'refused Error: breakdown groups.models[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.usageUnavailable = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.usageUnavailable = -1':
    'refused Error: breakdown groups.models[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.usageUnavailable = 1.5':
    'refused Error: breakdown groups.models[0].usageUnavailable must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.0.usageUnavailable = "x"':
    'refused Error: breakdown groups.models[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.usageUnavailable = an empty object':
    'refused Error: breakdown groups.models[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.usageUnavailable removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.ambiguous = null':
    'refused Error: breakdown groups.models[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.ambiguous = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.ambiguous = -1':
    'refused Error: breakdown groups.models[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.ambiguous = 1.5':
    'refused Error: breakdown groups.models[0].ambiguous must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.0.ambiguous = "x"':
    'refused Error: breakdown groups.models[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.ambiguous = an empty object':
    'refused Error: breakdown groups.models[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.ambiguous removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.fresh = null':
    'refused Error: breakdown groups.models[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.fresh = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.fresh = -1':
    'refused Error: breakdown groups.models[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.fresh = 1.5': 'accepted 83f6a3640d56cbdac005e146',
  'breakdown result | breakdown: groups.models.0.fresh = "x"':
    'refused Error: breakdown groups.models[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.fresh = an empty object':
    'refused Error: breakdown groups.models[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.fresh removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.inp = null':
    'refused Error: breakdown groups.models[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.inp = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.inp = -1':
    'refused Error: breakdown groups.models[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.inp = 1.5': 'accepted a8b68e7022c0930359f2eef7',
  'breakdown result | breakdown: groups.models.0.inp = "x"':
    'refused Error: breakdown groups.models[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.inp = an empty object':
    'refused Error: breakdown groups.models[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.inp removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.cache = null':
    'refused Error: breakdown groups.models[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.cache = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.cache = -1':
    'refused Error: breakdown groups.models[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.cache = 1.5': 'accepted 1dcbdccf55338aa4090dc0a5',
  'breakdown result | breakdown: groups.models.0.cache = "x"':
    'refused Error: breakdown groups.models[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.cache = an empty object':
    'refused Error: breakdown groups.models[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.cache removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.cacheHitPct = null':
    'refused Error: breakdown groups.models[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.0.cacheHitPct = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.cacheHitPct = -1':
    'refused Error: breakdown groups.models[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.0.cacheHitPct = 1.5': 'accepted 6f1ac59832a5554c19779b52',
  'breakdown result | breakdown: groups.models.0.cacheHitPct = "x"':
    'refused Error: breakdown groups.models[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.0.cacheHitPct = an empty object':
    'refused Error: breakdown groups.models[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.0.cacheHitPct removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.costSum = null':
    'refused Error: breakdown groups.models[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.costSum = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.costSum = -1':
    'refused Error: breakdown groups.models[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.costSum = 1.5':
    'refused Error: breakdown groups.models[0].priceMeasurement.knownCost must match its aggregate cost',
  'breakdown result | breakdown: groups.models.0.costSum = "x"':
    'refused Error: breakdown groups.models[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.costSum = an empty object':
    'refused Error: breakdown groups.models[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.costSum removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.costPerSession = null': 'accepted d2601e6631f73e1db003e88e',
  'breakdown result | breakdown: groups.models.0.costPerSession = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.costPerSession = -1':
    'refused Error: breakdown groups.models[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.costPerSession = 1.5': 'accepted df0070eb6b2b4bc9ca4deae8',
  'breakdown result | breakdown: groups.models.0.costPerSession = "x"':
    'refused Error: breakdown groups.models[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.costPerSession = an empty object':
    'refused Error: breakdown groups.models[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.costPerSession removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.medianCost = null': 'accepted 19aef21233f036e86c19e160',
  'breakdown result | breakdown: groups.models.0.medianCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.medianCost = -1':
    'refused Error: breakdown groups.models[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.medianCost = 1.5': 'accepted 743bcdf2f1090d8d591cbe2e',
  'breakdown result | breakdown: groups.models.0.medianCost = "x"':
    'refused Error: breakdown groups.models[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.medianCost = an empty object':
    'refused Error: breakdown groups.models[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.medianCost removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.linesA = null':
    'refused Error: breakdown groups.models[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.linesA = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.linesA = -1':
    'refused Error: breakdown groups.models[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.linesA = 1.5': 'accepted a21613470cec3edfc2a89d70',
  'breakdown result | breakdown: groups.models.0.linesA = "x"':
    'refused Error: breakdown groups.models[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.linesA = an empty object':
    'refused Error: breakdown groups.models[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.linesA removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.linesD = null':
    'refused Error: breakdown groups.models[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.linesD = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.linesD = -1':
    'refused Error: breakdown groups.models[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.linesD = 1.5': 'accepted 4f8a7766612cade8127827e4',
  'breakdown result | breakdown: groups.models.0.linesD = "x"':
    'refused Error: breakdown groups.models[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.linesD = an empty object':
    'refused Error: breakdown groups.models[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.linesD removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.lineCount = null':
    'refused Error: breakdown groups.models[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.lineCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.lineCount = -1':
    'refused Error: breakdown groups.models[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.lineCount = 1.5': 'accepted 6c0d038ebb87948179d92941',
  'breakdown result | breakdown: groups.models.0.lineCount = "x"':
    'refused Error: breakdown groups.models[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.lineCount = an empty object':
    'refused Error: breakdown groups.models[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.lineCount removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.costPer100Lines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.costPer100Lines = -1':
    'refused Error: breakdown groups.models[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.costPer100Lines = 1.5': 'accepted 09364c6b2001818f3d080cae',
  'breakdown result | breakdown: groups.models.0.costPer100Lines = "x"':
    'refused Error: breakdown groups.models[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.costPer100Lines = an empty object':
    'refused Error: breakdown groups.models[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.costPer100Lines removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.costPercent = null':
    'refused Error: breakdown groups.models[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.0.costPercent = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.costPercent = -1':
    'refused Error: breakdown groups.models[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.0.costPercent = 1.5': 'accepted 2f69690f9b106e157ca9dc27',
  'breakdown result | breakdown: groups.models.0.costPercent = "x"':
    'refused Error: breakdown groups.models[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.0.costPercent = an empty object':
    'refused Error: breakdown groups.models[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.0.costPercent removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.turns = null':
    'refused Error: breakdown groups.models[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.turns = -1':
    'refused Error: breakdown groups.models[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.turns = 1.5': 'accepted d019e4aa191eb8950e55be91',
  'breakdown result | breakdown: groups.models.0.turns = "x"':
    'refused Error: breakdown groups.models[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.turns = an empty object':
    'refused Error: breakdown groups.models[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.turns removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.tools = null':
    'refused Error: breakdown groups.models[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.tools = -1':
    'refused Error: breakdown groups.models[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.tools = 1.5': 'accepted 81d4b1029606283528720ef3',
  'breakdown result | breakdown: groups.models.0.tools = "x"':
    'refused Error: breakdown groups.models[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.tools = an empty object':
    'refused Error: breakdown groups.models[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.tools removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.unpricedFreshTokens = null':
    'refused Error: breakdown groups.models[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.unpricedFreshTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.unpricedFreshTokens = -1':
    'refused Error: breakdown groups.models[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.unpricedFreshTokens = 1.5':
    'refused Error: breakdown groups.models[0].unpricedFreshTokens must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.0.unpricedFreshTokens = "x"':
    'refused Error: breakdown groups.models[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.unpricedFreshTokens = an empty object':
    'refused Error: breakdown groups.models[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.0.unpricedFreshTokens removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1 = null': 'refused Error: breakdown groups.models[1] must be an object',
  'breakdown result | breakdown: groups.models.1 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1 = -1': 'refused Error: breakdown groups.models[1] must be an object',
  'breakdown result | breakdown: groups.models.1 = 1.5': 'refused Error: breakdown groups.models[1] must be an object',
  'breakdown result | breakdown: groups.models.1 = "x"': 'refused Error: breakdown groups.models[1] must be an object',
  'breakdown result | breakdown: groups.models.1 = an empty object':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1 + unknown key':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1 + own __proto__ key':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.key = null':
    'refused Error: breakdown groups.models[1].key must be a string',
  'breakdown result | breakdown: groups.models.1.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.key = -1':
    'refused Error: breakdown groups.models[1].key must be a string',
  'breakdown result | breakdown: groups.models.1.key = 1.5':
    'refused Error: breakdown groups.models[1].key must be a string',
  'breakdown result | breakdown: groups.models.1.key = "x"': 'accepted fe5d6bc831c6e7e65f7f1671',
  'breakdown result | breakdown: groups.models.1.key = an empty object':
    'refused Error: breakdown groups.models[1].key must be a string',
  'breakdown result | breakdown: groups.models.1.key removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.harness = null':
    'refused Error: breakdown groups.models[1].harness must be a string',
  'breakdown result | breakdown: groups.models.1.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.harness = -1':
    'refused Error: breakdown groups.models[1].harness must be a string',
  'breakdown result | breakdown: groups.models.1.harness = 1.5':
    'refused Error: breakdown groups.models[1].harness must be a string',
  'breakdown result | breakdown: groups.models.1.harness = "x"': 'accepted 157411a47a4e47103630020d',
  'breakdown result | breakdown: groups.models.1.harness = an empty object':
    'refused Error: breakdown groups.models[1].harness must be a string',
  'breakdown result | breakdown: groups.models.1.harness removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.provider = null':
    'refused Error: breakdown groups.models[1].provider must be a string',
  'breakdown result | breakdown: groups.models.1.provider = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.provider = -1':
    'refused Error: breakdown groups.models[1].provider must be a string',
  'breakdown result | breakdown: groups.models.1.provider = 1.5':
    'refused Error: breakdown groups.models[1].provider must be a string',
  'breakdown result | breakdown: groups.models.1.provider = "x"': 'accepted d7a4f04ba3ef7537e0eefac4',
  'breakdown result | breakdown: groups.models.1.provider = an empty object':
    'refused Error: breakdown groups.models[1].provider must be a string',
  'breakdown result | breakdown: groups.models.1.provider removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.sessions = null':
    'refused Error: breakdown groups.models[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.sessions = -1':
    'refused Error: breakdown groups.models[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.sessions = 1.5':
    'refused Error: breakdown groups.models[1].sessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.1.sessions = "x"':
    'refused Error: breakdown groups.models[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.sessions = an empty object':
    'refused Error: breakdown groups.models[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.sessions removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.priced = null':
    'refused Error: breakdown groups.models[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.priced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.priced = -1':
    'refused Error: breakdown groups.models[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.priced = 1.5':
    'refused Error: breakdown groups.models[1].priced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.1.priced = "x"':
    'refused Error: breakdown groups.models[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.priced = an empty object':
    'refused Error: breakdown groups.models[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.priced removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.unpriced = null':
    'refused Error: breakdown groups.models[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.unpriced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.unpriced = -1':
    'refused Error: breakdown groups.models[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.unpriced = 1.5':
    'refused Error: breakdown groups.models[1].unpriced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.1.unpriced = "x"':
    'refused Error: breakdown groups.models[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.unpriced = an empty object':
    'refused Error: breakdown groups.models[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.unpriced removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.usageUnavailable = null':
    'refused Error: breakdown groups.models[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.usageUnavailable = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.usageUnavailable = -1':
    'refused Error: breakdown groups.models[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.usageUnavailable = 1.5':
    'refused Error: breakdown groups.models[1].usageUnavailable must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.1.usageUnavailable = "x"':
    'refused Error: breakdown groups.models[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.usageUnavailable = an empty object':
    'refused Error: breakdown groups.models[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.usageUnavailable removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.ambiguous = null':
    'refused Error: breakdown groups.models[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.ambiguous = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.ambiguous = -1':
    'refused Error: breakdown groups.models[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.ambiguous = 1.5':
    'refused Error: breakdown groups.models[1].ambiguous must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.1.ambiguous = "x"':
    'refused Error: breakdown groups.models[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.ambiguous = an empty object':
    'refused Error: breakdown groups.models[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.ambiguous removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.fresh = null':
    'refused Error: breakdown groups.models[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.fresh = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.fresh = -1':
    'refused Error: breakdown groups.models[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.fresh = 1.5': 'accepted c39fdf335cd40512507f882f',
  'breakdown result | breakdown: groups.models.1.fresh = "x"':
    'refused Error: breakdown groups.models[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.fresh = an empty object':
    'refused Error: breakdown groups.models[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.fresh removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.inp = null':
    'refused Error: breakdown groups.models[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.inp = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.inp = -1':
    'refused Error: breakdown groups.models[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.inp = 1.5': 'accepted 58de6af07886b2ea96321493',
  'breakdown result | breakdown: groups.models.1.inp = "x"':
    'refused Error: breakdown groups.models[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.inp = an empty object':
    'refused Error: breakdown groups.models[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.inp removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.cache = null':
    'refused Error: breakdown groups.models[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.cache = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.cache = -1':
    'refused Error: breakdown groups.models[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.cache = 1.5': 'accepted c1d9d8316b7c5374147da213',
  'breakdown result | breakdown: groups.models.1.cache = "x"':
    'refused Error: breakdown groups.models[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.cache = an empty object':
    'refused Error: breakdown groups.models[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.cache removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.cacheHitPct = null':
    'refused Error: breakdown groups.models[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.1.cacheHitPct = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.cacheHitPct = -1':
    'refused Error: breakdown groups.models[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.1.cacheHitPct = 1.5': 'accepted ec60cc138e8166903a2e77e4',
  'breakdown result | breakdown: groups.models.1.cacheHitPct = "x"':
    'refused Error: breakdown groups.models[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.1.cacheHitPct = an empty object':
    'refused Error: breakdown groups.models[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.1.cacheHitPct removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.costSum = null':
    'refused Error: breakdown groups.models[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.costSum = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.costSum = -1':
    'refused Error: breakdown groups.models[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.costSum = 1.5':
    'refused Error: breakdown groups.models[1].priceMeasurement.knownCost must match its aggregate cost',
  'breakdown result | breakdown: groups.models.1.costSum = "x"':
    'refused Error: breakdown groups.models[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.costSum = an empty object':
    'refused Error: breakdown groups.models[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.costSum removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.costPerSession = null': 'accepted 649f1d95e7ec333cb66d3344',
  'breakdown result | breakdown: groups.models.1.costPerSession = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.costPerSession = -1':
    'refused Error: breakdown groups.models[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.costPerSession = 1.5': 'accepted ed54c14e95cf03cd965b88dc',
  'breakdown result | breakdown: groups.models.1.costPerSession = "x"':
    'refused Error: breakdown groups.models[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.costPerSession = an empty object':
    'refused Error: breakdown groups.models[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.costPerSession removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.medianCost = null': 'accepted b35f2478deadefba48c6eacf',
  'breakdown result | breakdown: groups.models.1.medianCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.medianCost = -1':
    'refused Error: breakdown groups.models[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.medianCost = 1.5': 'accepted cfd294d2f75cd2f9b357e0e7',
  'breakdown result | breakdown: groups.models.1.medianCost = "x"':
    'refused Error: breakdown groups.models[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.medianCost = an empty object':
    'refused Error: breakdown groups.models[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.medianCost removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.linesA = null':
    'refused Error: breakdown groups.models[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.linesA = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.linesA = -1':
    'refused Error: breakdown groups.models[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.linesA = 1.5': 'accepted 2124de635b0cfc8d58ac0fff',
  'breakdown result | breakdown: groups.models.1.linesA = "x"':
    'refused Error: breakdown groups.models[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.linesA = an empty object':
    'refused Error: breakdown groups.models[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.linesA removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.linesD = null':
    'refused Error: breakdown groups.models[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.linesD = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.linesD = -1':
    'refused Error: breakdown groups.models[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.linesD = 1.5': 'accepted 802ca0bd9362cd57419cc4a7',
  'breakdown result | breakdown: groups.models.1.linesD = "x"':
    'refused Error: breakdown groups.models[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.linesD = an empty object':
    'refused Error: breakdown groups.models[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.linesD removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.lineCount = null':
    'refused Error: breakdown groups.models[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.lineCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.lineCount = -1':
    'refused Error: breakdown groups.models[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.lineCount = 1.5': 'accepted 3516c8cd1d6d04bf1cb7a334',
  'breakdown result | breakdown: groups.models.1.lineCount = "x"':
    'refused Error: breakdown groups.models[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.lineCount = an empty object':
    'refused Error: breakdown groups.models[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.lineCount removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.costPer100Lines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.costPer100Lines = -1':
    'refused Error: breakdown groups.models[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.costPer100Lines = 1.5': 'accepted 493fa6eaf8871e629e8a854b',
  'breakdown result | breakdown: groups.models.1.costPer100Lines = "x"':
    'refused Error: breakdown groups.models[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.costPer100Lines = an empty object':
    'refused Error: breakdown groups.models[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.costPer100Lines removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.costPercent = null':
    'refused Error: breakdown groups.models[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.1.costPercent = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.costPercent = -1':
    'refused Error: breakdown groups.models[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.1.costPercent = 1.5': 'accepted 54e4d7ac77d13b71602ccc43',
  'breakdown result | breakdown: groups.models.1.costPercent = "x"':
    'refused Error: breakdown groups.models[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.1.costPercent = an empty object':
    'refused Error: breakdown groups.models[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.models.1.costPercent removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.turns = null':
    'refused Error: breakdown groups.models[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.turns = -1':
    'refused Error: breakdown groups.models[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.turns = 1.5': 'accepted 50418c0056e1aa91def80c65',
  'breakdown result | breakdown: groups.models.1.turns = "x"':
    'refused Error: breakdown groups.models[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.turns = an empty object':
    'refused Error: breakdown groups.models[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.turns removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.tools = null':
    'refused Error: breakdown groups.models[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.tools = -1':
    'refused Error: breakdown groups.models[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.tools = 1.5': 'accepted 5262aa082643e7c04d6ab520',
  'breakdown result | breakdown: groups.models.1.tools = "x"':
    'refused Error: breakdown groups.models[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.tools = an empty object':
    'refused Error: breakdown groups.models[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.tools removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.unpricedFreshTokens = null':
    'refused Error: breakdown groups.models[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.unpricedFreshTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.unpricedFreshTokens = -1':
    'refused Error: breakdown groups.models[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.unpricedFreshTokens = 1.5':
    'refused Error: breakdown groups.models[1].unpricedFreshTokens must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.1.unpricedFreshTokens = "x"':
    'refused Error: breakdown groups.models[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.unpricedFreshTokens = an empty object':
    'refused Error: breakdown groups.models[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.models.1.unpricedFreshTokens removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects = null': 'refused Error: breakdown groups.projects must be an array',
  'breakdown result | breakdown: groups.projects = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects = -1': 'refused Error: breakdown groups.projects must be an array',
  'breakdown result | breakdown: groups.projects = 1.5': 'refused Error: breakdown groups.projects must be an array',
  'breakdown result | breakdown: groups.projects = "x"': 'refused Error: breakdown groups.projects must be an array',
  'breakdown result | breakdown: groups.projects = an empty object':
    'refused Error: breakdown groups.projects must be an array',
  'breakdown result | breakdown: groups.projects removed':
    'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: groups.projects with a leading hole':
    'refused Error: breakdown groups.projects[0] must be an object',
  'breakdown result | breakdown: groups.projects with its first element repeated': 'accepted 7a5816701cc4e98318a17046',
  'breakdown result | breakdown: groups.projects.0 = null':
    'refused Error: breakdown groups.projects[0] must be an object',
  'breakdown result | breakdown: groups.projects.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0 = -1':
    'refused Error: breakdown groups.projects[0] must be an object',
  'breakdown result | breakdown: groups.projects.0 = 1.5':
    'refused Error: breakdown groups.projects[0] must be an object',
  'breakdown result | breakdown: groups.projects.0 = "x"':
    'refused Error: breakdown groups.projects[0] must be an object',
  'breakdown result | breakdown: groups.projects.0 = an empty object':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0 + unknown key':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0 + own __proto__ key':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.lineMeasurement = null':
    'refused Error: breakdown groups.projects[0].lineMeasurement must be an object',
  'breakdown result | breakdown: groups.projects.0.lineMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.lineMeasurement = -1':
    'refused Error: breakdown groups.projects[0].lineMeasurement must be an object',
  'breakdown result | breakdown: groups.projects.0.lineMeasurement = 1.5':
    'refused Error: breakdown groups.projects[0].lineMeasurement must be an object',
  'breakdown result | breakdown: groups.projects.0.lineMeasurement = "x"':
    'refused Error: breakdown groups.projects[0].lineMeasurement must be an object',
  'breakdown result | breakdown: groups.projects.0.lineMeasurement = an empty object':
    'refused Error: breakdown groups.projects[0].lineMeasurement has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.lineMeasurement removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.lineMeasurement + unknown key':
    'refused Error: breakdown groups.projects[0].lineMeasurement has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.lineMeasurement + own __proto__ key':
    'refused Error: breakdown groups.projects[0].lineMeasurement has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.linesAdded = null':
    'refused Error: breakdown groups.projects[0].linesAdded must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.linesAdded = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.linesAdded = -1':
    'refused Error: breakdown groups.projects[0].linesAdded must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.linesAdded = 1.5': 'accepted 30b340ceb1d68766765e2973',
  'breakdown result | breakdown: groups.projects.0.linesAdded = "x"':
    'refused Error: breakdown groups.projects[0].linesAdded must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.linesAdded = an empty object':
    'refused Error: breakdown groups.projects[0].linesAdded must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.linesAdded removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.linesDeleted = null':
    'refused Error: breakdown groups.projects[0].linesDeleted must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.linesDeleted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.linesDeleted = -1':
    'refused Error: breakdown groups.projects[0].linesDeleted must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.linesDeleted = 1.5': 'accepted 9488076ef9c956c00245dc1a',
  'breakdown result | breakdown: groups.projects.0.linesDeleted = "x"':
    'refused Error: breakdown groups.projects[0].linesDeleted must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.linesDeleted = an empty object':
    'refused Error: breakdown groups.projects[0].linesDeleted must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.linesDeleted removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.cache = null':
    'refused Error: breakdown groups.projects[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.cache = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.cache = -1':
    'refused Error: breakdown groups.projects[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.cache = 1.5': 'accepted ee641f403b99c3d4dee6208e',
  'breakdown result | breakdown: groups.projects.0.cache = "x"':
    'refused Error: breakdown groups.projects[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.cache = an empty object':
    'refused Error: breakdown groups.projects[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.cache removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.cost = null':
    'refused Error: breakdown groups.projects[0].cost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.cost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.cost = -1':
    'refused Error: breakdown groups.projects[0].cost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.cost = 1.5':
    'refused Error: breakdown groups.projects[0].priceMeasurement.knownCost must match its aggregate cost',
  'breakdown result | breakdown: groups.projects.0.cost = "x"':
    'refused Error: breakdown groups.projects[0].cost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.cost = an empty object':
    'refused Error: breakdown groups.projects[0].cost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.cost removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.fresh = null':
    'refused Error: breakdown groups.projects[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.fresh = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.fresh = -1':
    'refused Error: breakdown groups.projects[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.fresh = 1.5': 'accepted a9b5dbe298cc70d124a94a94',
  'breakdown result | breakdown: groups.projects.0.fresh = "x"':
    'refused Error: breakdown groups.projects[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.fresh = an empty object':
    'refused Error: breakdown groups.projects[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.fresh removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.key = null':
    'refused Error: breakdown groups.projects[0].key must be a string',
  'breakdown result | breakdown: groups.projects.0.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.key = -1':
    'refused Error: breakdown groups.projects[0].key must be a string',
  'breakdown result | breakdown: groups.projects.0.key = 1.5':
    'refused Error: breakdown groups.projects[0].key must be a string',
  'breakdown result | breakdown: groups.projects.0.key = "x"': 'accepted 3ac275b09e2e07a50f32f902',
  'breakdown result | breakdown: groups.projects.0.key = an empty object':
    'refused Error: breakdown groups.projects[0].key must be a string',
  'breakdown result | breakdown: groups.projects.0.key removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.label = null':
    'refused Error: breakdown groups.projects[0].label must be a string',
  'breakdown result | breakdown: groups.projects.0.label = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.label = -1':
    'refused Error: breakdown groups.projects[0].label must be a string',
  'breakdown result | breakdown: groups.projects.0.label = 1.5':
    'refused Error: breakdown groups.projects[0].label must be a string',
  'breakdown result | breakdown: groups.projects.0.label = "x"': 'accepted a7a7e365ca11073ee4e6e5c8',
  'breakdown result | breakdown: groups.projects.0.label = an empty object':
    'refused Error: breakdown groups.projects[0].label must be a string',
  'breakdown result | breakdown: groups.projects.0.label removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.priced = null':
    'refused Error: breakdown groups.projects[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.priced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.priced = -1':
    'refused Error: breakdown groups.projects[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.priced = 1.5':
    'refused Error: breakdown groups.projects[0].priced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.0.priced = "x"':
    'refused Error: breakdown groups.projects[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.priced = an empty object':
    'refused Error: breakdown groups.projects[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.priced removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.sessions = null':
    'refused Error: breakdown groups.projects[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.sessions = -1':
    'refused Error: breakdown groups.projects[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.sessions = 1.5':
    'refused Error: breakdown groups.projects[0].sessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.0.sessions = "x"':
    'refused Error: breakdown groups.projects[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.sessions = an empty object':
    'refused Error: breakdown groups.projects[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.sessions removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.tools = null':
    'refused Error: breakdown groups.projects[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.tools = -1':
    'refused Error: breakdown groups.projects[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.tools = 1.5': 'accepted 7e0613bdc80d36698f826855',
  'breakdown result | breakdown: groups.projects.0.tools = "x"':
    'refused Error: breakdown groups.projects[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.tools = an empty object':
    'refused Error: breakdown groups.projects[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.tools removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.turns = null':
    'refused Error: breakdown groups.projects[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.turns = -1':
    'refused Error: breakdown groups.projects[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.turns = 1.5': 'accepted 84bbdd071f3cd2ab0d1e8fa5',
  'breakdown result | breakdown: groups.projects.0.turns = "x"':
    'refused Error: breakdown groups.projects[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.turns = an empty object':
    'refused Error: breakdown groups.projects[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.0.turns removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1 = null':
    'refused Error: breakdown groups.projects[1] must be an object',
  'breakdown result | breakdown: groups.projects.1 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1 = -1':
    'refused Error: breakdown groups.projects[1] must be an object',
  'breakdown result | breakdown: groups.projects.1 = 1.5':
    'refused Error: breakdown groups.projects[1] must be an object',
  'breakdown result | breakdown: groups.projects.1 = "x"':
    'refused Error: breakdown groups.projects[1] must be an object',
  'breakdown result | breakdown: groups.projects.1 = an empty object':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1 + unknown key':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1 + own __proto__ key':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.lineMeasurement = null':
    'refused Error: breakdown groups.projects[1].lineMeasurement must be an object',
  'breakdown result | breakdown: groups.projects.1.lineMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.lineMeasurement = -1':
    'refused Error: breakdown groups.projects[1].lineMeasurement must be an object',
  'breakdown result | breakdown: groups.projects.1.lineMeasurement = 1.5':
    'refused Error: breakdown groups.projects[1].lineMeasurement must be an object',
  'breakdown result | breakdown: groups.projects.1.lineMeasurement = "x"':
    'refused Error: breakdown groups.projects[1].lineMeasurement must be an object',
  'breakdown result | breakdown: groups.projects.1.lineMeasurement = an empty object':
    'refused Error: breakdown groups.projects[1].lineMeasurement has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.lineMeasurement removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.lineMeasurement + unknown key':
    'refused Error: breakdown groups.projects[1].lineMeasurement has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.lineMeasurement + own __proto__ key':
    'refused Error: breakdown groups.projects[1].lineMeasurement has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.linesAdded = null':
    'refused Error: breakdown groups.projects[1].linesAdded must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.linesAdded = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.linesAdded = -1':
    'refused Error: breakdown groups.projects[1].linesAdded must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.linesAdded = 1.5': 'accepted c0d12f7caa880f9dfd643eac',
  'breakdown result | breakdown: groups.projects.1.linesAdded = "x"':
    'refused Error: breakdown groups.projects[1].linesAdded must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.linesAdded = an empty object':
    'refused Error: breakdown groups.projects[1].linesAdded must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.linesAdded removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.linesDeleted = null':
    'refused Error: breakdown groups.projects[1].linesDeleted must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.linesDeleted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.linesDeleted = -1':
    'refused Error: breakdown groups.projects[1].linesDeleted must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.linesDeleted = 1.5': 'accepted 26aa6210598b93ef556de50e',
  'breakdown result | breakdown: groups.projects.1.linesDeleted = "x"':
    'refused Error: breakdown groups.projects[1].linesDeleted must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.linesDeleted = an empty object':
    'refused Error: breakdown groups.projects[1].linesDeleted must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.linesDeleted removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.cache = null':
    'refused Error: breakdown groups.projects[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.cache = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.cache = -1':
    'refused Error: breakdown groups.projects[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.cache = 1.5': 'accepted f2ca4267b946b56d8494cafc',
  'breakdown result | breakdown: groups.projects.1.cache = "x"':
    'refused Error: breakdown groups.projects[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.cache = an empty object':
    'refused Error: breakdown groups.projects[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.cache removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.cost = null':
    'refused Error: breakdown groups.projects[1].cost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.cost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.cost = -1':
    'refused Error: breakdown groups.projects[1].cost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.cost = 1.5':
    'refused Error: breakdown groups.projects[1].priceMeasurement.knownCost must match its aggregate cost',
  'breakdown result | breakdown: groups.projects.1.cost = "x"':
    'refused Error: breakdown groups.projects[1].cost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.cost = an empty object':
    'refused Error: breakdown groups.projects[1].cost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.cost removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.fresh = null':
    'refused Error: breakdown groups.projects[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.fresh = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.fresh = -1':
    'refused Error: breakdown groups.projects[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.fresh = 1.5': 'accepted 2e2224005df2610db39065a8',
  'breakdown result | breakdown: groups.projects.1.fresh = "x"':
    'refused Error: breakdown groups.projects[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.fresh = an empty object':
    'refused Error: breakdown groups.projects[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.fresh removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.key = null':
    'refused Error: breakdown groups.projects[1].key must be a string',
  'breakdown result | breakdown: groups.projects.1.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.key = -1':
    'refused Error: breakdown groups.projects[1].key must be a string',
  'breakdown result | breakdown: groups.projects.1.key = 1.5':
    'refused Error: breakdown groups.projects[1].key must be a string',
  'breakdown result | breakdown: groups.projects.1.key = "x"': 'accepted 00c488facd9949997df11452',
  'breakdown result | breakdown: groups.projects.1.key = an empty object':
    'refused Error: breakdown groups.projects[1].key must be a string',
  'breakdown result | breakdown: groups.projects.1.key removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.label = null':
    'refused Error: breakdown groups.projects[1].label must be a string',
  'breakdown result | breakdown: groups.projects.1.label = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.label = -1':
    'refused Error: breakdown groups.projects[1].label must be a string',
  'breakdown result | breakdown: groups.projects.1.label = 1.5':
    'refused Error: breakdown groups.projects[1].label must be a string',
  'breakdown result | breakdown: groups.projects.1.label = "x"': 'accepted f42c81dbc0393d7c9aa570ca',
  'breakdown result | breakdown: groups.projects.1.label = an empty object':
    'refused Error: breakdown groups.projects[1].label must be a string',
  'breakdown result | breakdown: groups.projects.1.label removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.priced = null':
    'refused Error: breakdown groups.projects[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.priced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.priced = -1':
    'refused Error: breakdown groups.projects[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.priced = 1.5':
    'refused Error: breakdown groups.projects[1].priced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.1.priced = "x"':
    'refused Error: breakdown groups.projects[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.priced = an empty object':
    'refused Error: breakdown groups.projects[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.priced removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.sessions = null':
    'refused Error: breakdown groups.projects[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.sessions = -1':
    'refused Error: breakdown groups.projects[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.sessions = 1.5':
    'refused Error: breakdown groups.projects[1].sessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.1.sessions = "x"':
    'refused Error: breakdown groups.projects[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.sessions = an empty object':
    'refused Error: breakdown groups.projects[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.sessions removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.tools = null':
    'refused Error: breakdown groups.projects[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.tools = -1':
    'refused Error: breakdown groups.projects[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.tools = 1.5': 'accepted 9382e320b9a9c4166cfa52b9',
  'breakdown result | breakdown: groups.projects.1.tools = "x"':
    'refused Error: breakdown groups.projects[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.tools = an empty object':
    'refused Error: breakdown groups.projects[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.tools removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.turns = null':
    'refused Error: breakdown groups.projects[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.turns = -1':
    'refused Error: breakdown groups.projects[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.turns = 1.5': 'accepted 8209692398f515c1a2576415',
  'breakdown result | breakdown: groups.projects.1.turns = "x"':
    'refused Error: breakdown groups.projects[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.turns = an empty object':
    'refused Error: breakdown groups.projects[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.projects.1.turns removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers = null': 'refused Error: breakdown groups.providers must be an array',
  'breakdown result | breakdown: groups.providers = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers = -1': 'refused Error: breakdown groups.providers must be an array',
  'breakdown result | breakdown: groups.providers = 1.5': 'refused Error: breakdown groups.providers must be an array',
  'breakdown result | breakdown: groups.providers = "x"': 'refused Error: breakdown groups.providers must be an array',
  'breakdown result | breakdown: groups.providers = an empty object':
    'refused Error: breakdown groups.providers must be an array',
  'breakdown result | breakdown: groups.providers removed':
    'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: groups.providers with a leading hole':
    'refused Error: breakdown groups.providers[0] must be an object',
  'breakdown result | breakdown: groups.providers with its first element repeated': 'accepted f67670a440633d1de4caefbd',
  'breakdown result | breakdown: groups.providers.0 = null':
    'refused Error: breakdown groups.providers[0] must be an object',
  'breakdown result | breakdown: groups.providers.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0 = -1':
    'refused Error: breakdown groups.providers[0] must be an object',
  'breakdown result | breakdown: groups.providers.0 = 1.5':
    'refused Error: breakdown groups.providers[0] must be an object',
  'breakdown result | breakdown: groups.providers.0 = "x"':
    'refused Error: breakdown groups.providers[0] must be an object',
  'breakdown result | breakdown: groups.providers.0 = an empty object':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0 + unknown key':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0 + own __proto__ key':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.key = null':
    'refused Error: breakdown groups.providers[0].key must be a string',
  'breakdown result | breakdown: groups.providers.0.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.key = -1':
    'refused Error: breakdown groups.providers[0].key must be a string',
  'breakdown result | breakdown: groups.providers.0.key = 1.5':
    'refused Error: breakdown groups.providers[0].key must be a string',
  'breakdown result | breakdown: groups.providers.0.key = "x"': 'accepted 58037b7af6b2ea0a08018b3c',
  'breakdown result | breakdown: groups.providers.0.key = an empty object':
    'refused Error: breakdown groups.providers[0].key must be a string',
  'breakdown result | breakdown: groups.providers.0.key removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.harness = null':
    'refused Error: breakdown groups.providers[0].harness must be a string',
  'breakdown result | breakdown: groups.providers.0.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.harness = -1':
    'refused Error: breakdown groups.providers[0].harness must be a string',
  'breakdown result | breakdown: groups.providers.0.harness = 1.5':
    'refused Error: breakdown groups.providers[0].harness must be a string',
  'breakdown result | breakdown: groups.providers.0.harness = "x"': 'accepted 37e4fe3fa3e2f63f46e8b29f',
  'breakdown result | breakdown: groups.providers.0.harness = an empty object':
    'refused Error: breakdown groups.providers[0].harness must be a string',
  'breakdown result | breakdown: groups.providers.0.harness removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.provider = null':
    'refused Error: breakdown groups.providers[0].provider must be a string',
  'breakdown result | breakdown: groups.providers.0.provider = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.provider = -1':
    'refused Error: breakdown groups.providers[0].provider must be a string',
  'breakdown result | breakdown: groups.providers.0.provider = 1.5':
    'refused Error: breakdown groups.providers[0].provider must be a string',
  'breakdown result | breakdown: groups.providers.0.provider = "x"': 'accepted 7187f457dffd5c9002943b1c',
  'breakdown result | breakdown: groups.providers.0.provider = an empty object':
    'refused Error: breakdown groups.providers[0].provider must be a string',
  'breakdown result | breakdown: groups.providers.0.provider removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.sessions = null':
    'refused Error: breakdown groups.providers[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.sessions = -1':
    'refused Error: breakdown groups.providers[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.sessions = 1.5':
    'refused Error: breakdown groups.providers[0].sessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.0.sessions = "x"':
    'refused Error: breakdown groups.providers[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.sessions = an empty object':
    'refused Error: breakdown groups.providers[0].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.sessions removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.priced = null':
    'refused Error: breakdown groups.providers[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.priced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.priced = -1':
    'refused Error: breakdown groups.providers[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.priced = 1.5':
    'refused Error: breakdown groups.providers[0].priced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.0.priced = "x"':
    'refused Error: breakdown groups.providers[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.priced = an empty object':
    'refused Error: breakdown groups.providers[0].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.priced removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.unpriced = null':
    'refused Error: breakdown groups.providers[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.unpriced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.unpriced = -1':
    'refused Error: breakdown groups.providers[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.unpriced = 1.5':
    'refused Error: breakdown groups.providers[0].unpriced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.0.unpriced = "x"':
    'refused Error: breakdown groups.providers[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.unpriced = an empty object':
    'refused Error: breakdown groups.providers[0].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.unpriced removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.usageUnavailable = null':
    'refused Error: breakdown groups.providers[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.usageUnavailable = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.usageUnavailable = -1':
    'refused Error: breakdown groups.providers[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.usageUnavailable = 1.5':
    'refused Error: breakdown groups.providers[0].usageUnavailable must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.0.usageUnavailable = "x"':
    'refused Error: breakdown groups.providers[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.usageUnavailable = an empty object':
    'refused Error: breakdown groups.providers[0].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.usageUnavailable removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.ambiguous = null':
    'refused Error: breakdown groups.providers[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.ambiguous = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.ambiguous = -1':
    'refused Error: breakdown groups.providers[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.ambiguous = 1.5':
    'refused Error: breakdown groups.providers[0].ambiguous must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.0.ambiguous = "x"':
    'refused Error: breakdown groups.providers[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.ambiguous = an empty object':
    'refused Error: breakdown groups.providers[0].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.ambiguous removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.fresh = null':
    'refused Error: breakdown groups.providers[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.fresh = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.fresh = -1':
    'refused Error: breakdown groups.providers[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.fresh = 1.5': 'accepted 72508d9ec21eca2b944f3f22',
  'breakdown result | breakdown: groups.providers.0.fresh = "x"':
    'refused Error: breakdown groups.providers[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.fresh = an empty object':
    'refused Error: breakdown groups.providers[0].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.fresh removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.inp = null':
    'refused Error: breakdown groups.providers[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.inp = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.inp = -1':
    'refused Error: breakdown groups.providers[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.inp = 1.5': 'accepted 0a4200536001a76d3eb76e0c',
  'breakdown result | breakdown: groups.providers.0.inp = "x"':
    'refused Error: breakdown groups.providers[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.inp = an empty object':
    'refused Error: breakdown groups.providers[0].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.inp removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.cache = null':
    'refused Error: breakdown groups.providers[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.cache = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.cache = -1':
    'refused Error: breakdown groups.providers[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.cache = 1.5': 'accepted 795465fb260b54a298896e60',
  'breakdown result | breakdown: groups.providers.0.cache = "x"':
    'refused Error: breakdown groups.providers[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.cache = an empty object':
    'refused Error: breakdown groups.providers[0].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.cache removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.cacheHitPct = null':
    'refused Error: breakdown groups.providers[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.0.cacheHitPct = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.cacheHitPct = -1':
    'refused Error: breakdown groups.providers[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.0.cacheHitPct = 1.5': 'accepted aac71c870961a3ed76827ebb',
  'breakdown result | breakdown: groups.providers.0.cacheHitPct = "x"':
    'refused Error: breakdown groups.providers[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.0.cacheHitPct = an empty object':
    'refused Error: breakdown groups.providers[0].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.0.cacheHitPct removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.costSum = null':
    'refused Error: breakdown groups.providers[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.costSum = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.costSum = -1':
    'refused Error: breakdown groups.providers[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.costSum = 1.5':
    'refused Error: breakdown groups.providers[0].priceMeasurement.knownCost must match its aggregate cost',
  'breakdown result | breakdown: groups.providers.0.costSum = "x"':
    'refused Error: breakdown groups.providers[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.costSum = an empty object':
    'refused Error: breakdown groups.providers[0].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.costSum removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.costPerSession = null': 'accepted a425f6d0459e67caba510cc6',
  'breakdown result | breakdown: groups.providers.0.costPerSession = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.costPerSession = -1':
    'refused Error: breakdown groups.providers[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.costPerSession = 1.5': 'accepted 45ac2316700e0e7281013461',
  'breakdown result | breakdown: groups.providers.0.costPerSession = "x"':
    'refused Error: breakdown groups.providers[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.costPerSession = an empty object':
    'refused Error: breakdown groups.providers[0].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.costPerSession removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.medianCost = null': 'accepted 5b492a19dbdd9367ed648a7e',
  'breakdown result | breakdown: groups.providers.0.medianCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.medianCost = -1':
    'refused Error: breakdown groups.providers[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.medianCost = 1.5': 'accepted 320065774a0364ab23ac8517',
  'breakdown result | breakdown: groups.providers.0.medianCost = "x"':
    'refused Error: breakdown groups.providers[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.medianCost = an empty object':
    'refused Error: breakdown groups.providers[0].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.medianCost removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.linesA = null':
    'refused Error: breakdown groups.providers[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.linesA = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.linesA = -1':
    'refused Error: breakdown groups.providers[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.linesA = 1.5': 'accepted 53f9b4ab865fe91327802b04',
  'breakdown result | breakdown: groups.providers.0.linesA = "x"':
    'refused Error: breakdown groups.providers[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.linesA = an empty object':
    'refused Error: breakdown groups.providers[0].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.linesA removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.linesD = null':
    'refused Error: breakdown groups.providers[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.linesD = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.linesD = -1':
    'refused Error: breakdown groups.providers[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.linesD = 1.5': 'accepted 3ca533587ac044eb740eb434',
  'breakdown result | breakdown: groups.providers.0.linesD = "x"':
    'refused Error: breakdown groups.providers[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.linesD = an empty object':
    'refused Error: breakdown groups.providers[0].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.linesD removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.lineCount = null':
    'refused Error: breakdown groups.providers[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.lineCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.lineCount = -1':
    'refused Error: breakdown groups.providers[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.lineCount = 1.5': 'accepted 3e6c060f4ea13f39c812f5d4',
  'breakdown result | breakdown: groups.providers.0.lineCount = "x"':
    'refused Error: breakdown groups.providers[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.lineCount = an empty object':
    'refused Error: breakdown groups.providers[0].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.lineCount removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.costPer100Lines = null': 'accepted 61672351d094b2b7cf40374f',
  'breakdown result | breakdown: groups.providers.0.costPer100Lines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.costPer100Lines = -1':
    'refused Error: breakdown groups.providers[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.costPer100Lines = 1.5': 'accepted 42da23147d3eeb3b5c23a965',
  'breakdown result | breakdown: groups.providers.0.costPer100Lines = "x"':
    'refused Error: breakdown groups.providers[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.costPer100Lines = an empty object':
    'refused Error: breakdown groups.providers[0].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.costPer100Lines removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.costPercent = null':
    'refused Error: breakdown groups.providers[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.0.costPercent = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.costPercent = -1':
    'refused Error: breakdown groups.providers[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.0.costPercent = 1.5': 'accepted a8eb380087bd55b61b28ec1f',
  'breakdown result | breakdown: groups.providers.0.costPercent = "x"':
    'refused Error: breakdown groups.providers[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.0.costPercent = an empty object':
    'refused Error: breakdown groups.providers[0].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.0.costPercent removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.turns = null':
    'refused Error: breakdown groups.providers[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.turns = -1':
    'refused Error: breakdown groups.providers[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.turns = 1.5': 'accepted 4001b0e6e7449a69b5800390',
  'breakdown result | breakdown: groups.providers.0.turns = "x"':
    'refused Error: breakdown groups.providers[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.turns = an empty object':
    'refused Error: breakdown groups.providers[0].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.turns removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.tools = null':
    'refused Error: breakdown groups.providers[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.tools = -1':
    'refused Error: breakdown groups.providers[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.tools = 1.5': 'accepted 73792b87041a58ac00126a1a',
  'breakdown result | breakdown: groups.providers.0.tools = "x"':
    'refused Error: breakdown groups.providers[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.tools = an empty object':
    'refused Error: breakdown groups.providers[0].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.tools removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.unpricedFreshTokens = null':
    'refused Error: breakdown groups.providers[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.unpricedFreshTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.unpricedFreshTokens = -1':
    'refused Error: breakdown groups.providers[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.unpricedFreshTokens = 1.5':
    'refused Error: breakdown groups.providers[0].unpricedFreshTokens must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.0.unpricedFreshTokens = "x"':
    'refused Error: breakdown groups.providers[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.unpricedFreshTokens = an empty object':
    'refused Error: breakdown groups.providers[0].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.0.unpricedFreshTokens removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1 = null':
    'refused Error: breakdown groups.providers[1] must be an object',
  'breakdown result | breakdown: groups.providers.1 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1 = -1':
    'refused Error: breakdown groups.providers[1] must be an object',
  'breakdown result | breakdown: groups.providers.1 = 1.5':
    'refused Error: breakdown groups.providers[1] must be an object',
  'breakdown result | breakdown: groups.providers.1 = "x"':
    'refused Error: breakdown groups.providers[1] must be an object',
  'breakdown result | breakdown: groups.providers.1 = an empty object':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1 + unknown key':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1 + own __proto__ key':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.key = null':
    'refused Error: breakdown groups.providers[1].key must be a string',
  'breakdown result | breakdown: groups.providers.1.key = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.key = -1':
    'refused Error: breakdown groups.providers[1].key must be a string',
  'breakdown result | breakdown: groups.providers.1.key = 1.5':
    'refused Error: breakdown groups.providers[1].key must be a string',
  'breakdown result | breakdown: groups.providers.1.key = "x"': 'accepted e14f20c39592115e0737c116',
  'breakdown result | breakdown: groups.providers.1.key = an empty object':
    'refused Error: breakdown groups.providers[1].key must be a string',
  'breakdown result | breakdown: groups.providers.1.key removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.harness = null':
    'refused Error: breakdown groups.providers[1].harness must be a string',
  'breakdown result | breakdown: groups.providers.1.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.harness = -1':
    'refused Error: breakdown groups.providers[1].harness must be a string',
  'breakdown result | breakdown: groups.providers.1.harness = 1.5':
    'refused Error: breakdown groups.providers[1].harness must be a string',
  'breakdown result | breakdown: groups.providers.1.harness = "x"': 'accepted c8dd68d386d1efb8dc35d2a5',
  'breakdown result | breakdown: groups.providers.1.harness = an empty object':
    'refused Error: breakdown groups.providers[1].harness must be a string',
  'breakdown result | breakdown: groups.providers.1.harness removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.provider = null':
    'refused Error: breakdown groups.providers[1].provider must be a string',
  'breakdown result | breakdown: groups.providers.1.provider = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.provider = -1':
    'refused Error: breakdown groups.providers[1].provider must be a string',
  'breakdown result | breakdown: groups.providers.1.provider = 1.5':
    'refused Error: breakdown groups.providers[1].provider must be a string',
  'breakdown result | breakdown: groups.providers.1.provider = "x"': 'accepted 281a93f4a998dcff4749cd8d',
  'breakdown result | breakdown: groups.providers.1.provider = an empty object':
    'refused Error: breakdown groups.providers[1].provider must be a string',
  'breakdown result | breakdown: groups.providers.1.provider removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.sessions = null':
    'refused Error: breakdown groups.providers[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.sessions = -1':
    'refused Error: breakdown groups.providers[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.sessions = 1.5':
    'refused Error: breakdown groups.providers[1].sessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.1.sessions = "x"':
    'refused Error: breakdown groups.providers[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.sessions = an empty object':
    'refused Error: breakdown groups.providers[1].sessions must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.sessions removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.priced = null':
    'refused Error: breakdown groups.providers[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.priced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.priced = -1':
    'refused Error: breakdown groups.providers[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.priced = 1.5':
    'refused Error: breakdown groups.providers[1].priced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.1.priced = "x"':
    'refused Error: breakdown groups.providers[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.priced = an empty object':
    'refused Error: breakdown groups.providers[1].priced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.priced removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.unpriced = null':
    'refused Error: breakdown groups.providers[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.unpriced = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.unpriced = -1':
    'refused Error: breakdown groups.providers[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.unpriced = 1.5':
    'refused Error: breakdown groups.providers[1].unpriced must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.1.unpriced = "x"':
    'refused Error: breakdown groups.providers[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.unpriced = an empty object':
    'refused Error: breakdown groups.providers[1].unpriced must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.unpriced removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.usageUnavailable = null':
    'refused Error: breakdown groups.providers[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.usageUnavailable = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.usageUnavailable = -1':
    'refused Error: breakdown groups.providers[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.usageUnavailable = 1.5':
    'refused Error: breakdown groups.providers[1].usageUnavailable must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.1.usageUnavailable = "x"':
    'refused Error: breakdown groups.providers[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.usageUnavailable = an empty object':
    'refused Error: breakdown groups.providers[1].usageUnavailable must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.usageUnavailable removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.ambiguous = null':
    'refused Error: breakdown groups.providers[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.ambiguous = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.ambiguous = -1':
    'refused Error: breakdown groups.providers[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.ambiguous = 1.5':
    'refused Error: breakdown groups.providers[1].ambiguous must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.1.ambiguous = "x"':
    'refused Error: breakdown groups.providers[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.ambiguous = an empty object':
    'refused Error: breakdown groups.providers[1].ambiguous must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.ambiguous removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.fresh = null':
    'refused Error: breakdown groups.providers[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.fresh = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.fresh = -1':
    'refused Error: breakdown groups.providers[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.fresh = 1.5': 'accepted 953569322af9e09b11acfce4',
  'breakdown result | breakdown: groups.providers.1.fresh = "x"':
    'refused Error: breakdown groups.providers[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.fresh = an empty object':
    'refused Error: breakdown groups.providers[1].fresh must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.fresh removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.inp = null':
    'refused Error: breakdown groups.providers[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.inp = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.inp = -1':
    'refused Error: breakdown groups.providers[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.inp = 1.5': 'accepted a0ddcde83b0dbb01f843cf69',
  'breakdown result | breakdown: groups.providers.1.inp = "x"':
    'refused Error: breakdown groups.providers[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.inp = an empty object':
    'refused Error: breakdown groups.providers[1].inp must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.inp removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.cache = null':
    'refused Error: breakdown groups.providers[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.cache = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.cache = -1':
    'refused Error: breakdown groups.providers[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.cache = 1.5': 'accepted 0e2c4ea49f84918067d46133',
  'breakdown result | breakdown: groups.providers.1.cache = "x"':
    'refused Error: breakdown groups.providers[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.cache = an empty object':
    'refused Error: breakdown groups.providers[1].cache must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.cache removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.cacheHitPct = null':
    'refused Error: breakdown groups.providers[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.1.cacheHitPct = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.cacheHitPct = -1':
    'refused Error: breakdown groups.providers[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.1.cacheHitPct = 1.5': 'accepted 439e0f827bcd6e3f26763d00',
  'breakdown result | breakdown: groups.providers.1.cacheHitPct = "x"':
    'refused Error: breakdown groups.providers[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.1.cacheHitPct = an empty object':
    'refused Error: breakdown groups.providers[1].cacheHitPct must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.1.cacheHitPct removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.costSum = null':
    'refused Error: breakdown groups.providers[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.costSum = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.costSum = -1':
    'refused Error: breakdown groups.providers[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.costSum = 1.5':
    'refused Error: breakdown groups.providers[1].priceMeasurement.knownCost must match its aggregate cost',
  'breakdown result | breakdown: groups.providers.1.costSum = "x"':
    'refused Error: breakdown groups.providers[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.costSum = an empty object':
    'refused Error: breakdown groups.providers[1].costSum must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.costSum removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.costPerSession = null': 'accepted 9e51917a9711b6970426f5f9',
  'breakdown result | breakdown: groups.providers.1.costPerSession = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.costPerSession = -1':
    'refused Error: breakdown groups.providers[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.costPerSession = 1.5': 'accepted adddff9f8d4331b49218b18b',
  'breakdown result | breakdown: groups.providers.1.costPerSession = "x"':
    'refused Error: breakdown groups.providers[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.costPerSession = an empty object':
    'refused Error: breakdown groups.providers[1].costPerSession must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.costPerSession removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.medianCost = null': 'accepted f81b281ab480c9081a4d6f92',
  'breakdown result | breakdown: groups.providers.1.medianCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.medianCost = -1':
    'refused Error: breakdown groups.providers[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.medianCost = 1.5': 'accepted b3965bd08c6af353f5b5a732',
  'breakdown result | breakdown: groups.providers.1.medianCost = "x"':
    'refused Error: breakdown groups.providers[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.medianCost = an empty object':
    'refused Error: breakdown groups.providers[1].medianCost must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.medianCost removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.linesA = null':
    'refused Error: breakdown groups.providers[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.linesA = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.linesA = -1':
    'refused Error: breakdown groups.providers[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.linesA = 1.5': 'accepted 32305c0e9fbf07d1c0591dc9',
  'breakdown result | breakdown: groups.providers.1.linesA = "x"':
    'refused Error: breakdown groups.providers[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.linesA = an empty object':
    'refused Error: breakdown groups.providers[1].linesA must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.linesA removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.linesD = null':
    'refused Error: breakdown groups.providers[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.linesD = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.linesD = -1':
    'refused Error: breakdown groups.providers[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.linesD = 1.5': 'accepted a7bef083a543c66b9b074edb',
  'breakdown result | breakdown: groups.providers.1.linesD = "x"':
    'refused Error: breakdown groups.providers[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.linesD = an empty object':
    'refused Error: breakdown groups.providers[1].linesD must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.linesD removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.lineCount = null':
    'refused Error: breakdown groups.providers[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.lineCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.lineCount = -1':
    'refused Error: breakdown groups.providers[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.lineCount = 1.5': 'accepted 214e5db441fcb58e4e99071f',
  'breakdown result | breakdown: groups.providers.1.lineCount = "x"':
    'refused Error: breakdown groups.providers[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.lineCount = an empty object':
    'refused Error: breakdown groups.providers[1].lineCount must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.lineCount removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.costPer100Lines = null': 'accepted fedba07a1e662a9d4f61bcf7',
  'breakdown result | breakdown: groups.providers.1.costPer100Lines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.costPer100Lines = -1':
    'refused Error: breakdown groups.providers[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.costPer100Lines = 1.5': 'accepted 53e5798d268cc2809272631a',
  'breakdown result | breakdown: groups.providers.1.costPer100Lines = "x"':
    'refused Error: breakdown groups.providers[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.costPer100Lines = an empty object':
    'refused Error: breakdown groups.providers[1].costPer100Lines must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.costPer100Lines removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.costPercent = null':
    'refused Error: breakdown groups.providers[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.1.costPercent = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.costPercent = -1':
    'refused Error: breakdown groups.providers[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.1.costPercent = 1.5': 'accepted a23736567404038343f25a2c',
  'breakdown result | breakdown: groups.providers.1.costPercent = "x"':
    'refused Error: breakdown groups.providers[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.1.costPercent = an empty object':
    'refused Error: breakdown groups.providers[1].costPercent must be a finite number between 0 and 100',
  'breakdown result | breakdown: groups.providers.1.costPercent removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.turns = null':
    'refused Error: breakdown groups.providers[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.turns = -1':
    'refused Error: breakdown groups.providers[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.turns = 1.5': 'accepted 5fe3f0f06a08816c047efc72',
  'breakdown result | breakdown: groups.providers.1.turns = "x"':
    'refused Error: breakdown groups.providers[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.turns = an empty object':
    'refused Error: breakdown groups.providers[1].turns must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.turns removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.tools = null':
    'refused Error: breakdown groups.providers[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.tools = -1':
    'refused Error: breakdown groups.providers[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.tools = 1.5': 'accepted a14ca495fbdfcea6332bca38',
  'breakdown result | breakdown: groups.providers.1.tools = "x"':
    'refused Error: breakdown groups.providers[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.tools = an empty object':
    'refused Error: breakdown groups.providers[1].tools must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.tools removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.unpricedFreshTokens = null':
    'refused Error: breakdown groups.providers[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.unpricedFreshTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.unpricedFreshTokens = -1':
    'refused Error: breakdown groups.providers[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.unpricedFreshTokens = 1.5':
    'refused Error: breakdown groups.providers[1].unpricedFreshTokens must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.1.unpricedFreshTokens = "x"':
    'refused Error: breakdown groups.providers[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.unpricedFreshTokens = an empty object':
    'refused Error: breakdown groups.providers[1].unpricedFreshTokens must be a finite number between 0 and Infinity',
  'breakdown result | breakdown: groups.providers.1.unpricedFreshTokens removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: requestFingerprint = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: requestFingerprint = -1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: requestFingerprint = 1.5':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: requestFingerprint = "x"':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: requestFingerprint = an empty object':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: requestFingerprint removed':
    'refused Error: focused report result has unknown or missing fields',
  'breakdown result | breakdown: revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: revision = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: revision = -1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: revision = 1.5':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: revision = "x"':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: revision = an empty object':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: revision removed':
    'refused Error: focused report result has unknown or missing fields',
  'breakdown result | breakdown: context = null and groups = null': 'refused Error: breakdown groups must be an object',
  'breakdown result | breakdown: context = null and groups + unknown key':
    'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: context = null and groups.harnesses = null':
    'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: context = null and groups.harnessProviders = null':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: context = null and groups.models = null':
    'refused Error: breakdown groups.models must be an array',
  'breakdown result | breakdown: context = null and groups.projects = null':
    'refused Error: breakdown groups.projects must be an array',
  'breakdown result | breakdown: context = null and groups.providers = null':
    'refused Error: breakdown groups.providers must be an array',
  'breakdown result | breakdown: context = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.projectGroupConfigs = null and context.projectGroups = null':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs = null and context.warnings = null':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs = null and groups = null':
    'refused Error: breakdown groups must be an object',
  'breakdown result | breakdown: context.projectGroupConfigs = null and groups + unknown key':
    'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: context.projectGroupConfigs = null and groups.harnesses = null':
    'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs = null and groups.harnessProviders = null':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs = null and groups.models = null':
    'refused Error: breakdown groups.models must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs = null and groups.projects = null':
    'refused Error: breakdown groups.projects must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs = null and groups.providers = null':
    'refused Error: breakdown groups.providers must be an array',
  'breakdown result | breakdown: context.projectGroupConfigs = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.projectGroupConfigs = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.projectGroups = null and context.warnings = null':
    'refused Error: breakdown context.projectGroups must be an array',
  'breakdown result | breakdown: context.projectGroups = null and groups = null':
    'refused Error: breakdown groups must be an object',
  'breakdown result | breakdown: context.projectGroups = null and groups + unknown key':
    'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: context.projectGroups = null and groups.harnesses = null':
    'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: context.projectGroups = null and groups.harnessProviders = null':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: context.projectGroups = null and groups.models = null':
    'refused Error: breakdown groups.models must be an array',
  'breakdown result | breakdown: context.projectGroups = null and groups.projects = null':
    'refused Error: breakdown groups.projects must be an array',
  'breakdown result | breakdown: context.projectGroups = null and groups.providers = null':
    'refused Error: breakdown groups.providers must be an array',
  'breakdown result | breakdown: context.projectGroups = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.projectGroups = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.warnings = null and groups = null':
    'refused Error: breakdown groups must be an object',
  'breakdown result | breakdown: context.warnings = null and groups + unknown key':
    'refused Error: breakdown groups has unknown or missing fields',
  'breakdown result | breakdown: context.warnings = null and groups.harnesses = null':
    'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: context.warnings = null and groups.harnessProviders = null':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: context.warnings = null and groups.models = null':
    'refused Error: breakdown groups.models must be an array',
  'breakdown result | breakdown: context.warnings = null and groups.projects = null':
    'refused Error: breakdown groups.projects must be an array',
  'breakdown result | breakdown: context.warnings = null and groups.providers = null':
    'refused Error: breakdown groups.providers must be an array',
  'breakdown result | breakdown: context.warnings = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: context.warnings = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses = null and groups.harnessProviders = null':
    'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: groups.harnesses = null and groups.models = null':
    'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: groups.harnesses = null and groups.projects = null':
    'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: groups.harnesses = null and groups.providers = null':
    'refused Error: breakdown groups.harnesses must be an array',
  'breakdown result | breakdown: groups.harnesses = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders = null and groups.models = null':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: groups.harnessProviders = null and groups.projects = null':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: groups.harnessProviders = null and groups.providers = null':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'breakdown result | breakdown: groups.harnessProviders = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models = null and groups.projects = null':
    'refused Error: breakdown groups.models must be an array',
  'breakdown result | breakdown: groups.models = null and groups.providers = null':
    'refused Error: breakdown groups.models must be an array',
  'breakdown result | breakdown: groups.models = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects = null and groups.providers = null':
    'refused Error: breakdown groups.providers must be an array',
  'breakdown result | breakdown: groups.projects = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: requestFingerprint = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | the observatory breakdown': 'accepted b88eceea8cecd7f0a9a020b0',
  'observatory result | without the token flow':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | an invalid token flow': 'refused Error: Invalid flow fields',
  'observatory result | observatory: (root) = null': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = undefined': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = true': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = 0': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = -0': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = -1': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = 1.5': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = NaN': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = Infinity': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = the empty string':
    'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = "x"': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = " padded "': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = an empty array': 'refused Error: focused report result must be an object',
  'observatory result | observatory: (root) = an empty object':
    'refused Error: focused report result has unknown or missing fields',
  'observatory result | observatory: (root) + unknown key':
    'refused Error: focused report result has unknown or missing fields',
  'observatory result | observatory: (root) + own __proto__ key':
    'refused Error: focused report result has unknown or missing fields',
  'observatory result | observatory: tokenFlow = null': 'refused Error: Invalid token flow',
  'observatory result | observatory: tokenFlow = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow = true': 'refused Error: Invalid token flow',
  'observatory result | observatory: tokenFlow = 0': 'refused Error: Invalid token flow',
  'observatory result | observatory: tokenFlow = -0': 'refused Error: Invalid token flow',
  'observatory result | observatory: tokenFlow = -1': 'refused Error: Invalid token flow',
  'observatory result | observatory: tokenFlow = 1.5': 'refused Error: Invalid token flow',
  'observatory result | observatory: tokenFlow = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow = MAX_SAFE_INTEGER + 1': 'refused Error: Invalid token flow',
  'observatory result | observatory: tokenFlow = the empty string': 'refused Error: Invalid token flow',
  'observatory result | observatory: tokenFlow = "x"': 'refused Error: Invalid token flow',
  'observatory result | observatory: tokenFlow = " padded "': 'refused Error: Invalid token flow',
  'observatory result | observatory: tokenFlow = an empty array': 'refused Error: Invalid token flow',
  'observatory result | observatory: tokenFlow = an empty object': 'refused Error: Invalid flow fields',
  'observatory result | observatory: tokenFlow removed':
    'refused Error: focused report result has unknown or missing fields',
  'observatory result | observatory: tokenFlow + unknown key': 'refused Error: Invalid flow fields',
  'observatory result | observatory: tokenFlow + own __proto__ key': 'refused Error: Invalid flow fields',
  'observatory result | observatory: tokenFlow.links = null': 'refused Error: Invalid flow bounds',
  'observatory result | observatory: tokenFlow.links = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.links = true': 'refused Error: Invalid flow bounds',
  'observatory result | observatory: tokenFlow.links = 0': 'refused Error: Invalid flow bounds',
  'observatory result | observatory: tokenFlow.links = -0': 'refused Error: Invalid flow bounds',
  'observatory result | observatory: tokenFlow.links = -1': 'refused Error: Invalid flow bounds',
  'observatory result | observatory: tokenFlow.links = 1.5': 'refused Error: Invalid flow bounds',
  'observatory result | observatory: tokenFlow.links = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.links = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.links = MAX_SAFE_INTEGER + 1': 'refused Error: Invalid flow bounds',
  'observatory result | observatory: tokenFlow.links = the empty string': 'refused Error: Invalid flow bounds',
  'observatory result | observatory: tokenFlow.links = "x"': 'refused Error: Invalid flow bounds',
  'observatory result | observatory: tokenFlow.links = " padded "': 'refused Error: Invalid flow bounds',
  'observatory result | observatory: tokenFlow.links = an empty array':
    'refused Error: Token flow does not conserve tokens',
  'observatory result | observatory: tokenFlow.links = an empty object': 'refused Error: Invalid flow bounds',
  'observatory result | observatory: tokenFlow.links removed': 'refused Error: Invalid flow fields',
  'observatory result | observatory: tokenFlow.links with a leading hole': 'refused Error: Invalid flow link',
  'observatory result | observatory: tokenFlow.links with its first element repeated':
    'refused Error: Duplicate flow link',
  'observatory result | observatory: tokenFlow.sessions = null':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.sessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.sessions = true':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.sessions = 0': 'accepted 58bb05e8c03aa7bd0b055ef3',
  'observatory result | observatory: tokenFlow.sessions = -0': 'accepted f554e26fabea38090cf3c959',
  'observatory result | observatory: tokenFlow.sessions = -1':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.sessions = 1.5':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.sessions = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.sessions = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.sessions = MAX_SAFE_INTEGER + 1':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.sessions = the empty string':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.sessions = "x"':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.sessions = " padded "':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.sessions = an empty array':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.sessions = an empty object':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.sessions removed': 'refused Error: Invalid flow fields',
  'observatory result | observatory: tokenFlow.partialSessions = null':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.partialSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.partialSessions = true':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.partialSessions = -0': 'accepted 4606f2523d377cc6783a54c7',
  'observatory result | observatory: tokenFlow.partialSessions = -1':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.partialSessions = 1.5':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.partialSessions = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.partialSessions = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.partialSessions = MAX_SAFE_INTEGER + 1':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.partialSessions = the empty string':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.partialSessions = "x"':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.partialSessions = " padded "':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.partialSessions = an empty array':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.partialSessions = an empty object':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.partialSessions removed': 'refused Error: Invalid flow fields',
  'observatory result | observatory: tokenFlow.total = null':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.total = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.total = true':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.total = 0': 'refused Error: Token flow does not conserve tokens',
  'observatory result | observatory: tokenFlow.total = -0': 'refused Error: Token flow does not conserve tokens',
  'observatory result | observatory: tokenFlow.total = -1':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.total = 1.5':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.total = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.total = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: tokenFlow.total = MAX_SAFE_INTEGER + 1':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.total = the empty string':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.total = "x"':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.total = " padded "':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.total = an empty array':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.total = an empty object':
    'refused Error: Observatory counts must be non-negative safe integers',
  'observatory result | observatory: tokenFlow.total removed': 'refused Error: Invalid flow fields',
  'observatory result | observatory: context = null': 'refused Error: breakdown context must be an object',
  'observatory result | observatory: context = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context = true': 'refused Error: breakdown context must be an object',
  'observatory result | observatory: context = 0': 'refused Error: breakdown context must be an object',
  'observatory result | observatory: context = -0': 'refused Error: breakdown context must be an object',
  'observatory result | observatory: context = -1': 'refused Error: breakdown context must be an object',
  'observatory result | observatory: context = 1.5': 'refused Error: breakdown context must be an object',
  'observatory result | observatory: context = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context = MAX_SAFE_INTEGER + 1':
    'refused Error: breakdown context must be an object',
  'observatory result | observatory: context = the empty string': 'refused Error: breakdown context must be an object',
  'observatory result | observatory: context = "x"': 'refused Error: breakdown context must be an object',
  'observatory result | observatory: context = " padded "': 'refused Error: breakdown context must be an object',
  'observatory result | observatory: context = an empty array': 'refused Error: breakdown context must be an object',
  'observatory result | observatory: context = an empty object': 'accepted 7b1004067a1f0281c310caa6',
  'observatory result | observatory: context removed':
    'refused Error: focused report result has unknown or missing fields',
  'observatory result | observatory: context + unknown key':
    'refused Error: breakdown context has unknown or missing fields',
  'observatory result | observatory: context + own __proto__ key':
    'refused Error: breakdown context has unknown or missing fields',
  'observatory result | observatory: context.projectGroupConfigs = null':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'observatory result | observatory: context.projectGroupConfigs = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context.projectGroupConfigs = true':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'observatory result | observatory: context.projectGroupConfigs = 0':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'observatory result | observatory: context.projectGroupConfigs = -0':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'observatory result | observatory: context.projectGroupConfigs = -1':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'observatory result | observatory: context.projectGroupConfigs = 1.5':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'observatory result | observatory: context.projectGroupConfigs = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context.projectGroupConfigs = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context.projectGroupConfigs = MAX_SAFE_INTEGER + 1':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'observatory result | observatory: context.projectGroupConfigs = the empty string':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'observatory result | observatory: context.projectGroupConfigs = "x"':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'observatory result | observatory: context.projectGroupConfigs = " padded "':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'observatory result | observatory: context.projectGroupConfigs = an empty array': 'accepted fb25955a1cbdf1abaab6d7de',
  'observatory result | observatory: context.projectGroupConfigs = an empty object':
    'refused Error: breakdown context.projectGroupConfigs must be an array',
  'observatory result | observatory: context.projectGroupConfigs removed': 'accepted b485f55a07996760b7eef74a',
  'observatory result | observatory: context.projectGroupConfigs with a leading hole':
    'refused Error: breakdown project group config must be an object',
  'observatory result | observatory: context.projectGroupConfigs with its first element repeated':
    'refused Error: Invalid project groups: duplicate id "group-a"',
  'observatory result | observatory: context.projectGroups = null':
    'refused Error: breakdown context.projectGroups must be an array',
  'observatory result | observatory: context.projectGroups = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context.projectGroups = true':
    'refused Error: breakdown context.projectGroups must be an array',
  'observatory result | observatory: context.projectGroups = 0':
    'refused Error: breakdown context.projectGroups must be an array',
  'observatory result | observatory: context.projectGroups = -0':
    'refused Error: breakdown context.projectGroups must be an array',
  'observatory result | observatory: context.projectGroups = -1':
    'refused Error: breakdown context.projectGroups must be an array',
  'observatory result | observatory: context.projectGroups = 1.5':
    'refused Error: breakdown context.projectGroups must be an array',
  'observatory result | observatory: context.projectGroups = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context.projectGroups = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context.projectGroups = MAX_SAFE_INTEGER + 1':
    'refused Error: breakdown context.projectGroups must be an array',
  'observatory result | observatory: context.projectGroups = the empty string':
    'refused Error: breakdown context.projectGroups must be an array',
  'observatory result | observatory: context.projectGroups = "x"':
    'refused Error: breakdown context.projectGroups must be an array',
  'observatory result | observatory: context.projectGroups = " padded "':
    'refused Error: breakdown context.projectGroups must be an array',
  'observatory result | observatory: context.projectGroups = an empty object':
    'refused Error: breakdown context.projectGroups must be an array',
  'observatory result | observatory: context.projectGroups removed': 'accepted e98056bf33c4eb65d5f907db',
  'observatory result | observatory: context.projectGroups with a leading hole':
    'refused Error: breakdown context.projectGroups[0] must be an object',
  'observatory result | observatory: context.warnings = null': 'refused Error: breakdown context.warnings is invalid',
  'observatory result | observatory: context.warnings = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context.warnings = true': 'refused Error: breakdown context.warnings is invalid',
  'observatory result | observatory: context.warnings = 0': 'refused Error: breakdown context.warnings is invalid',
  'observatory result | observatory: context.warnings = -0': 'refused Error: breakdown context.warnings is invalid',
  'observatory result | observatory: context.warnings = -1': 'refused Error: breakdown context.warnings is invalid',
  'observatory result | observatory: context.warnings = 1.5': 'refused Error: breakdown context.warnings is invalid',
  'observatory result | observatory: context.warnings = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context.warnings = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: context.warnings = MAX_SAFE_INTEGER + 1':
    'refused Error: breakdown context.warnings is invalid',
  'observatory result | observatory: context.warnings = the empty string':
    'refused Error: breakdown context.warnings is invalid',
  'observatory result | observatory: context.warnings = "x"': 'refused Error: breakdown context.warnings is invalid',
  'observatory result | observatory: context.warnings = " padded "':
    'refused Error: breakdown context.warnings is invalid',
  'observatory result | observatory: context.warnings = an empty array': 'accepted 3beb41aec5715ac6fa4d6992',
  'observatory result | observatory: context.warnings = an empty object':
    'refused Error: breakdown context.warnings is invalid',
  'observatory result | observatory: context.warnings removed': 'accepted db2d3dd9ed3790bcc0d83cdf',
  'observatory result | observatory: context.warnings with a leading hole': 'accepted 1839a387ee4354020a0bd48c',
  'observatory result | observatory: context.warnings with its first element repeated':
    'accepted 1b45dc241fc44b6ea8d9f1e0',
  'observatory result | observatory: groups = null': 'refused Error: breakdown groups must be an object',
  'observatory result | observatory: groups = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups = true': 'refused Error: breakdown groups must be an object',
  'observatory result | observatory: groups = 0': 'refused Error: breakdown groups must be an object',
  'observatory result | observatory: groups = -0': 'refused Error: breakdown groups must be an object',
  'observatory result | observatory: groups = -1': 'refused Error: breakdown groups must be an object',
  'observatory result | observatory: groups = 1.5': 'refused Error: breakdown groups must be an object',
  'observatory result | observatory: groups = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups = MAX_SAFE_INTEGER + 1':
    'refused Error: breakdown groups must be an object',
  'observatory result | observatory: groups = the empty string': 'refused Error: breakdown groups must be an object',
  'observatory result | observatory: groups = "x"': 'refused Error: breakdown groups must be an object',
  'observatory result | observatory: groups = " padded "': 'refused Error: breakdown groups must be an object',
  'observatory result | observatory: groups = an empty array': 'refused Error: breakdown groups must be an object',
  'observatory result | observatory: groups = an empty object':
    'refused Error: breakdown groups has unknown or missing fields',
  'observatory result | observatory: groups removed':
    'refused Error: focused report result has unknown or missing fields',
  'observatory result | observatory: groups + unknown key':
    'refused Error: breakdown groups has unknown or missing fields',
  'observatory result | observatory: groups + own __proto__ key':
    'refused Error: breakdown groups has unknown or missing fields',
  'observatory result | observatory: groups.harnesses = null':
    'refused Error: breakdown groups.harnesses must be an array',
  'observatory result | observatory: groups.harnesses = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.harnesses = true':
    'refused Error: breakdown groups.harnesses must be an array',
  'observatory result | observatory: groups.harnesses = 0':
    'refused Error: breakdown groups.harnesses must be an array',
  'observatory result | observatory: groups.harnesses = -0':
    'refused Error: breakdown groups.harnesses must be an array',
  'observatory result | observatory: groups.harnesses = -1':
    'refused Error: breakdown groups.harnesses must be an array',
  'observatory result | observatory: groups.harnesses = 1.5':
    'refused Error: breakdown groups.harnesses must be an array',
  'observatory result | observatory: groups.harnesses = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.harnesses = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.harnesses = MAX_SAFE_INTEGER + 1':
    'refused Error: breakdown groups.harnesses must be an array',
  'observatory result | observatory: groups.harnesses = the empty string':
    'refused Error: breakdown groups.harnesses must be an array',
  'observatory result | observatory: groups.harnesses = "x"':
    'refused Error: breakdown groups.harnesses must be an array',
  'observatory result | observatory: groups.harnesses = " padded "':
    'refused Error: breakdown groups.harnesses must be an array',
  'observatory result | observatory: groups.harnesses = an empty array': 'accepted 187032a509d93f1c3594afd7',
  'observatory result | observatory: groups.harnesses = an empty object':
    'refused Error: breakdown groups.harnesses must be an array',
  'observatory result | observatory: groups.harnesses removed':
    'refused Error: breakdown groups has unknown or missing fields',
  'observatory result | observatory: groups.harnesses with a leading hole':
    'refused Error: breakdown groups.harnesses[0] must be an object',
  'observatory result | observatory: groups.harnesses with its first element repeated':
    'accepted 887a06025e85880ea54aeb48',
  'observatory result | observatory: groups.harnessProviders = null':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'observatory result | observatory: groups.harnessProviders = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.harnessProviders = true':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'observatory result | observatory: groups.harnessProviders = 0':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'observatory result | observatory: groups.harnessProviders = -0':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'observatory result | observatory: groups.harnessProviders = -1':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'observatory result | observatory: groups.harnessProviders = 1.5':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'observatory result | observatory: groups.harnessProviders = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.harnessProviders = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.harnessProviders = MAX_SAFE_INTEGER + 1':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'observatory result | observatory: groups.harnessProviders = the empty string':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'observatory result | observatory: groups.harnessProviders = "x"':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'observatory result | observatory: groups.harnessProviders = " padded "':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'observatory result | observatory: groups.harnessProviders = an empty array': 'accepted bd8c50f59345206be20fea07',
  'observatory result | observatory: groups.harnessProviders = an empty object':
    'refused Error: breakdown groups.harnessProviders must be an array',
  'observatory result | observatory: groups.harnessProviders removed':
    'refused Error: breakdown groups has unknown or missing fields',
  'observatory result | observatory: groups.harnessProviders with a leading hole':
    'refused Error: breakdown groups.harnessProviders[0] must be an object',
  'observatory result | observatory: groups.harnessProviders with its first element repeated':
    'accepted dab5233d4717156701a5147c',
  'observatory result | observatory: groups.models = null': 'refused Error: breakdown groups.models must be an array',
  'observatory result | observatory: groups.models = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.models = true': 'refused Error: breakdown groups.models must be an array',
  'observatory result | observatory: groups.models = 0': 'refused Error: breakdown groups.models must be an array',
  'observatory result | observatory: groups.models = -0': 'refused Error: breakdown groups.models must be an array',
  'observatory result | observatory: groups.models = -1': 'refused Error: breakdown groups.models must be an array',
  'observatory result | observatory: groups.models = 1.5': 'refused Error: breakdown groups.models must be an array',
  'observatory result | observatory: groups.models = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.models = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.models = MAX_SAFE_INTEGER + 1':
    'refused Error: breakdown groups.models must be an array',
  'observatory result | observatory: groups.models = the empty string':
    'refused Error: breakdown groups.models must be an array',
  'observatory result | observatory: groups.models = "x"': 'refused Error: breakdown groups.models must be an array',
  'observatory result | observatory: groups.models = " padded "':
    'refused Error: breakdown groups.models must be an array',
  'observatory result | observatory: groups.models = an empty array': 'accepted dcbbb0b8462430508ec8f6a1',
  'observatory result | observatory: groups.models = an empty object':
    'refused Error: breakdown groups.models must be an array',
  'observatory result | observatory: groups.models removed':
    'refused Error: breakdown groups has unknown or missing fields',
  'observatory result | observatory: groups.models with a leading hole':
    'refused Error: breakdown groups.models[0] must be an object',
  'observatory result | observatory: groups.models with its first element repeated':
    'accepted 1d96a6f331951d34d451b2e2',
  'observatory result | observatory: groups.projects = null':
    'refused Error: breakdown groups.projects must be an array',
  'observatory result | observatory: groups.projects = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.projects = true':
    'refused Error: breakdown groups.projects must be an array',
  'observatory result | observatory: groups.projects = 0': 'refused Error: breakdown groups.projects must be an array',
  'observatory result | observatory: groups.projects = -0': 'refused Error: breakdown groups.projects must be an array',
  'observatory result | observatory: groups.projects = -1': 'refused Error: breakdown groups.projects must be an array',
  'observatory result | observatory: groups.projects = 1.5':
    'refused Error: breakdown groups.projects must be an array',
  'observatory result | observatory: groups.projects = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.projects = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.projects = MAX_SAFE_INTEGER + 1':
    'refused Error: breakdown groups.projects must be an array',
  'observatory result | observatory: groups.projects = the empty string':
    'refused Error: breakdown groups.projects must be an array',
  'observatory result | observatory: groups.projects = "x"':
    'refused Error: breakdown groups.projects must be an array',
  'observatory result | observatory: groups.projects = " padded "':
    'refused Error: breakdown groups.projects must be an array',
  'observatory result | observatory: groups.projects = an empty array': 'accepted 884fdbf87ff4ca75397cef76',
  'observatory result | observatory: groups.projects = an empty object':
    'refused Error: breakdown groups.projects must be an array',
  'observatory result | observatory: groups.projects removed':
    'refused Error: breakdown groups has unknown or missing fields',
  'observatory result | observatory: groups.projects with a leading hole':
    'refused Error: breakdown groups.projects[0] must be an object',
  'observatory result | observatory: groups.projects with its first element repeated':
    'accepted c21d827be2dd5ac9e2a83c99',
  'observatory result | observatory: groups.providers = null':
    'refused Error: breakdown groups.providers must be an array',
  'observatory result | observatory: groups.providers = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.providers = true':
    'refused Error: breakdown groups.providers must be an array',
  'observatory result | observatory: groups.providers = 0':
    'refused Error: breakdown groups.providers must be an array',
  'observatory result | observatory: groups.providers = -0':
    'refused Error: breakdown groups.providers must be an array',
  'observatory result | observatory: groups.providers = -1':
    'refused Error: breakdown groups.providers must be an array',
  'observatory result | observatory: groups.providers = 1.5':
    'refused Error: breakdown groups.providers must be an array',
  'observatory result | observatory: groups.providers = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.providers = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: groups.providers = MAX_SAFE_INTEGER + 1':
    'refused Error: breakdown groups.providers must be an array',
  'observatory result | observatory: groups.providers = the empty string':
    'refused Error: breakdown groups.providers must be an array',
  'observatory result | observatory: groups.providers = "x"':
    'refused Error: breakdown groups.providers must be an array',
  'observatory result | observatory: groups.providers = " padded "':
    'refused Error: breakdown groups.providers must be an array',
  'observatory result | observatory: groups.providers = an empty array': 'accepted 9bcf0efe573d300eaf98b96d',
  'observatory result | observatory: groups.providers = an empty object':
    'refused Error: breakdown groups.providers must be an array',
  'observatory result | observatory: groups.providers removed':
    'refused Error: breakdown groups has unknown or missing fields',
  'observatory result | observatory: groups.providers with a leading hole':
    'refused Error: breakdown groups.providers[0] must be an object',
  'observatory result | observatory: groups.providers with its first element repeated':
    'accepted 0748e8a501acce3627b0e6e3',
  'observatory result | observatory: requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = true':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = 0':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = -0':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = -1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = 1.5':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = the empty string':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = "x"':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = " padded "':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = an empty array':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint = an empty object':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: requestFingerprint removed':
    'refused Error: focused report result has unknown or missing fields',
  'observatory result | observatory: revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = true':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = 0':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = -0':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = -1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = 1.5':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = MAX_SAFE_INTEGER + 1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = the empty string':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = "x"':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = " padded "':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = an empty array':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision = an empty object':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'observatory result | observatory: revision removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | the support': 'accepted e01220f64a9449d4be287bc6',
  'support result | the unavailable support': 'accepted 693508c6cf25f8e9e3759d4f',
  'support result | a freshness of another time':
    'refused Error: Support machine freshness must use the bootstrap generation timestamp',
  'support result | an unavailable freshness with an unknown reason':
    'refused Error: support machine freshness.reason is invalid',
  'support result | duplicate machine options':
    'refused Error: Support machine filter options must have unique non-empty values and labels',
  'support result | a machine option with an empty label':
    'refused Error: Support machine filter options must have unique non-empty values and labels',
  'support result | 101 harness options': 'refused Error: Support filter options are invalid',
  'support result | 101 provider rows': 'refused Error: Support provider rows are invalid',
  'support result | datasets with an unknown key':
    'refused Error: bootstrap support.datasets has unknown or missing fields',
  'support result | an invalid provider status': 'refused Error: bootstrap support.datasets.providerStatus is invalid',
  'support result | an invalid time zone': 'refused Error: bootstrap support.timeZone is invalid',
  'support result | duplicate machine freshness IDs':
    'refused Error: support machine freshness IDs and labels must be non-empty and IDs must be unique',
  'support result | support: (root) = null': 'refused Error: focused report result must be an object',
  'support result | support: (root) = undefined': 'refused Error: focused report result must be an object',
  'support result | support: (root) = -1': 'refused Error: focused report result must be an object',
  'support result | support: (root) = 1.5': 'refused Error: focused report result must be an object',
  'support result | support: (root) = "x"': 'refused Error: focused report result must be an object',
  'support result | support: (root) = an empty object':
    'refused Error: focused report result has unknown or missing fields',
  'support result | support: (root) + unknown key':
    'refused Error: focused report result has unknown or missing fields',
  'support result | support: (root) + own __proto__ key':
    'refused Error: focused report result has unknown or missing fields',
  'support result | support: dateDomain = null': 'accepted 20702e83898976aabd5687f5',
  'support result | support: dateDomain = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: dateDomain = -1': 'refused Error: support dateDomain must be an object',
  'support result | support: dateDomain = 1.5': 'refused Error: support dateDomain must be an object',
  'support result | support: dateDomain = "x"': 'refused Error: support dateDomain must be an object',
  'support result | support: dateDomain = an empty object':
    'refused Error: support dateDomain has unknown or missing fields',
  'support result | support: dateDomain removed': 'refused Error: focused report result has unknown or missing fields',
  'support result | support: dateDomain + unknown key':
    'refused Error: support dateDomain has unknown or missing fields',
  'support result | support: dateDomain + own __proto__ key':
    'refused Error: support dateDomain has unknown or missing fields',
  'support result | support: dateDomain.first = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: dateDomain.first = -1':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = 1.5':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = "x"':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = an empty object':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first removed':
    'refused Error: support dateDomain has unknown or missing fields',
  'support result | support: dateDomain.last = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: dateDomain.last = -1':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = 1.5':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = "x"':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = an empty object':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last removed':
    'refused Error: support dateDomain has unknown or missing fields',
  'support result | support: filterOptions = null': 'refused Error: support filter options must be an object',
  'support result | support: filterOptions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: filterOptions = -1': 'refused Error: support filter options must be an object',
  'support result | support: filterOptions = 1.5': 'refused Error: support filter options must be an object',
  'support result | support: filterOptions = "x"': 'refused Error: support filter options must be an object',
  'support result | support: filterOptions = an empty object':
    'refused Error: support filter options has unknown or missing fields',
  'support result | support: filterOptions removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | support: filterOptions + unknown key':
    'refused Error: support filter options has unknown or missing fields',
  'support result | support: filterOptions + own __proto__ key':
    'refused Error: support filter options has unknown or missing fields',
  'support result | support: filterOptions.harness = null': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: filterOptions.harness = -1': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness = 1.5': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness = "x"': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness = an empty object':
    'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness removed':
    'refused Error: support filter options has unknown or missing fields',
  'support result | support: filterOptions.harness with a leading hole': 'accepted d8afd5b0da54a7806725a297',
  'support result | support: filterOptions.harness with its first element repeated':
    'accepted 3112c999e53815a8e1d29cf5',
  'support result | support: filterOptions.harness.0 = null': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: filterOptions.harness.0 = -1': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness.0 = 1.5': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness.0 = "x"': 'accepted 2842fe552eaa4a0bcc8cc20e',
  'support result | support: filterOptions.harness.0 = an empty object':
    'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness.1 = null': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness.1 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: filterOptions.harness.1 = -1': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness.1 = 1.5': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness.1 = "x"': 'accepted af5ade9ba639b1f1163c31ca',
  'support result | support: filterOptions.harness.1 = an empty object':
    'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.machine = null': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.machine = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: filterOptions.machine = -1': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.machine = 1.5': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.machine = "x"': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.machine = an empty object':
    'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.machine removed':
    'refused Error: support filter options has unknown or missing fields',
  'support result | support: filterOptions.machine with a leading hole':
    'refused Error: support filter options.machine[0] must be an object',
  'support result | support: filterOptions.machine with its first element repeated':
    'refused Error: Support machine filter options must have unique non-empty values and labels',
  'support result | support: filterOptions.machine.0 = null':
    'refused Error: support filter options.machine[0] must be an object',
  'support result | support: filterOptions.machine.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: filterOptions.machine.0 = -1':
    'refused Error: support filter options.machine[0] must be an object',
  'support result | support: filterOptions.machine.0 = 1.5':
    'refused Error: support filter options.machine[0] must be an object',
  'support result | support: filterOptions.machine.0 = "x"':
    'refused Error: support filter options.machine[0] must be an object',
  'support result | support: filterOptions.machine.0 = an empty object':
    'refused Error: support filter options.machine[0] has unknown or missing fields',
  'support result | support: filterOptions.machine.0 + unknown key':
    'refused Error: support filter options.machine[0] has unknown or missing fields',
  'support result | support: filterOptions.machine.0 + own __proto__ key':
    'refused Error: support filter options.machine[0] has unknown or missing fields',
  'support result | support: filterOptions.machine.0.label = null':
    'refused Error: support filter options.machine[0].label must be a string',
  'support result | support: filterOptions.machine.0.label = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: filterOptions.machine.0.label = -1':
    'refused Error: support filter options.machine[0].label must be a string',
  'support result | support: filterOptions.machine.0.label = 1.5':
    'refused Error: support filter options.machine[0].label must be a string',
  'support result | support: filterOptions.machine.0.label = "x"': 'accepted c94222ecb7fffcd69b955e05',
  'support result | support: filterOptions.machine.0.label = an empty object':
    'refused Error: support filter options.machine[0].label must be a string',
  'support result | support: filterOptions.machine.0.label removed':
    'refused Error: support filter options.machine[0] has unknown or missing fields',
  'support result | support: filterOptions.machine.0.value = null':
    'refused Error: support filter options.machine[0].value must be a string',
  'support result | support: filterOptions.machine.0.value = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: filterOptions.machine.0.value = -1':
    'refused Error: support filter options.machine[0].value must be a string',
  'support result | support: filterOptions.machine.0.value = 1.5':
    'refused Error: support filter options.machine[0].value must be a string',
  'support result | support: filterOptions.machine.0.value = "x"': 'accepted cec28355d9976f8e17d9730f',
  'support result | support: filterOptions.machine.0.value = an empty object':
    'refused Error: support filter options.machine[0].value must be a string',
  'support result | support: filterOptions.machine.0.value removed':
    'refused Error: support filter options.machine[0] has unknown or missing fields',
  'support result | support: filterOptions.truncated = null': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.truncated = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: filterOptions.truncated = -1': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.truncated = 1.5': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.truncated = "x"': 'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.truncated = an empty object':
    'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.truncated removed':
    'refused Error: support filter options has unknown or missing fields',
  'support result | support: machineFreshness = null': 'refused Error: support machine freshness must be an object',
  'support result | support: machineFreshness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: machineFreshness = -1': 'refused Error: support machine freshness must be an object',
  'support result | support: machineFreshness = 1.5': 'refused Error: support machine freshness must be an object',
  'support result | support: machineFreshness = "x"': 'refused Error: support machine freshness must be an object',
  'support result | support: machineFreshness = an empty object':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | support: machineFreshness removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | support: machineFreshness + unknown key':
    'refused Error: support machine freshness has unknown or missing fields',
  'support result | support: machineFreshness + own __proto__ key':
    'refused Error: support machine freshness has unknown or missing fields',
  'support result | support: machineFreshness.kind = null': 'refused Error: support machine freshness.kind is invalid',
  'support result | support: machineFreshness.kind = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: machineFreshness.kind = -1': 'refused Error: support machine freshness.kind is invalid',
  'support result | support: machineFreshness.kind = 1.5': 'refused Error: support machine freshness.kind is invalid',
  'support result | support: machineFreshness.kind = "x"': 'refused Error: support machine freshness.kind is invalid',
  'support result | support: machineFreshness.kind = an empty object':
    'refused Error: support machine freshness.kind is invalid',
  'support result | support: machineFreshness.kind removed': 'refused Error: support machine freshness.kind is invalid',
  'support result | support: machineFreshness.machines = null':
    'refused Error: support machine freshness.machines must be a bounded array',
  'support result | support: machineFreshness.machines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: machineFreshness.machines = -1':
    'refused Error: support machine freshness.machines must be a bounded array',
  'support result | support: machineFreshness.machines = 1.5':
    'refused Error: support machine freshness.machines must be a bounded array',
  'support result | support: machineFreshness.machines = "x"':
    'refused Error: support machine freshness.machines must be a bounded array',
  'support result | support: machineFreshness.machines = an empty object':
    'refused Error: support machine freshness.machines must be a bounded array',
  'support result | support: machineFreshness.machines removed':
    'refused Error: support machine freshness has unknown or missing fields',
  'support result | support: machineFreshness.machines with a leading hole':
    'refused Error: support machine freshness.machines[0] must be an object',
  'support result | support: machineFreshness.machines with its first element repeated':
    'refused Error: support machine freshness IDs and labels must be non-empty and IDs must be unique',
  'support result | support: machineFreshness.machines.0 = null':
    'refused Error: support machine freshness.machines[0] must be an object',
  'support result | support: machineFreshness.machines.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: machineFreshness.machines.0 = -1':
    'refused Error: support machine freshness.machines[0] must be an object',
  'support result | support: machineFreshness.machines.0 = 1.5':
    'refused Error: support machine freshness.machines[0] must be an object',
  'support result | support: machineFreshness.machines.0 = "x"':
    'refused Error: support machine freshness.machines[0] must be an object',
  'support result | support: machineFreshness.machines.0 = an empty object':
    'refused Error: support machine freshness.machines[0] has unknown or missing fields',
  'support result | support: machineFreshness.machines.0 + unknown key':
    'refused Error: support machine freshness.machines[0] has unknown or missing fields',
  'support result | support: machineFreshness.machines.0 + own __proto__ key':
    'refused Error: support machine freshness.machines[0] has unknown or missing fields',
  'support result | support: machineFreshness.machines.0.id = null':
    'refused Error: support machine freshness.machines[0].id must be a string',
  'support result | support: machineFreshness.machines.0.id = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: machineFreshness.machines.0.id = -1':
    'refused Error: support machine freshness.machines[0].id must be a string',
  'support result | support: machineFreshness.machines.0.id = 1.5':
    'refused Error: support machine freshness.machines[0].id must be a string',
  'support result | support: machineFreshness.machines.0.id = "x"': 'accepted fe874fb4810c457e81dc3dd5',
  'support result | support: machineFreshness.machines.0.id = an empty object':
    'refused Error: support machine freshness.machines[0].id must be a string',
  'support result | support: machineFreshness.machines.0.id removed':
    'refused Error: support machine freshness.machines[0] has unknown or missing fields',
  'support result | support: machineFreshness.machines.0.label = null':
    'refused Error: support machine freshness.machines[0].label must be a string',
  'support result | support: machineFreshness.machines.0.label = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: machineFreshness.machines.0.label = -1':
    'refused Error: support machine freshness.machines[0].label must be a string',
  'support result | support: machineFreshness.machines.0.label = 1.5':
    'refused Error: support machine freshness.machines[0].label must be a string',
  'support result | support: machineFreshness.machines.0.label = "x"': 'accepted 54f87d9b621e8d4f8dff1e8f',
  'support result | support: machineFreshness.machines.0.label = an empty object':
    'refused Error: support machine freshness.machines[0].label must be a string',
  'support result | support: machineFreshness.machines.0.label removed':
    'refused Error: support machine freshness.machines[0] has unknown or missing fields',
  'support result | support: machineFreshness.machines.0.lastSeenAt = null':
    'refused Error: support machine freshness.machines[0].lastSeenAt must be a strict ISO timestamp',
  'support result | support: machineFreshness.machines.0.lastSeenAt = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: machineFreshness.machines.0.lastSeenAt = -1':
    'refused Error: support machine freshness.machines[0].lastSeenAt must be a strict ISO timestamp',
  'support result | support: machineFreshness.machines.0.lastSeenAt = 1.5':
    'refused Error: support machine freshness.machines[0].lastSeenAt must be a strict ISO timestamp',
  'support result | support: machineFreshness.machines.0.lastSeenAt = "x"':
    'refused Error: support machine freshness.machines[0].lastSeenAt must be a strict ISO timestamp',
  'support result | support: machineFreshness.machines.0.lastSeenAt = an empty object':
    'refused Error: support machine freshness.machines[0].lastSeenAt must be a strict ISO timestamp',
  'support result | support: machineFreshness.machines.0.lastSeenAt removed':
    'refused Error: support machine freshness.machines[0] has unknown or missing fields',
  'support result | support: machineFreshness.observedAt = null':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | support: machineFreshness.observedAt = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: machineFreshness.observedAt = -1':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | support: machineFreshness.observedAt = 1.5':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | support: machineFreshness.observedAt = "x"':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | support: machineFreshness.observedAt = an empty object':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | support: machineFreshness.observedAt removed':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | support: machineFreshness.omittedMachines = null':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | support: machineFreshness.omittedMachines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: machineFreshness.omittedMachines = -1':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | support: machineFreshness.omittedMachines = 1.5':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | support: machineFreshness.omittedMachines = "x"':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | support: machineFreshness.omittedMachines = an empty object':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | support: machineFreshness.omittedMachines removed':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | support: machineFreshness.skippedRows = null':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | support: machineFreshness.skippedRows = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: machineFreshness.skippedRows = -1':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | support: machineFreshness.skippedRows = 1.5':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | support: machineFreshness.skippedRows = "x"':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | support: machineFreshness.skippedRows = an empty object':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | support: machineFreshness.skippedRows removed':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | support: providerRows = null': 'refused Error: Support provider rows are invalid',
  'support result | support: providerRows = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: providerRows = -1': 'refused Error: Support provider rows are invalid',
  'support result | support: providerRows = 1.5': 'refused Error: Support provider rows are invalid',
  'support result | support: providerRows = "x"': 'refused Error: Support provider rows are invalid',
  'support result | support: providerRows = an empty object': 'refused Error: Support provider rows are invalid',
  'support result | support: providerRows removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | support: providerRows with a leading hole': 'accepted 5a8910ea444cf9c0565a78a3',
  'support result | support: providerRows with its first element repeated': 'accepted 2d4bd931621cf53418913b85',
  'support result | support: providerRows.0 = null':
    'refused SessionQueryValidationError: support providerRows[0] must be an object',
  'support result | support: providerRows.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: providerRows.0 = -1':
    'refused SessionQueryValidationError: support providerRows[0] must be an object',
  'support result | support: providerRows.0 = 1.5':
    'refused SessionQueryValidationError: support providerRows[0] must be an object',
  'support result | support: providerRows.0 = "x"':
    'refused SessionQueryValidationError: support providerRows[0] must be an object',
  'support result | support: providerRows.0 = an empty object':
    'refused SessionQueryValidationError: support providerRows[0] contains an invalid serialized usage row',
  'support result | support: providerRows.0 + unknown key':
    'refused SessionQueryValidationError: support providerRows[0] contains an invalid serialized usage row',
  'support result | support: providerRows.0 + own __proto__ key':
    'refused SessionQueryValidationError: support providerRows[0] contains an invalid serialized usage row',
  'support result | support: requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: requestFingerprint = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: requestFingerprint = -1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: requestFingerprint = 1.5':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: requestFingerprint = "x"':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: requestFingerprint = an empty object':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: requestFingerprint removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | support: revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: revision = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: revision = -1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: revision = 1.5':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: revision = "x"':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: revision = an empty object':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: revision removed': 'refused Error: focused report result has unknown or missing fields',
  'support result | support: support = null': 'refused Error: bootstrap support must be an object',
  'support result | support: support = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support = -1': 'refused Error: bootstrap support must be an object',
  'support result | support: support = 1.5': 'refused Error: bootstrap support must be an object',
  'support result | support: support = "x"': 'refused Error: bootstrap support must be an object',
  'support result | support: support = an empty object':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | support: support removed': 'refused Error: focused report result has unknown or missing fields',
  'support result | support: support + unknown key': 'refused Error: bootstrap support has unknown or missing fields',
  'support result | support: support + own __proto__ key':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | support: support.analytics = null': 'refused Error: bootstrap support.analytics must be an object',
  'support result | support: support.analytics = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics = -1': 'refused Error: bootstrap support.analytics must be an object',
  'support result | support: support.analytics = 1.5': 'refused Error: bootstrap support.analytics must be an object',
  'support result | support: support.analytics = "x"': 'refused Error: bootstrap support.analytics must be an object',
  'support result | support: support.analytics = an empty object':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics removed':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | support: support.analytics + unknown key':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics + own __proto__ key':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.averageDurationMs = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.averageDurationMs = -1':
    'refused Error: bootstrap support.analytics.averageDurationMs must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.averageDurationMs = 1.5': 'accepted b028b57b08c430aef0cbf2ed',
  'support result | support: support.analytics.averageDurationMs = "x"':
    'refused Error: bootstrap support.analytics.averageDurationMs must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.averageDurationMs = an empty object':
    'refused Error: bootstrap support.analytics.averageDurationMs must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.averageDurationMs removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.byHarness = null':
    'refused Error: bootstrap support.analytics.byHarness must be an array',
  'support result | support: support.analytics.byHarness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.byHarness = -1':
    'refused Error: bootstrap support.analytics.byHarness must be an array',
  'support result | support: support.analytics.byHarness = 1.5':
    'refused Error: bootstrap support.analytics.byHarness must be an array',
  'support result | support: support.analytics.byHarness = "x"':
    'refused Error: bootstrap support.analytics.byHarness must be an array',
  'support result | support: support.analytics.byHarness = an empty object':
    'refused Error: bootstrap support.analytics.byHarness must be an array',
  'support result | support: support.analytics.byHarness removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.byHarness with a leading hole':
    'refused Error: bootstrap support.analytics.byHarness[0] must be an object',
  'support result | support: support.analytics.byModel = null':
    'refused Error: bootstrap support.analytics.byModel must be an array',
  'support result | support: support.analytics.byModel = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.byModel = -1':
    'refused Error: bootstrap support.analytics.byModel must be an array',
  'support result | support: support.analytics.byModel = 1.5':
    'refused Error: bootstrap support.analytics.byModel must be an array',
  'support result | support: support.analytics.byModel = "x"':
    'refused Error: bootstrap support.analytics.byModel must be an array',
  'support result | support: support.analytics.byModel = an empty object':
    'refused Error: bootstrap support.analytics.byModel must be an array',
  'support result | support: support.analytics.byModel removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.byModel with a leading hole':
    'refused Error: bootstrap support.analytics.byModel[0] must be an object',
  'support result | support: support.analytics.byProvider = null':
    'refused Error: bootstrap support.analytics.byProvider must be an array',
  'support result | support: support.analytics.byProvider = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.byProvider = -1':
    'refused Error: bootstrap support.analytics.byProvider must be an array',
  'support result | support: support.analytics.byProvider = 1.5':
    'refused Error: bootstrap support.analytics.byProvider must be an array',
  'support result | support: support.analytics.byProvider = "x"':
    'refused Error: bootstrap support.analytics.byProvider must be an array',
  'support result | support: support.analytics.byProvider = an empty object':
    'refused Error: bootstrap support.analytics.byProvider must be an array',
  'support result | support: support.analytics.byProvider removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.byProvider with a leading hole':
    'refused Error: bootstrap support.analytics.byProvider[0] must be an object',
  'support result | support: support.analytics.costPer100Lines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.costPer100Lines = -1':
    'refused Error: bootstrap support.analytics.costPer100Lines must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.costPer100Lines = 1.5': 'accepted 53a23f3a6ec80a96e9ba2cba',
  'support result | support: support.analytics.costPer100Lines = "x"':
    'refused Error: bootstrap support.analytics.costPer100Lines must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.costPer100Lines = an empty object':
    'refused Error: bootstrap support.analytics.costPer100Lines must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.costPer100Lines removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.durationMs = null':
    'refused Error: bootstrap support.analytics.durationMs must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.durationMs = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.durationMs = -1':
    'refused Error: bootstrap support.analytics.durationMs must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.durationMs = 1.5': 'accepted d4fc516c47ad45e8b98be560',
  'support result | support: support.analytics.durationMs = "x"':
    'refused Error: bootstrap support.analytics.durationMs must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.durationMs = an empty object':
    'refused Error: bootstrap support.analytics.durationMs must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.durationMs removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.durationRows = null':
    'refused Error: bootstrap support.analytics.durationRows must be a non-negative safe integer',
  'support result | support: support.analytics.durationRows = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.durationRows = -1':
    'refused Error: bootstrap support.analytics.durationRows must be a non-negative safe integer',
  'support result | support: support.analytics.durationRows = 1.5':
    'refused Error: bootstrap support.analytics.durationRows must be a non-negative safe integer',
  'support result | support: support.analytics.durationRows = "x"':
    'refused Error: bootstrap support.analytics.durationRows must be a non-negative safe integer',
  'support result | support: support.analytics.durationRows = an empty object':
    'refused Error: bootstrap support.analytics.durationRows must be a non-negative safe integer',
  'support result | support: support.analytics.durationRows removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.lineCount = null':
    'refused Error: bootstrap support.analytics.lineCount must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.lineCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.lineCount = -1':
    'refused Error: bootstrap support.analytics.lineCount must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.lineCount = 1.5': 'accepted d8b90e4aeb4f4d8f5ddfc041',
  'support result | support: support.analytics.lineCount = "x"':
    'refused Error: bootstrap support.analytics.lineCount must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.lineCount = an empty object':
    'refused Error: bootstrap support.analytics.lineCount must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.lineCount removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.linesA = null':
    'refused Error: bootstrap support.analytics.linesA must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.linesA = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.linesA = -1':
    'refused Error: bootstrap support.analytics.linesA must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.linesA = 1.5': 'accepted b8ebfdeffe099027954b0833',
  'support result | support: support.analytics.linesA = "x"':
    'refused Error: bootstrap support.analytics.linesA must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.linesA = an empty object':
    'refused Error: bootstrap support.analytics.linesA must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.linesA removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.linesD = null':
    'refused Error: bootstrap support.analytics.linesD must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.linesD = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.linesD = -1':
    'refused Error: bootstrap support.analytics.linesD must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.linesD = 1.5': 'accepted 1f3703c1dca555e411ce3911',
  'support result | support: support.analytics.linesD = "x"':
    'refused Error: bootstrap support.analytics.linesD must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.linesD = an empty object':
    'refused Error: bootstrap support.analytics.linesD must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.linesD removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.meanCost = null':
    'refused Error: bootstrap support.analytics.meanCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.meanCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.meanCost = -1':
    'refused Error: bootstrap support.analytics.meanCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.meanCost = 1.5': 'accepted 0550c90018844c3d379489df',
  'support result | support: support.analytics.meanCost = "x"':
    'refused Error: bootstrap support.analytics.meanCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.meanCost = an empty object':
    'refused Error: bootstrap support.analytics.meanCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.meanCost removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.medianCost = null':
    'refused Error: bootstrap support.analytics.medianCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.medianCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.medianCost = -1':
    'refused Error: bootstrap support.analytics.medianCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.medianCost = 1.5': 'accepted 7a2d896ab27305bf31a4dc22',
  'support result | support: support.analytics.medianCost = "x"':
    'refused Error: bootstrap support.analytics.medianCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.medianCost = an empty object':
    'refused Error: bootstrap support.analytics.medianCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.medianCost removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.pricedCount = null':
    'refused Error: bootstrap support.analytics.pricedCount must be a non-negative safe integer',
  'support result | support: support.analytics.pricedCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.pricedCount = -1':
    'refused Error: bootstrap support.analytics.pricedCount must be a non-negative safe integer',
  'support result | support: support.analytics.pricedCount = 1.5':
    'refused Error: bootstrap support.analytics.pricedCount must be a non-negative safe integer',
  'support result | support: support.analytics.pricedCount = "x"':
    'refused Error: bootstrap support.analytics.pricedCount must be a non-negative safe integer',
  'support result | support: support.analytics.pricedCount = an empty object':
    'refused Error: bootstrap support.analytics.pricedCount must be a non-negative safe integer',
  'support result | support: support.analytics.pricedCount removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.recentSessions = null':
    'refused Error: bootstrap support.analytics.recentSessions must be a non-negative safe integer',
  'support result | support: support.analytics.recentSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.recentSessions = -1':
    'refused Error: bootstrap support.analytics.recentSessions must be a non-negative safe integer',
  'support result | support: support.analytics.recentSessions = 1.5':
    'refused Error: bootstrap support.analytics.recentSessions must be a non-negative safe integer',
  'support result | support: support.analytics.recentSessions = "x"':
    'refused Error: bootstrap support.analytics.recentSessions must be a non-negative safe integer',
  'support result | support: support.analytics.recentSessions = an empty object':
    'refused Error: bootstrap support.analytics.recentSessions must be a non-negative safe integer',
  'support result | support: support.analytics.recentSessions removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.sessionCount = null':
    'refused Error: bootstrap support.analytics.sessionCount must be a non-negative safe integer',
  'support result | support: support.analytics.sessionCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.sessionCount = -1':
    'refused Error: bootstrap support.analytics.sessionCount must be a non-negative safe integer',
  'support result | support: support.analytics.sessionCount = 1.5':
    'refused Error: bootstrap support.analytics.sessionCount must be a non-negative safe integer',
  'support result | support: support.analytics.sessionCount = "x"':
    'refused Error: bootstrap support.analytics.sessionCount must be a non-negative safe integer',
  'support result | support: support.analytics.sessionCount = an empty object':
    'refused Error: bootstrap support.analytics.sessionCount must be a non-negative safe integer',
  'support result | support: support.analytics.sessionCount removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.tools = null':
    'refused Error: bootstrap support.analytics.tools must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.tools = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.tools = -1':
    'refused Error: bootstrap support.analytics.tools must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.tools = 1.5': 'accepted b1aa0c1d4e2c746882bed987',
  'support result | support: support.analytics.tools = "x"':
    'refused Error: bootstrap support.analytics.tools must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.tools = an empty object':
    'refused Error: bootstrap support.analytics.tools must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.tools removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.totalCost = null':
    'refused Error: bootstrap support.analytics.totalCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.totalCost = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.totalCost = -1':
    'refused Error: bootstrap support.analytics.totalCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.totalCost = 1.5': 'accepted 61257b283b14a39505fdded0',
  'support result | support: support.analytics.totalCost = "x"':
    'refused Error: bootstrap support.analytics.totalCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.totalCost = an empty object':
    'refused Error: bootstrap support.analytics.totalCost must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.totalCost removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.turns = null':
    'refused Error: bootstrap support.analytics.turns must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.turns = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.turns = -1':
    'refused Error: bootstrap support.analytics.turns must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.turns = 1.5': 'accepted b82cb790fb6b6abfe1f683a4',
  'support result | support: support.analytics.turns = "x"':
    'refused Error: bootstrap support.analytics.turns must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.turns = an empty object':
    'refused Error: bootstrap support.analytics.turns must be a finite number between 0 and Infinity',
  'support result | support: support.analytics.turns removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.analytics.unpricedCount = null':
    'refused Error: bootstrap support.analytics.unpricedCount must be a non-negative safe integer',
  'support result | support: support.analytics.unpricedCount = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.analytics.unpricedCount = -1':
    'refused Error: bootstrap support.analytics.unpricedCount must be a non-negative safe integer',
  'support result | support: support.analytics.unpricedCount = 1.5':
    'refused Error: bootstrap support.analytics.unpricedCount must be a non-negative safe integer',
  'support result | support: support.analytics.unpricedCount = "x"':
    'refused Error: bootstrap support.analytics.unpricedCount must be a non-negative safe integer',
  'support result | support: support.analytics.unpricedCount = an empty object':
    'refused Error: bootstrap support.analytics.unpricedCount must be a non-negative safe integer',
  'support result | support: support.analytics.unpricedCount removed':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: support.filters = null': 'refused Error: bootstrap support.filters must be an object',
  'support result | support: support.filters = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.filters = -1': 'refused Error: bootstrap support.filters must be an object',
  'support result | support: support.filters = 1.5': 'refused Error: bootstrap support.filters must be an object',
  'support result | support: support.filters = "x"': 'refused Error: bootstrap support.filters must be an object',
  'support result | support: support.filters = an empty object':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | support: support.filters removed': 'refused Error: bootstrap support has unknown or missing fields',
  'support result | support: support.filters + unknown key':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | support: support.filters + own __proto__ key':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | support: support.filters.limit = null': 'accepted 2ef988c8919afecefc242e60',
  'support result | support: support.filters.limit = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.filters.limit = -1':
    'refused Error: bootstrap support.filters.limit must be a non-negative safe integer',
  'support result | support: support.filters.limit = 1.5':
    'refused Error: bootstrap support.filters.limit must be a non-negative safe integer',
  'support result | support: support.filters.limit = "x"':
    'refused Error: bootstrap support.filters.limit must be a non-negative safe integer',
  'support result | support: support.filters.limit = an empty object':
    'refused Error: bootstrap support.filters.limit must be a non-negative safe integer',
  'support result | support: support.filters.limit removed':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | support: support.filters.minTokens = null':
    'refused Error: bootstrap support.filters.minTokens must be a non-negative safe integer',
  'support result | support: support.filters.minTokens = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.filters.minTokens = -1':
    'refused Error: bootstrap support.filters.minTokens must be a non-negative safe integer',
  'support result | support: support.filters.minTokens = 1.5':
    'refused Error: bootstrap support.filters.minTokens must be a non-negative safe integer',
  'support result | support: support.filters.minTokens = "x"':
    'refused Error: bootstrap support.filters.minTokens must be a non-negative safe integer',
  'support result | support: support.filters.minTokens = an empty object':
    'refused Error: bootstrap support.filters.minTokens must be a non-negative safe integer',
  'support result | support: support.filters.minTokens removed':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | support: support.filters.project = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.filters.project = -1':
    'refused Error: bootstrap support.filters.project must be a string',
  'support result | support: support.filters.project = 1.5':
    'refused Error: bootstrap support.filters.project must be a string',
  'support result | support: support.filters.project = "x"': 'accepted bb17050f0a5fa93c1c41ddfc',
  'support result | support: support.filters.project = an empty object':
    'refused Error: bootstrap support.filters.project must be a string',
  'support result | support: support.filters.project removed':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | support: support.filters.since = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.filters.since = -1':
    'refused Error: bootstrap support.filters.since must be a strict ISO timestamp',
  'support result | support: support.filters.since = 1.5':
    'refused Error: bootstrap support.filters.since must be a strict ISO timestamp',
  'support result | support: support.filters.since = "x"':
    'refused Error: bootstrap support.filters.since must be a strict ISO timestamp',
  'support result | support: support.filters.since = an empty object':
    'refused Error: bootstrap support.filters.since must be a strict ISO timestamp',
  'support result | support: support.filters.since removed':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | support: support.filters.sort = null': 'refused Error: bootstrap support.filters.sort is invalid',
  'support result | support: support.filters.sort = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.filters.sort = -1': 'refused Error: bootstrap support.filters.sort is invalid',
  'support result | support: support.filters.sort = 1.5': 'refused Error: bootstrap support.filters.sort is invalid',
  'support result | support: support.filters.sort = "x"': 'refused Error: bootstrap support.filters.sort is invalid',
  'support result | support: support.filters.sort = an empty object':
    'refused Error: bootstrap support.filters.sort is invalid',
  'support result | support: support.filters.sort removed':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | support: support.generatedAt = null':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | support: support.generatedAt = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.generatedAt = -1':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | support: support.generatedAt = 1.5':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | support: support.generatedAt = "x"':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | support: support.generatedAt = an empty object':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | support: support.generatedAt removed':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | support: support.omittedRows = null':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | support: support.omittedRows = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.omittedRows = -1':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | support: support.omittedRows = 1.5':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | support: support.omittedRows = "x"':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | support: support.omittedRows = an empty object':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | support: support.omittedRows removed':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | support: support.timeZone = null': 'refused Error: bootstrap support.timeZone is invalid',
  'support result | support: support.timeZone = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.timeZone = -1': 'refused Error: bootstrap support.timeZone is invalid',
  'support result | support: support.timeZone = 1.5': 'refused Error: bootstrap support.timeZone is invalid',
  'support result | support: support.timeZone = "x"': 'refused Error: bootstrap support.timeZone is invalid',
  'support result | support: support.timeZone = an empty object':
    'refused Error: bootstrap support.timeZone is invalid',
  'support result | support: support.timeZone removed':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | support: support.warnings = null': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.warnings = -1': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings = 1.5': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings = "x"': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings = an empty object':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings removed': 'accepted 1971e7e22a1a88f3cef56960',
  'support result | support: support.warnings with a leading hole': 'accepted 7b3599459e232b2a76e13654',
  'support result | support: support.warnings with its first element repeated': 'accepted 1b46830dcbf6c1296ab27b0e',
  'support result | support: support.warnings.0 = null': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings.0 = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.warnings.0 = -1': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings.0 = 1.5': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings.0 = "x"': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings.0 = an empty object':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings.0 + unknown key': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings.0 + own __proto__ key':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings.0.message = null': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings.0.message = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: support.warnings.0.message = -1': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings.0.message = 1.5': 'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings.0.message = "x"': 'accepted c28a3e1113b400d926ffe62a',
  'support result | support: support.warnings.0.message = an empty object':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | support: support.warnings.0.message removed':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | support: truncation = null': 'refused Error: support truncation must be an object',
  'support result | support: truncation = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: truncation = -1': 'refused Error: support truncation must be an object',
  'support result | support: truncation = 1.5': 'refused Error: support truncation must be an object',
  'support result | support: truncation = "x"': 'refused Error: support truncation must be an object',
  'support result | support: truncation = an empty object':
    'refused Error: support truncation has unknown or missing fields',
  'support result | support: truncation removed': 'refused Error: focused report result has unknown or missing fields',
  'support result | support: truncation + unknown key':
    'refused Error: support truncation has unknown or missing fields',
  'support result | support: truncation + own __proto__ key':
    'refused Error: support truncation has unknown or missing fields',
  'support result | support: truncation.filterProjectOmitted = null':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | support: truncation.filterProjectOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: truncation.filterProjectOmitted = -1':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | support: truncation.filterProjectOmitted = 1.5':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | support: truncation.filterProjectOmitted = "x"':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | support: truncation.filterProjectOmitted = an empty object':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | support: truncation.filterProjectOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | support: truncation.filterSinceOmitted = null':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | support: truncation.filterSinceOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: truncation.filterSinceOmitted = -1':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | support: truncation.filterSinceOmitted = 1.5':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | support: truncation.filterSinceOmitted = "x"':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | support: truncation.filterSinceOmitted = an empty object':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | support: truncation.filterSinceOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | support: truncation.harnessOptionsOmitted = null':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | support: truncation.harnessOptionsOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: truncation.harnessOptionsOmitted = -1':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | support: truncation.harnessOptionsOmitted = 1.5':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | support: truncation.harnessOptionsOmitted = "x"':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | support: truncation.harnessOptionsOmitted = an empty object':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | support: truncation.harnessOptionsOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | support: truncation.machineOptionsOmitted = null':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | support: truncation.machineOptionsOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: truncation.machineOptionsOmitted = -1':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | support: truncation.machineOptionsOmitted = 1.5':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | support: truncation.machineOptionsOmitted = "x"':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | support: truncation.machineOptionsOmitted = an empty object':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | support: truncation.machineOptionsOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | support: truncation.providerRowsOmitted = null':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | support: truncation.providerRowsOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: truncation.providerRowsOmitted = -1':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | support: truncation.providerRowsOmitted = 1.5':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | support: truncation.providerRowsOmitted = "x"':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | support: truncation.providerRowsOmitted = an empty object':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | support: truncation.providerRowsOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | support: truncation.providerStatusesOmitted = null':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | support: truncation.providerStatusesOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: truncation.providerStatusesOmitted = -1':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | support: truncation.providerStatusesOmitted = 1.5':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | support: truncation.providerStatusesOmitted = "x"':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | support: truncation.providerStatusesOmitted = an empty object':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | support: truncation.providerStatusesOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | support: truncation.warningsOmitted = null':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | support: truncation.warningsOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: truncation.warningsOmitted = -1':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | support: truncation.warningsOmitted = 1.5':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | support: truncation.warningsOmitted = "x"':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | support: truncation.warningsOmitted = an empty object':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | support: truncation.warningsOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | unavailable support: (root) = null': 'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = undefined': 'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = true': 'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = 0': 'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = -0': 'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = -1': 'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = 1.5': 'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = NaN': 'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = Infinity': 'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = MAX_SAFE_INTEGER + 1':
    'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = the empty string':
    'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = "x"': 'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = " padded "': 'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = an empty array':
    'refused Error: focused report result must be an object',
  'support result | unavailable support: (root) = an empty object':
    'refused Error: focused report result has unknown or missing fields',
  'support result | unavailable support: (root) + unknown key':
    'refused Error: focused report result has unknown or missing fields',
  'support result | unavailable support: (root) + own __proto__ key':
    'refused Error: focused report result has unknown or missing fields',
  'support result | unavailable support: dateDomain = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: dateDomain = true': 'refused Error: support dateDomain must be an object',
  'support result | unavailable support: dateDomain = 0': 'refused Error: support dateDomain must be an object',
  'support result | unavailable support: dateDomain = -0': 'refused Error: support dateDomain must be an object',
  'support result | unavailable support: dateDomain = -1': 'refused Error: support dateDomain must be an object',
  'support result | unavailable support: dateDomain = 1.5': 'refused Error: support dateDomain must be an object',
  'support result | unavailable support: dateDomain = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: dateDomain = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: dateDomain = MAX_SAFE_INTEGER + 1':
    'refused Error: support dateDomain must be an object',
  'support result | unavailable support: dateDomain = the empty string':
    'refused Error: support dateDomain must be an object',
  'support result | unavailable support: dateDomain = "x"': 'refused Error: support dateDomain must be an object',
  'support result | unavailable support: dateDomain = " padded "':
    'refused Error: support dateDomain must be an object',
  'support result | unavailable support: dateDomain = an empty array':
    'refused Error: support dateDomain must be an object',
  'support result | unavailable support: dateDomain = an empty object':
    'refused Error: support dateDomain has unknown or missing fields',
  'support result | unavailable support: dateDomain removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | unavailable support: filterOptions = null':
    'refused Error: support filter options must be an object',
  'support result | unavailable support: filterOptions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions = true':
    'refused Error: support filter options must be an object',
  'support result | unavailable support: filterOptions = 0': 'refused Error: support filter options must be an object',
  'support result | unavailable support: filterOptions = -0': 'refused Error: support filter options must be an object',
  'support result | unavailable support: filterOptions = -1': 'refused Error: support filter options must be an object',
  'support result | unavailable support: filterOptions = 1.5':
    'refused Error: support filter options must be an object',
  'support result | unavailable support: filterOptions = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions = MAX_SAFE_INTEGER + 1':
    'refused Error: support filter options must be an object',
  'support result | unavailable support: filterOptions = the empty string':
    'refused Error: support filter options must be an object',
  'support result | unavailable support: filterOptions = "x"':
    'refused Error: support filter options must be an object',
  'support result | unavailable support: filterOptions = " padded "':
    'refused Error: support filter options must be an object',
  'support result | unavailable support: filterOptions = an empty array':
    'refused Error: support filter options must be an object',
  'support result | unavailable support: filterOptions = an empty object':
    'refused Error: support filter options has unknown or missing fields',
  'support result | unavailable support: filterOptions removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | unavailable support: filterOptions + unknown key':
    'refused Error: support filter options has unknown or missing fields',
  'support result | unavailable support: filterOptions + own __proto__ key':
    'refused Error: support filter options has unknown or missing fields',
  'support result | unavailable support: filterOptions.harness = null':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.harness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions.harness = true':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.harness = 0':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.harness = -0':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.harness = -1':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.harness = 1.5':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.harness = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions.harness = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions.harness = MAX_SAFE_INTEGER + 1':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.harness = the empty string':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.harness = "x"':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.harness = " padded "':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.harness = an empty object':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.harness removed':
    'refused Error: support filter options has unknown or missing fields',
  'support result | unavailable support: filterOptions.harness with a leading hole':
    'accepted d48a8b3dc979f39692f9d9a2',
  'support result | unavailable support: filterOptions.machine = null':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.machine = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions.machine = true':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.machine = 0':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.machine = -0':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.machine = -1':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.machine = 1.5':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.machine = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions.machine = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions.machine = MAX_SAFE_INTEGER + 1':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.machine = the empty string':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.machine = "x"':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.machine = " padded "':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.machine = an empty object':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.machine removed':
    'refused Error: support filter options has unknown or missing fields',
  'support result | unavailable support: filterOptions.machine with a leading hole':
    'refused Error: support filter options.machine[0] must be an object',
  'support result | unavailable support: filterOptions.truncated = null':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.truncated = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions.truncated = 0':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.truncated = -0':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.truncated = -1':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.truncated = 1.5':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.truncated = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions.truncated = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: filterOptions.truncated = MAX_SAFE_INTEGER + 1':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.truncated = the empty string':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.truncated = "x"':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.truncated = " padded "':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.truncated = an empty array':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.truncated = an empty object':
    'refused Error: Support filter options are invalid',
  'support result | unavailable support: filterOptions.truncated removed':
    'refused Error: support filter options has unknown or missing fields',
  'support result | unavailable support: machineFreshness = null':
    'refused Error: support machine freshness must be an object',
  'support result | unavailable support: machineFreshness = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness = true':
    'refused Error: support machine freshness must be an object',
  'support result | unavailable support: machineFreshness = 0':
    'refused Error: support machine freshness must be an object',
  'support result | unavailable support: machineFreshness = -0':
    'refused Error: support machine freshness must be an object',
  'support result | unavailable support: machineFreshness = -1':
    'refused Error: support machine freshness must be an object',
  'support result | unavailable support: machineFreshness = 1.5':
    'refused Error: support machine freshness must be an object',
  'support result | unavailable support: machineFreshness = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness = MAX_SAFE_INTEGER + 1':
    'refused Error: support machine freshness must be an object',
  'support result | unavailable support: machineFreshness = the empty string':
    'refused Error: support machine freshness must be an object',
  'support result | unavailable support: machineFreshness = "x"':
    'refused Error: support machine freshness must be an object',
  'support result | unavailable support: machineFreshness = " padded "':
    'refused Error: support machine freshness must be an object',
  'support result | unavailable support: machineFreshness = an empty array':
    'refused Error: support machine freshness must be an object',
  'support result | unavailable support: machineFreshness = an empty object':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | unavailable support: machineFreshness + unknown key':
    'refused Error: support machine freshness has unknown or missing fields',
  'support result | unavailable support: machineFreshness + own __proto__ key':
    'refused Error: support machine freshness has unknown or missing fields',
  'support result | unavailable support: machineFreshness.kind = null':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.kind = true':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind = 0':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind = -0':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind = -1':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind = 1.5':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.kind = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.kind = MAX_SAFE_INTEGER + 1':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind = the empty string':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind = "x"':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind = " padded "':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind = an empty array':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind = an empty object':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.kind removed':
    'refused Error: support machine freshness.kind is invalid',
  'support result | unavailable support: machineFreshness.observedAt = null':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.observedAt = true':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt = 0':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt = -0':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt = -1':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt = 1.5':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.observedAt = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.observedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt = the empty string':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt = "x"':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt = " padded "':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt = an empty array':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt = an empty object':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.observedAt removed':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | unavailable support: machineFreshness.omittedMachines = null':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.omittedMachines = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.omittedMachines = true':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.omittedMachines = -0': 'accepted dc3cb7694193714324625ee1',
  'support result | unavailable support: machineFreshness.omittedMachines = -1':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.omittedMachines = 1.5':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.omittedMachines = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.omittedMachines = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.omittedMachines = MAX_SAFE_INTEGER + 1':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.omittedMachines = the empty string':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.omittedMachines = "x"':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.omittedMachines = " padded "':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.omittedMachines = an empty array':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.omittedMachines = an empty object':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.omittedMachines removed':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.reason = null':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.reason = true':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason = 0':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason = -0':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason = -1':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason = 1.5':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.reason = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.reason = MAX_SAFE_INTEGER + 1':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason = the empty string':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason = "x"':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason = " padded "':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason = an empty array':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason = an empty object':
    'refused Error: support machine freshness.reason is invalid',
  'support result | unavailable support: machineFreshness.reason removed':
    'refused Error: support machine freshness has unknown or missing fields',
  'support result | unavailable support: machineFreshness.skippedRows = null':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.skippedRows = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.skippedRows = true':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.skippedRows = -0': 'accepted a223863066a9a16f14234f13',
  'support result | unavailable support: machineFreshness.skippedRows = -1':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.skippedRows = 1.5':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.skippedRows = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.skippedRows = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: machineFreshness.skippedRows = MAX_SAFE_INTEGER + 1':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.skippedRows = the empty string':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.skippedRows = "x"':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.skippedRows = " padded "':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.skippedRows = an empty array':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.skippedRows = an empty object':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | unavailable support: machineFreshness.skippedRows removed':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | unavailable support: providerRows = null': 'refused Error: Support provider rows are invalid',
  'support result | unavailable support: providerRows = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: providerRows = true': 'refused Error: Support provider rows are invalid',
  'support result | unavailable support: providerRows = 0': 'refused Error: Support provider rows are invalid',
  'support result | unavailable support: providerRows = -0': 'refused Error: Support provider rows are invalid',
  'support result | unavailable support: providerRows = -1': 'refused Error: Support provider rows are invalid',
  'support result | unavailable support: providerRows = 1.5': 'refused Error: Support provider rows are invalid',
  'support result | unavailable support: providerRows = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: providerRows = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: providerRows = MAX_SAFE_INTEGER + 1':
    'refused Error: Support provider rows are invalid',
  'support result | unavailable support: providerRows = the empty string':
    'refused Error: Support provider rows are invalid',
  'support result | unavailable support: providerRows = "x"': 'refused Error: Support provider rows are invalid',
  'support result | unavailable support: providerRows = " padded "': 'refused Error: Support provider rows are invalid',
  'support result | unavailable support: providerRows = an empty object':
    'refused Error: Support provider rows are invalid',
  'support result | unavailable support: providerRows removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | unavailable support: providerRows with a leading hole': 'accepted 6bbb65bcaa1dbac5bdd28ed7',
  'support result | unavailable support: requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = true':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = 0':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = -0':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = -1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = 1.5':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = MAX_SAFE_INTEGER + 1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = the empty string':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = "x"':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = " padded "':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = an empty array':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint = an empty object':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: requestFingerprint removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | unavailable support: revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = true':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = 0':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = -0':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = -1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = 1.5':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = MAX_SAFE_INTEGER + 1':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = the empty string':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = "x"':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = " padded "':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = an empty array':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision = an empty object':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: revision removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | unavailable support: support = null': 'refused Error: bootstrap support must be an object',
  'support result | unavailable support: support = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support = true': 'refused Error: bootstrap support must be an object',
  'support result | unavailable support: support = 0': 'refused Error: bootstrap support must be an object',
  'support result | unavailable support: support = -0': 'refused Error: bootstrap support must be an object',
  'support result | unavailable support: support = -1': 'refused Error: bootstrap support must be an object',
  'support result | unavailable support: support = 1.5': 'refused Error: bootstrap support must be an object',
  'support result | unavailable support: support = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support = MAX_SAFE_INTEGER + 1':
    'refused Error: bootstrap support must be an object',
  'support result | unavailable support: support = the empty string':
    'refused Error: bootstrap support must be an object',
  'support result | unavailable support: support = "x"': 'refused Error: bootstrap support must be an object',
  'support result | unavailable support: support = " padded "': 'refused Error: bootstrap support must be an object',
  'support result | unavailable support: support = an empty array':
    'refused Error: bootstrap support must be an object',
  'support result | unavailable support: support = an empty object':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | unavailable support: support removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | unavailable support: support + unknown key':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | unavailable support: support + own __proto__ key':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | unavailable support: support.analytics = null':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | unavailable support: support.analytics = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.analytics = true':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | unavailable support: support.analytics = 0':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | unavailable support: support.analytics = -0':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | unavailable support: support.analytics = -1':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | unavailable support: support.analytics = 1.5':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | unavailable support: support.analytics = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.analytics = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.analytics = MAX_SAFE_INTEGER + 1':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | unavailable support: support.analytics = the empty string':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | unavailable support: support.analytics = "x"':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | unavailable support: support.analytics = " padded "':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | unavailable support: support.analytics = an empty array':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | unavailable support: support.analytics = an empty object':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | unavailable support: support.analytics removed':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | unavailable support: support.analytics + unknown key':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | unavailable support: support.analytics + own __proto__ key':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | unavailable support: support.filters = null':
    'refused Error: bootstrap support.filters must be an object',
  'support result | unavailable support: support.filters = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.filters = true':
    'refused Error: bootstrap support.filters must be an object',
  'support result | unavailable support: support.filters = 0':
    'refused Error: bootstrap support.filters must be an object',
  'support result | unavailable support: support.filters = -0':
    'refused Error: bootstrap support.filters must be an object',
  'support result | unavailable support: support.filters = -1':
    'refused Error: bootstrap support.filters must be an object',
  'support result | unavailable support: support.filters = 1.5':
    'refused Error: bootstrap support.filters must be an object',
  'support result | unavailable support: support.filters = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.filters = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.filters = MAX_SAFE_INTEGER + 1':
    'refused Error: bootstrap support.filters must be an object',
  'support result | unavailable support: support.filters = the empty string':
    'refused Error: bootstrap support.filters must be an object',
  'support result | unavailable support: support.filters = "x"':
    'refused Error: bootstrap support.filters must be an object',
  'support result | unavailable support: support.filters = " padded "':
    'refused Error: bootstrap support.filters must be an object',
  'support result | unavailable support: support.filters = an empty array':
    'refused Error: bootstrap support.filters must be an object',
  'support result | unavailable support: support.filters = an empty object':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | unavailable support: support.filters removed':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | unavailable support: support.filters + unknown key':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | unavailable support: support.filters + own __proto__ key':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | unavailable support: support.generatedAt = null':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.generatedAt = true':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt = 0':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt = -0':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt = -1':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt = 1.5':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.generatedAt = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.generatedAt = MAX_SAFE_INTEGER + 1':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt = the empty string':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt = "x"':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt = " padded "':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt = an empty array':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt = an empty object':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | unavailable support: support.generatedAt removed':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | unavailable support: support.omittedRows = null':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | unavailable support: support.omittedRows = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.omittedRows = true':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | unavailable support: support.omittedRows = -0': 'accepted 9ef273063e436d4d0d2b2cf1',
  'support result | unavailable support: support.omittedRows = -1':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | unavailable support: support.omittedRows = 1.5':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | unavailable support: support.omittedRows = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.omittedRows = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.omittedRows = MAX_SAFE_INTEGER + 1':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | unavailable support: support.omittedRows = the empty string':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | unavailable support: support.omittedRows = "x"':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | unavailable support: support.omittedRows = " padded "':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | unavailable support: support.omittedRows = an empty array':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | unavailable support: support.omittedRows = an empty object':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | unavailable support: support.omittedRows removed':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | unavailable support: support.timeZone = null':
    'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.timeZone = true':
    'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone = 0': 'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone = -0': 'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone = -1': 'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone = 1.5':
    'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.timeZone = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.timeZone = MAX_SAFE_INTEGER + 1':
    'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone = the empty string':
    'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone = "x"':
    'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone = " padded "':
    'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone = an empty array':
    'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone = an empty object':
    'refused Error: bootstrap support.timeZone is invalid',
  'support result | unavailable support: support.timeZone removed':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | unavailable support: support.warnings = null':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | unavailable support: support.warnings = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.warnings = true':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | unavailable support: support.warnings = 0': 'refused Error: bootstrap support.warnings is invalid',
  'support result | unavailable support: support.warnings = -0': 'refused Error: bootstrap support.warnings is invalid',
  'support result | unavailable support: support.warnings = -1': 'refused Error: bootstrap support.warnings is invalid',
  'support result | unavailable support: support.warnings = 1.5':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | unavailable support: support.warnings = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.warnings = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: support.warnings = MAX_SAFE_INTEGER + 1':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | unavailable support: support.warnings = the empty string':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | unavailable support: support.warnings = "x"':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | unavailable support: support.warnings = " padded "':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | unavailable support: support.warnings = an empty array': 'accepted e1c0bfd664dd84d2eaec344e',
  'support result | unavailable support: support.warnings = an empty object':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | unavailable support: support.warnings removed': 'accepted 6e4d74de203818e9bd8ebe3c',
  'support result | unavailable support: support.warnings with a leading hole': 'accepted 7b136e8c271e91f71d10db2e',
  'support result | unavailable support: support.warnings with its first element repeated':
    'accepted 6a990fcb42baa0e1247890bd',
  'support result | unavailable support: truncation = null': 'refused Error: support truncation must be an object',
  'support result | unavailable support: truncation = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation = true': 'refused Error: support truncation must be an object',
  'support result | unavailable support: truncation = 0': 'refused Error: support truncation must be an object',
  'support result | unavailable support: truncation = -0': 'refused Error: support truncation must be an object',
  'support result | unavailable support: truncation = -1': 'refused Error: support truncation must be an object',
  'support result | unavailable support: truncation = 1.5': 'refused Error: support truncation must be an object',
  'support result | unavailable support: truncation = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation = MAX_SAFE_INTEGER + 1':
    'refused Error: support truncation must be an object',
  'support result | unavailable support: truncation = the empty string':
    'refused Error: support truncation must be an object',
  'support result | unavailable support: truncation = "x"': 'refused Error: support truncation must be an object',
  'support result | unavailable support: truncation = " padded "':
    'refused Error: support truncation must be an object',
  'support result | unavailable support: truncation = an empty array':
    'refused Error: support truncation must be an object',
  'support result | unavailable support: truncation = an empty object':
    'refused Error: support truncation has unknown or missing fields',
  'support result | unavailable support: truncation removed':
    'refused Error: focused report result has unknown or missing fields',
  'support result | unavailable support: truncation + unknown key':
    'refused Error: support truncation has unknown or missing fields',
  'support result | unavailable support: truncation + own __proto__ key':
    'refused Error: support truncation has unknown or missing fields',
  'support result | unavailable support: truncation.filterProjectOmitted = null':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterProjectOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.filterProjectOmitted = true':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterProjectOmitted = -0': 'accepted ccb8f02926f99b5e3c1e8484',
  'support result | unavailable support: truncation.filterProjectOmitted = -1':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterProjectOmitted = 1.5':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterProjectOmitted = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.filterProjectOmitted = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.filterProjectOmitted = MAX_SAFE_INTEGER + 1':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterProjectOmitted = the empty string':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterProjectOmitted = "x"':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterProjectOmitted = " padded "':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterProjectOmitted = an empty array':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterProjectOmitted = an empty object':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterProjectOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | unavailable support: truncation.filterSinceOmitted = null':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterSinceOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.filterSinceOmitted = true':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterSinceOmitted = -0': 'accepted 8c211511cbf5c7411cdc3700',
  'support result | unavailable support: truncation.filterSinceOmitted = -1':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterSinceOmitted = 1.5':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterSinceOmitted = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.filterSinceOmitted = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.filterSinceOmitted = MAX_SAFE_INTEGER + 1':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterSinceOmitted = the empty string':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterSinceOmitted = "x"':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterSinceOmitted = " padded "':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterSinceOmitted = an empty array':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterSinceOmitted = an empty object':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.filterSinceOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | unavailable support: truncation.harnessOptionsOmitted = null':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.harnessOptionsOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.harnessOptionsOmitted = true':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.harnessOptionsOmitted = -0': 'accepted 0b96d9694f753172305799dc',
  'support result | unavailable support: truncation.harnessOptionsOmitted = -1':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.harnessOptionsOmitted = 1.5':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.harnessOptionsOmitted = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.harnessOptionsOmitted = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.harnessOptionsOmitted = MAX_SAFE_INTEGER + 1':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.harnessOptionsOmitted = the empty string':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.harnessOptionsOmitted = "x"':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.harnessOptionsOmitted = " padded "':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.harnessOptionsOmitted = an empty array':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.harnessOptionsOmitted = an empty object':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.harnessOptionsOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | unavailable support: truncation.machineOptionsOmitted = null':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.machineOptionsOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.machineOptionsOmitted = true':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.machineOptionsOmitted = -0': 'accepted cca930a4a8f478d032e93c29',
  'support result | unavailable support: truncation.machineOptionsOmitted = -1':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.machineOptionsOmitted = 1.5':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.machineOptionsOmitted = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.machineOptionsOmitted = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.machineOptionsOmitted = MAX_SAFE_INTEGER + 1':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.machineOptionsOmitted = the empty string':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.machineOptionsOmitted = "x"':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.machineOptionsOmitted = " padded "':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.machineOptionsOmitted = an empty array':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.machineOptionsOmitted = an empty object':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.machineOptionsOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | unavailable support: truncation.providerRowsOmitted = null':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerRowsOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.providerRowsOmitted = true':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerRowsOmitted = -0': 'accepted ba037fdbdf8c041e5e409d2b',
  'support result | unavailable support: truncation.providerRowsOmitted = -1':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerRowsOmitted = 1.5':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerRowsOmitted = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.providerRowsOmitted = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.providerRowsOmitted = MAX_SAFE_INTEGER + 1':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerRowsOmitted = the empty string':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerRowsOmitted = "x"':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerRowsOmitted = " padded "':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerRowsOmitted = an empty array':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerRowsOmitted = an empty object':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerRowsOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | unavailable support: truncation.providerStatusesOmitted = null':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerStatusesOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.providerStatusesOmitted = true':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerStatusesOmitted = -0': 'accepted 389ef43113f2f7ca9e6acd3a',
  'support result | unavailable support: truncation.providerStatusesOmitted = -1':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerStatusesOmitted = 1.5':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerStatusesOmitted = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.providerStatusesOmitted = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.providerStatusesOmitted = MAX_SAFE_INTEGER + 1':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerStatusesOmitted = the empty string':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerStatusesOmitted = "x"':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerStatusesOmitted = " padded "':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerStatusesOmitted = an empty array':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerStatusesOmitted = an empty object':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.providerStatusesOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | unavailable support: truncation.warningsOmitted = null':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.warningsOmitted = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.warningsOmitted = true':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.warningsOmitted = -0': 'accepted 314bd62f67681ac331feb3d5',
  'support result | unavailable support: truncation.warningsOmitted = -1':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.warningsOmitted = 1.5':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.warningsOmitted = NaN':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.warningsOmitted = Infinity':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | unavailable support: truncation.warningsOmitted = MAX_SAFE_INTEGER + 1':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.warningsOmitted = the empty string':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.warningsOmitted = "x"':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.warningsOmitted = " padded "':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.warningsOmitted = an empty array':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.warningsOmitted = an empty object':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | unavailable support: truncation.warningsOmitted removed':
    'refused Error: support truncation has unknown or missing fields',
  'support result | support: dateDomain = null and filterOptions = null':
    'refused Error: support filter options must be an object',
  'support result | support: dateDomain = null and filterOptions + unknown key':
    'refused Error: support filter options has unknown or missing fields',
  'support result | support: dateDomain = null and filterOptions.harness = null':
    'refused Error: Support filter options are invalid',
  'support result | support: dateDomain = null and filterOptions.machine = null':
    'refused Error: Support filter options are invalid',
  'support result | support: dateDomain = null and filterOptions.truncated = null':
    'refused Error: Support filter options are invalid',
  'support result | support: dateDomain = null and machineFreshness = null':
    'refused Error: support machine freshness must be an object',
  'support result | support: dateDomain = null and machineFreshness + unknown key':
    'refused Error: support machine freshness has unknown or missing fields',
  'support result | support: dateDomain = null and machineFreshness.kind = null':
    'refused Error: support machine freshness.kind is invalid',
  'support result | support: dateDomain = null and machineFreshness.machines = null':
    'refused Error: support machine freshness.machines must be a bounded array',
  'support result | support: dateDomain = null and machineFreshness.observedAt = null':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | support: dateDomain = null and machineFreshness.omittedMachines = null':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | support: dateDomain = null and machineFreshness.skippedRows = null':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | support: dateDomain = null and providerRows = null':
    'refused Error: Support provider rows are invalid',
  'support result | support: dateDomain = null and providerRows.0 = null':
    'refused SessionQueryValidationError: support providerRows[0] must be an object',
  'support result | support: dateDomain = null and providerRows.0 + unknown key':
    'refused SessionQueryValidationError: support providerRows[0] contains an invalid serialized usage row',
  'support result | support: dateDomain = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: dateDomain = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: dateDomain = null and support = null':
    'refused Error: bootstrap support must be an object',
  'support result | support: dateDomain = null and support + unknown key':
    'refused Error: bootstrap support has unknown or missing fields',
  'support result | support: dateDomain = null and support.analytics = null':
    'refused Error: bootstrap support.analytics must be an object',
  'support result | support: dateDomain = null and support.analytics + unknown key':
    'refused Error: bootstrap support.analytics has unknown or missing fields',
  'support result | support: dateDomain = null and support.filters = null':
    'refused Error: bootstrap support.filters must be an object',
  'support result | support: dateDomain = null and support.filters + unknown key':
    'refused Error: bootstrap support.filters has unknown or missing fields',
  'support result | support: dateDomain = null and support.generatedAt = null':
    'refused Error: bootstrap support.generatedAt must be a strict ISO timestamp',
  'support result | support: dateDomain = null and support.omittedRows = null':
    'refused Error: bootstrap support.omittedRows must be a non-negative safe integer',
  'support result | support: dateDomain = null and support.timeZone = null':
    'refused Error: bootstrap support.timeZone is invalid',
  'support result | support: dateDomain = null and support.warnings = null':
    'refused Error: bootstrap support.warnings is invalid',
  'support result | support: dateDomain = null and truncation = null':
    'refused Error: support truncation must be an object',
  'support result | support: dateDomain = null and truncation + unknown key':
    'refused Error: support truncation has unknown or missing fields',
  'support result | support: dateDomain = null and truncation.filterProjectOmitted = null':
    'refused Error: support truncation.filterProjectOmitted must be a non-negative safe integer',
  'support result | support: dateDomain = null and truncation.filterSinceOmitted = null':
    'refused Error: support truncation.filterSinceOmitted must be a non-negative safe integer',
  'support result | support: dateDomain = null and truncation.harnessOptionsOmitted = null':
    'refused Error: support truncation.harnessOptionsOmitted must be a non-negative safe integer',
  'support result | support: dateDomain = null and truncation.machineOptionsOmitted = null':
    'refused Error: support truncation.machineOptionsOmitted must be a non-negative safe integer',
  'support result | support: dateDomain = null and truncation.providerRowsOmitted = null':
    'refused Error: support truncation.providerRowsOmitted must be a non-negative safe integer',
  'support result | support: dateDomain = null and truncation.providerStatusesOmitted = null':
    'refused Error: support truncation.providerStatusesOmitted must be a non-negative safe integer',
  'support result | support: dateDomain = null and truncation.warningsOmitted = null':
    'refused Error: support truncation.warningsOmitted must be a non-negative safe integer',
  'support result | support: dateDomain.first = null and dateDomain.last = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and filterOptions = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and filterOptions + unknown key':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and filterOptions.harness = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and filterOptions.machine = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and filterOptions.truncated = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and machineFreshness = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and machineFreshness + unknown key':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and machineFreshness.kind = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and machineFreshness.machines = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and machineFreshness.observedAt = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and machineFreshness.omittedMachines = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and machineFreshness.skippedRows = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and providerRows = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and providerRows.0 = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and providerRows.0 + unknown key':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: dateDomain.first = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: dateDomain.first = null and support = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and support + unknown key':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and support.analytics = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and support.analytics + unknown key':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and support.filters = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and support.filters + unknown key':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and support.generatedAt = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and support.omittedRows = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and support.timeZone = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and support.warnings = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and truncation = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and truncation + unknown key':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and truncation.filterProjectOmitted = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and truncation.filterSinceOmitted = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and truncation.harnessOptionsOmitted = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and truncation.machineOptionsOmitted = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and truncation.providerRowsOmitted = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and truncation.providerStatusesOmitted = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.first = null and truncation.warningsOmitted = null':
    'refused Error: support dateDomain.first must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and filterOptions = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and filterOptions + unknown key':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and filterOptions.harness = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and filterOptions.machine = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and filterOptions.truncated = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and machineFreshness = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and machineFreshness + unknown key':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and machineFreshness.kind = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and machineFreshness.machines = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and machineFreshness.observedAt = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and machineFreshness.omittedMachines = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and machineFreshness.skippedRows = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and providerRows = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and providerRows.0 = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and providerRows.0 + unknown key':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: dateDomain.last = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: dateDomain.last = null and support = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and support + unknown key':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and support.analytics = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and support.analytics + unknown key':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and support.filters = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and support.filters + unknown key':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and support.generatedAt = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and support.omittedRows = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and support.timeZone = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and support.warnings = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and truncation = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and truncation + unknown key':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and truncation.filterProjectOmitted = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and truncation.filterSinceOmitted = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and truncation.harnessOptionsOmitted = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and truncation.machineOptionsOmitted = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and truncation.providerRowsOmitted = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and truncation.providerStatusesOmitted = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: dateDomain.last = null and truncation.warningsOmitted = null':
    'refused Error: support dateDomain.last must be a strict ISO timestamp',
  'support result | support: filterOptions = null and machineFreshness = null':
    'refused Error: support machine freshness must be an object',
  'support result | support: filterOptions = null and machineFreshness + unknown key':
    'refused Error: support machine freshness has unknown or missing fields',
  'support result | support: filterOptions = null and machineFreshness.kind = null':
    'refused Error: support machine freshness.kind is invalid',
  'support result | support: filterOptions = null and machineFreshness.machines = null':
    'refused Error: support machine freshness.machines must be a bounded array',
  'support result | support: filterOptions = null and machineFreshness.observedAt = null':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | support: filterOptions = null and machineFreshness.omittedMachines = null':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | support: filterOptions = null and machineFreshness.skippedRows = null':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | support: filterOptions = null and providerRows = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and providerRows.0 = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and providerRows.0 + unknown key':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and requestFingerprint = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: filterOptions = null and revision = null':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'support result | support: filterOptions = null and support = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and support + unknown key':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and support.analytics = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and support.analytics + unknown key':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and support.filters = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and support.filters + unknown key':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and support.generatedAt = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and support.omittedRows = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and support.timeZone = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and support.warnings = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and truncation = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and truncation + unknown key':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and truncation.filterProjectOmitted = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and truncation.filterSinceOmitted = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and truncation.harnessOptionsOmitted = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and truncation.machineOptionsOmitted = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and truncation.providerRowsOmitted = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and truncation.providerStatusesOmitted = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions = null and truncation.warningsOmitted = null':
    'refused Error: support filter options must be an object',
  'support result | support: filterOptions.harness = null and filterOptions.machine = null':
    'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness = null and filterOptions.truncated = null':
    'refused Error: Support filter options are invalid',
  'support result | support: filterOptions.harness = null and machineFreshness = null':
    'refused Error: support machine freshness must be an object',
  'support result | support: filterOptions.harness = null and machineFreshness + unknown key':
    'refused Error: support machine freshness has unknown or missing fields',
  'support result | support: filterOptions.harness = null and machineFreshness.kind = null':
    'refused Error: support machine freshness.kind is invalid',
  'support result | support: filterOptions.harness = null and machineFreshness.machines = null':
    'refused Error: support machine freshness.machines must be a bounded array',
  'support result | support: filterOptions.harness = null and machineFreshness.observedAt = null':
    'refused Error: support machine freshness.observedAt must be a strict ISO timestamp',
  'support result | support: filterOptions.harness = null and machineFreshness.omittedMachines = null':
    'refused Error: support machine freshness.omittedMachines must be a non-negative safe integer',
  'support result | support: filterOptions.harness = null and machineFreshness.skippedRows = null':
    'refused Error: support machine freshness.skippedRows must be a non-negative safe integer',
  'support result | support: filterOptions.harness = null and providerRows = null':
    'refused Error: Support filter options are invalid',
  'focusedOverviewFingerprint | the request': 'accepted a95c953b74e079105ee3aaf6',
  'focusedOverviewFingerprint | keys in another order': 'accepted a95c953b74e079105ee3aaf6',
  'focusedOverviewFingerprint | with the full scope': 'accepted 6cadb2ed84cacb5782fa4b77',
  'focusedAdvancedAnalysisFingerprint | the request': 'accepted 42ad0fe16d7d6278aff7ad1a',
  'focusedAdvancedAnalysisFingerprint | keys in another order': 'accepted 42ad0fe16d7d6278aff7ad1a',
  'focusedAdvancedAnalysisFingerprint | with the full scope': 'accepted 5ded5fba45e80fad41c9581e',
  'focusedBreakdownFingerprint | the request': 'accepted 3db176b5bd53a06d53bade8a',
  'focusedBreakdownFingerprint | keys in another order': 'accepted 3db176b5bd53a06d53bade8a',
  'focusedBreakdownFingerprint | with the full scope': 'accepted 2575cf1309cd3a5bc948bad6',
  'focusedRevisionFingerprint | the request': 'accepted dcdf3e9dd60441d322906685',
  // Added with the unmeasured session count (ADR 0118), after the recording: the key of the summary and of
  // each Overview session item, and the cases where it exceeds the session count beside it. The accepted
  // Overview inputs above carry the key since then, so their digests were recomputed; no class or message changed.
  'overview result | every session of the summary unmeasured': 'accepted 0fba9ec035cbaa7ba18b56ef',
  'overview result | a summary with more unmeasured sessions than sessions':
    'refused Error: overview summary.unmeasuredSessions exceeds its sessionCount',
  'overview result | a previous summary': 'accepted b9143e869cc4ed2f627405af',
  'overview result | a previous summary with more unmeasured sessions than sessions':
    'refused Error: overview previous summary.unmeasuredSessions exceeds its sessionCount',
  'overview result | a top session with more unmeasured sessions than sessions':
    'refused Error: overview top session.unmeasuredSessions exceeds its sessionCount',
  'overview result | a longest record with more unmeasured sessions than sessions':
    'refused Error: overview records.longest.unmeasuredSessions exceeds its sessionCount',
  'overview result | a top-cost record with more unmeasured sessions than sessions':
    'refused Error: overview records.topCost.unmeasuredSessions exceeds its sessionCount',
  'overview result | a first session shape outlier with more unmeasured sessions than sessions':
    'refused Error: overview session shape outlier.unmeasuredSessions exceeds its sessionCount',
  'overview result | a last session shape outlier with more unmeasured sessions than sessions':
    'refused Error: overview session shape outlier.unmeasuredSessions exceeds its sessionCount',
  'overview result | a session shape point with more unmeasured sessions than sessions':
    'refused Error: overview session shape point.unmeasuredSessions exceeds its sessionCount',
  'overview result | a session shape point with a fractional unmeasured count':
    'refused Error: overview session shape point.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: summary.unmeasuredSessions = null':
    'refused Error: overview summary.unmeasuredSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: summary.unmeasuredSessions = -1':
    'refused Error: overview summary.unmeasuredSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.unmeasuredSessions = 1.5':
    'refused Error: overview summary.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: summary.unmeasuredSessions = "x"':
    'refused Error: overview summary.unmeasuredSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.unmeasuredSessions = an empty object':
    'refused Error: overview summary.unmeasuredSessions must be a finite number between 0 and Infinity',
  'overview result | overview: summary.unmeasuredSessions removed':
    'refused Error: overview summary has unknown or missing fields',
  'overview result | overview: view.records.longest.unmeasuredSessions = null':
    'refused Error: overview records.longest.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.records.longest.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.longest.unmeasuredSessions = -1':
    'refused Error: overview records.longest.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.records.longest.unmeasuredSessions = 1.5':
    'refused Error: overview records.longest.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.records.longest.unmeasuredSessions = "x"':
    'refused Error: overview records.longest.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.records.longest.unmeasuredSessions = an empty object':
    'refused Error: overview records.longest.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.records.longest.unmeasuredSessions removed':
    'refused Error: overview records.longest has unknown or missing fields',
  'overview result | overview: view.records.topCost.unmeasuredSessions = null':
    'refused Error: overview records.topCost.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.records.topCost.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.records.topCost.unmeasuredSessions = -1':
    'refused Error: overview records.topCost.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.records.topCost.unmeasuredSessions = 1.5':
    'refused Error: overview records.topCost.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.records.topCost.unmeasuredSessions = "x"':
    'refused Error: overview records.topCost.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.records.topCost.unmeasuredSessions = an empty object':
    'refused Error: overview records.topCost.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.records.topCost.unmeasuredSessions removed':
    'refused Error: overview records.topCost has unknown or missing fields',
  'overview result | overview: view.topSessions.0.unmeasuredSessions = null':
    'refused Error: overview top session.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.topSessions.0.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.0.unmeasuredSessions = -1':
    'refused Error: overview top session.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.topSessions.0.unmeasuredSessions = 1.5':
    'refused Error: overview top session.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.topSessions.0.unmeasuredSessions = "x"':
    'refused Error: overview top session.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.topSessions.0.unmeasuredSessions = an empty object':
    'refused Error: overview top session.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.topSessions.0.unmeasuredSessions removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: view.topSessions.3.unmeasuredSessions = null':
    'refused Error: overview top session.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.topSessions.3.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'overview result | overview: view.topSessions.3.unmeasuredSessions = -1':
    'refused Error: overview top session.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.topSessions.3.unmeasuredSessions = 1.5':
    'refused Error: overview top session.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.topSessions.3.unmeasuredSessions = "x"':
    'refused Error: overview top session.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.topSessions.3.unmeasuredSessions = an empty object':
    'refused Error: overview top session.unmeasuredSessions must be a non-negative safe integer',
  'overview result | overview: view.topSessions.3.unmeasuredSessions removed':
    'refused Error: overview top session has unknown or missing fields',
  'overview result | overview: dateDomain = null and summary.unmeasuredSessions = null':
    'refused Error: overview summary.unmeasuredSessions must be a finite number between 0 and Infinity',
  'overview result | overview: dateDomain.first = null and summary.unmeasuredSessions = null':
    'refused Error: overview dateDomain.first must be a strict ISO timestamp',
  'overview result | overview: dateDomain.last = null and summary.unmeasuredSessions = null':
    'refused Error: overview dateDomain.last must be a strict ISO timestamp',
  // recorded on report-partial-price-needs-unpriced-tokens, 2026-12-11: the Breakdown groups carry their price measurement
  'breakdown result | breakdown: groups.harnesses.0.priceMeasurement = null':
    'refused Error: breakdown groups.harnesses[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnesses.0.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.priceMeasurement = -1':
    'refused Error: breakdown groups.harnesses[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnesses.0.priceMeasurement = 1.5':
    'refused Error: breakdown groups.harnesses[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnesses.0.priceMeasurement = "x"':
    'refused Error: breakdown groups.harnesses[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnesses.0.priceMeasurement = an empty object':
    'refused Error: breakdown groups.harnesses[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.priceMeasurement removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.priceMeasurement + unknown key':
    'refused Error: breakdown groups.harnesses[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.0.priceMeasurement + own __proto__ key':
    'refused Error: breakdown groups.harnesses[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.priceMeasurement = null':
    'refused Error: breakdown groups.harnesses[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnesses.1.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.priceMeasurement = -1':
    'refused Error: breakdown groups.harnesses[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnesses.1.priceMeasurement = 1.5':
    'refused Error: breakdown groups.harnesses[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnesses.1.priceMeasurement = "x"':
    'refused Error: breakdown groups.harnesses[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnesses.1.priceMeasurement = an empty object':
    'refused Error: breakdown groups.harnesses[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.priceMeasurement removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.priceMeasurement + unknown key':
    'refused Error: breakdown groups.harnesses[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.priceMeasurement + own __proto__ key':
    'refused Error: breakdown groups.harnesses[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.priceMeasurement = null':
    'refused Error: breakdown groups.harnessProviders[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnessProviders.0.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.priceMeasurement = -1':
    'refused Error: breakdown groups.harnessProviders[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnessProviders.0.priceMeasurement = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnessProviders.0.priceMeasurement = "x"':
    'refused Error: breakdown groups.harnessProviders[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnessProviders.0.priceMeasurement = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.priceMeasurement removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.priceMeasurement + unknown key':
    'refused Error: breakdown groups.harnessProviders[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.priceMeasurement + own __proto__ key':
    'refused Error: breakdown groups.harnessProviders[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.priceMeasurement = null':
    'refused Error: breakdown groups.harnessProviders[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnessProviders.1.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.priceMeasurement = -1':
    'refused Error: breakdown groups.harnessProviders[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnessProviders.1.priceMeasurement = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnessProviders.1.priceMeasurement = "x"':
    'refused Error: breakdown groups.harnessProviders[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.harnessProviders.1.priceMeasurement = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.priceMeasurement removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.priceMeasurement + unknown key':
    'refused Error: breakdown groups.harnessProviders[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.priceMeasurement + own __proto__ key':
    'refused Error: breakdown groups.harnessProviders[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.priceMeasurement = null':
    'refused Error: breakdown groups.models[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.models.0.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.priceMeasurement = -1':
    'refused Error: breakdown groups.models[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.models.0.priceMeasurement = 1.5':
    'refused Error: breakdown groups.models[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.models.0.priceMeasurement = "x"':
    'refused Error: breakdown groups.models[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.models.0.priceMeasurement = an empty object':
    'refused Error: breakdown groups.models[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.priceMeasurement removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.priceMeasurement + unknown key':
    'refused Error: breakdown groups.models[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.priceMeasurement + own __proto__ key':
    'refused Error: breakdown groups.models[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.priceMeasurement = null':
    'refused Error: breakdown groups.models[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.models.1.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.priceMeasurement = -1':
    'refused Error: breakdown groups.models[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.models.1.priceMeasurement = 1.5':
    'refused Error: breakdown groups.models[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.models.1.priceMeasurement = "x"':
    'refused Error: breakdown groups.models[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.models.1.priceMeasurement = an empty object':
    'refused Error: breakdown groups.models[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.priceMeasurement removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.priceMeasurement + unknown key':
    'refused Error: breakdown groups.models[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.priceMeasurement + own __proto__ key':
    'refused Error: breakdown groups.models[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.priceMeasurement = null':
    'refused Error: breakdown groups.projects[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.projects.0.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.priceMeasurement = -1':
    'refused Error: breakdown groups.projects[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.projects.0.priceMeasurement = 1.5':
    'refused Error: breakdown groups.projects[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.projects.0.priceMeasurement = "x"':
    'refused Error: breakdown groups.projects[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.projects.0.priceMeasurement = an empty object':
    'refused Error: breakdown groups.projects[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.priceMeasurement removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.priceMeasurement + unknown key':
    'refused Error: breakdown groups.projects[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.priceMeasurement + own __proto__ key':
    'refused Error: breakdown groups.projects[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.priceMeasurement = null':
    'refused Error: breakdown groups.projects[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.projects.1.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.priceMeasurement = -1':
    'refused Error: breakdown groups.projects[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.projects.1.priceMeasurement = 1.5':
    'refused Error: breakdown groups.projects[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.projects.1.priceMeasurement = "x"':
    'refused Error: breakdown groups.projects[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.projects.1.priceMeasurement = an empty object':
    'refused Error: breakdown groups.projects[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.priceMeasurement removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.priceMeasurement + unknown key':
    'refused Error: breakdown groups.projects[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.priceMeasurement + own __proto__ key':
    'refused Error: breakdown groups.projects[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.priceMeasurement = null':
    'refused Error: breakdown groups.providers[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.providers.0.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.priceMeasurement = -1':
    'refused Error: breakdown groups.providers[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.providers.0.priceMeasurement = 1.5':
    'refused Error: breakdown groups.providers[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.providers.0.priceMeasurement = "x"':
    'refused Error: breakdown groups.providers[0].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.providers.0.priceMeasurement = an empty object':
    'refused Error: breakdown groups.providers[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.priceMeasurement removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.priceMeasurement + unknown key':
    'refused Error: breakdown groups.providers[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.priceMeasurement + own __proto__ key':
    'refused Error: breakdown groups.providers[0].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.priceMeasurement = null':
    'refused Error: breakdown groups.providers[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.providers.1.priceMeasurement = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.priceMeasurement = -1':
    'refused Error: breakdown groups.providers[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.providers.1.priceMeasurement = 1.5':
    'refused Error: breakdown groups.providers[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.providers.1.priceMeasurement = "x"':
    'refused Error: breakdown groups.providers[1].priceMeasurement: API price measurement must be an object',
  'breakdown result | breakdown: groups.providers.1.priceMeasurement = an empty object':
    'refused Error: breakdown groups.providers[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.priceMeasurement removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.priceMeasurement + unknown key':
    'refused Error: breakdown groups.providers[1].priceMeasurement: API price measurement contains unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.priceMeasurement + own __proto__ key':
    'refused Error: breakdown groups.providers[1].priceMeasurement: API price measurement contains unknown or missing fields',
  // recorded on report-partial-price-needs-unpriced-tokens, 2026-12-11: the report groups count their sessions without token counters
  'breakdown result | breakdown: groups.harnesses.0.unmeasuredSessions = null':
    'refused Error: breakdown groups.harnesses[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.0.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.0.unmeasuredSessions = -1':
    'refused Error: breakdown groups.harnesses[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.0.unmeasuredSessions = 1.5':
    'refused Error: breakdown groups.harnesses[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.0.unmeasuredSessions = "x"':
    'refused Error: breakdown groups.harnesses[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.0.unmeasuredSessions = an empty object':
    'refused Error: breakdown groups.harnesses[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.0.unmeasuredSessions removed':
    'refused Error: breakdown groups.harnesses[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnesses.1.unmeasuredSessions = null':
    'refused Error: breakdown groups.harnesses[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.1.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnesses.1.unmeasuredSessions = -1':
    'refused Error: breakdown groups.harnesses[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.1.unmeasuredSessions = 1.5':
    'refused Error: breakdown groups.harnesses[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.1.unmeasuredSessions = "x"':
    'refused Error: breakdown groups.harnesses[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.1.unmeasuredSessions = an empty object':
    'refused Error: breakdown groups.harnesses[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnesses.1.unmeasuredSessions removed':
    'refused Error: breakdown groups.harnesses[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.0.unmeasuredSessions = null':
    'refused Error: breakdown groups.harnessProviders[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.0.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.0.unmeasuredSessions = -1':
    'refused Error: breakdown groups.harnessProviders[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.0.unmeasuredSessions = 1.5':
    'refused Error: breakdown groups.harnessProviders[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.0.unmeasuredSessions = "x"':
    'refused Error: breakdown groups.harnessProviders[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.0.unmeasuredSessions = an empty object':
    'refused Error: breakdown groups.harnessProviders[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.0.unmeasuredSessions removed':
    'refused Error: breakdown groups.harnessProviders[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.harnessProviders.1.unmeasuredSessions = null':
    'refused Error: breakdown groups.harnessProviders[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.1.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.harnessProviders.1.unmeasuredSessions = -1':
    'refused Error: breakdown groups.harnessProviders[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.1.unmeasuredSessions = 1.5':
    'refused Error: breakdown groups.harnessProviders[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.1.unmeasuredSessions = "x"':
    'refused Error: breakdown groups.harnessProviders[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.1.unmeasuredSessions = an empty object':
    'refused Error: breakdown groups.harnessProviders[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.harnessProviders.1.unmeasuredSessions removed':
    'refused Error: breakdown groups.harnessProviders[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.0.unmeasuredSessions = null':
    'refused Error: breakdown groups.models[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.0.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.0.unmeasuredSessions = -1':
    'refused Error: breakdown groups.models[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.0.unmeasuredSessions = 1.5':
    'refused Error: breakdown groups.models[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.0.unmeasuredSessions = "x"':
    'refused Error: breakdown groups.models[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.0.unmeasuredSessions = an empty object':
    'refused Error: breakdown groups.models[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.0.unmeasuredSessions removed':
    'refused Error: breakdown groups.models[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.models.1.unmeasuredSessions = null':
    'refused Error: breakdown groups.models[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.1.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.models.1.unmeasuredSessions = -1':
    'refused Error: breakdown groups.models[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.1.unmeasuredSessions = 1.5':
    'refused Error: breakdown groups.models[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.1.unmeasuredSessions = "x"':
    'refused Error: breakdown groups.models[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.1.unmeasuredSessions = an empty object':
    'refused Error: breakdown groups.models[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.models.1.unmeasuredSessions removed':
    'refused Error: breakdown groups.models[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.0.unmeasuredSessions = null':
    'refused Error: breakdown groups.projects[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.0.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.0.unmeasuredSessions = -1':
    'refused Error: breakdown groups.projects[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.0.unmeasuredSessions = 1.5':
    'refused Error: breakdown groups.projects[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.0.unmeasuredSessions = "x"':
    'refused Error: breakdown groups.projects[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.0.unmeasuredSessions = an empty object':
    'refused Error: breakdown groups.projects[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.0.unmeasuredSessions removed':
    'refused Error: breakdown groups.projects[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.projects.1.unmeasuredSessions = null':
    'refused Error: breakdown groups.projects[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.1.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.projects.1.unmeasuredSessions = -1':
    'refused Error: breakdown groups.projects[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.1.unmeasuredSessions = 1.5':
    'refused Error: breakdown groups.projects[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.1.unmeasuredSessions = "x"':
    'refused Error: breakdown groups.projects[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.1.unmeasuredSessions = an empty object':
    'refused Error: breakdown groups.projects[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.projects.1.unmeasuredSessions removed':
    'refused Error: breakdown groups.projects[1] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.0.unmeasuredSessions = null':
    'refused Error: breakdown groups.providers[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.0.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.0.unmeasuredSessions = -1':
    'refused Error: breakdown groups.providers[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.0.unmeasuredSessions = 1.5':
    'refused Error: breakdown groups.providers[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.0.unmeasuredSessions = "x"':
    'refused Error: breakdown groups.providers[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.0.unmeasuredSessions = an empty object':
    'refused Error: breakdown groups.providers[0].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.0.unmeasuredSessions removed':
    'refused Error: breakdown groups.providers[0] has unknown or missing fields',
  'breakdown result | breakdown: groups.providers.1.unmeasuredSessions = null':
    'refused Error: breakdown groups.providers[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.1.unmeasuredSessions = undefined':
    'refused Error: Focused report result has an invalid revision, fingerprint, or JSON value',
  'breakdown result | breakdown: groups.providers.1.unmeasuredSessions = -1':
    'refused Error: breakdown groups.providers[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.1.unmeasuredSessions = 1.5':
    'refused Error: breakdown groups.providers[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.1.unmeasuredSessions = "x"':
    'refused Error: breakdown groups.providers[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.1.unmeasuredSessions = an empty object':
    'refused Error: breakdown groups.providers[1].unmeasuredSessions must be a non-negative safe integer',
  'breakdown result | breakdown: groups.providers.1.unmeasuredSessions removed':
    'refused Error: breakdown groups.providers[1] has unknown or missing fields',
};

describe('focused report query parsers (characterization recorded on 0833f005)', () => {
  test('every case keeps its recorded outcome, class and message', () => {
    expect(outcomesOf(focusedReportQueryCharacterizationCases())).toStrictEqual(FOCUSED_REPORT_QUERY_OUTCOMES);
  });
});
